"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma, tenantDb } from "@/server/db";
import { can, requireUser, type CurrentUser } from "@/server/auth";
import { allMembers, scopeMembers, scopeOwnerIds } from "@/server/scope";
import {
  duplicateMessage,
  findDuplicates,
  getCustomerForUser,
  logActivity,
  type DuplicateHit,
} from "@/server/customers";
import { refreshPoolDue } from "@/server/pool";
import { audit, diffFields } from "@/server/audit";
import { customerNeedsApproval, submitCustomerApproval } from "@/server/approvals";
import { deleteCustomers, releaseCustomers, transferCustomers } from "@/server/customer-ops";

export type { DuplicateHit };
import { fieldErrorsOf, type ActionState } from "@/lib/action";
import { normalizeAvatarUrl } from "@/lib/avatar";
import { dayRange, extractDomain, normalizeCompanyName, normalizeGrade, parseLocalInput } from "@/lib/crm";
import type { Permission } from "@/lib/permissions";

const opt = z.string().trim().max(500).optional().transform((v) => v || null);

function revalidateCustomers(id?: string) {
  revalidatePath("/customers", "layout");
  if (id) revalidatePath(`/customers/${id}`);
  revalidatePath("/dashboard");
}

function denied(message = "没有操作权限"): ActionState {
  return { ok: false, message };
}

// ── 查重 ──

/** 新建客户时实时查重 */
export async function checkDuplicateAction(input: {
  name?: string;
  website?: string;
  email?: string;
  excludeId?: string;
}): Promise<DuplicateHit[]> {
  const user = await requireUser();
  return findDuplicates(user, input, input.excludeId);
}

// ── 新建 / 编辑 ──

const customerSchema = z.object({
  name: z.string().trim().max(200).optional().default(""),
  grade: opt.transform((v) => normalizeGrade(v)),
  avatarUrl: opt.transform((v) => normalizeAvatarUrl(v)),
  companyPending: z.string().optional().transform((v) => v === "on" || v === "true" || v === "1"),
  country: opt,
  website: opt,
  address: opt,
  source: opt,
  customerType: opt,
  mainProducts: opt,
  annualVolume: opt,
  remark: z.string().trim().max(5000).optional().transform((v) => v || null),
  statusId: opt,
  groupId: opt,
  star: z.coerce.number().int().min(0).max(5).default(0),
  tags: z
    .string()
    .optional()
    .transform((v) =>
      [...new Set((v ?? "").split(/[,，;；]/).map((t) => t.trim()).filter(Boolean))].slice(0, 20),
    ),
});

const contactSchema = z.object({
  contactName: opt,
  contactNickname: opt,
  contactTitle: opt,
  contactEmail: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || null)
    .pipe(z.email({ message: "邮箱格式不正确" }).nullable()),
  contactPhone: opt,
  contactWhatsapp: opt,
  contactWechat: opt,
});

async function validRefs(user: CurrentUser, statusId: string | null, groupId: string | null) {
  const db = tenantDb(user.tenantId);
  const [s, g] = await Promise.all([
    statusId ? db.customerStatus.findFirst({ where: { id: statusId } }) : true,
    groupId ? db.customerGroup.findFirst({ where: { id: groupId } }) : true,
  ]);
  return !!s && !!g;
}

async function privateLimitReached(user: CurrentUser, ownerId: string, adding: number) {
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: user.tenantId } });
  if (!tenant.privateCustomerLimit) return null;
  const owned = await prisma.customer.count({ where: { tenantId: user.tenantId, ownerId } });
  return owned + adding > tenant.privateCustomerLimit ? tenant.privateCustomerLimit : null;
}

