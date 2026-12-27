"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ChevronDown,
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

const HISTORY_PAGE_SIZE = 15;
const DIGEST_PAGE_SIZE = 10;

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
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const s = new Set<string>();
    if (initialRunId) s.add(initialRunId);
    else if (runs[0]) s.add(runs[0].id);
    return s;
  });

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

  const toggle = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setVisibleCount(HISTORY_PAGE_SIZE);
            }}
            placeholder="搜索客户、判断理由或回复内容"
            className="pl-9"
          />
        </div>
        <NativeSelect
          aria-label="按类型筛选"
          value={kindFilter}
          onChange={(e) => {
            setVisibleCount(HISTORY_PAGE_SIZE);
            updateParam("kind", e.target.value);
          }}
          className="w-36"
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
          className="w-36"
        >
          <option value="all">全部状态</option>
          <option value="replied">已回复</option>
          <option value="escalated">需人工介入</option>
          <option value="blocked">已拦截</option>
          <option value="failed">失败</option>
        </NativeSelect>
      </div>

      {filtered.length === 0 ? (
        <div className="surface p-6">
          <EmptyState icon={History}>
            <p className="font-medium text-foreground">暂无接待记录</p>
            <p className="mt-1 text-xs">开启托管或执行口吻学习后，每次客户意图判断、数据库读取、沟通内容与执行动作都会记录在这里。</p>
          </EmptyState>
        </div>
      ) : (
        <section className="surface divide-y divide-border/60 overflow-hidden">
          {shown.map((r) => {
            const isOpen = expanded.has(r.id);
            const labCount = r.actionsTaken.filter((a) => a.lab).length;
            const title = r.customerName || r.chatName || KIND_LABELS[r.kind] || "未关联会话";
            const exceptionBadge = r.escalated
              ? { label: "需人工介入", cls: "border-transparent bg-danger-soft text-destructive" }
              : r.status === "failed"
                ? { label: "执行失败", cls: "border-transparent bg-danger-soft text-destructive" }
                : r.status === "blocked"
                  ? { label: "已拦截", cls: "border-transparent bg-warn-soft text-warn" }
                  : null;

            return (
              <div key={r.id} className={cn(initialRunId === r.id && "bg-brand-soft/35")}>
                <button
                  type="button"
                  onClick={() => toggle(r.id)}
                  aria-expanded={isOpen}
                  className="flex w-full items-start gap-3 px-5 py-3.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="mt-0.5 text-muted-foreground">
                    {isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                  </span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="truncate font-medium text-foreground">{title}</span>
                        <span className="text-xs text-muted-foreground">{KIND_LABELS[r.kind] ?? r.kind}</span>
                        {r.customerIntent && <span className="text-xs text-muted-foreground">{r.customerIntent}</span>}
                        {exceptionBadge && (
                          <Badge variant="outline" className={cn("text-[11px]", exceptionBadge.cls)}>
                            {exceptionBadge.label}
                          </Badge>
                        )}
                        {labCount > 0 && (
                          <Badge variant="outline" className="border-transparent bg-warn-soft text-[11px] text-warn">
                            主动推送 {labCount} 项
                          </Badge>
                        )}
                      </div>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatDateTime(r.createdAt, tz)}</span>
                    </div>

                    <p className="line-clamp-1 text-xs text-muted-foreground">
                      {r.triggerSnippet || r.reasoning || "无摘要"}
                    </p>
                  </div>
                </button>

                {isOpen && (
                  <div className="space-y-4 bg-muted/35 px-5 py-4 pl-12">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
                        {r.receptionStage && <span>阶段：{STAGE_LABELS[r.receptionStage] ?? r.receptionStage}</span>}
                        {r.confidence != null && <span>把握度 {r.confidence}%</span>}
                        {r.durationMs != null && <span>耗时 {(r.durationMs / 1000).toFixed(1)} 秒</span>}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {r.chatId && (
                          <Button asChild size="xs" variant="outline">
                            <Link href={`/whatsapp?chat=${r.chatId}`}>打开对话</Link>
                          </Button>
                        )}
                        {r.customerId && (
                          <Button asChild size="xs" variant="outline">
                            <Link href={`/customers/${r.customerId}`}>客户档案</Link>
                          </Button>
                        )}
                      </div>
                    </div>

                    {r.escalated && (
                      <p className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-xs text-destructive">
                        人工介入原因：{r.escalationReason || "涉及敏感或未确认事项，建议尽快人工接管。"}
                      </p>
                    )}

                    {r.error && (
                      <p className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-xs text-destructive">
                        失败原因：{r.error}
                      </p>
                    )}

                    <div className="space-y-1.5">
                      <h4 className="text-xs font-medium text-foreground">对客户的判断</h4>
                      {r.triggerSnippet && (
                        <p className="text-xs text-muted-foreground">客户原话：{r.triggerSnippet}</p>
                      )}
                      <p className="text-xs leading-relaxed whitespace-pre-wrap text-foreground/90">{r.reasoning || "无说明"}</p>
                    </div>

                    {r.replyText && (
                      <div className="space-y-1.5">
                        <h4 className="text-xs font-medium text-foreground">已发送的沟通内容</h4>
                        <p className="rounded-xl bg-card px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap text-foreground">
                          {r.replyText}
                        </p>
                      </div>
                    )}

                    <div className="grid gap-4 pt-1 md:grid-cols-2">
                      <div className="space-y-1.5">
                        <h4 className="text-xs font-medium text-foreground">读取的数据库信息</h4>
                        {r.dataReads.length === 0 ? (
                          <p className="text-xs text-muted-foreground">未读取额外记录</p>
                        ) : (
                          <dl className="space-y-1.5 text-xs">
                            {r.dataReads.map((d, idx) => (
                              <div key={`${d.source}-${idx}`} className="flex items-baseline gap-2">
                                <dt className="shrink-0 font-medium text-foreground/85">{d.label}</dt>
                                <dd className="min-w-0 flex-1 text-muted-foreground">{d.summary}</dd>
                              </div>
                            ))}
                          </dl>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <h4 className="text-xs font-medium text-foreground">执行的操作</h4>
                        {r.actionsTaken.length === 0 ? (
                          <p className="text-xs text-muted-foreground">未执行发送或写入操作</p>
                        ) : (
                          <ul className="space-y-2 text-xs">
                            {r.actionsTaken.map((a, idx) => (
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
                )}
              </div>
            );
          })}

          {remaining > 0 && (
            <div className="px-5 py-3 text-center">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setVisibleCount((c) => c + HISTORY_PAGE_SIZE)}
              >
                显示更多（还有 {remaining} 条）
              </Button>
            </div>
          )}
        </section>
      )}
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
  const [openId, setOpenId] = useState<string | null>(initialDigestId ?? digests[0]?.id ?? null);
  const [visibleCount, setVisibleCount] = useState(DIGEST_PAGE_SIZE);

  const shown = digests.slice(0, visibleCount);
  const remaining = digests.length - shown.length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {dailyDigestEnabled ? `每天 ${dailyDigestTime} 自动汇总托管对话并主动推送通知` : "定时推送未开启，可在「AI 设置」中设定每日推送时间"}
        </p>
        <Button size="sm" variant="outline" disabled={busy} onClick={onGenerateNow}>
          {busy ? <LoaderCircle className="size-4" /> : <RefreshCw className="size-4" />}
          生成并推送今日总结
        </Button>
      </div>

      {digests.length === 0 ? (
        <div className="surface p-6">
          <EmptyState icon={FileText}>
            <p className="font-medium text-foreground">暂无每日托管总结</p>
            <p className="mt-1 text-xs">到达设定时间后，系统会自动总结托管客户聊天进展并主动推送给你。</p>
          </EmptyState>
        </div>
      ) : (
        <section className="surface divide-y divide-border/60 overflow-hidden">
          {shown.map((d) => {
            const isOpen = openId === d.id;
            return (
              <div key={d.id} className={cn(initialDigestId === d.id && "bg-brand-soft/35")}>
                <button
                  type="button"
                  onClick={() => setOpenId(isOpen ? null : d.id)}
                  aria-expanded={isOpen}
                  className="flex w-full items-start gap-3 px-5 py-4 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="mt-0.5 text-muted-foreground">
                    {isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                  </span>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="font-medium tabular-nums">{d.dateKey}</span>
                        {d.escalatedCount > 0 && (
                          <Badge variant="outline" className="border-transparent bg-danger-soft text-[11px] text-destructive tabular-nums">
                            {d.escalatedCount} 位需人工关注
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                        <span>接待 {d.chatCount} 位客户</span>
                        <span>回复 {d.replyCount} 条</span>
                        <span>待办 {d.todoCount} 条</span>
                        {d.followupCount > 0 && <span>跟进 {d.followupCount} 条</span>}
                      </div>
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">{d.summary}</p>
                  </div>
                </button>

                {isOpen && (
                  <div className="space-y-3 bg-muted/35 px-5 py-4 pl-12">
                    <p className="text-xs text-muted-foreground tabular-nums">
                      统计范围：{formatDateTime(d.periodStart, tz)} 至 {formatDateTime(d.periodEnd, tz)}
                    </p>
                    {d.chatSummaries.length === 0 ? (
                      <p className="text-xs text-muted-foreground">该时段内没有触发托管对话的客户。</p>
                    ) : (
                      <div className="divide-y divide-border/60 rounded-xl bg-card">
                        {d.chatSummaries.map((c) => (
                          <div key={c.chatId} className="space-y-1.5 px-4 py-3 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-medium text-foreground">{c.customerName || c.chatName}</span>
                                <span className="text-muted-foreground">{c.intent}</span>
                                <span className="text-muted-foreground tabular-nums">AI 回复 {c.aiReplyCount} 条</span>
                                {c.escalated && (
                                  <Badge variant="outline" className="border-transparent bg-danger-soft text-[11px] text-destructive">
                                    需人工介入
                                  </Badge>
                                )}
                              </div>
                              <Link href={`/whatsapp?chat=${c.chatId}`} className="inline-flex items-center gap-1 text-brand-ink hover:underline">
                                打开对话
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
                )}
              </div>
            );
          })}

          {remaining > 0 && (
            <div className="px-5 py-3 text-center">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setVisibleCount((c) => c + DIGEST_PAGE_SIZE)}
              >
                显示更多（还有 {remaining} 份）
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
