import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Pager } from "@/components/crm/customer-filters";
import { requireUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { cn } from "@/lib/utils";
import type { Prisma } from "@/generated/prisma/client";
import { BrowserPushBanner, NotificationHeaderActions, NotificationHistoryList } from "./notifications-client";

export const metadata: Metadata = { title: "通知中心" };

const PAGE = 40;

const TABS = [
  { key: "", label: "全部" },
  { key: "unread", label: "未读" },
  { key: "sequence_activated", label: "客户激活" },
  { key: "task_due", label: "跟进提醒" },
  { key: "approval", label: "审批通知" },
  { key: "payment_overdue", label: "逾期催款" },
  { key: "system", label: "系统与其他" },
] as const;

export default async function NotificationsPage({ searchParams }: PageProps<"/notifications">) {
  const user = await requireUser();
  const sp = await searchParams;
  const tab = typeof sp.tab === "string" ? sp.tab : "";
  const page = Math.max(1, Number(sp.page) || 1);

  const base: Prisma.NotificationWhereInput = { tenantId: user.tenantId, userId: user.id };
  const where: Prisma.NotificationWhereInput = {
    ...base,
    ...(tab === "unread"
      ? { readAt: null }
      : tab === "system"
        ? { type: { in: ["system", "pool_warn", "matrix_drop"] } }
        : tab
          ? { type: tab }
          : {}),
  };

  const [total, unreadCount, readCount, byType, rows] = await Promise.all([
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { ...base, readAt: null } }),
    prisma.notification.count({ where: { ...base, readAt: { not: null } } }),
    prisma.notification.groupBy({ by: ["type"], where: base, _count: true }),
    prisma.notification.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE,
      take: PAGE,
    }),
  ]);

  const allTotal = unreadCount + readCount;
  const typeCount = (t: string) => byType.find((g) => g.type === t)?._count ?? 0;
  const tabCount = (k: string) => {
    if (k === "") return allTotal;
    if (k === "unread") return unreadCount;
    if (k === "system") return typeCount("system") + typeCount("pool_warn") + typeCount("matrix_drop");
    return typeCount(k);
  };

  return (
    <>
      <PageHeader
        title="通知中心"
        description="完整保留所有站内通知历史，并支持通过浏览器后台推送实时触达（关闭页面也不错过）"
        actions={<NotificationHeaderActions hasUnread={unreadCount > 0} hasRead={readCount > 0} />}
      />

      <BrowserPushBanner />

      <section className="surface overflow-hidden">
        <nav aria-label="通知分类" className="flex gap-1 overflow-x-auto border-b border-border/70 px-3 py-2 [scrollbar-width:none]">
          {TABS.map((t) => {
            const n = tabCount(t.key);
            const active = tab === t.key;
            return (
              <Link
                key={t.key || "all"}
                href={t.key ? `/notifications?tab=${t.key}` : "/notifications"}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm",
                  active ? "bg-accent font-medium text-accent-foreground" : "text-foreground/80 hover:bg-muted",
                )}
              >
                {t.label}
                <span className="text-xs font-normal text-muted-foreground tabular-nums">{n}</span>
              </Link>
            );
          })}
        </nav>

        <NotificationHistoryList
          tz={user.timezone}
          rows={rows.map((r) => ({
            id: r.id,
            type: r.type,
            title: r.title,
            body: r.body,
            link: r.link,
            readAt: r.readAt?.toISOString() ?? null,
            pushedAt: r.pushedAt?.toISOString() ?? null,
            createdAt: r.createdAt.toISOString(),
          }))}
        />

        <Pager
          path="/notifications"
          filters={tab ? { tab } : {}}
          page={page}
          pages={Math.max(1, Math.ceil(total / PAGE))}
          total={total}
          className="mt-0 border-t border-border/70 px-5 py-3"
        />
      </section>
    </>
  );
}
