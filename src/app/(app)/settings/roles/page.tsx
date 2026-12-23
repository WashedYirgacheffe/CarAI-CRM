import type { Metadata } from "next";
import { headers } from "next/headers";
import { PageHeader } from "@/components/page-header";
import { can, requirePermission } from "@/server/auth";
import { prisma, tenantDb } from "@/server/db";
import { RoleEditor } from "./role-editor";

export const metadata: Metadata = { title: "角色权限" };

export default async function RolesPage() {
  const user = await requirePermission("settings.role");
  const canIssueForMembers = user.isOwner || can(user, "settings.org") || can(user, "settings.company");
  const [tenant, roles, h] = await Promise.all([
    prisma.tenant.findUniqueOrThrow({ where: { id: user.tenantId }, select: { cliEnabled: true } }),
    tenantDb(user.tenantId).role.findMany({
      orderBy: { createdAt: "asc" },
      include: {
        _count: { select: { users: true } },
        users: {
          where: { status: "ACTIVE" },
          orderBy: [{ isOwner: "desc" }, { createdAt: "asc" }],
          select: { id: true, name: true, email: true, isOwner: true },
        },
      },
    }),
    headers(),
  ]);

  const proto = h.get("x-forwarded-proto") || "https";
  const host = h.get("x-forwarded-host") || h.get("host") || "crm.caraicrm.com";
  const baseUrl = process.env.APP_URL?.replace(/\/+$/, "") || `${proto}://${host}`;

  return (
    <>
      <PageHeader title="角色权限" description="功能权限决定能用哪些菜单和操作，数据范围决定能看到谁的数据；配好角色后可直接为角色成员生成 AI 一键接入提示词。" />
      <RoleEditor
        baseUrl={baseUrl}
        cliEnabled={tenant.cliEnabled}
        canIssueForMembers={canIssueForMembers}
        currentUserId={user.id}
        currentUserIsOwner={user.isOwner}
        roles={roles.map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description,
          systemKey: r.systemKey,
          dataScope: r.dataScope,
          permissions: r.permissions,
          members: r._count.users,
          activeUsers: r.users,
        }))}
      />
    </>
  );
}
