import type { Metadata } from "next";
import { prisma, tenantDb } from "@/server/db";
import { can } from "@/server/auth";
import { aiConfigured } from "@/server/ai";
import { customerOptions } from "@/server/customer-list";
import { ensureWxAccount, expireStagedWechatMessages, requireWechatUser } from "@/server/wechat";
import { WechatWorkspace } from "./wechat-workspace";

export const metadata: Metadata = { title: "微信" };

export default async function WechatPage({ searchParams }: PageProps<"/wechat">) {
  const user = await requireWechatUser();
  const sp = await searchParams;
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");

  const account = await ensureWxAccount(user.tenantId, user.id);
  await expireStagedWechatMessages(account.id);

  const db = tenantDb(user.tenantId);
  const q = s("q").trim();
  const f = s("f");
  const chatId = s("chat");
  const contains = { contains: q, mode: "insensitive" as const };

  const [chats, activeChat, quickReplies, unreadChats, totalUnreadAny, archivedCount, custOptions] = await Promise.all([
    db.wxChat.findMany({
      where: {
        accountId: account.id,
        archived: f === "archived",
        ...(f === "unread"
          ? { unread: { gt: 0 }, muted: false }
          : f === "dm"
            ? { isGroup: false }
            : f === "group"
              ? { isGroup: true }
              : f === "customer"
                ? { customerId: { not: null } }
                : f === "unlinked"
                  ? { customerId: null }
                  : {}),
        ...(q
          ? {
              OR: [
                { name: contains },
                { remark: contains },
                { wechatNo: contains },
                { customer: { name: contains } },
              ],
            }
          : {}),
      },
      orderBy: [{ pinnedAt: { sort: "desc", nulls: "last" } }, { lastMessageAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }],
      take: 300,
      include: { customer: { select: { id: true, name: true, country: true, grade: true, companyPending: true } } },
    }),
    chatId
      ? db.wxChat.findFirst({
          where: { id: chatId, accountId: account.id },
          include: {
            customer: {
              select: {
                id: true,
                name: true,
                country: true,
                grade: true,
                companyPending: true,
                contacts: {
                  orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
                  take: 1,
                  select: { name: true, nickname: true },
                },
              },
            },
            contact: { select: { name: true, nickname: true } },
            messages: { orderBy: { timestamp: "desc" }, take: 200 },
          },
        })
      : null,
    db.quickReply.findMany({
      orderBy: { sort: "asc" },
      take: 30,
      select: { id: true, title: true, body: true },
    }),
    db.wxChat.count({ where: { accountId: account.id, archived: false, muted: false, unread: { gt: 0 } } }),
    db.wxChat.count({ where: { accountId: account.id, archived: false, unread: { gt: 0 } } }),
    db.wxChat.count({ where: { accountId: account.id, archived: true } }),
    customerOptions(user.tenantId),
  ]);

  if (activeChat && activeChat.unread > 0) {
    await prisma.wxChat.update({ where: { id: activeChat.id }, data: { unread: 0 } }).catch(() => null);
  }

  const canAi = can(user, "ai.use") && aiConfigured();
  const canCreateCustomer = can(user, "customer.create");

  return (
    <WechatWorkspace
      account={{
        id: account.id,
        name: account.name,
        wechatNo: account.wechatNo,
        avatarUrl: account.avatarUrl,
        platform: account.platform,
        syncMode: account.syncMode === "all" ? "all" : "whitelist",
        remarkPrefix: account.remarkPrefix,
        status: account.status,
        lastError: account.lastError,
        lastSyncAt: account.lastSyncAt?.toISOString() ?? null,
        syncMessages: account.syncMessages,
      }}
      filter={f}
      query={q}
      unreadChats={unreadChats}
      totalUnreadAny={totalUnreadAny}
      archivedCount={archivedCount}
      canAi={canAi}
      canCreateCustomer={canCreateCustomer}
      customerOptions={custOptions}
      quickReplies={quickReplies}
      chats={chats.map((c) => ({
        id: c.id,
        wxKey: c.wxKey,
        wechatNo: c.wechatNo,
        remark: c.remark,
        name: c.name,
        avatarUrl: c.avatarUrl,
        isGroup: c.isGroup,
        muted: c.muted,
        syncEnabled: c.syncEnabled,
        customerId: c.customerId,
        customer: c.customer,
        lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
        lastText: c.lastText,
        unread: c.id === activeChat?.id ? 0 : c.unread,
        lastFromMe: c.lastFromMe,
        pinnedAt: c.pinnedAt?.toISOString() ?? null,
        archived: c.archived,
      }))}
      activeChat={
        activeChat
          ? {
              id: activeChat.id,
              wxKey: activeChat.wxKey,
              wechatNo: activeChat.wechatNo,
              remark: activeChat.remark,
              name: activeChat.name,
              avatarUrl: activeChat.avatarUrl,
              isGroup: activeChat.isGroup,
              muted: activeChat.muted,
              syncEnabled: activeChat.syncEnabled,
              customerId: activeChat.customerId,
              customer: activeChat.customer
                ? {
                    id: activeChat.customer.id,
                    name: activeChat.customer.name,
                    country: activeChat.customer.country,
                    grade: activeChat.customer.grade,
                    companyPending: activeChat.customer.companyPending,
                    contactName: activeChat.contact?.name ?? activeChat.customer.contacts[0]?.name ?? null,
                    contactNickname: activeChat.contact?.nickname ?? activeChat.customer.contacts[0]?.nickname ?? null,
                  }
                : null,
              pinnedAt: activeChat.pinnedAt?.toISOString() ?? null,
              archived: activeChat.archived,
              messages: [...activeChat.messages].reverse().map((m) => ({
                id: m.id,
                fromMe: m.fromMe,
                senderName: m.senderName,
                senderAvatar: m.senderAvatar,
                type: m.type,
                body: m.body,
                quoteSender: m.quoteSender,
                quoteText: m.quoteText,
                translation: m.translation,
                mediaName: m.mediaName,
                mediaSize: m.mediaSize,
                mediaMeta: (m.mediaMeta as Record<string, unknown> | null) ?? null,
                status: m.status,
                error: m.error,
                timestamp: m.timestamp.toISOString(),
                stagedAt: m.stagedAt?.toISOString() ?? null,
                confirmedAt: m.confirmedAt?.toISOString() ?? null,
              })),
            }
          : null
      }
    />
  );
}
