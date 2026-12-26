import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/server/db";
import { can, getCurrentUser, requireUser, type CurrentUser } from "@/server/auth";
import { runnerAuth } from "@/server/matrix";
import { touchCustomer } from "@/server/pool";
import { googleTranslateCode } from "@/server/translate";
import { looksForeign } from "@/lib/lang";
import { resolveWechatSearchKey } from "@/lib/wechat";
import { redirect } from "next/navigation";

/** 有 wechat.use 或 whatsapp.use 均可使用微信模块（平滑兼容老租户角色） */
export const canUseWechat = (user: CurrentUser) => can(user, "wechat.use") || can(user, "whatsapp.use");

export async function requireWechatUser(): Promise<CurrentUser> {
  const user = await requireUser();
  if (!canUseWechat(user)) redirect("/forbidden");
  return user;
}

/** 校验来自桌面端设备令牌（Bearer md_...）或浏览器登录态的请求 */
export async function authWechatRequest(req: Request): Promise<{ tenantId: string; userId: string; deviceId: string | null } | null> {
  const runner = await runnerAuth(req);
  if (runner?.device) {
    const u = await prisma.user.findUnique({
      where: { id: runner.device.userId },
      select: { isOwner: true, status: true, role: { select: { permissions: true } } },
    });
    if (!u || u.status !== "ACTIVE") return null;
    const allowed = u.isOwner || u.role.permissions.includes("wechat.use") || u.role.permissions.includes("whatsapp.use");
    if (!allowed) return null;
    return { tenantId: runner.tenantId, userId: runner.device.userId, deviceId: runner.device.id };
  }
  const user = await getCurrentUser();
  if (!user || !canUseWechat(user)) return null;
  return { tenantId: user.tenantId, userId: user.id, deviceId: null };
}

/** 确保业务员拥有微信桥接账号记录 */
export async function ensureWxAccount(tenantId: string, userId: string) {
  return prisma.wxAccount.upsert({
    where: { userId },
    create: { tenantId, userId, status: "DISCONNECTED" },
    update: {},
  });
}

/** 超过 10 分钟仍未收到发送回执的 STAGED 消息，自动转为 UNCONFIRMED 提醒防漏发 */
export async function expireStagedWechatMessages(accountId: string) {
  const cutoff = new Date(Date.now() - 10 * 60_000);
  await prisma.wxMessage.updateMany({
    where: { accountId, status: "STAGED", stagedAt: { lt: cutoff } },
    data: { status: "UNCONFIRMED" },
  });
}

/** 自动匹配 CRM 客户与联系人：优先微信号，其次备注名/昵称精确匹配 */
export async function matchWechatCustomer(
  tenantId: string,
  peer: { wechatNo?: string | null; remark?: string | null; name?: string | null },
  remarkPrefix?: string | null,
): Promise<{ customerId: string; contactId: string | null } | null> {
  const wechatNo = peer.wechatNo?.trim();
  if (wechatNo) {
    const hit = await prisma.contact.findFirst({
      where: { tenantId, wechat: { equals: wechatNo, mode: "insensitive" } },
      select: { id: true, customerId: true },
    });
    if (hit) return { customerId: hit.customerId, contactId: hit.id };
  }

  const customPrefix = remarkPrefix?.trim();
  const candidates = [peer.remark?.trim(), peer.name?.trim()].filter((v): v is string => !!v && v.length >= 2);
  for (const raw of candidates) {
    // 先剥离企业/个人自定义白名单前缀（如 "VIP-"），再剥离常见默认前缀（如 "客户-"、"[客户]"）
    let clean = raw;
    if (customPrefix && clean.toLowerCase().startsWith(customPrefix.toLowerCase())) {
      clean = clean.slice(customPrefix.length).trim();
    }
    clean = clean.replace(/^(?:客户[-_：:\s]*|\[客户\]\s*)/i, "").trim();
    if (clean.length < 2) continue;
    const contact = await prisma.contact.findFirst({
      where: {
        tenantId,
        OR: [
          { wechat: { equals: clean, mode: "insensitive" } },
          { name: { equals: clean, mode: "insensitive" } },
        ],
      },
      select: { id: true, customerId: true },
    });
    if (contact) return { customerId: contact.customerId, contactId: contact.id };

    const customer = await prisma.customer.findFirst({
      where: { tenantId, name: { equals: clean, mode: "insensitive" } },
      select: { id: true },
    });
    if (customer) return { customerId: customer.id, contactId: null };
  }
  return null;
}

