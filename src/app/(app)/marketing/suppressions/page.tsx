import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "@/components/icons";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requirePermission } from "@/server/auth";
import { tenantDb } from "@/server/db";
import { SuppressionManager } from "./suppression-manager";

export const metadata: Metadata = { title: "营销黑名单管理" };

export default async function MailSuppressionsPage() {
  const user = await requirePermission("mail.use");
  const rows = await tenantDb(user.tenantId).mailSuppression.findMany({
    orderBy: { createdAt: "desc" },
    take: 1000,
    select: { id: true, email: true, reason: true, createdAt: true },
  });

  return (
    <>
      <PageHeader
        title="营销黑名单管理"
        description="退订、退信或手动屏蔽的邮箱不会再收到营销序列开发信；如遇误判退信，可在此一键移除解封"
        actions={
          <Button variant="outline" asChild>
            <Link href="/marketing">
              <ChevronLeft /> 返回邮件营销
            </Link>
          </Button>
        }
      />
      <SuppressionManager
        tz={user.timezone}
        rows={rows.map((r) => ({
          id: r.id,
          email: r.email,
          reason: r.reason,
          createdAt: r.createdAt.toISOString(),
        }))}
      />
    </>
  );
}
