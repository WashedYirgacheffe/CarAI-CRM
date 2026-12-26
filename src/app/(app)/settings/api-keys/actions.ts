"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma, tenantDb } from "@/server/db";
import { can, requireUser } from "@/server/auth";
import { generateApiToken } from "@/server/api-tokens";
import { audit } from "@/server/audit";
import type { ActionState } from "@/lib/action";

const READONLY_SCOPES = [
  "customer.view",
  "pool.view",
  "lead.view",
  "opportunity.view",
  "product.view",
  "quotation.view",
  "order.view",
  "report.view",
  "mail.use",
  "whatsapp.use",
  "ai.use",
];

const createSchema = z.object({
  name: z.string().trim().min(1, "请填写令牌名称").max(60),
  preset: z.enum(["full", "standard", "readonly"]).default("standard"),
  expiresDays: z.coerce.number().int().min(0).max(3650).default(90),
  allowOutward: z.boolean().default(true),
  allowDelete: z.boolean().default(false),
  targetUserId: z.string().trim().optional(),
});

export type CreatedApiTokenPayload = {
  rawToken: string;
  tokenName: string;
  memberId: string;
  memberName: string;
  memberEmail: string;
  roleName: string;
  dataScope: string;
  readonly: boolean;
  allowOutward: boolean;
  allowDelete: boolean;
};

export async function createApiTokenAction(input: {
  name: string;
  preset: "full" | "standard" | "readonly";
  expiresDays: number;
  allowOutward: boolean;
  allowDelete: boolean;
  targetUserId?: string;
}): Promise<ActionState & Partial<CreatedApiTokenPayload>> {
  const user = await requireUser();
  const tenant = await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { cliEnabled: true } });
  if (!tenant?.cliEnabled) return { ok: false, message: "企业管理员已关闭 CLI / 外部 Agent 接入功能" };

  const parsed = createSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "参数不正确" };
  }
  const d = parsed.data;

  // 默认给自己签发；管理员（主账号 / 成员管理 / 企业设置权限）可为已分配好角色的任意在用成员签发
  let targetUserId = user.id;
  let targetName = user.name;
  let targetEmail = user.email;
  let targetRoleName = user.roleName;
  let targetDataScope: string = user.dataScope;

  if (d.targetUserId && d.targetUserId !== user.id) {
    const canAssignOthers = user.isOwner || can(user, "settings.org") || can(user, "settings.company");
    if (!canAssignOthers) {
      return { ok: false, message: "仅管理员可为其他成员生成 CLI / Agent 访问令牌" };
    }
    const target = await tenantDb(user.tenantId).user.findFirst({
      where: { id: d.targetUserId },
      include: { role: { select: { name: true, dataScope: true, permissions: true } } },
    });
    if (!target) return { ok: false, message: "目标成员不存在" };
    if (target.status !== "ACTIVE") return { ok: false, message: "该成员账号已停用，无法签发访问令牌" };
    if (target.isOwner && !user.isOwner) {
      return { ok: false, message: "只有主账号本人可为主账号生成访问令牌" };
    }
    if (!user.isOwner) {
      const scopeRank: Record<string, number> = { SELF: 1, DEPARTMENT: 2, ALL: 3 };
      const actorPerms = new Set<string>(user.permissions);
      const targetPerms = target.role.permissions;
      if (
        (scopeRank[target.role.dataScope] ?? 0) > (scopeRank[user.dataScope] ?? 0) ||
        targetPerms.some((p) => !actorPerms.has(p))
      ) {
        return { ok: false, message: "不能为权限或数据范围高于自己的成员签发访问令牌" };
      }
    }
    targetUserId = target.id;
    targetName = target.name;
    targetEmail = target.email;
    targetRoleName = target.role.name;
    targetDataScope = target.role.dataScope;
  }

  const activeCount = await prisma.apiToken.count({
    where: { tenantId: user.tenantId, userId: targetUserId, revokedAt: null },
  });
  if (activeCount >= 20) {
    return { ok: false, message: `账号「${targetName}」最多保留 20 个有效令牌，请先吊销不再使用的旧令牌` };
  }

  const { raw, hash, prefix } = generateApiToken();
  const isReadonly = d.preset === "readonly";
  const scopes = isReadonly ? READONLY_SCOPES : [];
  const allowOutward = isReadonly ? false : d.allowOutward;
  const allowDelete = isReadonly ? false : d.allowDelete;
  const expiresAt = d.expiresDays > 0 ? new Date(Date.now() + d.expiresDays * 86_400_000) : null;

  await prisma.apiToken.create({
    data: {
      id: hash,
      tenantId: user.tenantId,
      userId: targetUserId,
      name: d.name,
      prefix,
      scopes,
      readonly: isReadonly,
      allowOutward,
      allowDelete,
      expiresAt,
    },
  });

  const forOther = targetUserId !== user.id;
  await audit(user, {
    action: "create",
    entity: "settings",
    entityName: `CLI 令牌「${d.name}」`,
    summary: forOther
      ? `为成员「${targetName}（${targetRoleName}）」创建了 CLI / Agent 访问令牌「${d.name}」（${prefix}…）`
      : `创建了 CLI / Agent 访问令牌「${d.name}」（${prefix}…）`,
    detail: { targetUserId, targetRoleName, preset: d.preset, allowOutward, allowDelete, expiresDays: d.expiresDays },
  });

  revalidatePath("/settings/api-keys");
  revalidatePath("/settings/members");
  revalidatePath("/settings/roles");
  return {
    ok: true,
    message: forOther ? `已为「${targetName}（${targetRoleName}）」生成访问令牌` : "令牌已创建，可直接复制一句话提示词发给 AI",
    rawToken: raw,
    tokenName: d.name,
    memberId: targetUserId,
    memberName: targetName,
    memberEmail: targetEmail,
    roleName: targetRoleName,
    dataScope: targetDataScope,
    readonly: isReadonly,
    allowOutward,
    allowDelete,
  };
}