// ── 桌面端只读增量同步上报 ──

export const WechatIngestPayload = z.object({
  account: z
    .object({
      wxid: z.string().max(120).optional(),
      wechatNo: z.string().max(120).optional(),
      name: z.string().max(120).optional(),
      avatarUrl: z.string().max(1000).optional(),
      platform: z.string().max(40).optional(),
      status: z.enum(["DISCONNECTED", "READY", "SYNCING", "ERROR"]).optional(),
      lastError: z.string().max(500).nullable().optional(),
    })
    .optional(),
  threads: z
    .array(
      z.object({
        wxKey: z.string().min(1).max(200),
        wechatNo: z.string().max(120).optional(),
        remark: z.string().max(200).optional(),
        name: z.string().max(200).optional(),
        avatarUrl: z.string().max(1000).optional(),
        isGroup: z.boolean().optional(),
        muted: z.boolean().optional(),
        pinned: z.boolean().optional(),
        wxUnread: z.number().int().min(0).max(99999).optional(),
        messages: z
          .array(
            z.object({
              wxMsgId: z.string().max(200).optional(),
              fromMe: z.boolean(),
              senderName: z.string().max(120).optional(),
              senderAvatar: z.string().max(1000).optional(),
              type: z.enum(["text", "image", "video", "audio", "document", "other"]).optional(),
              text: z.string().max(8000),
              quoteSender: z.string().max(160).optional(),
              quoteText: z.string().max(600).optional(),
              mediaName: z.string().max(300).optional(),
              mediaSize: z.number().int().min(0).optional(),
              mediaMeta: z.record(z.string(), z.unknown()).optional(),
              at: z.number().optional(),
            }),
          )
          .max(500),
      }),
    )
    .max(200)
    .default([]),
});
export type WechatIngestPayload = z.infer<typeof WechatIngestPayload>;

const normBody = (t: string) => t.replace(/\s+/g, " ").trim();
const shortHash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 24);

