import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { Search } from "@/components/icons";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DesktopOnly, MobileCard, MobileList, MobileMeta } from "@/components/crm/mobile-list";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClickableTableRow, RowChevronCell, RowChevronHead } from "@/components/crm/clickable-row";
import { StatusBadge } from "@/components/crm/bits";
import { Pager } from "@/components/crm/customer-filters";
import { requirePermission } from "@/server/auth";
import { tenantDb } from "@/server/db";
import { docScopeWhere } from "@/server/documents";
import type { Prisma } from "@/generated/prisma/client";
import { formatDate, parseLocalInput } from "@/lib/crm";
import { ORDER_NOT_COUNTED, dateInput, formatAmount, orderStatus, round2 } from "@/lib/docs";
import { cn } from "@/lib/utils";
import { InsightCard, InsightRow } from "@/components/crm/insights";
import { Breakdown, Meter, MiniColumns } from "@/components/dashboard/viz";
import { RAMP, monthKeys, monthLabel, sumByMonth, yuan } from "@/lib/viz";
import { AGING_BUCKETS, agingBucket, allocatePlans } from "@/lib/receivables";

export const metadata: Metadata = { title: "回款" };

const PAGE_SIZE = 20;
/** 未到期 → 逾期越久越红；最后一档「未设计划」用灰 */
const AGING_COLORS = [RAMP[0], "#ecc76e", "#dc9047", "#cd5934", "#b02d2a", RAMP[1]];
const TABS = [
  { key: "records", label: "收款记录" },
  { key: "due", label: "待收款订单" },
  { key: "aging", label: "应收账龄" },
] as const;