export async function createCustomerAction(_p: ActionState, fd: FormData): Promise<ActionState & { id?: string }> {
  const user = await requireUser();
  if (!can(user, "customer.create")) return denied();
  const raw = Object.fromEntries(fd);
  const parsed = customerSchema.safeParse(raw);
  const parsedContact = contactSchema.safeParse(raw);
  if (!parsed.success) return fieldErrorsOf(parsed.error);
  if (!parsedContact.success) return fieldErrorsOf(parsedContact.error);
  const data = parsed.data;
  const c = parsedContact.data;
  if (!(await validRefs(user, data.statusId, data.groupId))) return denied("状态或分组不存在");

  // 展会先加人场景：允许暂不填公司名，以联系人姓名或称呼作为临时名称并标记 companyPending
  const rawName = data.name.trim();
  const fallbackContact = c.contactName || c.contactNickname || null;
  const isPending = data.companyPending || (!rawName && !!fallbackContact);
  let resolvedName = rawName;
  if (isPending) {
    if (!resolvedName) {
      if (!fallbackContact) {
        return { ok: false, fieldErrors: { contactName: ["暂不知道公司名时，请至少填写联系人姓名或称呼"] } };
      }
      resolvedName = fallbackContact;
    }
  } else if (resolvedName.length < 2) {
    return { ok: false, fieldErrors: { name: ["公司名称至少 2 个字（如暂不知道，可勾选「暂不知道公司名」并填写联系人）"] } };
  }

  const dup = await findDuplicates(user, { name: isPending ? undefined : resolvedName, website: data.website, email: c.contactEmail });
  if (dup.length) return { ok: false, message: duplicateMessage(dup[0]) };

  const limit = await privateLimitReached(user, user.id, 1);
  if (limit) return denied(`私海客户已达上限（${limit} 个），请先把不跟进的客户放回公海`);

  const nameKey = isPending
    ? `pending:${randomUUID().slice(0, 8)}:${normalizeCompanyName(resolvedName)}`
    : normalizeCompanyName(resolvedName);
  const hasContact = Boolean(c.contactName || c.contactNickname || c.contactEmail || c.contactPhone || c.contactWhatsapp || c.contactWechat);
  const now = new Date();
  const customer = await prisma.customer.create({
    data: {
      ...data,
      name: resolvedName,
      companyPending: isPending,
      tenantId: user.tenantId,
      nameKey,
      domain: extractDomain(data.website) ?? extractDomain(c.contactEmail),
      ownerId: user.id,
      assignedAt: now,
      createdById: user.id,
      contacts: hasContact
        ? {
            create: {
              tenantId: user.tenantId,
              name: c.contactName ?? c.contactNickname ?? c.contactEmail?.split("@")[0] ?? resolvedName,
              nickname: c.contactNickname,
              title: c.contactTitle,
              email: c.contactEmail,
              phone: c.contactPhone,
              whatsapp: c.contactWhatsapp,
              wechat: c.contactWechat,
              isPrimary: true,
            },
          }
        : undefined,
    },
  });
  await logActivity({ tenantId: user.tenantId, customerId: customer.id, event: "created", content: "创建了客户", userId: user.id });
  await audit(user, { action: "create", entity: "customer", entityId: customer.id, entityName: customer.name, summary: `新建了客户「${customer.name}」` });
  await refreshPoolDue(user.tenantId, [customer.id]);
  revalidateCustomers();
  return { ok: true, message: "客户已创建", id: customer.id };
}

const CUSTOMER_FIELD_LABELS: Record<string, string> = {
  name: "名称",
  grade: "等级",
  avatarUrl: "头像",
  companyPending: "待补公司",
  country: "国家",
  website: "网站",
  address: "地址",
  source: "来源",
  customerType: "客户类型",
  mainProducts: "主营产品",
  annualVolume: "年采购额",
  remark: "备注",
  statusId: "状态",
  groupId: "分组",
  star: "星级",
  tags: "标签",
};

