// 后台 worker：邮件定时同步 + 新邮件 AI 分析 + WhatsApp 会话 + 公海回收 + AI 记忆整理 + 重点客户社媒跟踪 + 逾期回款提醒。
// 本地：pnpm worker；Docker：worker 服务（见 docker-compose.yml）
import "dotenv/config";
import { prisma } from "@/server/db";
import { syncMailAccount } from "@/server/mail/sync";
import { maybeCreateLeadFromAnalyzedMail } from "@/server/mail/archive";
import { aiConfigured, analyzeMail } from "@/server/ai";
import { startAiModelScheduler } from "@/server/ai-model";
import { recyclePool } from "@/server/pool";
import { runSequences } from "@/server/sequences";
import { embedPending, expireStaleMemories, suggestTeamPromotions } from "@/server/ai-memory-core";
import { scanCustomerMemories } from "@/server/ai-extract";
import { runSocialWatch } from "@/server/social";
import { remindOverduePayments } from "@/server/receivables";
import { pushDueTaskNotifications } from "@/server/notifications";
import { reconcileWhatsapp, refreshWaAvatars, shutdownWhatsapp } from "@/server/whatsapp/runtime.mjs";
import {
  runWaAutopilot,
  runWaAutopilotAutoLearn,
  runWaAutopilotDailyDigests,
  runWaAutopilotFollowups,
} from "@/server/whatsapp/autopilot";

const MAIL_EVERY = Number(process.env.MAIL_SYNC_MINUTES || 3) * 60_000;
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
const inFlight = new Set<Promise<void>>();
let stopping = false;

function every(ms: number, name: string, fn: () => Promise<void>) {
  let running = false;
  const tick = () => {
    if (running || stopping) return;
    running = true;
    const p = (async () => {
      try {
        await fn();
      } catch (e) {
        log(`[${name}]`, "error", (e as Error).message);
      } finally {
        running = false;
      }
    })();
    inFlight.add(p);
    void p.finally(() => inFlight.delete(p));
  };
  tick();
  return setInterval(tick, ms);
}

async function syncMail() {
  const now = Date.now();
  const accounts = await prisma.mailAccount.findMany({
    where: { status: { not: "PAUSED" }, user: { status: "ACTIVE" } },
    select: { id: true, email: true, status: true, lastSyncAt: true },
  });
  // 连接失败的邮箱降频到 15 分钟一次
  const due = accounts.filter((a) => !a.lastSyncAt || now - a.lastSyncAt.getTime() >= (a.status === "ERROR" ? 15 * 60_000 : MAIL_EVERY - 5_000));
  for (let i = 0; i < due.length; i += 4) {
    if (stopping) break;
    const batch = due.slice(i, i + 4);
    const results = await Promise.all(batch.map((a) => syncMailAccount(a.id)));
    results.forEach((r, j) => {
      if (r.added || !r.ok) log("[mail]", batch[j].email, r.ok ? `+${r.added}` : r.error);
    });
    if (results.some((r) => r.added)) void analyzeNewMail();
  }
}

let analyzing = false;
const aiFailures = new Map<string, number>();

/** 新收到的邮件默认都分析：同步完马上跑，4 封并行；遇 429/5xx 临时错误最多重试 3 次，避免永久漏标 */
async function analyzeNewMail() {
  if (!aiConfigured() || analyzing || stopping) return;
  analyzing = true;
  try {
    for (let round = 0; round < 5; round++) {
      if (stopping) break;
      const rows = await prisma.mailMessage.findMany({
        where: { folder: "INBOX", aiAnalyzedAt: null, date: { gt: new Date(Date.now() - 3 * 86_400_000) } },
        orderBy: { date: "desc" },
        take: 8,
        select: { id: true, fromAddr: true, fromName: true, subject: true, text: true, snippet: true },
      });
      if (!rows.length) break;
      let hitTransient = false;
      for (let i = 0; i < rows.length; i += 4) {
        await Promise.all(
          rows.slice(i, i + 4).map(async (m) => {
            try {
              const r = await analyzeMail({ from: `${m.fromName ?? ""} <${m.fromAddr}>`, subject: m.subject, text: m.text ?? m.snippet });
              aiFailures.delete(m.id);
              await prisma.mailMessage.update({
                where: { id: m.id },
                data: { aiSummary: r.summary, aiIntent: r.intent, aiPriority: r.priority, aiAnalyzedAt: new Date() },
              });
              await maybeCreateLeadFromAnalyzedMail(m.id).catch(() => {});
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              const tries = (aiFailures.get(m.id) ?? 0) + 1;
              const transient = /429|5\d\d|timeout|timed out|ECONNRESET|fetch failed|限流|拥挤/i.test(msg);
              if (transient && tries < 3) {
                aiFailures.set(m.id, tries);
                hitTransient = true;
              } else {
                aiFailures.delete(m.id);
                await prisma.mailMessage.update({ where: { id: m.id }, data: { aiAnalyzedAt: new Date() } });
              }
              log("[ai]", "analyze failed", `(try ${tries})`, msg);
            }
          }),
        );
      }
      if (aiFailures.size > 1000) aiFailures.clear();
      if (hitTransient) break;
    }
  } finally {
    analyzing = false;
  }
}

