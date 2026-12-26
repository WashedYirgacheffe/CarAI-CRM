import "server-only";
import { prisma } from "@/server/db";
import { can, type CurrentUser } from "@/server/auth";
import { LEAD_OPEN_STATUSES } from "@/lib/crm";
import type { BadgeKey } from "@/lib/nav";
import { countTodo } from "@/server/todo";
import { canUseInbox, threadScope } from "@/server/inbox";
import { pendingApprovalCount } from "@/server/approvals";

/**
 * 图标栏 / 顶栏提醒 / 工作台的提醒数：
 * - 线索：分配给我、还没处理的新线索；有分配权限的再加上待分配的
 * - 邮件：我绑定的邮箱里收件箱未读
 * - WhatsApp：我的账号下未读消息数
 * - 收件箱：分给我的社媒私信未读数（管理者看全部）
 * - 日程：我已到点还没完成的提醒
 * - 待办：今天及以前的提醒 + 待回邮件 + 待回 WhatsApp（见 server/todo.ts）
 */
export async function getBadges(user: CurrentUser): Promise<Record<BadgeKey, number>> {
  const t = user.tenantId;
  const [myLeads, poolLeads, mail, wa, wx, tasks, todo, inbox, approvals] = await Promise.all([
    can(user, "lead.view") ? prisma.lead.count({ where: { tenantId: t, ownerId: user.id, status: "NEW" } }) : 0,
    can(user, "lead.view") && can(user, "lead.assign")
      ? prisma.lead.count({ where: { tenantId: t, ownerId: null, status: { in: [...LEAD_OPEN_STATUSES] } } })
      : 0,
    can(user, "mail.use") ? prisma.mailMessage.count({ where: { tenantId: t, account: { userId: user.id }, folder: "INBOX", seen: false } }) : 0,
    can(user, "whatsapp.use")
      ? prisma.waChat.aggregate({ where: { tenantId: t, archived: false, account: { userId: user.id } }, _sum: { unread: true } }).then((r) => r._sum.unread ?? 0)
      : 0,
    can(user, "wechat.use") || can(user, "whatsapp.use")
      ? prisma.wxChat.aggregate({ where: { tenantId: t, archived: false, muted: false, account: { userId: user.id } }, _sum: { unread: true } }).then((r) => r._sum.unread ?? 0)
      : 0,
    prisma.task.count({ where: { tenantId: t, ownerId: user.id, done: false, dueAt: { lte: new Date() } } }),
    countTodo(user),
    canUseInbox(user)
      ? prisma.socialThread.aggregate({ where: { ...threadScope(user), archived: false }, _sum: { unread: true } }).then((r) => r._sum.unread ?? 0)
      : 0,
    pendingApprovalCount(user),
  ]);
  return { leads: myLeads + poolLeads, mail, whatsapp: wa, wechat: wx, inbox, tasks, todo, approvals };
}

export type DueReminder = {
  id: string;
  title: string;
  kind: string | null;
  note: string | null;
  dueAt: string;
  link: string | null;
  customerId: string | null;
  customerName: string | null;
};

export type RecentNotification = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  dedupeKey: string | null;
  readAt: string | null;
  createdAt: string;
};

/** 顶栏铃铛里列出的最近站内通知（最近 8 条）与未读数 */
export async function getRecentNotifications(user: CurrentUser): Promise<{ items: RecentNotification[]; unread: number }> {
  const [rows, unread] = await Promise.all([
    prisma.notification.findMany({
      where: { tenantId: user.tenantId, userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: { id: true, type: true, title: true, body: true, link: true, dedupeKey: true, readAt: true, createdAt: true },
    }),
    prisma.notification.count({
      where: { tenantId: user.tenantId, userId: user.id, readAt: null },
    }),
  ]);
  return {
    unread,
    items: rows.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      body: n.body,
      link: n.link,
      dedupeKey: n.dedupeKey,
      readAt: n.readAt?.toISOString() ?? null,
      createdAt: n.createdAt.toISOString(),
    })),
  };
}

/** 顶栏铃铛里列出的到点提醒（最近 6 条） */
export async function getDueReminders(user: CurrentUser): Promise<DueReminder[]> {
  const rows = await prisma.task.findMany({
    where: { tenantId: user.tenantId, ownerId: user.id, done: false, dueAt: { lte: new Date() } },
    orderBy: { dueAt: "desc" },
    take: 6,
    include: { customer: { select: { name: true } } },
  });
  return rows.map((t) => ({
    id: t.id,
    title: t.title,
    kind: t.kind,
    note: t.note,
    dueAt: t.dueAt.toISOString(),
    link: t.link,
    customerId: t.customerId,
    customerName: t.customer?.name ?? null,
  }));
}
