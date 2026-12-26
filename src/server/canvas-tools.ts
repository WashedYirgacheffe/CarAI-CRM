import "server-only";
import { prisma, tenantDb } from "@/server/db";
import { can, type CurrentUser } from "@/server/auth";
import { getCustomerForUser } from "@/server/customers";
import { docScopeWhere } from "@/server/documents";
import { canUseInbox, revealer, threadScope } from "@/server/inbox";
import { canUseTradeDocs } from "@/server/trade-docs";
import { inScope, ownedWhere, scopeOwnerIds } from "@/server/scope";
import { getObject } from "@/server/storage";
import { MAIL_INTENTS, MAIL_PRIORITIES } from "@/server/ai";
import { quotationShareUrl } from "@/server/share";
import { countryName, dayRange, followMethodLabel, formatDateTime, LEAD_STATUSES } from "@/lib/crm";
import { normalizeLeadIntakeRules, summarizeLeadIntakeRules } from "@/lib/lead-rules";
import { formatAmount, orderStatus, quotationStatus } from "@/lib/docs";
import { shipmentStatus } from "@/lib/shipping";

/** AI 只读查询：给起草邮件 / 消息 / 报价单提供素材 */

const clip = (s: string | null | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** 客户近况：跟进、报价单、邮件、WhatsApp 最近的消息 */
export async function customerContext(user: CurrentUser, customerId: string) {
  const found = await getCustomerForUser(user, customerId);
  if (!found) return { error: "客户不存在或没有权限" };
  const c = found.customer;
  const db = tenantDb(user.tenantId);
  const tz = user.timezone;
  const wa = can(user, "whatsapp.use") ? await prisma.waAccount.findUnique({ where: { userId: user.id }, select: { id: true } }) : null;
  const [acts, quotes, mails, chats, contacts] = await Promise.all([
    db.activity.findMany({ where: { customerId }, orderBy: { createdAt: "desc" }, take: 8, include: { user: { select: { name: true } } } }),
    can(user, "quotation.view")
      ? db.quotation.findMany({ where: { AND: [{ customerId }, await docScopeWhere(user)] }, orderBy: { quoteDate: "desc" }, take: 5 })
      : [],
    can(user, "mail.use")
      ? db.mailMessage.findMany({
          where: { customerId, account: { userId: user.id } },
          orderBy: { date: "desc" },
          take: 5,
          select: { folder: true, subject: true, snippet: true, date: true, fromAddr: true },
        })
      : [],
    wa ? db.waChat.findMany({ where: { accountId: wa.id, customerId }, orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } }, take: 3 }) : [],
    db.contact.findMany({ where: { customerId }, orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }], take: 12 }),
  ]);
  const msgs = chats[0] ? (await db.waMessage.findMany({ where: { chatId: chats[0].id }, orderBy: { timestamp: "desc" }, take: 12 })).reverse() : [];
  return {
    customer: {
      customerId: c.id,
      name: c.name,
      grade: c.grade,
      avatarUrl: c.avatarUrl,
      companyPending: c.companyPending,
      country: c.country,
      website: c.website,
      address: c.address,
      source: c.source,
      customerType: c.customerType,
      mainProducts: c.mainProducts,
      annualVolume: c.annualVolume,
      star: c.star,
      status: c.status?.name ?? null,
      group: c.group?.name ?? null,
      tags: c.tags,
      remark: c.remark ? clip(c.remark, 300) : null,
      owner: c.owner?.name ?? "公海",
      canEdit: found.access.edit,
    },
    contacts: contacts.map((x) => ({
      contactId: x.id,
      name: x.name,
      nickname: x.nickname,
      title: x.title,
      email: x.email,
      phone: x.phone,
      whatsapp: x.whatsapp,
      wechat: x.wechat,
      primary: x.isPrimary,
    })),
    activities: acts.map((a) => ({
      at: formatDateTime(a.createdAt, tz),
      by: a.user?.name,
      method: followMethodLabel(a.method),
      text: clip(a.content, 200),
    })),
    quotations: quotes.map((q) => ({
      quotationId: q.id,
      no: q.no,
      date: formatDateTime(q.quoteDate, tz).slice(0, 10),
      total: formatAmount(q.total.toString(), q.currency),
      status: quotationStatus(q.status).label,
      shareUrl: q.approval === "PENDING" || q.approval === "REJECTED" || q.status === "DRAFT" ? null : quotationShareUrl(q.id),
    })),
    mails: mails.map((m) => ({ at: formatDateTime(m.date, tz), sent: m.folder === "SENT", subject: m.subject, snippet: clip(m.snippet, 160) })),
    whatsappChats: chats.map((ch) => ({ chatId: ch.id, name: ch.name || (ch.phone ? `+${ch.phone}` : "WhatsApp") })),
    latestWhatsapp: msgs.map((m) => ({ at: formatDateTime(m.timestamp, tz), fromMe: m.fromMe, text: clip(m.body, 300) || `[${m.type}]` })),
  };
}

export async function searchProducts(user: CurrentUser, raw: string) {
  if (!can(user, "product.view")) return { error: "没有查看产品的权限" };
  const q = raw.trim().slice(0, 60);
  const has = { contains: q, mode: "insensitive" as const };
  const rows = await tenantDb(user.tenantId).product.findMany({
    where: { status: "ACTIVE", ...(q ? { OR: [{ name: has }, { nameEn: has }, { sku: has }, { model: has }, { spec: has }] } : {}) },
    orderBy: { updatedAt: "desc" },
    take: 10,
  });
  return {
    products: rows.map((p) => ({
      productId: p.id,
      sku: p.sku,
      name: p.name,
      nameEn: p.nameEn,
      model: p.model,
      price: `${Number(p.price)} ${p.currency}`,
      unit: p.unit,
      moq: p.moq,
    })),
  };
}

