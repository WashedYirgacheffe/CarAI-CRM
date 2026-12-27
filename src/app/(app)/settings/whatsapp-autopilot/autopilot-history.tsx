"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ChevronRight,
  ExternalLink,
  FileText,
  History,
  LoaderCircle,
  RefreshCw,
  Search,
} from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/native-select";
import { EmptyState } from "@/components/crm/empty-state";
import { formatDateTime } from "@/lib/crm";
import { cn } from "@/lib/utils";
import type { ActionTakenRecord, DataReadRecord, DigestChatSummary } from "@/lib/wa-autopilot";

export type RunRecord = {
  id: string;
  kind: string;
  status: string;
  chatId: string | null;
  chatName: string | null;
  phone: string | null;
  customerId: string | null;
  customerName: string | null;
  triggerSnippet: string | null;
  customerIntent: string | null;
  receptionStage: string | null;
  confidence: number | null;
  reasoning: string | null;
  escalated: boolean;
  escalationReason: string | null;
  replyText: string | null;
  dataReads: DataReadRecord[];
  actionsTaken: ActionTakenRecord[];
  durationMs: number | null;
  error: string | null;
  createdAt: string;
};

export type DigestRecord = {
  id: string;
  dateKey: string;
  periodStart: string;
  periodEnd: string;
  chatCount: number;
  replyCount: number;
  todoCount: number;
  followupCount: number;
  escalatedCount: number;
  labPushCount: number;
  summary: string;
  chatSummaries: DigestChatSummary[];
  createdAt: string;
};

const KIND_LABELS: Record<string, string> = {
  reply: "自动接待",
  followup: "跟进与待办",
  digest: "每日总结",
  learn: "口吻学习",
};

const STAGE_LABELS: Record<string, string> = {
  first_contact: "首次问候",
  requirement_discovery: "需求挖掘",
  product_and_quote: "产品与报价",
  sample_and_order: "样品与订单",
  logistics_and_payment: "物流与回款",
  escalation_handoff: "转人工升级",
};

const HISTORY_PAGE_SIZE = 20;
const DIGEST_PAGE_SIZE = 15;