export async function updateCustomerAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const id = String(fd.get("id") ?? "");
  const found = await getCustomerForUser(user, id);
  if (!found?.access.edit) return denied();
  const parsed = customerSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fieldErrorsOf(parsed.error);
  const data = parsed.data;
  if (!(await validRefs(user, data.statusId, data.groupId))) return denied("状态或分组不存在");

  const resolvedName = data.name.trim() || (data.companyPending ? found.customer.name : "");
  if (!data.companyPending && resolvedName.length < 2) {
    return { ok: false, fieldErrors: { name: ["公司名称至少 2 个字"] } };
  }

  const dup = await findDuplicates(user, { name: data.companyPending ? undefined : resolvedName, website: data.website }, id);
  if (dup.length) return { ok: false, message: duplicateMessage(dup[0]) };

  const nameKey = data.companyPending
    ? found.customer.nameKey.startsWith("pending:")
      ? found.customer.nameKey
      : `pending:${randomUUID().slice(0, 8)}:${normalizeCompanyName(resolvedName)}`
    : normalizeCompanyName(resolvedName);

  const nextData = {
    ...data,
    name: resolvedName,
    ...(fd.has("avatarUrl") ? {} : { avatarUrl: found.customer.avatarUrl }),
  };
  await tenantDb(user.tenantId).customer.updateMany({
    where: { id },
    data: {
      ...nextData,
      nameKey,
      domain: extractDomain(data.website) ?? found.customer.domain,
    },
  });
  const changed = diffFields(found.customer as unknown as Record<string, unknown>, nextData, CUSTOMER_FIELD_LABELS);
  if (Object.keys(changed).length) {
    await audit(user, {
      action: "update",
      entity: "customer",
      entityId: id,
      entityName: resolvedName,
      summary: `修改了客户「${resolvedName}」的 ${Object.keys(changed).join("、")}`,
      detail: changed,
    });
  }
  revalidateCustomers(id);
  return { ok: true, message: "已保存" };
}

export async function setGradeAction(id: string, grade: string | null): Promise<ActionState> {
  const user = await requireUser();
  const found = await getCustomerForUser(user, id);
  if (!found?.access.edit) return denied();
  await tenantDb(user.tenantId).customer.updateMany({ where: { id }, data: { grade: normalizeGrade(grade) } });
  revalidateCustomers(id);
  return { ok: true };
}

export async function setStarAction(id: string, star: number): Promise<ActionState> {
  const user = await requireUser();
  const found = await getCustomerForUser(user, id);
  if (!found?.access.edit) return denied();
  await tenantDb(user.tenantId).customer.updateMany({ where: { id }, data: { star: Math.max(0, Math.min(5, star)) } });
  revalidateCustomers(id);
  return { ok: true };
}

export async function setCustomerAvatarAction(id: string, avatarUrl: string | null): Promise<ActionState> {
  const user = await requireUser();
  const found = await getCustomerForUser(user, id);
  if (!found?.access.edit) return denied();
  const safe = normalizeAvatarUrl(avatarUrl);
  await tenantDb(user.tenantId).customer.updateMany({ where: { id }, data: { avatarUrl: safe } });
  await audit(user, {
    action: "update",
    entity: "customer",
    entityId: id,
    entityName: found.customer.name,
    summary: safe ? `更新了客户「${found.customer.name}」的头像` : `移除了客户「${found.customer.name}」的头像`,
  });
  revalidateCustomers(id);
  return { ok: true, message: safe ? "客户头像已更新" : "已恢复默认头像" };
}

export async function deleteCustomerAction(id: string): Promise<ActionState> {
  const user = await requireUser();
  if (!can(user, "customer.delete")) return denied();
  const found = await getCustomerForUser(user, id);
  if (!found || (!found.access.edit && !found.access.inPool)) return denied();
  const row = { id, name: found.customer.name };
  if (await customerNeedsApproval(user, "customer_delete")) {
    await submitCustomerApproval(user, "customer_delete", [row], {});
    revalidatePath("/approvals");
    return { ok: true, message: "删除客户需要审批，已提交，审批通过后自动删除" };
  }
  await deleteCustomers(user, [row]);
  revalidateCustomers();
  return { ok: true, message: "客户已删除" };
}

// ── 批量：转移 / 放入公海 / 领取 / 分配 ──

/** 过滤出当前用户能操作的私海客户 id */
async function ownedIds(user: CurrentUser, ids: string[]) {
  const scope = await scopeOwnerIds(user);
  const rows = await tenantDb(user.tenantId).customer.findMany({
    where: { id: { in: ids }, ...(scope ? { ownerId: { in: scope } } : { ownerId: { not: null } }) },
    select: { id: true, name: true, owner: { select: { name: true } } },
  });
  return rows;
}