export async function listQuotations(user: CurrentUser, customerId?: string) {
  if (!can(user, "quotation.view")) return { error: "没有查看报价单的权限" };
  const rows = await tenantDb(user.tenantId).quotation.findMany({
    where: { AND: [await docScopeWhere(user), customerId ? { customerId } : {}] },
    orderBy: { quoteDate: "desc" },
    take: 8,
    include: { customer: { select: { name: true } } },
  });
  return {
    quotations: rows.map((q) => ({
      quotationId: q.id,
      no: q.no,
      customer: q.customer.name,
      customerId: q.customerId,
      date: formatDateTime(q.quoteDate, user.timezone).slice(0, 10),
      total: formatAmount(q.total.toString(), q.currency),
      status: quotationStatus(q.status).label,
      shareUrl: q.approval === "PENDING" || q.approval === "REJECTED" || q.status === "DRAFT" ? null : quotationShareUrl(q.id),
    })),
  };
}

export async function listTasks(user: CurrentUser, when: string) {
  const { start, end } = dayRange(user.timezone);
  const week = new Date(end.getTime() + 6 * 86_400_000);
  const dueAt = when === "overdue" ? { lt: start } : when === "today" ? { gte: start, lt: end } : when === "week" ? { lt: week } : undefined;
  const rows = await tenantDb(user.tenantId).task.findMany({
    where: { ownerId: user.id, done: false, ...(dueAt ? { dueAt } : {}) },
    orderBy: { dueAt: "asc" },
    take: 20,
    include: { customer: { select: { name: true } } },
  });
  return {
    tasks: rows.map((t) => ({
      taskId: t.id,
      title: t.title,
      due: formatDateTime(t.dueAt, user.timezone),
      customer: t.customer?.name ?? null,
      overdue: t.dueAt < new Date(),
    })),
  };
}

export async function listSequences(user: CurrentUser) {
  if (!can(user, "mail.use")) return { error: "没有邮件营销权限" };
  const rows = await tenantDb(user.tenantId).mailSequence.findMany({
    orderBy: { updatedAt: "desc" },
    take: 20,
    include: { _count: { select: { steps: true, enrollments: true } } },
  });
  const out = [];
  for (const s of rows) {
    if (!(await inScope(user, s.ownerId))) continue;
    out.push({ sequenceId: s.id, name: s.name, active: s.status === "ACTIVE", emails: s._count.steps, recipients: s._count.enrollments });
  }
  return { sequences: out };
}

/** 用户当前所在页面：让「这个客户」「这封邮件」能对上号 */
export async function pageContext(user: CurrentUser, page: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(page, "http://x");
  } catch {
    return "";
  }
  const path = url.pathname;
  const db = tenantDb(user.tenantId);
  const lines = [`页面：${path}`];
  const customer = path.match(/^\/customers\/([^/]+)$/)?.[1];
  if (customer) {
    const found = await getCustomerForUser(user, customer);
    if (found) lines.push(`正在看客户「${found.customer.name}」（customerId=${found.customer.id}）。用户说「这个客户 / 他 / 这家」就是指它。`);
  }
  const mailId = path === "/mail" ? url.searchParams.get("id") : null;
  if (mailId && can(user, "mail.use")) {
    const m = await db.mailMessage.findFirst({
      where: { id: mailId, account: { userId: user.id } },
      select: { folder: true, fromAddr: true, fromName: true, subject: true, snippet: true, text: true, aiSummary: true, customerId: true },
    });
    if (m)
      lines.push(
        `正在看一封${m.folder === "SENT" ? "自己发出的" : "收到的"}邮件：发件人 ${m.fromName ?? ""} <${m.fromAddr}>，主题「${clip(m.subject, 150)}」${
          m.customerId ? `，已归档到客户 customerId=${m.customerId}` : "，还没归档到客户"
        }。${m.aiSummary ? `AI 摘要：${clip(m.aiSummary, 200)}。` : ""}正文开头：${clip(m.text ?? m.snippet, 1200)}
用户说「这封邮件 / 回复他」就是指它；起草回复用 propose_action send_email，to 用发件人邮箱，主题用 "Re: 原主题"，正文用对方来信的语言。`,
      );
  }
  const quote = path.match(/^\/quotations\/([^/]+)$/)?.[1];
  if (quote && can(user, "quotation.view")) {
    const q = await db.quotation.findFirst({
      where: { AND: [await docScopeWhere(user), { id: quote }] },
      include: { customer: { select: { name: true } } },
    });
    if (q)
      lines.push(
        `正在看报价单 ${q.no}（quotationId=${q.id}），客户「${q.customer.name}」（customerId=${q.customerId}），金额 ${formatAmount(q.total.toString(), q.currency)}，状态 ${quotationStatus(q.status).label}。`,
      );
  }
  const order = path.match(/^\/orders\/([^/]+)$/)?.[1];
  if (order && can(user, "order.view")) {
    const o = await db.order.findFirst({
      where: { AND: [await docScopeWhere(user), { id: order }] },
      include: { customer: { select: { name: true } } },
    });
    if (o)
      lines.push(
        `正在看订单 ${o.no}（orderId=${o.id}），客户「${o.customer.name}」（customerId=${o.customerId}），金额 ${formatAmount(o.total.toString(), o.currency)}，已收 ${formatAmount(o.paidAmount.toString(), o.currency)}，状态 ${orderStatus(o.status).label}。`,
      );
  }
  const prod = path.match(/^\/products\/([^/]+)$/)?.[1];
  if (prod) {
    const p = await db.product.findFirst({ where: { id: prod }, select: { id: true, sku: true, name: true, price: true, currency: true } });
    if (p) lines.push(`正在看产品「${p.name}」（productId=${p.id}，SKU=${p.sku}，价格 ${Number(p.price)} ${p.currency}）。`);
  }
  if (path === "/leads") lines.push("正在看线索 / 询盘管理页（支持查看、批量管理、修改线索入池范围与条件）。");
  if (path === "/customers/pool") lines.push("正在看公海客户页（可用 list_customers(inPool=true) 查看公海客户并领取）。");
  if (path === "/settings/profile") lines.push("正在看个人资料页（可用 update_profile 或 avatar_card 修改姓名、手机、头像）。");
  if (path === "/opportunities") lines.push("正在看商机看板页。");
  if (path === "/shipments") lines.push("正在看出运物流页。");
  if (path === "/payments") lines.push("正在看回款管理页。");
  if (path === "/approvals") lines.push("正在看审批中心页。");
  if (path === "/inbox") lines.push("正在看社媒私信收件箱页。");
  if (path === "/doc") lines.push("正在看外贸单据工作台。");
  return lines.join("\n");
}

