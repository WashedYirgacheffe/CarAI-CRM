import "server-only";
import { prisma } from "@/server/db";
import { sendMail } from "@/server/mail/send";
import { computeNextSchedule, firstName, renderTemplate } from "@/lib/sequences";

const DAY = 86_400_000;

export type Recipient = {
  email: string;
  name?: string | null;
  company?: string | null;
  country?: string | null;
  customerId?: string | null;
  contactId?: string | null;
  leadId?: string | null;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 把收件人加进序列：去重、跳过退订 / 退信名单、跳过已在序列里的 */
export async function enroll(tenantId: string, sequenceId: string, list: Recipient[]) {
  const seq = await prisma.mailSequence.findFirst({
    where: { id: sequenceId, tenantId },
    include: { steps: { orderBy: { sort: "asc" }, take: 1 } },
  });
  if (!seq) return { added: 0, suppressed: 0, duplicate: 0, invalid: 0 };

  const seen = new Map<string, Recipient>();
  let invalid = 0;
  for (const r of list) {
    const email = r.email.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      invalid++;
      continue;
    }
    if (!seen.has(email)) seen.set(email, { ...r, email });
  }
  const emails = [...seen.keys()];
  const [blocked, existing] = await Promise.all([
    prisma.mailSuppression.findMany({ where: { tenantId, email: { in: emails } }, select: { email: true } }),
    prisma.mailEnrollment.findMany({ where: { sequenceId, email: { in: emails } }, select: { email: true } }),
  ]);
  const blockedSet = new Set(blocked.map((b) => b.email));
  const existingSet = new Set(existing.map((b) => b.email));
  const nextAt = new Date(Date.now() + (seq.steps[0]?.delayDays ?? 0) * DAY);
  const rows = [...seen.values()].filter((r) => !blockedSet.has(r.email) && !existingSet.has(r.email));
  const { count } = await prisma.mailEnrollment.createMany({
    data: rows.map((r) => ({
      tenantId,
      sequenceId,
      accountId: seq.accountId,
      email: r.email,
      name: r.name?.trim() || null,
      company: r.company?.trim() || null,
      country: r.country?.trim() || null,
      customerId: r.customerId ?? null,
      contactId: r.contactId ?? null,
      leadId: r.leadId ?? null,
      nextAt,
    })),
    skipDuplicates: true,
  });
  return { added: count, suppressed: blockedSet.size, duplicate: emails.length - blockedSet.size - count, invalid };
}

/** 企业时区的工作时间：周一到周五 9–18 点 */
function inWorkHours(tz: string, at = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(at);
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const wd = parts.find((p) => p.type === "weekday")?.value;
  return wd !== "Sat" && wd !== "Sun" && hour >= 9 && hour < 18;
}

/** 每个邮箱每轮最多发几封（worker 每分钟一轮），避免短时间集中发信 */
const PER_ACCOUNT_PER_TICK = 3;