export async function transferCustomersAction(ids: string[], toUserId: string): Promise<ActionState> {
  const user = await requireUser();
  if (!can(user, "customer.transfer")) return denied();
  const members = await scopeMembers(user);
  const target = members.find((m) => m.id === toUserId);
  if (!target) return denied("只能转移给你数据范围内的在用成员");
  const rows = await ownedIds(user, ids);
  if (!rows.length) return denied("没有可转移的客户");
  const limit = await privateLimitReached(user, toUserId, rows.length);
  if (limit) return denied(`${target.name} 的私海客户会超过上限（${limit} 个）`);

  if (await customerNeedsApproval(user, "customer_transfer")) {
    await submitCustomerApproval(user, "customer_transfer", rows, { toUserId, toUserName: target.name });
    revalidatePath("/approvals");
    return { ok: true, message: `转移 ${rows.length} 个客户需要审批，已提交` };
  }
  await transferCustomers(user, rows, target);
  revalidateCustomers();
  return { ok: true, message: `已转移 ${rows.length} 个客户给 ${target.name}` };
}

export async function releaseCustomersAction(ids: string[], reason: string): Promise<ActionState> {
  const user = await requireUser();
  if (!can(user, "customer.edit")) return denied();
  const rows = await ownedIds(user, ids);
  if (!rows.length) return denied("没有可放入公海的客户");
  const why = reason.trim().slice(0, 200) || "手动放入公海";
  if (await customerNeedsApproval(user, "customer_release")) {
    await submitCustomerApproval(user, "customer_release", rows, { reason: why });
    revalidatePath("/approvals");
    return { ok: true, message: `退回公海需要审批，已提交 ${rows.length} 个客户` };
  }
  await releaseCustomers(user, rows, why);
  revalidateCustomers();
  return { ok: true, message: `已放入公海 ${rows.length} 个客户` };
}

async function takeFromPool(
  user: CurrentUser,
  ids: string[],
  ownerId: string,
  event: "claimed" | "assigned",
  content: string,
  limits?: { dailyLimit?: number; dailyStart?: Date; privateLimit?: number; privateLabel?: string },
): Promise<string[]> {
  const uniqIds = [...new Set(ids)];
  if (!uniqIds.length) throw new Error("请先选择要操作的客户");
  const now = new Date();
  // 在事务内通过按用户级 advisory lock 串行化限额校验 + 原子 ownerId: null 抢占，防并发超限与伪造日志
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pool:${user.tenantId}:${ownerId}`}))`;
    const free = await tx.customer.findMany({
      where: { tenantId: user.tenantId, id: { in: uniqIds }, ownerId: null },
      select: { id: true },
    });
    const freeIds = free.map((f) => f.id);
    if (!freeIds.length) throw new Error("所选客户已被他人领取或不在公海中，请刷新后重试");

    if (limits?.dailyLimit && limits.dailyStart) {
      const used = await tx.activity.count({
        where: { tenantId: user.tenantId, userId: ownerId, event: "claimed", createdAt: { gte: limits.dailyStart } },
      });
      const left = limits.dailyLimit - used;
      if (left <= 0) throw new Error(`今天的领取次数已用完（每天最多 ${limits.dailyLimit} 个）`);
      if (freeIds.length > left) throw new Error(`今天还能领取 ${left} 个客户`);
    }
    if (limits?.privateLimit) {
      const held = await tx.customer.count({ where: { tenantId: user.tenantId, ownerId } });
      if (held + freeIds.length > limits.privateLimit) {
        throw new Error(`${limits.privateLabel ?? "私海客户"}会超过上限（${limits.privateLimit} 个）`);
      }
    }

    const { count } = await tx.customer.updateMany({
      where: { tenantId: user.tenantId, id: { in: freeIds }, ownerId: null },
      data: { ownerId, assignedAt: now, poolEnteredAt: null, poolReason: null },
    });
    if (count !== freeIds.length) throw new Error("部分客户已被他人领取，请刷新后重试");
    // 同步归属该客户名下进行中商机
    await tx.opportunity.updateMany({
      where: { tenantId: user.tenantId, customerId: { in: freeIds }, stage: { kind: "OPEN" } },
      data: { ownerId },
    });
    await tx.activity.createMany({
      data: freeIds.map((id) => ({ tenantId: user.tenantId, customerId: id, type: "SYSTEM" as const, event, content, userId: user.id })),
    });
    return freeIds;
  });
}

