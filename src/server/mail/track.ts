import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "@/server/db";
import { createNotification } from "@/server/notifications";
import { extractUrlsFromText } from "@/server/mail/store";
import { computeAcceleratedNextAt } from "@/lib/sequences";

/** 对外访问的站点地址：追踪像素、点击跳转、退订链接都用它 */
export function appUrl() {
  const u = process.env.APP_URL || (process.env.APP_DOMAIN ? `https://${process.env.APP_DOMAIN}` : "http://localhost:3000");
  return u.replace(/\/+$/, "");
}

export const newTrackId = () => randomBytes(12).toString("base64url");

/** 给发出的 HTML 加打开像素、把链接改成跳转链接；群发邮件再加退订链接 */
export function decorateHtml(html: string, trackId: string, opts: { unsubscribe?: boolean } = {}) {
  const base = appUrl();
  const linked = html.replace(/href="(https?:\/\/[^"]+)"/g, (_, url: string) => {
    const raw = url.replace(/&amp;/g, "&");
    return `href="${base}/api/t/c/${trackId}?u=${encodeURIComponent(raw)}"`;
  });
  const footer = opts.unsubscribe
    ? `<p style="margin-top:24px;font-family:Arial,sans-serif;font-size:11px;color:#9ca3af">If you prefer not to receive these emails, <a href="${base}/api/t/u/${trackId}" style="color:#9ca3af">unsubscribe here</a>.</p>`
    : "";
  const pixel = `<img src="${base}/api/t/o/${trackId}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0" />`;
  return `${linked}${footer}${pixel}`;
}

const BOT_UA = /bot|crawler|spider|preview|scanner|barracuda|proofpoint|mimecast/i;

/**
 * 标记收件人已打开序列邮件；若原本处于「未打开月度降频」模式，自动拉回高频节奏（如 7 天）。
 */
async function markEnrollmentOpened(enrollmentId: string | null | undefined, now: Date) {
  if (!enrollmentId) return;
  const e = await prisma.mailEnrollment.findUnique({
    where: { id: enrollmentId },
    select: {
      id: true,
      status: true,
      step: true,
      openedAt: true,
      lastSentAt: true,
      nextAt: true,
      sequence: {
        select: {
          unopenedFallback: true,
          steps: { orderBy: { sort: "asc" }, select: { delayDays: true } },
        },
      },
    },
  });
  if (!e || e.openedAt) return;

  let acceleratedNextAt: Date | null = null;
  if (e.status === "ACTIVE" && e.sequence.unopenedFallback) {
    const nextStep = e.sequence.steps[e.step];
    if (nextStep) {
      const fallbackDelayDays =
        e.sequence.steps[1]?.delayDays ?? e.sequence.steps.find((s) => s.delayDays > 0)?.delayDays ?? 7;
      acceleratedNextAt = computeAcceleratedNextAt({
        lastSentAt: e.lastSentAt,
        currentNextAt: e.nextAt,
        nextStepDelayDays: nextStep.delayDays,
        fallbackDelayDays,
        now,
      });
    }
  }

  await prisma.mailEnrollment.updateMany({
    where: { id: e.id, openedAt: null },
    data: {
      openedAt: now,
      ...(acceleratedNextAt ? { nextAt: acceleratedNextAt } : {}),
    },
  });
}

export async function recordOpen(trackId: string, ip: string | null, userAgent: string | null) {
  const m = await prisma.mailMessage.findUnique({
    where: { trackId },
    select: { id: true, tenantId: true, date: true, openedAt: true, enrollmentId: true },
  });
  if (!m) return;
  // 发出后 3 秒内的请求多半是自己邮箱的预览或安全扫描，不算
  if (Date.now() - m.date.getTime() < 3_000 || (userAgent && BOT_UA.test(userAgent))) return;
  const now = new Date();
  await prisma.$transaction([
    prisma.mailMessage.update({
      where: { id: m.id },
      data: { openCount: { increment: 1 }, lastOpenAt: now, ...(m.openedAt ? {} : { openedAt: now }) },
    }),
    prisma.mailEvent.create({ data: { tenantId: m.tenantId, messageId: m.id, type: "open", ip, userAgent: userAgent?.slice(0, 300) } }),
  ]);
  await markEnrollmentOpened(m.enrollmentId, now).catch(() => {});
}

