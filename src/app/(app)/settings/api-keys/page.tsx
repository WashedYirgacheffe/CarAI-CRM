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
  const isAdmin = user.isOwner || can(user, "settings.company");
  const db = tenantDb(user.tenantId);

  const [tenant, tokens, h] = await Promise.all([
    prisma.tenant.findUniqueOrThrow({ where: { id: user.tenantId }, select: { cliEnabled: true } }),
    db.apiToken.findMany({
      where: isAdmin ? {} : { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { user: { select: { name: true, email: true } } },
    }),
    headers(),
  ]);

  const proto = h.get("x-forwarded-proto") || "https";
  const host = h.get("x-forwarded-host") || h.get("host") || "crm.caraicrm.com";
  const baseUrl = process.env.APP_URL?.replace(/\/+$/, "") || `${proto}://${host}`;

  return (
    <>
      <PageHeader
        title="CLI 与外部 Agent 接入"
        description="使用 carcrm 命令行工具接入 WorkBuddy、Claude Code、Codex、GPT 等外部 AI Agent；外发消息与删除操作强制二次确认"
      />
      <ApiKeysClient
        baseUrl={baseUrl}
        cliEnabled={tenant.cliEnabled}
        isAdmin={isAdmin}
        currentUserId={user.id}
        tz={user.timezone}
        tokens={tokens.map((t) => ({
          id: t.id,
          name: t.name,
          prefix: t.prefix,
          ownerId: t.userId,
          ownerName: t.user.name,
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
