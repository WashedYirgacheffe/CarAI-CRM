import type { Metadata } from "next";
import { headers } from "next/headers";
import { PageHeader } from "@/components/page-header";
import { requirePermission } from "@/server/auth";
import { prisma, tenantDb } from "@/server/db";
import { MemberTable } from "./member-table";

export const metadata: Metadata = { title: "成员管理" };

export default async function MembersPage() {
  const user = await requirePermission("settings.org");
  const db = tenantDb(user.tenantId);
  const [tenant, members, departments, roles, h] = await Promise.all([
    prisma.tenant.findUniqueOrThrow({ where: { id: user.tenantId }, select: { cliEnabled: true } }),
    db.user.findMany({
      orderBy: [{ isOwner: "desc" }, { createdAt: "asc" }],
      include: { department: true, role: true },
    }),
    db.department.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
    db.role.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
    headers(),
  ]);

  const proto = h.get("x-forwarded-proto") || "https";
  const host = h.get("x-forwarded-host") || h.get("host") || "crm.caraicrm.com";
  const baseUrl = process.env.APP_URL?.replace(/\/+$/, "") || `${proto}://${host}`;

  return (
    <>
      <PageHeader
        title="成员管理"
        description={`共 ${members.length} 个账号，其中 ${members.filter((m) => m.status === "ACTIVE").length} 个在用；分配好角色后可直接生成 AI 一键接入提示词。`}
      />
      <MemberTable
        currentUserId={user.id}
        currentUserIsOwner={user.isOwner}
        baseUrl={baseUrl}
        cliEnabled={tenant.cliEnabled}
        departments={departments}
        roles={roles}
        members={members.map((m) => ({
          id: m.id,
          name: m.name,
          email: m.email,
          phone: m.phone,
          avatarUrl: m.avatarUrl,
          isOwner: m.isOwner,
          active: m.status === "ACTIVE",
          departmentId: m.departmentId,
          departmentName: m.department?.name ?? null,
          roleId: m.roleId,
          roleName: m.role.name,
          dataScope: m.role.dataScope,
          lastLoginAt: m.lastLoginAt?.toISOString() ?? null,
        }))}
      />
    </>
  );
}