export default async function PaymentsPage({ searchParams }: PageProps<"/payments">) {
  const user = await requirePermission("order.view");
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const tab = TABS.find((t) => t.key === str("tab"))?.key ?? "records";
  const q = str("q");
  const page = Math.max(1, Number(str("page")) || 1);
  const tz = user.timezone;
  const db = tenantDb(user.tenantId);
  const scope = await docScopeWhere(user);

  const today = dateInput(tz);
  const monthStart = parseLocalInput(`${today.slice(0, 8)}01T00:00`, tz)!;
  const yearStart = parseLocalInput(`${today.slice(0, 4)}-01-01T00:00`, tz)!;
  const months = monthKeys(tz, 12);
  const since12 = parseLocalInput(`${months[0]}-01T00:00`, tz)!;
  const paySince = since12 < yearStart ? since12 : yearStart;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(str("from")) ? str("from") : "";
  const to = /^\d{4}-\d{2}-\d{2}$/.test(str("to")) ? str("to") : "";
  const contains = { contains: q, mode: "insensitive" as const };
  const orderMatch: Prisma.OrderWhereInput = q ? { OR: [{ no: contains }, { buyerName: contains }, { customer: { name: contains } }] } : {};

  // 收款记录
  const payWhere: Prisma.OrderPaymentWhereInput = {
    order: { ...scope, ...orderMatch },
    ...(from || to
      ? {
          receivedAt: {
            ...(from ? { gte: parseLocalInput(`${from}T00:00`, tz)! } : {}),
            ...(to ? { lt: new Date(parseLocalInput(`${to}T00:00`, tz)!.getTime() + 86_400_000) } : {}),
          },
        }
      : {}),
  };
  // 待收款：计业绩的订单里还有未收金额的
  const dueWhere: Prisma.OrderWhereInput = { ...scope, ...orderMatch, status: { notIn: [...ORDER_NOT_COUNTED] } };

  const [payTotal, payRows, yearPays, live] = await Promise.all([
    tab === "records" ? db.orderPayment.count({ where: payWhere }) : 0,
    tab === "records"
      ? db.orderPayment.findMany({
          where: payWhere,
          orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }],
          skip: (page - 1) * PAGE_SIZE,
          take: PAGE_SIZE,
          include: {
            order: {
              select: {
                id: true,
                no: true,
                currency: true,
                buyerName: true,
                customer: { select: { id: true, name: true } },
                owner: { select: { name: true } },
              },
            },
          },
        })
      : [],
    db.orderPayment.findMany({
      where: { order: { ...scope, status: { notIn: [...ORDER_NOT_COUNTED] } }, receivedAt: { gte: paySince } },
      select: { amount: true, receivedAt: true, order: { select: { exchangeRate: true } } },
      take: 20000,
    }),
    db.order.findMany({
      where: dueWhere,
      orderBy: [{ orderDate: "asc" }],
      select: {
        id: true,
        no: true,
        status: true,
        currency: true,
        total: true,
        paidAmount: true,
        exchangeRate: true,
        orderDate: true,
        deliveryDate: true,
        customer: { select: { id: true, name: true } },
        owner: { select: { name: true } },
        plans: { orderBy: [{ dueDate: "asc" }, { sort: "asc" }], select: { id: true, label: true, amount: true, dueDate: true } },
      },
      take: 5000,
    }),
  ]);

  const cnyOf = (amount: unknown, rate: unknown) => Number(String(amount)) * Number(String(rate));
  const monthIn = round2(yearPays.filter((p) => p.receivedAt >= monthStart).reduce((s, p) => s + cnyOf(p.amount, p.order.exchangeRate), 0));
  const yearIn = round2(yearPays.filter((p) => p.receivedAt >= yearStart).reduce((s, p) => s + cnyOf(p.amount, p.order.exchangeRate), 0));
  const monthlyIn = sumByMonth(
    months,
    yearPays,
    (p) => p.receivedAt,
    (p) => cnyOf(p.amount, p.order.exchangeRate),
    tz,
  );
  const dueOrders = live.map((o) => ({ ...o, due: round2(Number(o.total) - Number(o.paidAmount)) })).filter((o) => o.due > 0);
  const dueCny = round2(dueOrders.reduce((s, o) => s + o.due * Number(o.exchangeRate), 0));
  const liveTotal = live.reduce((n, o) => n + cnyOf(o.total, o.exchangeRate), 0);
  // 账龄：有收款计划的按每期到期日算逾期天数；没设计划的单独一栏
  const todayDate = parseLocalInput(`${today}T00:00`, tz)!;
  const AGING = [...AGING_BUCKETS.map((b) => ({ label: b.label })), { label: "未设计划" }];
  const aging = AGING.map(() => 0);
  type Installment = {
    key: string;
    order: (typeof dueOrders)[number];
    label: string;
    dueDate: Date | null;
    due: number;
    overdueDays: number;
  };
  const installments: Installment[] = [];
  const byCustomerDue = new Map<string, { label: string; value: number; href?: string }>();
  for (const o of dueOrders) {
    const v = o.due * Number(o.exchangeRate);
    if (o.plans.length) {
      const sched = allocatePlans(
        o.plans.map((p) => ({ id: p.id, label: p.label, amount: Number(p.amount), dueDate: p.dueDate })),
        Number(o.paidAmount),
        todayDate,
      );
      let planned = 0;
      let remainingCap = o.due;
      for (const p of sched.filter((x) => x.due > 0)) {
        if (remainingCap <= 0) break;
        const cappedDue = round2(Math.min(p.due, remainingCap));
        if (cappedDue <= 0) break;
        remainingCap = round2(remainingCap - cappedDue);
        planned = round2(planned + cappedDue);
        aging[agingBucket(p.overdueDays)] += cappedDue * Number(o.exchangeRate);
        installments.push({ key: p.id, order: o, label: p.label, dueDate: p.dueDate, due: cappedDue, overdueDays: p.overdueDays });
      }
      // 计划合计比订单金额少：差额算进「未设计划」
      const rest = round2(o.due - planned);
      if (rest > 0) {
        aging[AGING.length - 1] += rest * Number(o.exchangeRate);
        installments.push({ key: `${o.id}-rest`, order: o, label: "计划外余款", dueDate: null, due: rest, overdueDays: 0 });
      }
    } else {
      aging[AGING.length - 1] += v;
      installments.push({ key: o.id, order: o, label: "未设收款计划", dueDate: null, due: o.due, overdueDays: 0 });
    }
    const key = o.customer?.id ?? o.no;
    const row = byCustomerDue.get(key) ?? {
      label: o.customer?.name ?? o.no,
      value: 0,
      href: o.customer ? `/customers/${o.customer.id}` : `/orders/${o.id}`,
    };
    row.value += v;
    byCustomerDue.set(key, row);
  }
  const dueSlice = dueOrders.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  // 账龄列表：逾期最久的在前，然后是快到期的，最后是没设计划的
  installments.sort(
    (a, b) =>
      b.overdueDays - a.overdueDays ||
      (a.dueDate ? a.dueDate.getTime() : Infinity) - (b.dueDate ? b.dueDate.getTime() : Infinity) ||
      b.due * Number(b.order.exchangeRate) - a.due * Number(a.order.exchangeRate),
  );
  const instSlice = installments.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const overdueCny = round2(aging.slice(1, AGING_BUCKETS.length).reduce((s, v) => s + v, 0));
  const total = tab === "records" ? payTotal : tab === "due" ? dueOrders.length : installments.length;

  const tabHref = (k: string) => {
    const p = new URLSearchParams();
    if (k !== "records") p.set("tab", k);
    if (q) p.set("q", q);
    return `/payments${p.size ? `?${p}` : ""}`;
  };

  return (
    <>
      <PageHeader title="回款" />
      <InsightRow>
        <InsightCard title="本月回款" value={yuan(monthIn)} hint={`${today.slice(0, 4)} 年至今 ${yuan(yearIn)}`}>
          <MiniColumns data={monthlyIn.map((v, i) => ({ label: monthLabel(months[i]), value: v }))} money empty="近 12 个月没有收款" />
        </InsightCard>
        <InsightCard
          title="待收款"
          value={yuan(dueCny)}
          hint={`${dueOrders.length} 个订单未收齐`}
          action={{ href: "/payments?tab=due", label: "查看" }}
        >
          <Meter value={liveTotal - dueCny} max={liveTotal} tone="var(--chart-2)" label="已收占订单额" />
          <p className="mt-2 flex flex-wrap gap-x-2.5 text-xs text-muted-foreground tabular-nums">
            <span>
              已收 <span className="font-medium text-foreground">{liveTotal ? Math.round(((liveTotal - dueCny) / liveTotal) * 100) : 0}%</span>
            </span>
            <span>订单额 {yuan(liveTotal)}</span>
          </p>
        </InsightCard>
        <InsightCard
          title="应收账龄"
          value={yuan(overdueCny)}
          hint="已逾期未收（按收款计划到期日）"
          action={{ href: "/payments?tab=aging", label: "明细" }}
        >
          <Breakdown sort={false} money parts={AGING.map((a, i) => ({ label: a.label, value: aging[i], color: AGING_COLORS[i] }))} empty="没有待收款" />
        </InsightCard>
        <InsightCard title="待收最多的客户" hint="折人民币">
          <Breakdown parts={[...byCustomerDue.values()]} money max={4} empty="没有待收款" />
        </InsightCard>
      </InsightRow>
      <div className="surface">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border/70 px-3 py-3 md:px-4">
          <nav aria-label="回款视图" className="inline-flex shrink-0 items-center rounded-full bg-muted p-0.5 ring-1 ring-border/60">
            {TABS.map((t) => (
              <Link
                key={t.key}
                href={tabHref(t.key)}
                aria-current={tab === t.key ? "page" : undefined}
                className={cn(
                  "inline-flex h-7 items-center rounded-[10px] px-3.5 text-sm font-medium transition-colors",
                  tab === t.key ? "bg-brand-soft text-brand-ink" : "text-foreground/60 hover:text-foreground",
                )}
              >
                {t.label}
              </Link>
            ))}
          </nav>

          <Form action="/payments" className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-1">
            {tab !== "records" && <input type="hidden" name="tab" value={tab} />}
            <div className="relative w-full sm:w-56">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input name="q" defaultValue={q} placeholder="订单号 / 客户" className="h-8 pl-8" />
            </div>
            {tab === "records" && (
              <>
                <Input type="date" name="from" defaultValue={from} className="h-8 w-auto" aria-label="开始日期" />
                <span className="text-sm text-muted-foreground">至</span>
                <Input type="date" name="to" defaultValue={to} className="h-8 w-auto" aria-label="结束日期" />
              </>
            )}
            <Button type="submit" size="sm" variant="secondary">
              查询
            </Button>
            {(q || from || to) && (
              <Button size="sm" variant="ghost" asChild>
                <Link href={tab === "records" ? "/payments" : `/payments?tab=${tab}`}>清空筛选</Link>
              </Button>
            )}
          </Form>
        </div>

        <MobileList
          empty={
            tab === "records"
              ? q || from || to
                ? "没有符合条件的收款记录"
                : "还没有收款记录，在订单详情页登记收款后会出现在这里"
              : tab === "aging"
                ? "没有应收款"
                : "没有待收款的订单"
          }
        >
          {tab === "aging"
            ? instSlice.map((it) => (
                <MobileCard
                  key={it.key}
                  href={`/orders/${it.order.id}`}
                  title={it.order.customer.name}
                  sub={
                    <span className="flex items-center gap-2 tabular-nums">
                      <span className="shrink-0">{it.order.no}</span>
                      <span className="truncate">{it.label}</span>
                    </span>
                  }
                  aside={<AgingTag days={it.overdueDays} dueDate={it.dueDate} />}
                >
                  <MobileMeta
                    items={[
                      ["欠款", formatAmount(it.due, it.order.currency), "font-medium text-amber-700"],
                      ["到期", it.dueDate ? formatDate(it.dueDate, tz) : "—"],
                      ["负责人", it.order.owner?.name ?? "—"],
                    ]}
                  />
                </MobileCard>
              ))
            : tab === "records"
            ? payRows.map((p) => (
                <MobileCard
                  key={p.id}
                  href={`/orders/${p.order.id}`}
                  title={p.order.customer.name}
                  sub={
                    <span className="flex flex-wrap items-center gap-x-2">
                      <span className="tabular-nums">{p.order.no}</span>
                      {p.method && <span>{p.method}</span>}
                      {p.remark && <span className="truncate">{p.remark}</span>}
                    </span>
                  }
                  aside={
                    <span className="text-sm font-medium whitespace-nowrap text-emerald-700 tabular-nums">
                      +{formatAmount(p.amount.toString(), p.order.currency)}
                      <span className="block text-xs font-normal text-muted-foreground">{formatDate(p.receivedAt, tz)}</span>
                    </span>
                  }
                />
              ))
            : dueSlice.map((o) => {
                const st = orderStatus(o.status);
                return (
                  <MobileCard
                    key={o.id}
                    href={`/orders/${o.id}`}
                    title={o.customer.name}
                    sub={<span className="tabular-nums">{o.no}</span>}
                    aside={<StatusBadge name={st.label} color={st.color} />}
                  >
                    <MobileMeta
                      items={[
                        ["待收", formatAmount(o.due), "font-medium text-amber-700"],
                        ["订单金额", formatAmount(o.total.toString(), o.currency)],
                        ["已收", formatAmount(o.paidAmount.toString())],
                        ["交货", o.deliveryDate ? formatDate(o.deliveryDate, tz) : "未定"],
                      ]}
                    />
                  </MobileCard>
                );
              })}
        </MobileList>
        <DesktopOnly>
          {tab === "aging" ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">订单</TableHead>
                  <TableHead>客户</TableHead>
                  <TableHead>款项</TableHead>
                  <TableHead>到期日</TableHead>
                  <TableHead>账龄</TableHead>
                  <TableHead className="text-right">欠款</TableHead>
                  <TableHead className="text-right">折人民币</TableHead>
                  <TableHead>负责人</TableHead>
                  <RowChevronHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {instSlice.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={9} className="py-12 text-center text-muted-foreground">
                      没有应收款
                    </TableCell>
                  </TableRow>
                )}
                {instSlice.map((it) => (
                  <ClickableTableRow key={it.key} href={`/orders/${it.order.id}`}>
                    <TableCell className="pl-4">
                      <Link href={`/orders/${it.order.id}`} className="font-medium tabular-nums hover:text-primary hover:underline">
                        {it.order.no}
                      </Link>
                    </TableCell>
                    <TableCell className="max-w-56 truncate">
                      <Link href={`/customers/${it.order.customer.id}`} className="hover:text-primary hover:underline">
                        {it.order.customer.name}
                      </Link>
                    </TableCell>
                    <TableCell className={cn("max-w-48 truncate", !it.dueDate && "text-muted-foreground")}>{it.label}</TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">{it.dueDate ? formatDate(it.dueDate, tz) : "—"}</TableCell>
                    <TableCell>
                      <AgingTag days={it.overdueDays} dueDate={it.dueDate} />
                    </TableCell>
                    <TableCell className="text-right font-medium whitespace-nowrap text-amber-700 tabular-nums">
                      {formatAmount(it.due, it.order.currency)}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap text-muted-foreground tabular-nums">
                      {yuan(it.due * Number(it.order.exchangeRate))}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{it.order.owner?.name ?? "—"}</TableCell>
                    <RowChevronCell />
                  </ClickableTableRow>
                ))}
              </TableBody>
            </Table>
          ) : tab === "records" ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">收款日期</TableHead>
                  <TableHead>订单</TableHead>
                  <TableHead>客户</TableHead>
                  <TableHead>单号</TableHead>
                  <TableHead className="text-right">金额</TableHead>
                  <TableHead>方式</TableHead>
                  <TableHead>备注</TableHead>
                  <TableHead>负责人</TableHead>
                  <RowChevronHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {payRows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={9} className="py-12 text-center text-muted-foreground">
                      {q || from || to ? "没有符合条件的收款记录" : "还没有收款记录，在订单详情页登记收款后会出现在这里"}
                    </TableCell>
                  </TableRow>
                )}
                {payRows.map((p) => (
                  <ClickableTableRow key={p.id} href={`/orders/${p.order.id}`}>
                    <TableCell className="pl-4 whitespace-nowrap tabular-nums">{formatDate(p.receivedAt, tz)}</TableCell>
                    <TableCell>
                      <Link href={`/orders/${p.order.id}`} className="font-medium tabular-nums hover:text-primary hover:underline">
                        {p.order.no}
                      </Link>
                    </TableCell>
                    <TableCell className="max-w-56 truncate">
                      <Link href={`/customers/${p.order.customer.id}`} className="hover:text-primary hover:underline">
                        {p.order.customer.name}
                      </Link>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums">{p.no ?? "—"}</TableCell>
                    <TableCell className="text-right font-medium whitespace-nowrap tabular-nums">
                      {formatAmount(p.amount.toString(), p.order.currency)}
                      {p.fee && Number(p.fee) > 0 && (
                        <span className="block text-xs font-normal text-muted-foreground">手续费 {formatAmount(p.fee.toString())}</span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{p.method ?? "—"}</TableCell>
                    <TableCell className="max-w-56 truncate text-muted-foreground">{p.remark ?? ""}</TableCell>
                    <TableCell className="whitespace-nowrap">{p.order.owner?.name ?? "—"}</TableCell>
                    <RowChevronCell />
                  </ClickableTableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">订单</TableHead>
                  <TableHead>客户</TableHead>
                  <TableHead className="text-right">订单金额</TableHead>
                  <TableHead className="text-right">已收</TableHead>
                  <TableHead className="text-right">待收</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>下单 / 交货</TableHead>
                  <TableHead>负责人</TableHead>
                  <RowChevronHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {dueSlice.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={9} className="py-12 text-center text-muted-foreground">
                      没有待收款的订单
                    </TableCell>
                  </TableRow>
                )}
                {dueSlice.map((o) => {
                  const st = orderStatus(o.status);
                  return (
                    <ClickableTableRow key={o.id} href={`/orders/${o.id}`}>
                      <TableCell className="pl-4">
                        <Link href={`/orders/${o.id}`} className="font-medium tabular-nums hover:text-primary hover:underline">
                          {o.no}
                        </Link>
                      </TableCell>
                      <TableCell className="max-w-56 truncate">
                        <Link href={`/customers/${o.customer.id}`} className="hover:text-primary hover:underline">
                          {o.customer.name}
                        </Link>
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap tabular-nums">{formatAmount(o.total.toString(), o.currency)}</TableCell>
                      <TableCell className="text-right whitespace-nowrap tabular-nums">{formatAmount(o.paidAmount.toString())}</TableCell>
                      <TableCell className="text-right font-medium whitespace-nowrap text-amber-700 tabular-nums">{formatAmount(o.due)}</TableCell>
                      <TableCell>
                        <StatusBadge name={st.label} color={st.color} />
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap tabular-nums">
                        {formatDate(o.orderDate, tz)}
                        <span className="block text-xs text-muted-foreground">
                          {o.deliveryDate ? `交货 ${formatDate(o.deliveryDate, tz)}` : "未定交货期"}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{o.owner?.name ?? "—"}</TableCell>
                      <RowChevronCell />
                    </ClickableTableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </DesktopOnly>
        <div className="border-t border-border/70 px-3 py-3 md:px-4 [&>div]:mt-0">
          <Pager
            path="/payments"
            filters={{ tab: tab === "records" ? "" : tab, q, from, to }}
            page={page}
            pages={Math.max(1, Math.ceil(total / PAGE_SIZE))}
            total={total}
          />
        </div>
      </div>
    </>
  );
}

function AgingTag({ days, dueDate }: { days: number; dueDate: Date | null }) {
  if (!dueDate) return <span className="text-xs text-muted-foreground">未设计划</span>;
  if (days <= 0) return <span className="text-xs text-muted-foreground">未到期</span>;
  return (
    <span className={cn("text-xs font-medium whitespace-nowrap", days > 60 ? "text-rose-700" : days > 30 ? "text-rose-600" : "text-amber-700")}>
      逾期 {days} 天
    </span>
  );
}