/** 桌面端上报增量微信会话与消息，完成去重、发送回执自动闭环、客户归属与外文翻译 */
export async function ingestWechatSync(
  tenantId: string,
  userId: string,
  payload: WechatIngestPayload,
  deviceId?: string | null,
) {
  const account = await ensureWxAccount(tenantId, userId);
  const firstSync = !account.lastSyncAt;
  const now = new Date();

  let inserted = 0;
  let confirmed = 0;
  const toTranslate: { id: string; text: string }[] = [];

  for (const t of payload.threads) {
    let chat = await prisma.wxChat.findUnique({
      where: { accountId_wxKey: { accountId: account.id, wxKey: t.wxKey } },
    });

    let isNewChat = false;
    if (!chat) {
      isNewChat = true;
      const matched = await matchWechatCustomer(
        tenantId,
        { wechatNo: t.wechatNo, remark: t.remark, name: t.name },
        account.remarkPrefix,
      );
      chat = await prisma.wxChat.create({
        data: {
          tenantId,
          accountId: account.id,
          wxKey: t.wxKey,
          wechatNo: t.wechatNo?.trim() || null,
          remark: t.remark?.trim() || null,
          name: t.name?.trim() || null,
          avatarUrl: t.avatarUrl?.trim() || null,
          isGroup: t.isGroup ?? t.wxKey.endsWith("@chatroom"),
          muted: t.muted ?? false,
          pinnedAt: t.pinned ? now : null,
          unread: t.muted ? 0 : Math.min(t.wxUnread ?? 0, 99),
          customerId: matched?.customerId ?? null,
          contactId: matched?.contactId ?? null,
        },
      });
    } else {
      const updates: Record<string, unknown> = {};
      if (t.wechatNo?.trim() && t.wechatNo.trim() !== chat.wechatNo) updates.wechatNo = t.wechatNo.trim();
      if (t.remark?.trim() && t.remark.trim() !== chat.remark) updates.remark = t.remark.trim();
      if (t.name?.trim() && t.name.trim() !== chat.name) updates.name = t.name.trim();
      if (t.avatarUrl?.trim() && t.avatarUrl.trim() !== chat.avatarUrl) updates.avatarUrl = t.avatarUrl.trim();
      if (t.muted === true && !chat.muted) updates.muted = true;
      if (t.pinned === true && !chat.pinnedAt) updates.pinnedAt = now;
      if (!chat.customerId) {
        const matched = await matchWechatCustomer(
          tenantId,
          { wechatNo: t.wechatNo ?? chat.wechatNo, remark: t.remark ?? chat.remark, name: t.name ?? chat.name },
          account.remarkPrefix,
        );
        if (matched) {
          updates.customerId = matched.customerId;
          updates.contactId = matched.contactId;
        }
      }
      if (Object.keys(updates).length) {
        chat = await prisma.wxChat.update({ where: { id: chat.id }, data: updates });
      }
    }

    const validMsgs = t.messages.filter((m) => m.text.trim() || (m.type && m.type !== "text"));
    if (!validMsgs.length) continue;

    let inboundCount = 0;
    let lastMsg: { at: Date; text: string; fromMe: boolean } | null = null;

    for (const [idx, m] of validMsgs.entries()) {
      const at = new Date(m.at && m.at > 1e12 ? m.at : m.at && m.at > 1e9 ? m.at * 1000 : Date.now() - (validMsgs.length - idx) * 10);
      const body = m.text.slice(0, 8000);
      const wxMsgId = m.wxMsgId?.trim() || `h:${shortHash(`${chat.id}|${Math.floor(at.getTime() / 1000)}|${m.fromMe ? 1 : 0}|${normBody(body).slice(0, 200)}`)}`;
      const msgType = m.type ?? "text";

      // 先检查该 wxMsgId 是否已入库，防止历史已发消息顶替掉刚上屏的新 STAGED 草稿
      const alreadyExists = await prisma.wxMessage.findUnique({
        where: { accountId_wxMsgId: { accountId: account.id, wxMsgId } },
        select: { id: true, body: true, quoteText: true, senderAvatar: true, mediaMeta: true },
      });

      // 发送回执自动闭环：仅对新出现的自己发出的消息，认领同会话在上屏时间前后 [-60s, +15m] 内的待确认草稿
      if (m.fromMe && !alreadyExists) {
        const recentWindow = new Date(at.getTime() - 15 * 60_000);
        const upperWindow = new Date(at.getTime() + 60_000);
        const stagedList = await prisma.wxMessage.findMany({
          where: {
            chatId: chat.id,
            fromMe: true,
            wxMsgId: null,
            status: { in: ["STAGED", "UNCONFIRMED"] },
            stagedAt: { gte: recentWindow, lte: upperWindow },
          },
          orderBy: { stagedAt: "desc" },
          take: 10,
          select: { id: true, body: true },
        });
        const hit = stagedList.find((s) => normBody(s.body) === normBody(body));
        if (hit) {
          await prisma.wxMessage
            .update({
              where: { id: hit.id },
              data: { wxMsgId, status: "SENT", confirmedAt: at, timestamp: at, error: null },
            })
            .catch(() => null);
          confirmed++;
          if (!lastMsg || at >= lastMsg.at) lastMsg = { at, text: body, fromMe: true };
          continue;
        }
      }

      const created = alreadyExists
        ? null
        : await prisma.wxMessage
            .create({
              data: {
                tenantId,
                accountId: account.id,
                chatId: chat.id,
                wxMsgId,
                fromMe: m.fromMe,
                senderName: m.senderName?.trim() || null,
                senderAvatar: m.senderAvatar?.trim() || null,
                type: msgType,
                body,
                quoteSender: m.quoteSender?.trim() || null,
                quoteText: m.quoteText?.trim() || null,
                mediaName: m.mediaName?.trim() || null,
                mediaSize: m.mediaSize ?? null,
                mediaMeta: (m.mediaMeta as object | undefined) ?? undefined,
                status: m.fromMe ? "SENT" : "RECEIVED",
                confirmedAt: m.fromMe ? at : null,
                timestamp: at,
              },
              select: { id: true },
            })
            .catch(() => null);

      if (!created) {
        // 自愈旧版已入库的引用 XML / 缺失头像与媒体元数据记录
        const existing =
          alreadyExists ??
          (await prisma.wxMessage.findUnique({
            where: { accountId_wxMsgId: { accountId: account.id, wxMsgId } },
            select: { id: true, body: true, quoteText: true, senderAvatar: true, mediaMeta: true },
          }));
        if (existing) {
          const looksRawXml = existing.body.includes("<appmsg") || existing.body.includes("<?xml") || existing.body.includes("<type>57</type>");
          const incomingForwardOrMedia =
            !!m.mediaMeta &&
            (!existing.mediaMeta ||
              (m.mediaMeta as Record<string, unknown>).kind === "forward" ||
              (m.mediaMeta as Record<string, unknown>).kind === "video" ||
              (m.mediaMeta as Record<string, unknown>).kind === "link" ||
              (m.mediaMeta as Record<string, unknown>).kind === "card");
          const needsEnrich =
            looksRawXml ||
            (!!m.quoteText && !existing.quoteText) ||
            (!!m.senderAvatar && !existing.senderAvatar) ||
            incomingForwardOrMedia;
          if (needsEnrich) {
            await prisma.wxMessage
              .update({
                where: { id: existing.id },
                data: {
                  ...(looksRawXml ? { body, type: msgType, translation: null } : {}),
                  ...(incomingForwardOrMedia && existing.body.startsWith("[") ? { body, type: msgType } : {}),
                  ...(m.quoteSender ? { quoteSender: m.quoteSender.trim() } : {}),
                  ...(m.quoteText ? { quoteText: m.quoteText.trim() } : {}),
                  ...(m.senderAvatar ? { senderAvatar: m.senderAvatar.trim() } : {}),
                  ...(m.mediaName ? { mediaName: m.mediaName.trim() } : {}),
                  ...(m.mediaSize !== undefined ? { mediaSize: m.mediaSize } : {}),
                  ...(m.mediaMeta ? { mediaMeta: m.mediaMeta as object } : {}),
                },
              })
              .catch(() => null);
          }
        }
        if (!lastMsg || at >= lastMsg.at) lastMsg = { at, text: body, fromMe: m.fromMe };
        continue;
      }

      inserted++;
      if (!m.fromMe) {
        inboundCount++;
        const isSafeText = msgType === "text" && body.trim() && !body.includes("<msg") && !body.includes("<appmsg") && !body.includes("<?xml");
        if (isSafeText && looksForeign(body, 2)) toTranslate.push({ id: created.id, text: body });
      }
      if (!lastMsg || at >= lastMsg.at) lastMsg = { at, text: body, fromMe: m.fromMe };
    }

    const chatUpdate: Record<string, unknown> = {};
    if (lastMsg && (!chat.lastMessageAt || lastMsg.at >= chat.lastMessageAt || (chat.lastText && chat.lastText.includes("<appmsg")))) {
      chatUpdate.lastMessageAt = lastMsg.at;
      chatUpdate.lastText = lastMsg.text.slice(0, 300) || "[图片 / 文件]";
      chatUpdate.lastFromMe = lastMsg.fromMe;
    }
    // 未读数同步：
    // - 微信本地已读（wxUnread === 0）→ 自动清零 CRM 未读
    // - 新建会话时已用 wxUnread 初始化，不再被历史消息 inboundCount 误顶爆
    // - 已有会话收到新增对方消息时，若非免打扰则累加未读并移出归档
    if (t.wxUnread === 0 && chat.unread > 0) {
      chatUpdate.unread = 0;
    } else if (!isNewChat && !firstSync && inboundCount > 0) {
      chatUpdate.unread = { increment: inboundCount };
      if (!chat.muted) chatUpdate.archived = false;
    }

    if (Object.keys(chatUpdate).length > 0) {
      await prisma.wxChat.update({
        where: { id: chat.id },
        data: chatUpdate,
      });
    }
    // 同步微信往来后刷新客户最近联系时间，避免持续微信沟通的客户被误回收进公海或跳过记忆扫描
    if (chat.customerId && lastMsg) {
      await touchCustomer(tenantId, chat.customerId, lastMsg.at, ["lastContactAt"]).catch(() => {});
    }
  }

  await prisma.wxAccount.update({
    where: { id: account.id },
    data: {
      ...(payload.account?.wxid ? { wxid: payload.account.wxid } : {}),
      ...(payload.account?.wechatNo ? { wechatNo: payload.account.wechatNo } : {}),
      ...(payload.account?.name ? { name: payload.account.name } : {}),
      ...(payload.account?.avatarUrl ? { avatarUrl: payload.account.avatarUrl } : {}),
      ...(payload.account?.platform ? { platform: payload.account.platform } : {}),
      ...(deviceId ? { deviceId } : {}),
      status: payload.account?.status ?? "READY",
      lastError: payload.account?.lastError !== undefined ? payload.account.lastError : null,
      ...(payload.threads.length > 0 ? { lastSyncAt: now, syncMessages: { increment: inserted } } : {}),
    },
  });

  if (toTranslate.length) {
    try {
      const translated = await googleTranslateCode(
        toTranslate.map((r) => r.text),
        "zh-CN",
      );
      for (const [i, row] of toTranslate.entries()) {
        const text = translated[i]?.text?.trim();
        if (text && text !== row.text.trim()) {
          await prisma.wxMessage.update({ where: { id: row.id }, data: { translation: text } });
        }
      }
    } catch (e) {
      console.warn("wechat translate failed:", (e as Error).message);
    }
  }

  await expireStagedWechatMessages(account.id);
  return { accountId: account.id, inserted, confirmed };
}

