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
});

export async function createApiTokenAction(input: {
  name: string;
  preset: "full" | "standard" | "readonly";
  expiresDays: number;
  allowOutward: boolean;
  allowDelete: boolean;
}): Promise<ActionState & { rawToken?: string; tokenName?: string }> {
  const user = await requireUser();
  const tenant = await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { cliEnabled: true } });
  if (!tenant?.cliEnabled) return { ok: false, message: "企业管理员已关闭 CLI / 外部 Agent 接入功能" };

  const parsed = createSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "参数不正确" };
  }
  const d = parsed.data;
  const activeCount = await prisma.apiToken.count({
    where: { tenantId: user.tenantId, userId: user.id, revokedAt: null },
  });
  if (activeCount >= 20) {
    return { ok: false, message: "每个账号最多保留 20 个有效令牌，请先吊销不再使用的旧令牌" };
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
      userId: user.id,
      name: d.name,
      prefix,
      scopes,
      allowOutward,
      allowDelete,
      expiresAt,
    },
  });

  await audit(user, {
    action: "create",
    entity: "settings",
    entityName: `CLI 令牌「${d.name}」`,
    summary: `创建了 CLI / Agent 访问令牌「${d.name}」（${prefix}…）`,
    detail: { preset: d.preset, allowOutward, allowDelete, expiresDays: d.expiresDays },
  });

  revalidatePath("/settings/api-keys");
  return { ok: true, message: "令牌已创建，请立即复制保存（离开后不再显示明文）", rawToken: raw, tokenName: d.name };
}

export async function revokeApiTokenAction(id: string): Promise<ActionState> {
  const user = await requireUser();
  const canManageAll = user.isOwner || can(user, "settings.company");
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
  return { ok: true, message: enabled ? "已开启 CLI 接入" : "已暂停全企业 CLI 接入" };
}