export function ReceptionHistoryPanel({
  runs,
  tz,
  initialRunId,
}: {
  runs: RunRecord[];
  tz: string;
  initialRunId: string | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const kindFilter = searchParams.get("kind") || "all";
  const statusFilter = searchParams.get("status") || "all";
  const urlQ = searchParams.get("q") || "";

  const [q, setQ] = useState(urlQ);
  const [visibleCount, setVisibleCount] = useState(HISTORY_PAGE_SIZE);
  const [selectedId, setSelectedId] = useState<string | null>(initialRunId ?? runs[0]?.id ?? null);

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams.toString());
    next.set("tab", "history");
    if (!value || value === "all") next.delete(key);
    else next.set(key, value);
    router.replace(`/settings/whatsapp-autopilot?${next.toString()}`, { scroll: false });
  };

  useEffect(() => {
    const trimmed = q.trim();
    if (trimmed === urlQ) return;
    const t = setTimeout(() => {
      const next = new URLSearchParams(searchParams.toString());
      next.set("tab", "history");
      if (!trimmed) next.delete("q");
      else next.set("q", trimmed);
      router.replace(`/settings/whatsapp-autopilot?${next.toString()}`, { scroll: false });
    }, 350);
    return () => clearTimeout(t);
  }, [q, urlQ, router, searchParams]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return runs.filter((r) => {
      if (kindFilter !== "all" && r.kind !== kindFilter) return false;
      if (statusFilter === "escalated" && !r.escalated) return false;
      if (statusFilter !== "all" && statusFilter !== "escalated" && r.status !== statusFilter) return false;
      if (!term) return true;
      return [r.customerName, r.chatName, r.phone, r.customerIntent, r.triggerSnippet, r.reasoning, r.replyText]
        .filter(Boolean)
        .some((v) => v!.toLowerCase().includes(term));
    });
  }, [runs, kindFilter, statusFilter, q]);

  const shown = filtered.slice(0, visibleCount);
  const remaining = filtered.length - shown.length;
  const activeRun = filtered.find((r) => r.id === selectedId) ?? filtered[0] ?? null;

  if (runs.length === 0) {
    return (
      <div className="surface p-8">
        <EmptyState icon={History}>
          <p className="font-medium text-foreground">暂无客户接待历史</p>
          <p className="mt-1 text-xs">开启托管或执行口吻学习后，每次意图判断、数据库读取、沟通内容与执行动作都会完整留痕。</p>
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
      {/* ── 左侧：筛选 + 可滚动接待列表 ── */}
      <section className="flex flex-col overflow-hidden surface lg:h-[540px]">
        <div className="space-y-2 border-b border-border/60 p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setVisibleCount(HISTORY_PAGE_SIZE);
              }}
              placeholder="搜索客户、理由或回复"
              className="h-9 pl-9"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <NativeSelect
              aria-label="按类型筛选"
              value={kindFilter}
              onChange={(e) => {
                setVisibleCount(HISTORY_PAGE_SIZE);
                updateParam("kind", e.target.value);
              }}
              className="h-8 w-full text-xs"
            >
              <option value="all">全部类型</option>
              <option value="reply">自动接待</option>
              <option value="followup">跟进与待办</option>
              <option value="learn">口吻学习</option>
              <option value="digest">每日总结</option>
            </NativeSelect>
            <NativeSelect
              aria-label="按状态筛选"
              value={statusFilter}
              onChange={(e) => {
                setVisibleCount(HISTORY_PAGE_SIZE);
                updateParam("status", e.target.value);
              }}
              className="h-8 w-full text-xs"
            >
              <option value="all">全部状态</option>
              <option value="replied">已回复</option>
              <option value="escalated">需人工介入</option>
              <option value="blocked">已拦截</option>
              <option value="failed">失败</option>
            </NativeSelect>
          </div>
        </div>

        <div className="min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto">
          {shown.length === 0 ? (
            <p className="px-4 py-10 text-center text-xs text-muted-foreground">没有符合筛选条件的记录</p>
          ) : (
            shown.map((r) => {
              const selected = activeRun?.id === r.id;
              const title = r.customerName || r.chatName || KIND_LABELS[r.kind] || "未关联会话";
              const labCount = r.actionsTaken.filter((a) => a.lab).length;
              const exceptionBadge = r.escalated
                ? { label: "转人工", cls: "border-transparent bg-danger-soft text-destructive" }
                : r.status === "failed"
                  ? { label: "失败", cls: "border-transparent bg-danger-soft text-destructive" }
                  : r.status === "blocked"
                    ? { label: "已拦截", cls: "border-transparent bg-warn-soft text-warn" }
                    : null;

              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedId(r.id)}
                  className={cn(
                    "flex w-full items-start gap-2.5 px-3.5 py-3 text-left transition-colors hover:bg-muted/50",
                    selected && "bg-brand-soft/55",
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-foreground">{title}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                        {formatDateTime(r.createdAt, tz).slice(5)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span>{KIND_LABELS[r.kind] ?? r.kind}</span>
                      {r.customerIntent && <span>{r.customerIntent}</span>}
                      {exceptionBadge && (
                        <Badge variant="outline" className={cn("h-4 px-1.5 text-[10px]", exceptionBadge.cls)}>
                          {exceptionBadge.label}
                        </Badge>
                      )}
                      {labCount > 0 && (
                        <Badge variant="outline" className="h-4 border-transparent bg-warn-soft px-1.5 text-[10px] text-warn">
                          推送 {labCount}
                        </Badge>
                      )}
                    </div>
                    <p className="line-clamp-1 text-xs text-muted-foreground">
                      {r.triggerSnippet || r.reasoning || "无摘要"}
                    </p>
                  </div>
                  <ChevronRight className={cn("mt-1 size-4 shrink-0 text-muted-foreground/60", selected && "text-brand-ink")} />
                </button>
              );
            })
          )}
          {remaining > 0 && (
            <div className="p-2.5 text-center">
              <Button type="button" size="xs" variant="ghost" onClick={() => setVisibleCount((c) => c + HISTORY_PAGE_SIZE)}>
                显示更多（还有 {remaining} 条）
              </Button>
            </div>
          )}
        </div>
      </section>

      {/* ── 右侧：当前选中记录的完整审计面板 ── */}
      <section className="flex flex-col overflow-hidden surface lg:h-[540px]">
        {!activeRun ? (
          <div className="m-auto p-8 text-center text-xs text-muted-foreground">在左侧选择一条记录查看判断依据与数据读取详情</div>
        ) : (
          <>
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 px-5 py-3.5">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate text-sm font-medium text-foreground">
                    {activeRun.customerName || activeRun.chatName || KIND_LABELS[activeRun.kind] || "未关联会话"}
                  </h3>
                  <span className="text-xs text-muted-foreground">{KIND_LABELS[activeRun.kind] ?? activeRun.kind}</span>
                  {activeRun.customerIntent && <span className="text-xs text-muted-foreground">{activeRun.customerIntent}</span>}
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                  <span>{formatDateTime(activeRun.createdAt, tz)}</span>
                  {activeRun.receptionStage && <span>阶段：{STAGE_LABELS[activeRun.receptionStage] ?? activeRun.receptionStage}</span>}
                  {activeRun.confidence != null && <span>把握度 {activeRun.confidence}%</span>}
                  {activeRun.durationMs != null && <span>耗时 {(activeRun.durationMs / 1000).toFixed(1)} 秒</span>}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {activeRun.chatId && (
                  <Button asChild size="xs" variant="outline">
                    <Link href={`/whatsapp?chat=${activeRun.chatId}`}>打开对话</Link>
                  </Button>
                )}
                {activeRun.customerId && (
                  <Button asChild size="xs" variant="outline">
                    <Link href={`/customers/${activeRun.customerId}`}>客户档案</Link>
                  </Button>
                )}
              </div>
            </header>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
              {activeRun.escalated && (
                <p className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-xs text-destructive">
                  人工介入原因：{activeRun.escalationReason || "涉及敏感或未确认事项，建议尽快人工接管。"}
                </p>
              )}
              {activeRun.error && (
                <p className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-xs text-destructive">
                  失败原因：{activeRun.error}
                </p>
              )}

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-1.5">
                  <h4 className="text-xs font-medium text-foreground">对客户的判断</h4>
                  <div className="space-y-2 rounded-xl bg-muted/40 p-3.5 text-xs leading-relaxed">
                    {activeRun.triggerSnippet && (
                      <p className="border-b border-border/60 pb-2 text-muted-foreground">
                        客户原话：{activeRun.triggerSnippet}
                      </p>
                    )}
                    <p className="whitespace-pre-wrap text-foreground/90">{activeRun.reasoning || "无说明"}</p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <h4 className="text-xs font-medium text-foreground">已发送的沟通内容</h4>
                  {activeRun.replyText ? (
                    <div className="rounded-xl bg-ok-soft/45 p-3.5 text-xs leading-relaxed whitespace-pre-wrap text-foreground">
                      {activeRun.replyText}
                    </div>
                  ) : (
                    <div className="rounded-xl bg-muted/35 p-3.5 text-xs text-muted-foreground">本次未自动发出消息</div>
                  )}
                </div>
              </div>

              <div className="grid gap-4 border-t border-border/60 pt-4 md:grid-cols-2">
                <div className="space-y-2">
                  <h4 className="text-xs font-medium text-foreground">
                    读取的数据库信息（{activeRun.dataReads.length}）
                  </h4>
                  {activeRun.dataReads.length === 0 ? (
                    <p className="text-xs text-muted-foreground">未读取额外记录</p>
                  ) : (
                    <dl className="space-y-2 text-xs">
                      {activeRun.dataReads.map((d, idx) => (
                        <div key={`${d.source}-${idx}`} className="flex items-baseline gap-2.5">
                          <dt className="w-24 shrink-0 font-medium text-foreground/85">{d.label}</dt>
                          <dd className="min-w-0 flex-1 text-muted-foreground">{d.summary}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>

                <div className="space-y-2">
                  <h4 className="text-xs font-medium text-foreground">
                    执行的操作（{activeRun.actionsTaken.length}）
                  </h4>
                  {activeRun.actionsTaken.length === 0 ? (
                    <p className="text-xs text-muted-foreground">未执行发送或写入操作</p>
                  ) : (
                    <ul className="space-y-2 text-xs">
                      {activeRun.actionsTaken.map((a, idx) => (
                        <li key={`${a.type}-${idx}`} className="space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className={cn("font-medium", a.lab ? "text-warn" : "text-foreground")}>{a.label}</span>
                            {a.link && (
                              <Link href={a.link} className="inline-flex shrink-0 items-center gap-0.5 text-brand-ink hover:underline">
                                查看
                                <ExternalLink className="size-3" />
                              </Link>
                            )}
                          </div>
                          {a.detail && <p className="text-muted-foreground">{a.detail}</p>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

export function DailyDigestPanel({
  digests,
  tz,
  dailyDigestEnabled,
  dailyDigestTime,
  initialDigestId,
  busy,
  onGenerateNow,
}: {
  digests: DigestRecord[];
  tz: string;
  dailyDigestEnabled: boolean;
  dailyDigestTime: string;
  initialDigestId: string | null;
  busy: boolean;
  onGenerateNow: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(initialDigestId ?? digests[0]?.id ?? null);
  const [visibleCount, setVisibleCount] = useState(DIGEST_PAGE_SIZE);

  const shown = digests.slice(0, visibleCount);
  const remaining = digests.length - shown.length;
  const activeDigest = digests.find((d) => d.id === selectedId) ?? digests[0] ?? null;

  return (
    <div className="grid gap-4 lg:grid-cols-[290px_minmax(0,1fr)]">
      {/* ── 左侧：推送配置提示 + 日期归档列表 ── */}
      <section className="flex flex-col overflow-hidden surface lg:h-[540px]">
        <div className="space-y-2.5 border-b border-border/60 p-3.5">
          <p className="text-xs text-muted-foreground">
            {dailyDigestEnabled ? `每天 ${dailyDigestTime} 自动汇总并推送` : "定时推送当前已关闭"}
          </p>
          <Button size="sm" variant="outline" className="w-full" disabled={busy} onClick={onGenerateNow}>
            {busy ? <LoaderCircle className="size-4" /> : <RefreshCw className="size-4" />}
            生成并推送今日总结
          </Button>
        </div>

        <div className="min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto">
          {shown.length === 0 ? (
            <div className="p-6">
              <EmptyState icon={FileText} compact>
                <p className="text-xs">暂无历史总结</p>
              </EmptyState>
            </div>
          ) : (
            shown.map((d) => {
              const selected = activeDigest?.id === d.id;
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setSelectedId(d.id)}
                  className={cn(
                    "flex w-full items-start gap-2 px-3.5 py-3 text-left transition-colors hover:bg-muted/50",
                    selected && "bg-brand-soft/55",
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium tabular-nums">{d.dateKey}</span>
                      {d.escalatedCount > 0 && (
                        <Badge variant="outline" className="h-4 border-transparent bg-danger-soft px-1.5 text-[10px] text-destructive">
                          {d.escalatedCount} 待介入
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-x-2.5 text-[11px] text-muted-foreground tabular-nums">
                      <span>{d.chatCount} 客户</span>
                      <span>{d.replyCount} 回复</span>
                      <span>{d.todoCount} 待办</span>
                    </div>
                  </div>
                  <ChevronRight className={cn("mt-1 size-4 shrink-0 text-muted-foreground/60", selected && "text-brand-ink")} />
                </button>
              );
            })
          )}
          {remaining > 0 && (
            <div className="p-2.5 text-center">
              <Button type="button" size="xs" variant="ghost" onClick={() => setVisibleCount((c) => c + DIGEST_PAGE_SIZE)}>
                显示更多（还有 {remaining} 份）
              </Button>
            </div>
          )}
        </div>
      </section>

      {/* ── 右侧：选中日期的总结详情 ── */}
      <section className="flex flex-col overflow-hidden surface lg:h-[540px]">
        {!activeDigest ? (
          <div className="m-auto p-8 text-center">
            <EmptyState icon={FileText}>
              <p className="font-medium text-foreground">暂无每日托管总结</p>
              <p className="mt-1 text-xs">到达设定时间后会自动生成并推送，也可点击左侧按钮立即生成今日总结。</p>
            </EmptyState>
          </div>
        ) : (
          <>
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 px-5 py-3.5">
              <div className="space-y-0.5">
                <h3 className="text-sm font-medium tabular-nums">{activeDigest.dateKey} 托管日报</h3>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {formatDateTime(activeDigest.periodStart, tz)} 至 {formatDateTime(activeDigest.periodEnd, tz)}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
                <span>接待 {activeDigest.chatCount} 位客户</span>
                <span>回复 {activeDigest.replyCount} 条</span>
                <span>待办 {activeDigest.todoCount} 条</span>
                {activeDigest.followupCount > 0 && <span>跟进 {activeDigest.followupCount} 条</span>}
              </div>
            </header>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
              <p className="rounded-xl bg-muted/40 p-4 text-sm leading-relaxed text-foreground">{activeDigest.summary}</p>

              {activeDigest.chatSummaries.length === 0 ? (
                <p className="text-xs text-muted-foreground">该时段内没有触发托管对话的客户。</p>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {activeDigest.chatSummaries.map((c) => (
                    <div key={c.chatId} className="space-y-2 rounded-xl bg-muted/35 p-4 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">{c.customerName || c.chatName}</span>
                            {c.escalated && (
                              <Badge variant="outline" className="h-4 border-transparent bg-danger-soft px-1.5 text-[10px] text-destructive">
                                需人工介入
                              </Badge>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-x-2.5 text-muted-foreground tabular-nums">
                            <span>{c.intent}</span>
                            <span>AI 回复 {c.aiReplyCount} 条</span>
                          </div>
                        </div>
                        <Link href={`/whatsapp?chat=${c.chatId}`} className="inline-flex shrink-0 items-center gap-0.5 text-brand-ink hover:underline">
                          对话
                          <ExternalLink className="size-3" />
                        </Link>
                      </div>
                      <p className="leading-relaxed text-foreground/90">{c.highlight}</p>
                      <p className="text-muted-foreground">下一步：{c.nextStep}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