/** 获取桌面端所需的白名单与同步策略配置（联系人白名单按当前用户客户数据范围隔离） */
export async function getWechatSyncConfig(tenantId: string, userId: string) {
  const [account, actor] = await Promise.all([
    ensureWxAccount(tenantId, userId),
    prisma.user.findUnique({
      where: { id: userId },
      select: { isOwner: true, departmentId: true, role: { select: { dataScope: true, permissions: true } } },
    }),
  ]);
  const canViewCust = !!actor && (actor.isOwner || actor.role.permissions.includes("customer.view"));
  let contactWhere: Record<string, unknown> | null = null;
  if (canViewCust && actor) {
    if (actor.isOwner || actor.role.dataScope === "ALL") {
      contactWhere = { tenantId, wechat: { not: null } };
    } else if (actor.role.dataScope === "DEPARTMENT" && actor.departmentId) {
      const members = await prisma.user.findMany({
        where: { tenantId, departmentId: actor.departmentId },
        select: { id: true },
      });
      contactWhere = { tenantId, wechat: { not: null }, customer: { ownerId: { in: members.map((m) => m.id) } } };
    } else {
      contactWhere = { tenantId, wechat: { not: null }, customer: { ownerId: userId } };
    }
  }
  const [chats, contacts] = await Promise.all([
    prisma.wxChat.findMany({
      where: { accountId: account.id, syncEnabled: true, archived: false },
      select: { wxKey: true, wechatNo: true, remark: true, name: true, customerId: true },
      take: 500,
    }),
    contactWhere
      ? prisma.contact.findMany({
          where: contactWhere,
          select: { wechat: true, name: true },
          take: 500,
        })
      : Promise.resolve([]),
  ]);

  return {
    accountId: account.id,
    syncMode: account.syncMode,
    remarkPrefix: account.remarkPrefix,
    lastSyncAt: account.lastSyncAt?.toISOString() ?? null,
    whitelist: {
      wxKeys: chats.map((c) => c.wxKey).filter((k) => !k.startsWith("manual:")),
      wechatNos: Array.from(
        new Set([
          ...chats.map((c) => c.wechatNo).filter((v): v is string => !!v),
          ...contacts.map((c) => c.wechat).filter((v): v is string => !!v),
        ]),
      ),
      remarks: chats.map((c) => c.remark).filter((v): v is string => !!v),
    },
  };
}

