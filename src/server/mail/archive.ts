import "server-only";
import { prisma } from "@/server/db";
import { LEAD_OPEN_STATUSES, extractDomain } from "@/lib/crm";
import { evaluateLeadCandidate, normalizeLeadIntakeRules, resolveLeadOwnerId, type LeadIntakeRules } from "@/lib/lead-rules";
import { touchCustomer } from "@/server/pool";
import type { MailAddress } from "@/server/mail/store";

export const AUTOMATED = /(^|[._-])(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?|newsletter|bounce|alerts?)([._-]|@)/i;

export type ArchiveInput = {
  tenantId: string;
  accountId: string;
  /** 邮箱所属业务员 */
  userId: string;
  ownAddress: string;
  autoLead: boolean;
  direction: "in" | "out";
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
  snippet: string;
  /** 完整正文（用于入池规则关键词排除和最小长度校验，不传时回退到 snippet） */
  body?: string | null;
  date: Date;
  /** 群发、退信、自动回复等不建线索 */
  automated?: boolean;
};

export type ArchiveResult = { customerId: string | null; contactId: string | null; leadId: string | null };

/** 本企业所有已绑定邮箱，往来是同事之间的邮件时不归档 */
export async function internalAddresses(tenantId: string) {
  const rows = await prisma.mailAccount.findMany({ where: { tenantId }, select: { email: true } });
  const users = await prisma.user.findMany({ where: { tenantId }, select: { email: true } });
  return new Set([...rows, ...users].map((r) => r.email.toLowerCase()));
}

/**
 * 自动建档：
 * 1. 对方邮箱是某个联系人 → 归到该客户
 * 2. 对方邮箱域名和某个客户相同 → 归到该客户，并自动加为联系人
 * 3. 都匹配不到、是来信、邮箱开启了「陌生来信建线索」→ 新建线索（同一邮箱已有未处理线索时复用）
 * 匹配到客户时写一条动态：发出的邮件记为邮件跟进（会刷新最近跟进时间），收到的记为系统动态。
 */