// ── 邮件 ──

const myMailbox = (user: CurrentUser) => ({ account: { userId: user.id } });

/** 收件箱 / 已发送列表：可按关键词、未读、客户、天数筛 */
export async function listMail(
  user: CurrentUser,
  a: { folder?: string; query?: string; unread?: boolean; customerId?: string; days?: number; priority?: string },
) {
  if (!can(user, "mail.use")) return { error: "没有邮件权限" };
  const db = tenantDb(user.tenantId);
  const q = (a.query ?? "").trim().slice(0, 80);
  const has = { contains: q, mode: "insensitive" as const };
  const days = Math.min(365, Math.max(1, Number(a.days) || 30));
  const rows = await db.mailMessage.findMany({
    where: {
      ...myMailbox(user),
      folder: a.folder === "sent" ? "SENT" : a.folder === "all" ? undefined : "INBOX",
      date: { gte: new Date(Date.now() - days * 86_400_000) },
      ...(a.unread ? { seen: false } : {}),
      ...(a.customerId ? { customerId: a.customerId } : {}),
      ...(a.priority && a.priority in MAIL_PRIORITIES ? { aiPriority: a.priority } : {}),
      ...(q ? { OR: [{ subject: has }, { fromAddr: has }, { fromName: has }, { snippet: has }, { text: has }] } : {}),
    },
    orderBy: { date: "desc" },
    take: 15,
    select: {
      id: true,
      folder: true,
      fromAddr: true,
      fromName: true,
      toList: true,
      subject: true,
      snippet: true,
      date: true,
      seen: true,
      aiSummary: true,
      aiIntent: true,
      aiPriority: true,
      doneAt: true,
      customer: { select: { id: true, name: true } },
    },
  });
  const accounts = await prisma.mailAccount.count({ where: { userId: user.id } });
  return {
    mailboxBound: accounts > 0,
    mails: rows.map((m) => ({
      mailId: m.id,
      href: `/mail?id=${m.id}`,
      at: formatDateTime(m.date, user.timezone),
      sent: m.folder === "SENT",
      from: m.fromName ? `${m.fromName} <${m.fromAddr}>` : m.fromAddr,
      to:
        m.folder === "SENT"
          ? (m.toList as { address?: string }[])
              .map((x) => x.address)
              .filter(Boolean)
              .slice(0, 3)
              .join(", ")
          : undefined,
      subject: clip(m.subject, 120),
      summary: m.aiSummary ? clip(m.aiSummary, 160) : clip(m.snippet, 160),
      intent: m.aiIntent ? (MAIL_INTENTS[m.aiIntent] ?? m.aiIntent) : null,
      priority: m.aiPriority ? MAIL_PRIORITIES[m.aiPriority] : null,
      unread: !m.seen,
      handled: !!m.doneAt,
      customer: m.customer?.name ?? null,
      customerId: m.customer?.id ?? null,
    })),
  };
}