async function auditCustomers(user: CurrentUser, ids: string[], action: string, summary: (name: string) => string) {
  if (!ids.length) return;
  const rows = await tenantDb(user.tenantId).customer.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  await audit(
    user,
    rows.map((r) => ({ action, entity: "customer", entityId: r.id, entityName: r.name, summary: summary(r.name) })),
  );
}

export async function claimCustomersAction(ids: string[]): Promise<ActionState> {
  const user = await requireUser();
  if (!can(user, "pool.claim")) return denied();
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: user.tenantId } });
  try {
    const claimedIds = await takeFromPool(user, ids, user.id, "claimed", "从公海领取了客户", {
      dailyLimit: tenant.poolDailyClaimLimit || undefined,
      dailyStart: dayRange(user.timezone).start,
      privateLimit: tenant.privateCustomerLimit || undefined,
      privateLabel: "私海客户",
    });
    await refreshPoolDue(user.tenantId, claimedIds);
    await auditCustomers(user, claimedIds, "claim", (name) => `从公海领取了客户「${name}」`);
    revalidateCustomers();
    return { ok: true, message: `已领取 ${claimedIds.length} 个客户` };
  } catch (e) {
    return denied((e as Error).message);
  }
}

export async function assignPoolCustomersAction(ids: string[], toUserId: string): Promise<ActionState> {
  const user = await requireUser();
  if (!can(user, "pool.assign")) return denied();
  const target = (await allMembers(user.tenantId)).find((m) => m.id === toUserId);
  if (!target) return denied("成员不存在或已停用");
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: user.tenantId } });
  try {
    const assignedIds = await takeFromPool(user, ids, toUserId, "assigned", `把公海客户分配给 ${target.name}`, {
      privateLimit: tenant.privateCustomerLimit || undefined,
      privateLabel: `${target.name} 的私海客户`,
    });
    await refreshPoolDue(user.tenantId, assignedIds);
    await auditCustomers(user, assignedIds, "assign", (name) => `把公海客户「${name}」分配给 ${target.name}`);
    revalidateCustomers();
    return { ok: true, message: `已分配 ${assignedIds.length} 个客户给 ${target.name}` };
  } catch (e) {
    return denied((e as Error).message);
  }
}

// ── 跟进记录 ──

const followSchema = z.object({
  customerId: z.string().min(1),
  opportunityId: opt,
  method: z.enum(["EMAIL", "PHONE", "WHATSAPP", "WECHAT", "MEETING", "VISIT", "OTHER"]),
  content: z.string().trim().min(1, "请填写跟进内容").max(5000),
  nextFollowAt: opt,
  createTask: z.string().optional(),
});