export async function revokeApiTokenAction(id: string): Promise<ActionState> {
  const user = await requireUser();
  const canManageAll = user.isOwner || can(user, "settings.company") || can(user, "settings.org");
  const row = await tenantDb(user.tenantId).apiToken.findFirst({
    where: { id, ...(canManageAll ? {} : { userId: user.id }) },
  });
  if (!row) return { ok: false, message: "令牌不存在或无权操作" };
  if (row.revokedAt) return { ok: true, message: "该令牌已吊销" };

  await prisma.apiToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
  await audit(user, {
    action: "delete",
    entity: "settings",
    entityName: `CLI 令牌「${row.name}」`,
    summary: `吊销了 CLI / Agent 访问令牌「${row.name}」（${row.prefix}…）`,
  });
  revalidatePath("/settings/api-keys");
  return { ok: true, message: `已吊销令牌「${row.name}」` };
}

export async function toggleTenantCliAction(enabled: boolean): Promise<ActionState> {
  const user = await requireUser();
  if (!user.isOwner && !can(user, "settings.company")) {
    return { ok: false, message: "仅企业管理员可修改此开关" };
  }
  await prisma.tenant.update({ where: { id: user.tenantId }, data: { cliEnabled: enabled } });
  await audit(user, {
    action: "update",
    entity: "settings",
    entityName: "CLI 接入总开关",
    summary: enabled ? "开启了企业 CLI / 外部 Agent 接入" : "关闭了企业 CLI / 外部 Agent 接入",
  });
  revalidatePath("/settings/api-keys");
  revalidatePath("/settings/members");
  revalidatePath("/settings/roles");
  return { ok: true, message: enabled ? "已开启 CLI 接入" : "已暂停全企业 CLI 接入" };
}