export async function archiveMail(m: ArchiveInput): Promise<ArchiveResult> {
  const internal = await internalAddresses(m.tenantId);
  internal.add(m.ownAddress.toLowerCase());
  const others = (m.direction === "in" ? [m.from] : [...m.to, ...m.cc]).filter(
    (a) => a.address && !internal.has(a.address.toLowerCase()),
  );
  if (!others.length) return { customerId: null, contactId: null, leadId: null };

  let customerId: string | null = null;
  let contactId: string | null = null;

  for (const a of others) {
    const contact = await prisma.contact.findFirst({
      where: { tenantId: m.tenantId, email: { equals: a.address, mode: "insensitive" } },
      select: { id: true, customerId: true },
    });
    if (contact) {
      customerId = contact.customerId;
      contactId = contact.id;
      break;
    }
  }

  if (!customerId) {
    for (const a of others) {
      // 自动通知/无回复系统邮箱不按域名自动新增联系人
      if (m.automated || AUTOMATED.test(a.address)) continue;
      const domain = extractDomain(a.address);
      if (!domain) continue;
      const customer = await prisma.customer.findFirst({ where: { tenantId: m.tenantId, domain }, select: { id: true } });
      if (customer) {
        customerId = customer.id;
        const contact = await prisma.contact.create({
          data: {
            tenantId: m.tenantId,
            customerId,
            name: a.name?.trim() || a.address.split("@")[0],
            email: a.address,
            remark: "收发邮件时自动添加",
          },
        });
        contactId = contact.id;
        await prisma.activity.create({
          data: {
            tenantId: m.tenantId,
            customerId,
            type: "SYSTEM",
            event: "contact_auto",
            content: `根据邮件自动添加联系人 ${contact.name} <${a.address}>`,
          },
        });
        break;
      }
    }
  }

  if (customerId) {
    const subject = m.subject || "(无主题)";
    if (m.direction === "out") {
      await prisma.activity.create({
        data: {
          tenantId: m.tenantId,
          customerId,
          type: "FOLLOW_UP",
          method: "EMAIL",
          event: "mail_out",
          content: `【发送邮件】${subject}${m.snippet ? `\n${m.snippet}` : ""}`,
          userId: m.userId,
          createdAt: m.date,
        },
      });
      await touchCustomer(m.tenantId, customerId, m.date, ["lastMailSentAt"]);
    } else if (!m.automated && !AUTOMATED.test(m.from.address)) {
      await prisma.activity.create({
        data: {
          tenantId: m.tenantId,
          customerId,
          type: "SYSTEM",
          event: "mail_in",
          content: `收到 ${m.from.name || m.from.address} 的邮件：${subject}`,
          createdAt: m.date,
        },
      });
      await touchCustomer(m.tenantId, customerId, m.date, ["lastMailRecvAt"]);
    }
    return { customerId, contactId, leadId: null };
  }

  // 发给尚未转客户线索的邮件，补挂 leadId（让「线索洞察-首次回复用时」准确计算）
  if (m.direction === "out") {
    for (const a of others) {
      const lead = await prisma.lead.findFirst({
        where: { tenantId: m.tenantId, email: { equals: a.address, mode: "insensitive" }, status: { in: [...LEAD_OPEN_STATUSES] } },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (lead) return { customerId: null, contactId: null, leadId: lead.id };
    }
    return { customerId: null, contactId: null, leadId: null };
  }

  if (!m.autoLead || m.automated || AUTOMATED.test(m.from.address)) {
    return { customerId: null, contactId: null, leadId: null };
  }

  const tenant = await prisma.tenant.findUnique({ where: { id: m.tenantId }, select: { leadIntakeRules: true } });
  const rules = normalizeLeadIntakeRules(tenant?.leadIntakeRules);
  const verdict = evaluateLeadCandidate(rules, {
    channel: "mail",
    mailboxId: m.accountId,
    email: m.from.address,
    subject: m.subject,
    body: m.body ?? m.snippet,
    aiIntent: null,
  });
  if (!verdict.allowed) {
    return { customerId: null, contactId: null, leadId: null };
  }

  const leadId = await createOrReuseMailLead(rules, {
    tenantId: m.tenantId,
    userId: m.userId,
    from: m.from,
    subject: m.subject,
    snippet: m.snippet,
  });
  return { customerId: null, contactId: null, leadId };
}

async function createOrReuseMailLead(
  rules: LeadIntakeRules,
  m: { tenantId: string; userId: string; from: MailAddress; subject: string; snippet: string },
): Promise<string | null> {
  // 1. 已有进行中的线索直接复用
  const existingOpen = await prisma.lead.findFirst({
    where: {
      tenantId: m.tenantId,
      email: { equals: m.from.address, mode: "insensitive" },
      status: { in: [...LEAD_OPEN_STATUSES] },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (existingOpen) return existingOpen.id;

  // 2. 去重窗口内若被人工标为 INVALID，不再重复建新线索，也绝不默默挂到已作废线索上
  if (rules.dedupeDays > 0) {
    const dedupeSince = new Date(Date.now() - rules.dedupeDays * 86_400_000);
    const recentInvalid = await prisma.lead.findFirst({
      where: {
        tenantId: m.tenantId,
        email: { equals: m.from.address, mode: "insensitive" },
        status: "INVALID",
        createdAt: { gte: dedupeSince },
      },
      select: { id: true },
    });
    if (recentInvalid) return null;
  }

  const ownerId = resolveLeadOwnerId(rules, m.userId);
  const domain = extractDomain(m.from.address);
  const lead = await prisma.lead.create({
    data: {
      tenantId: m.tenantId,
      companyName: domain ? domain.split(".")[0].replace(/^\w/, (c) => c.toUpperCase()) : null,
      contactName: m.from.name?.trim() || null,
      email: m.from.address,
      source: "邮件来信",
      inquiry: `${m.subject || "(无主题)"}\n${m.snippet}`.slice(0, 2000),
      ownerId,
      assignedAt: ownerId ? new Date() : null,
    },
  });
  return lead.id;
}

/**
 * 邮件 AI 意图识别完成或人工触发补扫时调用：
 * 若该邮件尚未关联客户/线索、来自开启了 autoLead 的邮箱，且命中当前企业的入池规则，则自动建线索并回写 leadId。
 */
export async function maybeCreateLeadFromAnalyzedMail(mailMessageId: string): Promise<string | null> {
  const msg = await prisma.mailMessage.findUnique({
    where: { id: mailMessageId },
    select: {
      id: true,
      tenantId: true,
      accountId: true,
      folder: true,
      fromAddr: true,
      fromName: true,
      subject: true,
      snippet: true,
      text: true,
      aiIntent: true,
      isAutomated: true,
      customerId: true,
      leadId: true,
      account: { select: { userId: true, email: true, autoLead: true } },
    },
  });
  if (!msg || msg.folder !== "INBOX" || msg.customerId || msg.leadId || !msg.account.autoLead) return null;
  if (msg.isAutomated || !msg.fromAddr || AUTOMATED.test(msg.fromAddr)) return null;
  if (msg.aiIntent && /^(spam|marketing|newsletter|auto_reply|notification)$/i.test(msg.aiIntent)) return null;
  const internal = await internalAddresses(msg.tenantId);
  if (internal.has(msg.fromAddr.toLowerCase())) return null;

  // 若发件人现在已归属现有客户，则直接关联客户而非建重复线索
  const existingContact = await prisma.contact.findFirst({
    where: { tenantId: msg.tenantId, email: { equals: msg.fromAddr, mode: "insensitive" } },
    select: { id: true, customerId: true },
  });
  if (existingContact) {
    await prisma.mailMessage.update({
      where: { id: msg.id },
      data: { customerId: existingContact.customerId, contactId: existingContact.id },
    });
    return null;
  }
  const senderDomain = extractDomain(msg.fromAddr);
  if (senderDomain) {
    const existingCustomer = await prisma.customer.findFirst({
      where: { tenantId: msg.tenantId, domain: senderDomain },
      select: { id: true },
    });
    if (existingCustomer) {
      await prisma.mailMessage.update({ where: { id: msg.id }, data: { customerId: existingCustomer.id } });
      return null;
    }
  }

  const tenant = await prisma.tenant.findUnique({ where: { id: msg.tenantId }, select: { leadIntakeRules: true } });
  const rules = normalizeLeadIntakeRules(tenant?.leadIntakeRules);
  const verdict = evaluateLeadCandidate(rules, {
    channel: "mail",
    mailboxId: msg.accountId,
    email: msg.fromAddr,
    subject: msg.subject,
    body: msg.text ?? msg.snippet,
    aiIntent: msg.aiIntent,
  });
  if (!verdict.allowed) return null;

  const leadId = await createOrReuseMailLead(rules, {
    tenantId: msg.tenantId,
    userId: msg.account.userId,
    from: { address: msg.fromAddr, name: msg.fromName ?? "" },
    subject: msg.subject,
    snippet: msg.snippet,
  });
  if (leadId) await prisma.mailMessage.update({ where: { id: msg.id }, data: { leadId } });
  return leadId;
}