/** 创建半自动「已上屏」消息，并返回安全搜索锚点供桌面端唤起微信 */
export async function stageWechatReply(
  user: CurrentUser,
  chatId: string,
  input: { body: string; type?: string; searchKeyOverride?: string },
) {
  const account = await ensureWxAccount(user.tenantId, user.id);
  const chat = await prisma.wxChat.findFirst({
    where: { id: chatId, accountId: account.id, tenantId: user.tenantId },
  });
  if (!chat) throw new Error("微信会话不存在");

  const body = input.body.trim().slice(0, 8000);
  if (!body) throw new Error("消息内容不能为空");

  const now = new Date();
  const msg = await prisma.wxMessage.create({
    data: {
      tenantId: user.tenantId,
      accountId: account.id,
      chatId: chat.id,
      fromMe: true,
      type: input.type ?? "text",
      body,
      status: "STAGED",
      sentById: user.id,
      stagedAt: now,
      timestamp: now,
    },
  });

  await prisma.wxChat.update({
    where: { id: chat.id },
    data: {
      lastMessageAt: now,
      lastText: body.slice(0, 300),
      lastFromMe: true,
      archived: false,
    },
  });

  const anchor = resolveWechatSearchKey(chat);
  return {
    messageId: msg.id,
    searchKey: input.searchKeyOverride?.trim() || anchor.key,
    searchKind: anchor.kind,
    body,
  };
}