/** 记录点击，返回要跳转的地址；只允许精确跳到这封邮件正文里出现过的完整链接 */
export async function recordClick(trackId: string, url: string, ip: string | null, userAgent: string | null, count = true) {
  if (!/^https?:\/\//i.test(url)) return null;
  const m = await prisma.mailMessage.findUnique({
    where: { trackId },
    select: { id: true, tenantId: true, text: true, openedAt: true, enrollmentId: true },
  });
  if (!m?.text || !extractUrlsFromText(m.text).has(url)) return null;
  if (count && !(userAgent && BOT_UA.test(userAgent))) {
    const now = new Date();
    await prisma.$transaction([
      // 点了链接一定打开过（图片被屏蔽时打开像素不会触发）
      prisma.mailMessage.update({
        where: { id: m.id },
        data: { clickCount: { increment: 1 }, ...(m.openedAt ? {} : { openedAt: now, lastOpenAt: now, openCount: { increment: 1 } }) },
      }),
      prisma.mailEvent.create({
        data: { tenantId: m.tenantId, messageId: m.id, type: "click", url: url.slice(0, 1000), ip, userAgent: userAgent?.slice(0, 300) },
      }),
    ]);
    await markEnrollmentOpened(m.enrollmentId, now).catch(() => {});
  }
  return url;
}

/** 退订：加进屏蔽名单，停掉这个地址在本企业所有进行中的序列 */
export async function unsubscribe(trackId: string) {
  const m = await prisma.mailMessage.findUnique({
    where: { trackId },
    select: { tenantId: true, toList: true, enrollment: { select: { email: true } } },
  });
  if (!m) return false;
  const list = Array.isArray(m.toList) ? (m.toList as { address?: string }[]) : [];
  const email = (m.enrollment?.email ?? list[0]?.address ?? "").toLowerCase();
  if (!email) return false;
  await prisma.mailSuppression.upsert({
    where: { tenantId_email: { tenantId: m.tenantId, email } },
    create: { tenantId: m.tenantId, email, reason: "unsubscribe" },
    update: {},
  });
  await prisma.mailEnrollment.updateMany({
    where: { tenantId: m.tenantId, email, status: "ACTIVE" },
    data: { status: "UNSUBSCRIBED", nextAt: null },
  });
  return true;
}

const BOUNCE_FROM = /mailer-daemon|postmaster|mail delivery (sub)?system/i;
const BOUNCE_SUBJECT = /undeliver|delivery (status notification|failure|has failed)|returned mail|failure notice|退信|无法投递|系统退信/i;
/** 临时延迟警告、投递成功回执或已读回执，不应永久拉黑收件人 */
const NON_PERMANENT_DSN = /delay(ed)?|still trying|will keep trying|warning:|relayed|delivered|success(ful)?|expanded|read receipt|已读回执|投递成功|延迟通知/i;
const NON_PERMANENT_BODY = /(?:^|\n)\s*(?:Action:\s*(?:delayed|delivered|relayed|expanded)|Status:\s*[24]\.\d+\.\d+)/i;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/**
 * 新来信的后处理（邮件同步时调用）：
 * - 退信（仅 5xx 永久失败）：找到原邮件标记退信，停掉对应序列，地址加进屏蔽名单
 * - 回复（排除自动回复/休假邮件）：对方或同线程同事回了序列里的邮件，序列自动停止，并建「客户激活」待办 + 通知
 */
export async function onInboundMail(m: {
  tenantId: string;
  accountId: string;
  mailMessageId?: string | null;
  fromAddr: string;
  fromName: string | null;
  subject: string;
  text: string | null;
  inReplyTo: string | null;
  references: string[];
  date: Date;
  isAutomated?: boolean;
}) {
  const refs = [m.inReplyTo, ...m.references].filter((x): x is string => !!x);
  if (BOUNCE_FROM.test(`${m.fromAddr} ${m.fromName ?? ""}`) || BOUNCE_SUBJECT.test(m.subject)) {
    // 跳过 4xx 临时延迟警告与 2xx 投递成功通知，防止误把有效客户拉进永久黑名单
    if (NON_PERMANENT_DSN.test(m.subject) || (m.text && NON_PERMANENT_BODY.test(m.text))) return;
    let original = refs.length
      ? await prisma.mailMessage.findFirst({ where: { accountId: m.accountId, folder: "SENT", messageId: { in: refs } }, orderBy: { date: "desc" } })
      : null;
    if (!original && m.text) {
      // 退信正文里一般会带上原收件人地址
      const own = await prisma.mailAccount.findUnique({ where: { id: m.accountId }, select: { email: true } });
      const candidates = [...new Set((m.text.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase()))].filter(
        (e) => e !== own?.email.toLowerCase() && !BOUNCE_FROM.test(e),
      );
      for (const e of candidates.slice(0, 5)) {
        original = await prisma.mailMessage.findFirst({
          where: {
            accountId: m.accountId,
            folder: "SENT",
            trackId: { not: null },
            date: { gt: new Date(m.date.getTime() - 3 * 86_400_000) },
            toList: { array_contains: [{ address: e }] },
          },
          orderBy: { date: "desc" },
        });
        if (original) break;
      }
    }
    if (!original) return;
    await prisma.mailMessage.update({ where: { id: original.id }, data: { bouncedAt: m.date } });
    const to = (Array.isArray(original.toList) ? (original.toList as { address?: string }[]) : [])[0]?.address?.toLowerCase();
    if (to) {
      await prisma.mailSuppression.upsert({
        where: { tenantId_email: { tenantId: m.tenantId, email: to } },
        create: { tenantId: m.tenantId, email: to, reason: "bounce" },
        update: {},
      });
      await prisma.mailEnrollment.updateMany({
        where: { tenantId: m.tenantId, email: to, status: "ACTIVE" },
        data: { status: "BOUNCED", nextAt: null },
      });
    }
    return;
  }

  // 自动回复 / 休假通知 / 群发列表不视为客户人工回复激活
  if (m.isAutomated) return;

  // 回复：按发件人地址匹配 + 按线程 references/inReplyTo 匹配（支持客户换别名或同事代回）
  const email = m.fromAddr.toLowerCase();
  const threadEnrollmentIds = refs.length
    ? (
        await prisma.mailMessage.findMany({
          where: {
            tenantId: m.tenantId,
            accountId: m.accountId,
            folder: "SENT",
            messageId: { in: refs },
            enrollmentId: { not: null },
          },
          select: { enrollmentId: true },
        })
      )
        .map((x) => x.enrollmentId)
        .filter((x): x is string => !!x)
    : [];

  const active = await prisma.mailEnrollment.findMany({
    where: {
      tenantId: m.tenantId,
      status: "ACTIVE",
      lastSentAt: { not: null, lte: m.date },
      sequence: { stopOnReply: true },
      OR: [
        { email },
        ...(threadEnrollmentIds.length ? [{ id: { in: threadEnrollmentIds } }] : []),
      ],
    },
    select: {
      id: true,
      name: true,
      company: true,
      customerId: true,
      sequence: { select: { id: true, name: true, ownerId: true } },
    },
  });
  if (!active.length) return;

  await prisma.mailEnrollment.updateMany({
    where: { id: { in: active.map((x) => x.id) } },
    data: { status: "REPLIED", repliedAt: m.date, nextAt: null },
  });

  const dueAt = new Date();
  const mailLink = m.mailMessageId ? `/mail?id=${m.mailMessageId}` : null;
  const replySubject = m.subject?.trim() || "(无主题)";

  for (const e of active) {
    const who = e.company || e.name || m.fromName || m.fromAddr;
    const title = `已有客户激活：${who}`;
    const body = `回复了「${e.sequence.name}」（主题：${replySubject}），已自动停发后续开发信，请尽快人工跟进。`;
    const link = mailLink ?? `/marketing/${e.sequence.id}?status=REPLIED`;

    const task = await prisma.task
      .create({
        data: {
          tenantId: m.tenantId,
          ownerId: e.sequence.ownerId,
          customerId: e.customerId,
          title: title.slice(0, 200),
          note: body.slice(0, 500),
          kind: "sequence_activated",
          dueAt,
          link,
        },
        select: { id: true, dueAt: true },
      })
      .catch(() => null);

    await createNotification({
      tenantId: m.tenantId,
      userId: e.sequence.ownerId,
      type: "sequence_activated",
      title,
      body,
      link,
      dedupeKey: task ? `task:${task.id}@${task.dueAt.toISOString()}` : `seq_reply:${e.id}:${m.mailMessageId ?? m.date.toISOString()}`,
    }).catch(() => {});
  }
}