/** 读一封邮件的全文（以及同一个往来里的前几封） */
export async function readMail(user: CurrentUser, mailId: string) {
  if (!can(user, "mail.use")) return { error: "没有邮件权限" };
  const db = tenantDb(user.tenantId);
  const m = await db.mailMessage.findFirst({
    where: { id: mailId, ...myMailbox(user) },
    select: {
      id: true,
      accountId: true,
      folder: true,
      fromAddr: true,
      fromName: true,
      toList: true,
      ccList: true,
      subject: true,
      text: true,
      snippet: true,
      date: true,
      attachments: true,
      aiSummary: true,
      messageId: true,
      inReplyTo: true,
      customer: { select: { id: true, name: true } },
      lead: { select: { id: true, companyName: true } },
    },
  });
  if (!m) return { error: "邮件不存在，或不是你邮箱里的" };
  const before = m.inReplyTo
    ? await db.mailMessage.findMany({
        where: {
          accountId: m.accountId,
          OR: [{ messageId: m.inReplyTo }, { references: { has: m.inReplyTo } }],
          id: { not: m.id },
          date: { lt: m.date },
        },
        orderBy: { date: "desc" },
        take: 3,
        select: { fromAddr: true, date: true, subject: true, text: true, snippet: true },
      })
    : [];
  const addr = (l: unknown) =>
    (l as { name?: string; address?: string }[])
      .map((x) => (x.name ? `${x.name} <${x.address}>` : x.address))
      .filter(Boolean)
      .join(", ");
  return {
    mailId: m.id,
    href: `/mail?id=${m.id}`,
    sent: m.folder === "SENT",
    at: formatDateTime(m.date, user.timezone),
    from: m.fromName ? `${m.fromName} <${m.fromAddr}>` : m.fromAddr,
    fromEmail: m.fromAddr,
    to: addr(m.toList),
    cc: addr(m.ccList) || undefined,
    subject: m.subject,
    aiSummary: m.aiSummary,
    text: (m.text ?? m.snippet)
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, 6000),
    // read_file / save_attachment 用 mailId + attId
    attachments: (m.attachments as { id?: string; filename?: string; size?: number }[])
      .filter((x) => x.id && x.filename)
      .map((x) => ({ attId: x.id, name: x.filename, size: x.size })),
    customer: m.customer ? { customerId: m.customer.id, name: m.customer.name } : null,
    lead: m.lead ? { leadId: m.lead.id, company: m.lead.companyName } : null,
    earlierInThread: before.map((b) => ({ from: b.fromAddr, at: formatDateTime(b.date, user.timezone), text: clip(b.text ?? b.snippet, 600) })),
  };
}

// ── WhatsApp ──

async function myWa(user: CurrentUser) {
  if (!can(user, "whatsapp.use")) return null;
  return prisma.waAccount.findUnique({ where: { userId: user.id }, select: { id: true, status: true } });
}

export async function listWaChats(user: CurrentUser, a: { query?: string; unread?: boolean }) {
  const wa = await myWa(user);
  if (!wa) return { error: can(user, "whatsapp.use") ? "还没有连接 WhatsApp" : "没有 WhatsApp 权限" };
  const q = (a.query ?? "").trim().slice(0, 60);
  const has = { contains: q, mode: "insensitive" as const };
  const rows = await tenantDb(user.tenantId).waChat.findMany({
    where: {
      accountId: wa.id,
      archived: false,
      ...(a.unread ? { unread: { gt: 0 } } : {}),
      ...(q ? { OR: [{ name: has }, { phone: { contains: q.replace(/\D/g, "") || q } }, { customer: { name: has } }, { lastText: has }] } : {}),
    },
    orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
    take: 15,
    select: {
      id: true,
      name: true,
      phone: true,
      lastMessageAt: true,
      lastText: true,
      lastFromMe: true,
      unread: true,
      customer: { select: { id: true, name: true } },
    },
  });
  return {
    connected: wa.status === "CONNECTED",
    chats: rows.map((c) => ({
      chatId: c.id,
      href: `/whatsapp?chat=${c.id}`,
      name: c.name || (c.phone ? `+${c.phone}` : "WhatsApp"),
      phone: c.phone ? `+${c.phone}` : null,
      at: c.lastMessageAt ? formatDateTime(c.lastMessageAt, user.timezone) : null,
      last: `${c.lastFromMe ? "我：" : ""}${clip(c.lastText, 120)}`,
      unread: c.unread,
      customer: c.customer?.name ?? null,
      customerId: c.customer?.id ?? null,
    })),
  };
}

/** 一个会话最近的聊天记录（外文消息带中文翻译；图片给出 messageId，可以用 view_image 看） */
export async function readWaChat(user: CurrentUser, chatId: string, limit = 30) {
  const wa = await myWa(user);
  if (!wa) return { error: "没有连接 WhatsApp 或没有权限" };
  const db = tenantDb(user.tenantId);
  const chat = await db.waChat.findFirst({
    where: { id: chatId, accountId: wa.id },
    select: { id: true, name: true, phone: true, customer: { select: { id: true, name: true } } },
  });
  if (!chat) return { error: "会话不存在" };
  const n = Math.min(60, Math.max(5, Number(limit) || 30));
  const msgs = (await db.waMessage.findMany({ where: { chatId: chat.id, hiddenAt: null }, orderBy: { timestamp: "desc" }, take: n })).reverse();
  return {
    chatId: chat.id,
    href: `/whatsapp?chat=${chat.id}`,
    name: chat.name || (chat.phone ? `+${chat.phone}` : "WhatsApp"),
    customer: chat.customer ? { customerId: chat.customer.id, name: chat.customer.name } : null,
    messages: msgs.map((m) => ({
      at: formatDateTime(m.timestamp, user.timezone),
      fromMe: m.fromMe,
      type: m.type,
      text: clip(m.body, 600) || undefined,
      translation: m.translation ? clip(m.translation, 600) : undefined,
      ...(m.type === "image" && m.mediaKey ? { imageMessageId: m.id } : {}),
      ...(m.mediaKey && m.type !== "image" && m.type !== "sticker" ? { fileMessageId: m.id, file: m.mediaName || m.type } : {}),
      failed: m.status === "FAILED" || undefined,
    })),
  };
}

