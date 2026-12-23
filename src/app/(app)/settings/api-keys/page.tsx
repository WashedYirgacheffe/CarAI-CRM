import type { Metadata } from "next";
import { headers } from "next/headers";
import { PageHeader } from "@/components/page-header";
import { can, requireUser } from "@/server/auth";
import { prisma, tenantDb } from "@/server/db";
import { ApiKeysClient } from "./api-keys-client";

export const metadata: Metadata = { title: "CLI 与 Agent 接入" };

function isTokenExpired(expiresAt: Date | null): boolean {
  return expiresAt !== null && expiresAt.getTime() < Date.now();
}

export default async function ApiKeysPage() {
  const user = await requireUser();
  const canToggleCli = user.isOwner || can(user, "settings.company");
  const canManageAll = canToggleCli || can(user, "settings.org");
  const db = tenantDb(user.tenantId);

  const [tenant, tokens, activeMembers, h] = await Promise.all([
    prisma.tenant.findUniqueOrThrow({ where: { id: user.tenantId }, select: { cliEnabled: true } }),
    db.apiToken.findMany({
      where: canManageAll ? {} : { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { user: { select: { name: true, email: true, role: { select: { name: true, dataScope: true } } } } },
    }),
    canManageAll
      ? db.user.findMany({
          where: { status: "ACTIVE" },
          orderBy: [{ isOwner: "desc" }, { createdAt: "asc" }],
          select: { id: true, name: true, email: true, isOwner: true, role: { select: { name: true, dataScope: true } } },
        })
      : [],
    headers(),
  ]);

  const proto = h.get("x-forwarded-proto") || "https";
  const host = h.get("x-forwarded-host") || h.get("host") || "crm.caraicrm.com";
  const baseUrl = process.env.APP_URL?.replace(/\/+$/, "") || `${proto}://${host}`;

  const assignableMembers = canManageAll
    ? activeMembers
        .filter((m) => !m.isOwner || user.isOwner)
        .map((m) => ({
          id: m.id,
          name: m.name,
          email: m.email,
          roleName: m.role.name,
          dataScope: m.role.dataScope,
          isOwner: m.isOwner,
        }))
    : [
        {
          id: user.id,
          name: user.name,
          email: user.email,
          roleName: user.roleName,
          dataScope: user.dataScope,
          isOwner: user.isOwner,
        },
      ];

  return (
    <>
      <PageHeader
        title="CLI 与外部 Agent 接入"
        description="复制一句话提示词发给 WorkBuddy、OpenClaw、Claude Code、Codex、GPT 等 AI 助手，即可自动安装并连接 carcrm；外发消息与删除操作强制二次确认"
      />
      <ApiKeysClient
        baseUrl={baseUrl}
        cliEnabled={tenant.cliEnabled}
        canToggleCli={canToggleCli}
        canManageAll={canManageAll}
        currentUserId={user.id}
        tz={user.timezone}
        assignableMembers={assignableMembers}
        tokens={tokens.map((t) => ({
          id: t.id,
          name: t.name,
          prefix: t.prefix,
          ownerId: t.userId,
          ownerName: t.user.name,
          ownerRoleName: t.user.role.name,
          readonly: t.scopes.length > 0,
          allowOutward: t.allowOutward,
          allowDelete: t.allowDelete,
          expiresAt: t.expiresAt?.toISOString() ?? null,
          expired: isTokenExpired(t.expiresAt),
          lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
          lastIp: t.lastIp,
          revokedAt: t.revokedAt?.toISOString() ?? null,
          createdAt: t.createdAt.toISOString(),
        }))}
      />
    </>
  );
}
