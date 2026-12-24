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

const MAIL_EVERY = Number(process.env.MAIL_SYNC_MINUTES || 3) * 60_000;
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

function every(ms: number, name: string, fn: () => Promise<void>) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await fn();
    } catch (e) {
      log(`[${name}]`, "error", (e as Error).message);
    } finally {
      running = false;
    }
  };
  void tick();
  return setInterval(tick, ms);
}

async function syncMail() {
  const now = Date.now();
  const accounts = await prisma.mailAccount.findMany({
    where: { status: { not: "PAUSED" } },
    select: { id: true, email: true, status: true, lastSyncAt: true },
  });
  // 连接失败的邮箱降频到 15 分钟一次
  const due = accounts.filter((a) => !a.lastSyncAt || now - a.lastSyncAt.getTime() >= (a.status === "ERROR" ? 15 * 60_000 : MAIL_EVERY - 5_000));
  for (let i = 0; i < due.length; i += 4) {
    const batch = due.slice(i, i + 4);
    const results = await Promise.all(batch.map((a) => syncMailAccount(a.id)));
    results.forEach((r, j) => {
      if (r.added || !r.ok) log("[mail]", batch[j].email, r.ok ? `+${r.added}` : r.error);
    });
    if (results.some((r) => r.added)) void analyzeNewMail();
  }
}

let analyzing = false;
/** 新收到的邮件默认都分析：同步完马上跑，4 封并行 */
async function analyzeNewMail() {
  if (!aiConfigured() || analyzing) return;
  analyzing = true;
  try {
    for (let round = 0; round < 5; round++) {
      const rows = await prisma.mailMessage.findMany({
        where: { folder: "INBOX", aiAnalyzedAt: null, date: { gt: new Date(Date.now() - 3 * 86_400_000) } },
        orderBy: { date: "desc" },
        take: 8,
        select: { id: true, fromAddr: true, fromName: true, subject: true, text: true, snippet: true },
      });
      if (!rows.length) break;
      for (let i = 0; i < rows.length; i += 4) {
        await Promise.all(
          rows.slice(i, i + 4).map(async (m) => {
            try {
              const r = await analyzeMail({ from: `${m.fromName ?? ""} <${m.fromAddr}>`, subject: m.subject, text: m.text ?? m.snippet });
              await prisma.mailMessage.update({
                where: { id: m.id },
                data: { aiSummary: r.summary, aiIntent: r.intent, aiPriority: r.priority, aiAnalyzedAt: new Date() },
              });
              await maybeCreateLeadFromAnalyzedMail(m.id).catch(() => {});
            } catch (e) {
              // 失败也打上时间，避免反复重试同一封
              await prisma.mailMessage.update({ where: { id: m.id }, data: { aiAnalyzedAt: new Date() } });
              log("[ai]", "analyze failed", (e as Error).message);
            }
          }),
        );
      }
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
  every(20_000, "wa-avatar", refreshWaAvatars),
  every(60 * 60_000, "pool", recycle),
  every(60_000, "sequences", () => runSequences(log)),
  every(6 * 60 * 60_000, "memory", expireMemories),
  every(10 * 60_000, "memory-learn", learnMemories),
  every(10 * 60_000, "social", () => runSocialWatch(log)),
  every(60 * 60_000, "payment-remind", () => remindOverduePayments(log)),
  every(30_000, "notifications", () => pushDueTaskNotifications(log)),
];

async function stop() {
  log("worker stopping");
  timers.forEach(clearInterval);
  shutdownWhatsapp();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