/** WhatsApp 里的一张图片，转成 data URL 给模型看 */
export async function waImage(user: CurrentUser, messageId: string): Promise<{ url: string; note: string } | { error: string }> {
  const wa = await myWa(user);
  if (!wa) return { error: "没有连接 WhatsApp 或没有权限" };
  const m = await tenantDb(user.tenantId).waMessage.findFirst({
    where: { id: messageId, accountId: wa.id },
    select: { type: true, mediaKey: true, mediaMime: true, mediaSize: true, body: true, chat: { select: { name: true, phone: true } } },
  });
  if (!m?.mediaKey || m.type !== "image") return { error: "这条消息不是图片，或图片没有下载到" };
  if ((m.mediaSize ?? 0) > 4_000_000) return { error: "图片太大，看不了" };
  const mime = /^image\/(jpeg|png|webp|gif)$/.test(m.mediaMime ?? "") ? m.mediaMime! : "image/jpeg";
  const buf = await getObject(m.mediaKey);
  return {
    url: `data:${mime};base64,${buf.toString("base64")}`,
    note: `WhatsApp「${m.chat.name || m.chat.phone || ""}」里的图片${m.body ? `，配文：${clip(m.body, 200)}` : ""}`,
  };
}

// ── 客户、线索、商机、订单 ──

export async function listCustomers(
  user: CurrentUser,
  a: { query?: string; country?: string; idleDays?: number; minStar?: number; grade?: string; inPool?: boolean; sort?: string; limit?: number },
) {
  if (a.inPool ? !can(user, "pool.view") : !can(user, "customer.view")) return { error: "没有查看客户的权限" };
  const db = tenantDb(user.tenantId);
  const q = (a.query ?? "").trim().slice(0, 60);
  const has = { contains: q, mode: "insensitive" as const };
  const idle = Number(a.idleDays) || 0;
  const take = Math.min(30, Math.max(1, Number(a.limit) || 15));
  const grade = a.grade ? a.grade.trim().toUpperCase() : "";
  const rows = await db.customer.findMany({
    where: {
      AND: [
        a.inPool ? { ownerId: null } : await ownedWhere(user),
        q ? { OR: [{ name: has }, { domain: has }, { mainProducts: has }, { tags: { has: q } }] } : {},
        a.country ? { country: a.country.toUpperCase().slice(0, 2) } : {},
        grade ? { grade } : {},
        idle > 0 ? { OR: [{ lastContactAt: null }, { lastContactAt: { lt: new Date(Date.now() - idle * 86_400_000) } }] } : {},
        Number(a.minStar) > 0 ? { star: { gte: Number(a.minStar) } } : {},
      ],
    },
    orderBy:
      a.sort === "stale"
        ? { lastContactAt: { sort: "asc", nulls: "first" } }
        : a.sort === "star"
          ? [{ star: "desc" }, { lastContactAt: { sort: "desc", nulls: "last" } }]
          : a.sort === "new"
            ? { createdAt: "desc" }
            : { lastContactAt: { sort: "desc", nulls: "last" } },
    take,
    select: {
      id: true,
      name: true,
      grade: true,
      avatarUrl: true,
      country: true,
      star: true,
      lastContactAt: true,
      nextFollowAt: true,
      mainProducts: true,
      status: { select: { name: true } },
      owner: { select: { name: true } },
    },
  });
  return {
    customers: rows.map((c) => ({
      customerId: c.id,
      href: `/customers/${c.id}`,
      name: c.name,
      grade: c.grade,
      avatarUrl: c.avatarUrl,
      country: c.country ? countryName(c.country) : null,
      star: c.star,
      status: c.status?.name ?? null,
      owner: c.owner?.name ?? "公海",
      lastContact: c.lastContactAt ? formatDateTime(c.lastContactAt, user.timezone) : "从未联系",
      nextFollow: c.nextFollowAt ? formatDateTime(c.nextFollowAt, user.timezone) : null,
      products: c.mainProducts ? clip(c.mainProducts, 60) : null,
    })),
  };
}

export async function listLeads(
  user: CurrentUser,
  a: { status?: string; query?: string; source?: string; country?: string; unassigned?: boolean; days?: number; limit?: number },
) {
  if (!can(user, "lead.view")) return { error: "没有查看线索的权限" };
  const ids = await scopeOwnerIds(user);
  const q = (a.query ?? "").trim().slice(0, 60);
  const has = { contains: q, mode: "insensitive" as const };
  const status = LEAD_STATUSES.some((s) => s.value === a.status) ? a.status : undefined;
  const days = Number(a.days) || 0;
  const take = Math.min(30, Math.max(1, Number(a.limit) || 15));
  const rows = await tenantDb(user.tenantId).lead.findMany({
    where: {
      AND: [
        a.unassigned ? { ownerId: null } : ids ? { OR: [{ ownerId: { in: ids } }, { ownerId: null }] } : {},
        status ? { status: status as never } : { status: { in: ["NEW", "QUALIFYING", "CONTACTED"] } },
        a.source ? { source: a.source } : {},
        a.country ? { country: a.country.toUpperCase().slice(0, 2) } : {},
        days > 0 ? { createdAt: { gte: new Date(Date.now() - days * 86_400_000) } } : {},
        q ? { OR: [{ companyName: has }, { contactName: has }, { email: has }, { products: has }, { inquiry: has }] } : {},
      ],
    },
    orderBy: { createdAt: "desc" },
    take,
    select: {
      id: true,
      companyName: true,
      contactName: true,
      email: true,
      phone: true,
      whatsapp: true,
      country: true,
      source: true,
      products: true,
      inquiry: true,
      status: true,
      createdAt: true,
      owner: { select: { name: true } },
    },
  });
  return {
    leads: rows.map((l) => ({
      leadId: l.id,
      href: `/leads?tab=all&q=${encodeURIComponent(l.companyName || l.email || l.contactName || "")}`,
      company: l.companyName,
      contact: l.contactName,
      email: l.email,
      phone: l.phone,
      whatsapp: l.whatsapp,
      country: l.country ? countryName(l.country) : null,
      source: l.source,
      products: l.products ? clip(l.products, 80) : null,
      inquiry: l.inquiry ? clip(l.inquiry, 200) : null,
      status: LEAD_STATUSES.find((s) => s.value === l.status)?.label ?? l.status,
      owner: l.owner?.name ?? "未分配",
      at: formatDateTime(l.createdAt, user.timezone),
    })),
  };
}