/** worker 定时调用：按有资格发信的序列分片调度，避免单个达上限/非工作时区序列队头阻塞全站 */
export async function runSequences(log: (...a: unknown[]) => void = () => {}) {
  const now = new Date();
  // 先筛选出「当前可发信」的活跃序列（排除禁用账号、异常/暂停邮箱、非工作时间、已达每日上限）
  const activeSeqs = await prisma.mailSequence.findMany({
    where: {
      status: "ACTIVE",
      account: {
        status: { notIn: ["PAUSED", "ERROR"] },
        user: { status: "ACTIVE" },
      },
    },
    include: {
      steps: { orderBy: { sort: "asc" } },
      tenant: { select: { timezone: true } },
      account: { select: { displayName: true, user: { select: { name: true } } } },
    },
  });
  if (!activeSeqs.length) return;

  const since = new Date(now.getTime() - DAY);
  const perAccount = new Map<string, number>();

  for (const seq of activeSeqs) {
    if ((perAccount.get(seq.accountId) ?? 0) >= PER_ACCOUNT_PER_TICK) continue;
    if (seq.workHours && !inWorkHours(seq.tenant.timezone, now)) continue;

    const sentToday = await prisma.mailMessage.count({
      where: { enrollment: { sequenceId: seq.id }, date: { gte: since } },
    });
    const remainingDaily = seq.dailyLimit - sentToday;
    if (remainingDaily <= 0) continue;

    const remainingTick = PER_ACCOUNT_PER_TICK - (perAccount.get(seq.accountId) ?? 0);
    const take = Math.min(remainingDaily, remainingTick);
    const due = await prisma.mailEnrollment.findMany({
      where: { sequenceId: seq.id, status: "ACTIVE", nextAt: { lte: now } },
      orderBy: { nextAt: "asc" },
      take: take * 2, // 多拉一倍以容忍部分刚被拉黑/已发完的跳过项
    });
    if (!due.length) continue;

    let sentInSeq = 0;
    for (const e of due) {
      if (sentInSeq >= take || (perAccount.get(e.accountId) ?? 0) >= PER_ACCOUNT_PER_TICK) break;

      const stepIndex = seq.unopenedFallback && !e.openedAt && seq.steps.length > 0 ? e.step % seq.steps.length : e.step;
      const step = seq.steps[stepIndex];
      if (!step) {
        await prisma.mailEnrollment.update({ where: { id: e.id }, data: { status: "COMPLETED", nextAt: null } });
        continue;
      }
      // 加入后才退订 / 退信的，在这里拦下
      const blocked = await prisma.mailSuppression.findFirst({ where: { tenantId: e.tenantId, email: e.email }, select: { reason: true } });
      if (blocked) {
        await prisma.mailEnrollment.update({
          where: { id: e.id },
          data: { status: blocked.reason === "bounce" ? "BOUNCED" : "UNSUBSCRIBED", nextAt: null },
        });
        continue;
      }
      // 发信前再确认一次序列未被暂停
      const stillActive = await prisma.mailSequence.findFirst({ where: { id: seq.id, status: "ACTIVE" }, select: { id: true } });
      if (!stillActive) break;

      const vars = {
        name: e.name,
        first_name: firstName(e.name),
        company: e.company,
        country: e.country,
        sender: seq.account.displayName || seq.account.user.name,
      };
      perAccount.set(e.accountId, (perAccount.get(e.accountId) ?? 0) + 1);
      sentInSeq++;
      const r = await sendMail({
        accountId: e.accountId,
        to: [{ name: e.name, address: e.email }],
        cc: [],
        bcc: [],
        subject: renderTemplate(step.subject, vars),
        text: renderTemplate(step.body, vars),
        files: [],
        enrollmentId: e.id,
      });
      if (!r.ok) {
        await prisma.mailEnrollment.update({ where: { id: e.id }, data: { status: "FAILED", error: r.error, nextAt: null } });
        log("[sequence]", seq.name, e.email, r.error);
        continue;
      }
      const plan = computeNextSchedule({
        currentStep: stepIndex,
        prevSentCount: e.sentCount,
        openedAt: e.openedAt,
        steps: seq.steps,
        unopenedFallback: seq.unopenedFallback,
        unopenedDelayDays: seq.unopenedDelayDays,
        unopenedMaxSends: seq.unopenedMaxSends,
        now,
      });
      // 状态可能在发送过程中被回复 / 退订改掉，只在仍是进行中时推进
      await prisma.mailEnrollment.updateMany({
        where: { id: e.id, status: "ACTIVE" },
        data: {
          step: plan.step,
          sentCount: plan.sentCount,
          lastSentAt: now,
          nextAt: plan.nextAt,
          status: plan.status,
          error: null,
        },
      });
    }
  }
}

/** 序列统计：发出、触达（没退信）、打开、未打开、点击、回复（激活）、退信、放弃 */
export async function sequenceStats(tenantId: string, sequenceIds: string[]) {
  if (!sequenceIds.length) return new Map<string, SequenceStats>();
  const [msgs, enrollments] = await Promise.all([
    prisma.mailMessage.findMany({
      where: { tenantId, enrollment: { sequenceId: { in: sequenceIds } } },
      select: { openCount: true, clickCount: true, bouncedAt: true, enrollment: { select: { sequenceId: true } } },
    }),
    prisma.mailEnrollment.findMany({
      where: { tenantId, sequenceId: { in: sequenceIds } },
      select: { sequenceId: true, status: true, sentCount: true, openedAt: true },
    }),
  ]);
  const map = new Map<string, SequenceStats>();
  const get = (id: string) => {
    let s = map.get(id);
    if (!s)
      map.set(
        id,
        (s = {
          sent: 0,
          opened: 0,
          clicked: 0,
          bounced: 0,
          recipients: 0,
          reached: 0,
          openedRecipients: 0,
          unopenedRecipients: 0,
          active: 0,
          replied: 0,
          abandoned: 0,
          unsubscribed: 0,
        }),
      );
    return s;
  };
  for (const m of msgs) {
    const s = get(m.enrollment!.sequenceId);
    s.sent++;
    if (m.openCount > 0) s.opened++;
    if (m.clickCount > 0) s.clicked++;
    if (m.bouncedAt) s.bounced++;
  }
  for (const e of enrollments) {
    const s = get(e.sequenceId);
    s.recipients++;
    if (e.status === "ACTIVE") s.active++;
    if (e.status === "REPLIED") s.replied++;
    if (e.status === "ABANDONED") s.abandoned++;
    if (e.status === "UNSUBSCRIBED") s.unsubscribed++;
    // 已触达：至少发出 1 封且没有退信/发送失败
    const isReached = e.sentCount > 0 && e.status !== "BOUNCED" && e.status !== "FAILED";
    if (isReached) {
      s.reached++;
      if (e.openedAt) s.openedRecipients++;
      else if (e.status !== "REPLIED") s.unopenedRecipients++;
    }
  }
  return map;
}

export type SequenceStats = {
  sent: number;
  opened: number;
  clicked: number;
  bounced: number;
  recipients: number;
  /** 已触达人数（发出且未退信） */
  reached: number;
  /** 已触达且已打开人数 */
  openedRecipients: number;
  /** 已触达但未打开（且未回复）人数 */
  unopenedRecipients: number;
  active: number;
  replied: number;
  abandoned: number;
  unsubscribed: number;
};
