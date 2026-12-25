import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "@/components/icons";
import { PageHeader } from "@/components/page-header";
import { InsightCard, InsightRow } from "@/components/crm/insights";
import { StatusBadge } from "@/components/crm/bits";
import { Funnel, Meter } from "@/components/dashboard/viz";
import { Pager } from "@/components/crm/customer-filters";
import { requirePermission } from "@/server/auth";
import { prisma, tenantDb } from "@/server/db";
import { inScope } from "@/server/scope";
import { sequenceStats } from "@/server/sequences";
import { cn } from "@/lib/utils";
import { ENROLLMENT_STATUS } from "@/lib/sequences";
import type { EnrollmentStatus, Prisma } from "@/generated/prisma/client";
import { notFound } from "next/navigation";
import { SequenceActions } from "./sequence-actions";
import { RecipientTable } from "./recipient-table";

export const metadata: Metadata = { title: "营销序列" };

const PAGE = 50;
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");

type ReachFilter = "reached" | "opened" | "unopened";
const REACH_FILTERS = new Set<ReachFilter>(["reached", "opened", "unopened"]);

export default async function SequencePage({ params, searchParams }: PageProps<"/marketing/[id]">) {
  const user = await requirePermission("mail.use");
  const { id } = await params;
  const sp = await searchParams;
  const db = tenantDb(user.tenantId);
  const seq = await db.mailSequence.findFirst({
    where: { id },
    include: { steps: { orderBy: { sort: "asc" } }, account: { select: { email: true } } },
  });
  if (!seq || !(await inScope(user, seq.ownerId))) notFound();

  const filter = typeof sp.filter === "string" && REACH_FILTERS.has(sp.filter as ReachFilter) ? (sp.filter as ReachFilter) : undefined;
  const status = !filter && typeof sp.status === "string" && sp.status in ENROLLMENT_STATUS ? (sp.status as EnrollmentStatus) : undefined;
  const page = Math.max(1, Number(sp.page) || 1);

  const where: Prisma.MailEnrollmentWhereInput = {
    sequenceId: id,
    ...(status ? { status } : {}),
    ...(filter === "reached" ? { sentCount: { gt: 0 }, status: { notIn: ["BOUNCED", "FAILED"] } } : {}),
    ...(filter === "opened" ? { sentCount: { gt: 0 }, status: { notIn: ["BOUNCED", "FAILED"] }, openedAt: { not: null } } : {}),
    ...(filter === "unopened"
      ? { sentCount: { gt: 0 }, status: { notIn: ["BOUNCED", "FAILED", "REPLIED"] }, openedAt: null }
      : {}),
  };

  const [stats, counts, total, rows, msgs] = await Promise.all([
    sequenceStats(user.tenantId, [id]).then((m) => m.get(id)),
    prisma.mailEnrollment.groupBy({ by: ["status"], where: { sequenceId: id }, _count: true }),
    prisma.mailEnrollment.count({ where }),
    prisma.mailEnrollment.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { email: "asc" }],
      skip: (page - 1) * PAGE,
      take: PAGE,
      include: { messages: { orderBy: { date: "desc" }, take: 1, select: { id: true, openCount: true, clickCount: true, lastOpenAt: true } } },
    }),
    // 每一步的发出 / 打开：按收件人收到的先后顺序算第几封
    prisma.mailMessage.findMany({
      where: { enrollment: { sequenceId: id } },
      orderBy: { date: "asc" },
      select: { enrollmentId: true, openCount: true, clickCount: true },
    }),
  ]);
  const s = stats ?? {
    sent: 0,
    opened: 0,
    clicked: 0,
    bounced: 0,
    recipients: 0,
    reached: 0,
    openedRecipients: 0,
    unopenedRecipients: 0,
    active: 0,
    replied: 0,
    abandoned: 0,
    unsubscribed: 0,
  };
  const countOf = (k: string) => counts.find((c) => c.status === k)?._count ?? 0;
  const seen = new Map<string, number>();
  const perStep = seq.steps.map(() => ({ sent: 0, opened: 0 }));
  for (const m of msgs) {
    const i = seen.get(m.enrollmentId!) ?? 0;
    seen.set(m.enrollmentId!, i + 1);
    const bucket = seq.steps.length ? i % seq.steps.length : i;
    if (perStep[bucket]) {
      perStep[bucket].sent++;
      if (m.openCount > 0) perStep[bucket].opened++;
    }
  }

  type TabItem = { key: string; href: string; label: string; n: number; active: boolean };
  const tabs: TabItem[] = [
    { key: "all", href: `/marketing/${id}`, label: "全部", n: s.recipients, active: !filter && !status },
    { key: "reached", href: `/marketing/${id}?filter=reached`, label: "已触达", n: s.reached, active: filter === "reached" },
    { key: "opened", href: `/marketing/${id}?filter=opened`, label: "已打开", n: s.openedRecipients, active: filter === "opened" },
    { key: "unopened", href: `/marketing/${id}?filter=unopened`, label: "未打开", n: s.unopenedRecipients, active: filter === "unopened" },
    { key: "REPLIED", href: `/marketing/${id}?status=REPLIED`, label: "已回复（激活）", n: countOf("REPLIED"), active: status === "REPLIED" },
    ...Object.entries(ENROLLMENT_STATUS)
      .filter(([k]) => k !== "REPLIED")
      .map(([k, v]) => ({
        key: k,
        href: `/marketing/${id}?status=${k}`,
        label: v.label,
        n: countOf(k),
        active: status === k,
      }))
      .filter((t) => t.n > 0 || t.key === "ACTIVE"),
  ];

  return (
    <>
      <Link href="/marketing" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-primary">
        <ChevronLeft className="size-4" /> 邮件营销
      </Link>
      <PageHeader
        title={seq.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {seq.status === "ACTIVE" ? <StatusBadge name="发送中" color="emerald" /> : <StatusBadge name="已暂停" color="amber" />}
            {seq.unopenedFallback && (
              <StatusBadge name={`未打开每 ${seq.unopenedDelayDays} 天唤醒 · 满 ${seq.unopenedMaxSends} 次放弃`} color="blue" />
            )}
            <span>
              {seq.steps.length} 封主题 · {seq.account.email} · 每天最多 {seq.dailyLimit} 封{seq.workHours ? " · 仅工作时间" : ""}
              {seq.stopOnReply ? " · 回复即停并提醒激活" : ""}
            </span>
          </span>
        }
        actions={<SequenceActions id={seq.id} active={seq.status === "ACTIVE"} />}
      />

      <InsightRow>
        <InsightCard title="触达进度" value={`${s.reached} 人`} hint={`共 ${s.recipients} 位收件人 · 已发出 ${s.sent} 封 · ${s.active} 位进行中`}>
          <Meter value={s.reached} max={s.recipients} label="已触达（发出且未退信）占比" />
          <p className="mt-2 text-xs text-muted-foreground">
            已打开 {s.openedRecipients} 人 · 未打开 {s.unopenedRecipients} 人{s.abandoned ? ` · 已放弃 ${s.abandoned} 人` : ""}
          </p>
        </InsightCard>
        <InsightCard title="已触达转化漏斗" hint="按收件人统计：触达 → 打开 → 回复激活">
          <Funnel
            steps={[
              { label: "已触达", value: s.reached },
              { label: "已打开", value: s.openedRecipients },
              { label: "未打开", value: s.unopenedRecipients },
              { label: "已回复（激活）", value: s.replied },
            ]}
          />
        </InsightCard>
        <InsightCard title="每封主题打开率" hint="第几封 · 发出数 · 打开率">
          <ul className="flex max-h-36 flex-col gap-2 overflow-y-auto text-xs">
            {perStep.map((p, i) => (
              <li key={i} className="grid grid-cols-[3.5rem_1fr_3.5rem] items-center gap-2 tabular-nums">
                <span className="text-muted-foreground">主题 {i + 1}</span>
                <span className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full bg-[var(--chart-1)]" style={{ width: p.sent ? `${(p.opened / p.sent) * 100}%` : 0 }} />
                </span>
                <span className="text-right">
                  {pct(p.opened, p.sent)}
                  <span className="text-muted-foreground"> /{p.sent}</span>
                </span>
              </li>
            ))}
          </ul>
        </InsightCard>
        <InsightCard title="退信 / 退订 / 放弃" value={`${s.bounced} / ${s.unsubscribed} / ${s.abandoned}`} hint={`退信率 ${pct(s.bounced, s.sent)}，超过 5% 建议清理名单`}>
          <Meter value={s.bounced} max={s.sent} tone="var(--destructive)" label="退信率" />
        </InsightCard>
      </InsightRow>

      <section className="surface overflow-hidden">
        <nav aria-label="收件人状态" className="flex gap-1 overflow-x-auto border-b border-border/70 px-3 py-2 [scrollbar-width:none]">
          {tabs.map((t) => (
            <Link
              key={t.key}
              href={t.href}
              className={cn(
                "flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors",
                t.active ? "bg-accent text-accent-foreground" : "text-foreground/80 hover:bg-muted",
              )}
            >
              {t.label}
              <span className="text-xs font-normal text-muted-foreground tabular-nums">{t.n}</span>
            </Link>
          ))}
        </nav>
        <RecipientTable
          sequenceId={id}
          totalSteps={seq.steps.length}
          unopenedFallback={seq.unopenedFallback}
          unopenedDelayDays={seq.unopenedDelayDays}
          unopenedMaxSends={seq.unopenedMaxSends}
          tz={user.timezone}
          rows={rows.map((e) => ({
            id: e.id,
            email: e.email,
            name: e.name,
            company: e.company,
            country: e.country,
            customerId: e.customerId,
            status: e.status,
            step: e.step,
            sentCount: e.sentCount,
            openedAt: e.openedAt?.toISOString() ?? null,
            nextAt: e.nextAt?.toISOString() ?? null,
            lastSentAt: e.lastSentAt?.toISOString() ?? null,
            error: e.error,
            lastMessageId: e.messages[0]?.id ?? null,
            opens: e.messages[0]?.openCount ?? 0,
            clicks: e.messages[0]?.clickCount ?? 0,
          }))}
        />
        <Pager
          path={`/marketing/${id}`}
          filters={{ ...(status ? { status } : {}), ...(filter ? { filter } : {}) }}
          page={page}
          pages={Math.max(1, Math.ceil(total / PAGE))}
          total={total}
          className="mt-0 border-t border-border/70 px-5 py-3"
        />
      </section>
    </>
  );
}