export async function listOpportunities(user: CurrentUser, a: { stage?: string; customerId?: string }) {
  if (!can(user, "opportunity.view")) return { error: "没有查看商机的权限" };
  const ids = await scopeOwnerIds(user);
  const rows = await tenantDb(user.tenantId).opportunity.findMany({
    where: {
      AND: [
        ids ? { ownerId: { in: ids } } : {},
        a.customerId ? { customerId: a.customerId } : {},
        a.stage === "won"
          ? { stage: { kind: "WON" } }
          : a.stage === "lost"
            ? { stage: { kind: "LOST" } }
            : a.stage === "all"
              ? {}
              : { stage: { kind: "OPEN" } },
      ],
    },
    orderBy: { updatedAt: "desc" },
    take: 15,
    select: {
      id: true,
      name: true,
      amount: true,
      currency: true,
      expectedCloseAt: true,
      stageChangedAt: true,
      stage: { select: { name: true, probability: true } },
      customer: { select: { id: true, name: true } },
      owner: { select: { name: true } },
    },
  });
  return {
    opportunities: rows.map((o) => ({
      opportunityId: o.id,
      href: `/customers/${o.customer.id}`,
      name: o.name,
      customer: o.customer.name,
      customerId: o.customer.id,
      amount: formatAmount(o.amount.toString(), o.currency),
      stage: `${o.stage.name}（${o.stage.probability}%）`,
      expectedClose: o.expectedCloseAt ? formatDateTime(o.expectedCloseAt, user.timezone).slice(0, 10) : null,
      stuckDays: Math.floor((Date.now() - o.stageChangedAt.getTime()) / 86_400_000),
      owner: o.owner?.name ?? null,
    })),
  };
}

export async function listOrders(user: CurrentUser, a: { status?: string; customerId?: string; unpaid?: boolean }) {
  if (!can(user, "order.view")) return { error: "没有查看订单的权限" };
  const rows = await tenantDb(user.tenantId).order.findMany({
    where: {
      AND: [
        await docScopeWhere(user),
        a.customerId ? { customerId: a.customerId } : {},
        a.status ? { status: a.status.toUpperCase() as never } : { status: { notIn: ["CANCELLED"] } },
      ],
    },
    orderBy: { orderDate: "desc" },
    take: 30,
    select: {
      id: true,
      no: true,
      status: true,
      currency: true,
      total: true,
      paidAmount: true,
      orderDate: true,
      deliveryDate: true,
      customer: { select: { id: true, name: true } },
    },
  });
  const list = rows
    .map((o) => ({ o, due: Number(o.total) - Number(o.paidAmount) }))
    .filter(({ due }) => !a.unpaid || due > 0.009)
    .slice(0, 15);
  return {
    orders: list.map(({ o, due }) => ({
      orderId: o.id,
      href: `/orders/${o.id}`,
      no: o.no,
      customer: o.customer.name,
      customerId: o.customer.id,
      status: orderStatus(o.status).label,
      total: formatAmount(o.total.toString(), o.currency),
      unpaid: due > 0.009 ? formatAmount(due, o.currency) : null,
      date: formatDateTime(o.orderDate, user.timezone).slice(0, 10),
      delivery: o.deliveryDate ? formatDateTime(o.deliveryDate, user.timezone).slice(0, 10) : null,
    })),
  };
}

// ── 全局 CRM 详情与扩展查询（覆盖出运、回款、审批、社媒私信、外贸单据、线索入池规则、系统配置） ──

export async function getLeadIntakeRulesTool(user: CurrentUser) {
  if (!can(user, "lead.view") && !can(user, "settings.business")) return { error: "没有查看线索入池规则的权限" };
  const db = tenantDb(user.tenantId);
  const canSeeAllMailboxes = user.isOwner || can(user, "settings.business") || can(user, "lead.assign");
  const [tenant, mailboxes] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { leadIntakeRules: true } }),
    db.mailAccount.findMany({
      where: canSeeAllMailboxes ? {} : { userId: user.id },
      select: { id: true, email: true, autoLead: true, user: { select: { name: true } } },
    }),
  ]);
  const rules = normalizeLeadIntakeRules(tenant?.leadIntakeRules);
  return {
    rules,
    summary: summarizeLeadIntakeRules(rules),
    mailboxes: mailboxes.map((m) => ({ mailboxId: m.id, email: m.email, autoLead: m.autoLead, owner: m.user.name })),
  };
}

