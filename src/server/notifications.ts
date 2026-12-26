import "server-only";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { prisma } from "@/server/db";
import { notificationTag, type NotificationTypeKey } from "@/lib/notifications";

type VapidConfig = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

let cachedVapid: VapidConfig | null = null;
let pendingVapid: Promise<VapidConfig> | null = null;

const VAPID_PUB_KEY = "vapid_public_key";
const VAPID_PRIV_KEY = "vapid_private_key";

/** 读取或自动生成并持久化 VAPID 密钥对（环境变量优先，未配则自动存入 AppSetting，Web 与 Worker 共享） */
export async function getVapidConfig(): Promise<VapidConfig> {
  if (cachedVapid) return cachedVapid;
  if (pendingVapid) return pendingVapid;

  pendingVapid = (async () => {
    const subject = process.env.VAPID_SUBJECT || "mailto:support@caraicrm.com";
    const envPub = process.env.VAPID_PUBLIC_KEY?.trim();
    const envPriv = process.env.VAPID_PRIVATE_KEY?.trim();
    if (envPub && envPriv) {
      cachedVapid = { publicKey: envPub, privateKey: envPriv, subject };
      return cachedVapid;
    }

    const existing = await prisma.appSetting.findMany({
      where: { key: { in: [VAPID_PUB_KEY, VAPID_PRIV_KEY] } },
    });
    const pub = existing.find((r) => r.key === VAPID_PUB_KEY)?.value;
    const priv = existing.find((r) => r.key === VAPID_PRIV_KEY)?.value;
    if (pub && priv) {
      cachedVapid = { publicKey: pub, privateKey: priv, subject };
      return cachedVapid;
    }

    const generated = generateVAPIDKeys();
    await prisma.$transaction([
      prisma.appSetting.upsert({
        where: { key: VAPID_PUB_KEY },
        create: { key: VAPID_PUB_KEY, value: generated.publicKey },
        update: {},
      }),
      prisma.appSetting.upsert({
        where: { key: VAPID_PRIV_KEY },
        create: { key: VAPID_PRIV_KEY, value: generated.privateKey },
        update: {},
      }),
    ]);

    const finalRows = await prisma.appSetting.findMany({
      where: { key: { in: [VAPID_PUB_KEY, VAPID_PRIV_KEY] } },
    });
    const finalPub = finalRows.find((r) => r.key === VAPID_PUB_KEY)?.value ?? generated.publicKey;
    const finalPriv = finalRows.find((r) => r.key === VAPID_PRIV_KEY)?.value ?? generated.privateKey;
    cachedVapid = { publicKey: finalPub, privateKey: finalPriv, subject };
    return cachedVapid;
  })();

  try {
    return await pendingVapid;
  } finally {
    pendingVapid = null;
  }
}

export async function getVapidPublicKey(): Promise<string> {
  const cfg = await getVapidConfig();
  return cfg.publicKey;
}

export type CreateNotificationInput = {
  tenantId: string;
  userId: string;
  type: NotificationTypeKey | string;
  title: string;
  body?: string | null;
  link?: string | null;
  dedupeKey?: string | null;
};

/**
 * 写入站内通知历史，并立即通过 Web Push 推送到该用户已订阅的所有浏览器（页面关闭也能收到）。
 * 带 dedupeKey 时天然防重（同用户同 dedupeKey 只建一次）。
 */
export async function createNotification(input: CreateNotificationInput) {
  const data = {
    tenantId: input.tenantId,
    userId: input.userId,
    type: input.type || "system",
    title: input.title.trim().slice(0, 200),
    body: input.body?.trim().slice(0, 600) || null,
    link: input.link || null,
    dedupeKey: input.dedupeKey || null,
  };

  let created: { id: string; userId: string; type: string; title: string; body: string | null; link: string | null } | null = null;
  try {
    created = await prisma.notification.create({
      data,
      select: { id: true, userId: true, type: true, title: true, body: true, link: true },
    });
  } catch (e: unknown) {
    // 并发或重复写入同一 dedupeKey 时静默跳过
    if (typeof e === "object" && e && "code" in e && (e as { code?: string }).code === "P2002") {
      return null;
    }
    throw e;
  }

  const pushRes = await pushNotificationToUser(created).catch(() => ({ pushed: 0, total: 0 }));
  return { ...created, ...pushRes };
}