export async function addFollowUpAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = followSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fieldErrorsOf(parsed.error);
  const { customerId, opportunityId, method, content, nextFollowAt, createTask } = parsed.data;
  const found = await getCustomerForUser(user, customerId);
  if (!found?.access.edit) return denied("只有负责人（或其上级）可以写跟进");

  let validOppId: string | null = null;
  if (opportunityId) {
    const opp = await tenantDb(user.tenantId).opportunity.findFirst({
      where: { id: opportunityId, customerId },
      select: { id: true },
    });
    if (!opp) return denied("关联的商机不存在或不属于该客户");
    validOppId = opp.id;
  }

  const next = parseLocalInput(nextFollowAt, user.timezone);
  const now = new Date();
  await prisma.$transaction([
    prisma.activity.create({
      data: { tenantId: user.tenantId, customerId, opportunityId: validOppId, type: "FOLLOW_UP", method, content, userId: user.id },
    }),
    prisma.customer.updateMany({
      where: { tenantId: user.tenantId, id: customerId },
      data: { lastContactAt: now, lastFollowAt: now, ...(next ? { nextFollowAt: next } : {}) },
    }),
    ...(next && createTask
      ? [
          prisma.task.create({
            data: {
              tenantId: user.tenantId,
              title: `跟进 ${found.customer.name}`,
              dueAt: next,
              customerId,
              opportunityId: validOppId,
              ownerId: found.customer.ownerId ?? user.id,
              createdById: user.id,
            },
          }),
        ]
      : []),
  ]);
  await refreshPoolDue(user.tenantId, [customerId]);
  revalidateCustomers(customerId);
  revalidatePath("/schedule");
  return { ok: true, message: "已记录跟进" };
}

// ── 联系人 ──

const contactFormSchema = z.object({
  id: z.string().optional(),
  customerId: z.string().min(1),
  name: z.string().trim().min(1, "请填写姓名").max(100),
  nickname: opt,
  title: opt,
  email: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || null)
    .pipe(z.email({ message: "邮箱格式不正确" }).nullable()),
  phone: opt,
  whatsapp: opt,
  wechat: opt,
  remark: opt,
  isPrimary: z.string().optional().transform((v) => v === "on"),
});

export async function saveContactAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = contactFormSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fieldErrorsOf(parsed.error);
  const { id, customerId, ...data } = parsed.data;
  const found = await getCustomerForUser(user, customerId);
  if (!found?.access.edit) return denied();
  const db = tenantDb(user.tenantId);

  if (data.email) {
    const clash = await db.contact.findFirst({
      where: { email: { equals: data.email, mode: "insensitive" }, NOT: { customerId } },
      include: { customer: { select: { name: true } } },
    });
    if (clash) return { ok: false, fieldErrors: { email: [`该邮箱已是客户「${clash.customer.name}」的联系人`] } };
  }

  await prisma.$transaction(async (tx) => {
    if (data.isPrimary) {
      await tx.contact.updateMany({ where: { tenantId: user.tenantId, customerId }, data: { isPrimary: false } });
    }
    if (id) {
      await tx.contact.updateMany({ where: { tenantId: user.tenantId, id, customerId }, data });
    } else {
      await tx.contact.create({ data: { ...data, tenantId: user.tenantId, customerId } });
    }
    // 客户还没有域名时，用联系人的企业邮箱补上
    if (!found.customer.domain && extractDomain(data.email)) {
      await tx.customer.updateMany({
        where: { tenantId: user.tenantId, id: customerId },
        data: { domain: extractDomain(data.email) },
      });
    }
  });
  await audit(user, {
    action: id ? "update" : "create",
    entity: "contact",
    entityId: id ?? null,
    entityName: data.name,
    summary: `${id ? "修改" : "新增"}了客户「${found.customer.name}」的联系人 ${data.name}${data.email ? `（${data.email}）` : ""}`,
  });
  revalidateCustomers(customerId);
  return { ok: true, message: id ? "联系人已更新" : "已添加联系人" };
}

export async function deleteContactAction(id: string): Promise<ActionState> {
  const user = await requireUser();
  const contact = await tenantDb(user.tenantId).contact.findFirst({ where: { id } });
  if (!contact) return denied("联系人不存在");
  const found = await getCustomerForUser(user, contact.customerId);
  if (!found?.access.edit) return denied();
  await tenantDb(user.tenantId).contact.deleteMany({ where: { id } });
  await audit(user, {
    action: "delete",
    entity: "contact",
    entityId: id,
    entityName: contact.name,
    summary: `删除了客户「${found.customer.name}」的联系人 ${contact.name}${contact.email ? `（${contact.email}）` : ""}`,
  });
  revalidateCustomers(contact.customerId);
  return { ok: true, message: "联系人已删除" };
}

export async function hasPermission(p: Permission) {
  const user = await requireUser();
  return can(user, p);
}