export async function getCrmWorkspaceContext(user: CurrentUser) {
  const db = tenantDb(user.tenantId);
  const [tenant, profile, statuses, groups, stages, members] = await Promise.all([
    prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: {
        name: true,
        defaultCurrency: true,
        timezone: true,
        poolRecycleDays: true,
        poolDailyClaimLimit: true,
        privateCustomerLimit: true,
        leadIntakeRules: true,
      },
    }),
    prisma.user.findUnique({ where: { id: user.id }, select: { name: true, email: true, phone: true, avatarUrl: true } }),
    db.customerStatus.findMany({ orderBy: { sort: "asc" }, select: { id: true, name: true } }),
    db.customerGroup.findMany({ orderBy: { sort: "asc" }, select: { id: true, name: true } }),
    db.stage.findMany({ orderBy: { sort: "asc" }, select: { id: true, name: true, probability: true, kind: true } }),
    db.user.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true, role: { select: { name: true } } }, take: 50 }),
  ]);
  return {
    me: {
      userId: user.id,
      name: profile?.name ?? user.name,
      email: profile?.email ?? user.email,
      phone: profile?.phone ?? null,
      avatarUrl: profile?.avatarUrl ?? null,
      role: user.roleName,
      isOwner: user.isOwner,
    },
    company: tenant
      ? {
          name: tenant.name,
          defaultCurrency: tenant.defaultCurrency,
          timezone: tenant.timezone,
          poolRecycleDays: tenant.poolRecycleDays,
          poolDailyClaimLimit: tenant.poolDailyClaimLimit,
          privateCustomerLimit: tenant.privateCustomerLimit,
          leadIntakeSummary: summarizeLeadIntakeRules(normalizeLeadIntakeRules(tenant.leadIntakeRules)),
        }
      : null,
    customerStatuses: statuses.map((s) => s.name),
    customerGroups: groups.map((g) => g.name),
    opportunityStages: stages.map((s) => ({ stageId: s.id, name: s.name, probability: s.probability, kind: s.kind })),
    members: members.map((m) => ({ userId: m.id, name: m.name, role: m.role.name })),
  };
}

export async function getQuotationDetail(user: CurrentUser, quotationId: string) {
  if (!can(user, "quotation.view")) return { error: "没有查看报价单的权限" };
  const q = await tenantDb(user.tenantId).quotation.findFirst({
    where: { AND: [await docScopeWhere(user), { id: quotationId }] },
    include: { customer: { select: { id: true, name: true } }, items: { orderBy: { sort: "asc" } } },
  });
  if (!q) return { error: "报价单不存在或没有权限" };
  return {
    quotationId: q.id,
    no: q.no,
    href: `/quotations/${q.id}`,
    customer: q.customer.name,
    customerId: q.customerId,
    status: quotationStatus(q.status).label,
    currency: q.currency,
    tradeTerm: q.tradeTerm,
    port: q.port,
    paymentTerm: q.paymentTerm,
    total: formatAmount(q.total.toString(), q.currency),
    shareUrl: quotationShareUrl(q.id),
    items: q.items.map((i) => ({
      sku: i.sku,
      name: i.name,
      spec: clip(i.spec, 120),
      qty: Number(i.quantity),
      unit: i.unit,
      unitPrice: Number(i.unitPrice),
      amount: Number(i.amount),
    })),
    remark: q.remark,
  };
}

export async function getOrderDetail(user: CurrentUser, orderId: string) {
  if (!can(user, "order.view")) return { error: "没有查看订单的权限" };
  const o = await tenantDb(user.tenantId).order.findFirst({
    where: { AND: [await docScopeWhere(user), { id: orderId }] },
    include: {
      customer: { select: { id: true, name: true } },
      items: { orderBy: { sort: "asc" } },
      payments: { orderBy: { receivedAt: "desc" } },
      shipments: { orderBy: { createdAt: "desc" } },
    },
  });
  if (!o) return { error: "订单不存在或没有权限" };
  return {
    orderId: o.id,
    no: o.no,
    href: `/orders/${o.id}`,
    customer: o.customer.name,
    customerId: o.customerId,
    status: orderStatus(o.status).label,
    currency: o.currency,
    total: formatAmount(o.total.toString(), o.currency),
    paid: formatAmount(o.paidAmount.toString(), o.currency),
    unpaid: formatAmount(Math.max(0, Number(o.total) - Number(o.paidAmount)), o.currency),
    deliveryDate: o.deliveryDate ? formatDateTime(o.deliveryDate, user.timezone).slice(0, 10) : null,
    items: o.items.map((i) => ({ name: i.name, qty: Number(i.quantity), unit: i.unit, unitPrice: Number(i.unitPrice), amount: Number(i.amount) })),
    payments: o.payments.map((p) => ({
      paymentId: p.id,
      no: p.no,
      amount: formatAmount(p.amount.toString(), o.currency),
      date: formatDateTime(p.receivedAt, user.timezone).slice(0, 10),
      method: p.method,
    })),
    shipments: o.shipments.map((s) => ({
      shipmentId: s.id,
      no: s.no,
      mode: s.mode,
      status: shipmentStatus(s.status).label,
      blNo: s.blNo,
      trackingNo: s.trackingNo,
      etd: s.etd ? formatDateTime(s.etd, user.timezone).slice(0, 10) : null,
      eta: s.eta ? formatDateTime(s.eta, user.timezone).slice(0, 10) : null,
    })),
  };
}