async function recycle() {
  const tenants = await prisma.tenant.findMany({ select: { id: true, name: true } });
  for (const t of tenants) {
    const n = await recyclePool(t.id);
    if (n) log("[pool]", `${t.name}: 回收 ${n} 个客户`);
  }
}

/** 定期清理：超期报价单自动标为 EXPIRED + 清理已过期的登录 Session */
async function maintenance() {
  const now = new Date();
  const [expiredQuotes, prunedSessions] = await Promise.all([
    prisma.quotation.updateMany({
      where: { status: { in: ["SENT", "APPROVED", "DRAFT"] }, validUntil: { lt: now } },
      data: { status: "EXPIRED" },
    }),
    prisma.session.deleteMany({ where: { expiresAt: { lt: now } } }),
  ]);
  if (expiredQuotes.count) log("[maintenance]", `标记 ${expiredQuotes.count} 份过期报价单`);
  if (prunedSessions.count) log("[maintenance]", `清理 ${prunedSessions.count} 条过期会话`);
}

async function expireMemories() {
  const n = await expireStaleMemories();
  if (n) log("[memory]", `归档 ${n} 条 30 天没用过的 AI 记忆`);
  const t = await suggestTeamPromotions();
  if (t) log("[memory]", `提议 ${t} 条团队记忆（多位同事都记过）`);
}

/** 从客户往来里提炼记忆 + 补向量 */
async function learnMemories() {
  const n = await scanCustomerMemories();
  if (n) log("[memory]", `从往来邮件 / WhatsApp 提炼 ${n} 条客户记忆`);
  const e = await embedPending();
  if (e) log("[memory]", `补了 ${e} 条向量`);
}

log("worker started");
startAiModelScheduler();
const timers = [
  every(30_000, "mail", syncMail),
  every(30_000, "ai", analyzeNewMail),
  every(3_000, "wa", reconcileWhatsapp),
  every(5_000, "wa-autopilot", () => runWaAutopilot(log)),
  every(5 * 60_000, "wa-autopilot-followup", () => runWaAutopilotFollowups(log)),
  every(60_000, "wa-autopilot-digest", () => runWaAutopilotDailyDigests(log)),
  every(6 * 60 * 60_000, "wa-autopilot-learn", () => runWaAutopilotAutoLearn(log)),
  every(20_000, "wa-avatar", refreshWaAvatars),
  every(60 * 60_000, "pool", recycle),
  every(60 * 60_000, "maintenance", maintenance),
  every(60_000, "sequences", () => runSequences(log)),
  every(6 * 60 * 60_000, "memory", expireMemories),
  every(10 * 60_000, "memory-learn", learnMemories),
  every(10 * 60_000, "social", () => runSocialWatch(log)),
  every(60 * 60_000, "payment-remind", () => remindOverduePayments(log)),
  every(30_000, "notifications", () => pushDueTaskNotifications(log)),
];

async function stop() {
  if (stopping) return;
  stopping = true;
  log("worker stopping, waiting for in-flight tasks:", inFlight.size);
  timers.forEach(clearInterval);
  shutdownWhatsapp();
  if (inFlight.size > 0) {
    await Promise.race([
      Promise.allSettled([...inFlight]),
      new Promise((r) => setTimeout(r, 15_000)),
    ]);
  }
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