/** 将一条站内通知通过 Web Push 推送给用户的所有已订阅浏览器 */
export async function pushNotificationToUser(notif: {
  id: string;
  userId: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
}): Promise<{ pushed: number; total: number }> {
  const subs = await prisma.pushSubscription.findMany({
    where: { userId: notif.userId },
    select: { id: true, endpoint: true, p256dh: true, auth: true },
  });
  if (!subs.length) return { pushed: 0, total: 0 };

  const vapid = await getVapidConfig();
  const payload = JSON.stringify({
    id: notif.id,
    type: notif.type,
    title: notif.title,
    body: notif.body ?? "",
    link: notif.link ?? "/notifications",
    tag: notificationTag(notif.id),
  });

  const staleIds: string[] = [];
  let pushed = 0;

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload,
          {
            vapidDetails: {
              subject: vapid.subject,
              publicKey: vapid.publicKey,
              privateKey: vapid.privateKey,
            },
            TTL: 60 * 60 * 24,
          },
        );
        pushed++;
      } catch (err: unknown) {
        const status =
          typeof err === "object" && err && "statusCode" in err ? Number((err as { statusCode?: number }).statusCode) : 0;
        if (status === 404 || status === 410) {
          staleIds.push(sub.id);
        }
      }
    }),
  );

  if (staleIds.length) {
    await prisma.pushSubscription.deleteMany({ where: { id: { in: staleIds } } }).catch(() => {});
  }
  if (pushed > 0) {
    await prisma.notification.update({ where: { id: notif.id }, data: { pushedAt: new Date() } }).catch(() => {});
  }
  return { pushed, total: subs.length };
}

function taskKindToNotifType(kind: string | null): NotificationTypeKey {
  if (kind === "sequence_activated") return "sequence_activated";
  if (kind === "approval") return "approval";
  if (kind === "payment_overdue") return "payment_overdue";
  return "task_due";
}

/**
 * worker 定时扫到点任务（每 30 秒）：
 * 把新到点的跟进提醒自动记入站内通知历史，并后台 Web Push 给用户（页面关闭也能收到）。
 */
export async function pushDueTaskNotifications(log: (...a: unknown[]) => void = () => {}) {
  const now = new Date();
  const windowStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const due = await prisma.task.findMany({
    where: {
      done: false,
      dueAt: { lte: now, gte: windowStart },
    },
    orderBy: { dueAt: "desc" },
    take: 200,
    select: {
      id: true,
      tenantId: true,
      ownerId: true,
      title: true,
      kind: true,
      note: true,
      link: true,
      dueAt: true,
      customerId: true,
      customer: { select: { name: true } },
    },
  });
  if (!due.length) return;

  const keys = due.map((t) => `task:${t.id}@${t.dueAt.toISOString()}`);
  const ownerIds = [...new Set(due.map((t) => t.ownerId))];
  const existing = await prisma.notification.findMany({
    where: { userId: { in: ownerIds }, dedupeKey: { in: keys } },
    select: { dedupeKey: true },
  });
  const seen = new Set(existing.map((e) => e.dedupeKey));
  let sent = 0;

  for (const t of due) {
    const dedupeKey = `task:${t.id}@${t.dueAt.toISOString()}`;
    if (seen.has(dedupeKey)) continue;
    const body = [t.customer?.name, t.note].filter(Boolean).join(" · ") || "点击查看详情并处理";
    const link = t.link ?? (t.customerId ? `/customers/${t.customerId}` : "/todo?view=list");
    const res = await createNotification({
      tenantId: t.tenantId,
      userId: t.ownerId,
      type: taskKindToNotifType(t.kind),
      title: t.title,
      body,
      link,
      dedupeKey,
    }).catch(() => null);
    if (res) sent++;
  }

  if (sent) log("[notifications]", `dispatched ${sent} due task notifications`);
}