export async function listShipments(user: CurrentUser, a: { orderId?: string; status?: string }) {
  if (!can(user, "order.view")) return { error: "没有查看出运的权限" };
  const rows = await tenantDb(user.tenantId).shipment.findMany({
    where: {
      order: await docScopeWhere(user),
      ...(a.orderId ? { orderId: a.orderId } : {}),
      ...(a.status ? { status: a.status.toUpperCase() as never } : {}),
    },
    orderBy: { updatedAt: "desc" },
    take: 15,
    include: { order: { select: { id: true, no: true, customer: { select: { name: true } } } } },
  });
  return {
    shipments: rows.map((s) => ({
      shipmentId: s.id,
      no: s.no,
      href: `/orders/${s.order.id}`,
      orderNo: s.order.no,
      customer: s.order.customer.name,
      mode: s.mode,
      status: shipmentStatus(s.status).label,
      blNo: s.blNo,
      trackingNo: s.trackingNo,
      etd: s.etd ? formatDateTime(s.etd, user.timezone).slice(0, 10) : null,
      eta: s.eta ? formatDateTime(s.eta, user.timezone).slice(0, 10) : null,
    })),
  };
}

export async function listPayments(user: CurrentUser, a: { orderId?: string }) {
  if (!can(user, "order.view")) return { error: "没有查看回款的权限" };
  const rows = await tenantDb(user.tenantId).orderPayment.findMany({
    where: { order: await docScopeWhere(user), ...(a.orderId ? { orderId: a.orderId } : {}) },
    orderBy: { receivedAt: "desc" },
    take: 15,
    include: { order: { select: { id: true, no: true, currency: true, customer: { select: { name: true } } } } },
  });
  return {
    payments: rows.map((p) => ({
      paymentId: p.id,
      no: p.no,
      href: `/orders/${p.order.id}`,
      orderNo: p.order.no,
      customer: p.order.customer.name,
      amount: formatAmount(p.amount.toString(), p.order.currency),
      method: p.method,
      payer: p.payer,
      date: formatDateTime(p.receivedAt, user.timezone).slice(0, 10),
    })),
  };
}

export async function listApprovals(user: CurrentUser, a: { status?: string }) {
  const status = a.status === "APPROVED" || a.status === "REJECTED" ? a.status : "PENDING";
  const canReview = can(user, "approval.review");
  const db = tenantDb(user.tenantId);
  const rows = await db.approvalRequest.findMany({
    where: { status, ...(canReview ? {} : { requesterId: user.id }) },
    orderBy: { createdAt: "desc" },
    take: 15,
  });
  const reqIds = [...new Set(rows.map((r) => r.requesterId))];
  const users = reqIds.length ? await db.user.findMany({ where: { id: { in: reqIds } }, select: { id: true, name: true } }) : [];
  const byId = new Map(users.map((u) => [u.id, u.name]));
  return {
    canReview,
    approvals: rows.map((r) => ({
      approvalId: r.id,
      href: "/approvals",
      kind: r.kind,
      status: r.status,
      title: r.title,
      reason: r.reason,
      requester: byId.get(r.requesterId) ?? "成员",
      at: formatDateTime(r.createdAt, user.timezone),
    })),
  };
}

export async function listSocialThreads(user: CurrentUser, a: { unread?: boolean; query?: string }) {
  if (!canUseInbox(user)) return { error: "没有查看社媒收件箱的权限" };
  const q = (a.query ?? "").trim().slice(0, 60);
  const has = { contains: q, mode: "insensitive" as const };
  const rev = revealer(user);
  const rows = await tenantDb(user.tenantId).socialThread.findMany({
    where: {
      AND: [
        threadScope(user),
        { archived: false },
        ...(a.unread ? [{ unread: { gt: 0 } }] : []),
        // 无 matrix.reveal 时禁止通过 lastText/peerHandle 搜索反推明文联系方式
        ...(q ? [{ OR: rev.ok ? [{ peerName: has }, { lastText: has }] : [{ peerName: has }] }] : []),
      ],
    },
    orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
    take: 15,
    include: { customer: { select: { id: true, name: true } } },
  });
  return {
    threads: rows.map((t) => ({
      threadId: t.id,
      href: `/inbox?t=${t.id}`,
      platform: t.platform,
      peer: t.peerName,
      unread: t.unread,
      last: clip(rev.text(t.lastText ?? ""), 120),
      customer: t.customer?.name ?? null,
      at: t.lastMessageAt ? formatDateTime(t.lastMessageAt, user.timezone) : null,
    })),
  };
}

export async function listTradeDocs(user: CurrentUser, a: { query?: string }) {
  if (!canUseTradeDocs(user)) return { error: "没有查看外贸单据的权限" };
  const q = (a.query ?? "").trim().slice(0, 60);
  const has = { contains: q, mode: "insensitive" as const };
  const scope = await scopeOwnerIds(user);
  const rows = await tenantDb(user.tenantId).tradeDoc.findMany({
    where: {
      ...(scope ? { ownerId: { in: scope } } : {}),
      ...(q ? { OR: [{ no: has }, { buyer: has }, { type: has }] } : {}),
    },
    orderBy: { updatedAt: "desc" },
    take: 15,
  });
  return {
    tradeDocs: rows.map((d) => ({
      docId: d.id,
      href: `/doc?id=${d.id}`,
      type: d.type,
      no: d.no,
      buyer: d.buyer,
      at: formatDateTime(d.updatedAt, user.timezone),
    })),
  };
}
