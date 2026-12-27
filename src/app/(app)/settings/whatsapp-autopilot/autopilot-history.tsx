"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Bell,
  Bot,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  FileText,
  History,
  Layers,
  ListChecks,
  LoaderCircle,
  MessageCircle,
  RefreshCw,
  Search,
  Send,
  TriangleAlert,
} from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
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

const KIND_META: Record<string, { label: string; cls: string }> = {
  reply: { label: "自动接待", cls: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  followup: { label: "跟进与待办", cls: "border-sky-200 bg-sky-50 text-sky-700" },
  digest: { label: "每日总结", cls: "border-violet-200 bg-violet-50 text-violet-700" },
  learn: { label: "口吻学习", cls: "border-amber-200 bg-amber-50 text-amber-800" },
};

const STATUS_META: Record<string, { label: string; cls: string }> = {
  replied: { label: "已回复", cls: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  escalated: { label: "转人工预警", cls: "border-rose-200 bg-rose-50 text-rose-700" },
  skipped: { label: "判定跳过", cls: "border-slate-200 bg-slate-50 text-slate-600" },
  blocked: { label: "已拦截", cls: "border-amber-200 bg-amber-50 text-amber-800" },
  done: { label: "已完成", cls: "border-sky-200 bg-sky-50 text-sky-700" },
  failed: { label: "失败", cls: "border-rose-200 bg-rose-50 text-rose-700" },
};

const STAGE_NAMES: Record<string, string> = {
  first_contact: "首次问候",
  requirement_discovery: "需求挖掘",
  product_and_quote: "产品与报价",
  sample_and_order: "样品与订单",
  logistics_and_payment: "物流与回款",
  escalation_handoff: "转人工升级",
};

export function ReceptionHistoryPanel({
  runs,
  tz,
  initialRunId,
}: {
  runs: RunRecord[];
  tz: string;
  initialRunId: string | null;
}) {
  const [kindFilter, setKindFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const s = new Set<string>();
    if (initialRunId) s.add(initialRunId);
    else if (runs[0]) s.add(runs[0].id);
    return s;
  });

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
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索客户名、号码、判断理由、沟通内容…"
            className="pl-9"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[
            ["all", "全部类型"],
            ["reply", "自动接待"],
            ["followup", "跟进待办"],
            ["learn", "口吻学习"],
            ["digest", "每日总结"],
          ].map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setKindFilter(k)}
              className={cn(
                "rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                kindFilter === k ? "bg-foreground text-background" : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[
            ["all", "全部状态"],
            ["replied", "已回复"],
            ["escalated", "转人工预警"],
            ["blocked", "已拦截"],
            ["failed", "失败"],
          ].map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setStatusFilter(k)}
              className={cn(
                "rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                statusFilter === k ? "bg-primary text-primary-foreground" : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState icon={History}>
          <p className="font-medium text-foreground">暂无匹配的客户接待历史</p>
          <p className="mt-1 text-xs">
            开启 AI 全自动托管或执行口吻学习后，每一次对客户的意图判断、数据库读取、沟通回复与执行动作都会完整留痕在这里。
          </p>
        </EmptyState>
      ) : (
        <div className="space-y-3">
          {filtered.map((r) => {
            const isOpen = expanded.has(r.id);
            const km = KIND_META[r.kind] ?? { label: r.kind, cls: "" };
            const sm = STATUS_META[r.status] ?? { label: r.status, cls: "" };
            const labCount = r.actionsTaken.filter((a) => a.lab).length;
            const title = r.customerName || r.chatName || (r.kind === "learn" ? "真实口吻学习" : r.kind === "digest" ? "每日托管总结" : "未关联会话");

            return (
              <Card key={r.id} className={cn(initialRunId === r.id && "ring-2 ring-primary/50")}>
                <CardContent className="p-0">
                  <button
                    type="button"
                    onClick={() => toggle(r.id)}
                    className="flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted/40"
                  >
                    <span className="mt-0.5 text-muted-foreground">
                      {isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{title}</span>
                        {r.customerName && r.chatName && r.chatName !== r.customerName && (
                          <span className="text-xs text-muted-foreground">({r.chatName})</span>
                        )}
                        <Badge variant="outline" className={cn("text-[11px]", km.cls)}>
                          {km.label}
                        </Badge>
                        <Badge variant="outline" className={cn("text-[11px]", sm.cls)}>
                          {sm.label}
                        </Badge>
                        {r.customerIntent && (
                          <Badge variant="secondary" className="text-[11px]">
                            意向：{r.customerIntent}
                          </Badge>
                        )}
                        {r.receptionStage && (
                          <Badge variant="outline" className="text-[11px]">
                            阶段：{STAGE_NAMES[r.receptionStage] ?? r.receptionStage}
                          </Badge>
                        )}
                        {r.confidence != null && (
                          <span className="text-[11px] text-muted-foreground tabular-nums">置信度 {r.confidence}%</span>
                        )}
                        {labCount > 0 && (
                          <Badge variant="outline" className="border-amber-300 bg-amber-50 text-[11px] text-amber-800">
                            实验室主动推送 ×{labCount}
                          </Badge>
                        )}
                      </div>

                      {r.triggerSnippet && (
                        <p className="line-clamp-1 text-xs text-muted-foreground">
                          <span className="font-medium text-foreground/80">客户原话：</span>
                          {r.triggerSnippet}
                        </p>
                      )}
                      {r.reasoning && <p className="line-clamp-2 text-xs text-muted-foreground">{r.reasoning}</p>}

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-[11px] text-muted-foreground tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="size-3" />
                          {formatDateTime(r.createdAt, tz)}
                        </span>
                        <span>读取数据 {r.dataReads.length} 项</span>
                        <span>执行操作 {r.actionsTaken.length} 项</span>
                        {r.durationMs != null && <span>耗时 {(r.durationMs / 1000).toFixed(1)}s</span>}
                      </div>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="space-y-4 border-t border-border/70 bg-muted/20 px-4 py-4">
                      {/* 快捷跳转 */}
                      <div className="flex flex-wrap items-center gap-2">
                        {r.chatId && (
                          <Button asChild size="xs" variant="outline">
                            <Link href={`/whatsapp?chat=${r.chatId}`}>
                              <MessageCircle className="size-3.5" />
                              打开 WhatsApp 对话
                            </Link>
                          </Button>
                        )}
                        {r.customerId && (
                          <Button asChild size="xs" variant="outline">
                            <Link href={`/customers/${r.customerId}`}>
                              <Building2 className="size-3.5" />
                              查看客户档案
                            </Link>
                          </Button>
                        )}
                      </div>

                      {/* 转人工预警 / 异常提示 */}
                      {r.escalated && (
                        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-800">
                          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                          <div>
                            <p className="font-medium">已触发人工介入预警</p>
                            <p className="mt-0.5">{r.escalationReason || "AI 判定该对话涉及敏感或未确认事项，建议尽快人工接管。"}</p>
                          </div>
                        </div>
                      )}
                      {r.error && (
                        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-800">
                          <AlertCircle className="mt-0.5 size-4 shrink-0" />
                          <p>执行失败：{r.error}</p>
                        </div>
                      )}

                      {/* 1. 对客户的判断 */}
                      <section className="space-y-1.5">
                        <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                          <Bot className="size-3.5 text-primary" />
                          AI 对客户的判断与决策思路
                        </h4>
                        <div className="rounded-xl bg-card p-3 text-xs leading-relaxed ring-1 ring-border/70">
                          {r.triggerSnippet && (
                            <p className="mb-2 border-b border-border/60 pb-2 text-muted-foreground">
                              <span className="font-medium text-foreground">触发消息：</span>
                              {r.triggerSnippet}
                            </p>
                          )}
                          <p className="whitespace-pre-wrap text-foreground/90">{r.reasoning || "无详细说明"}</p>
                        </div>
                      </section>

                      {/* 2. AI 实际发出的沟通内容 */}
                      {r.replyText && (
                        <section className="space-y-1.5">
                          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                            <Send className="size-3.5 text-emerald-600" />
                            实际自动发出的 WhatsApp 沟通内容
                          </h4>
                          <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/60 p-3 text-xs leading-relaxed whitespace-pre-wrap text-emerald-950">
                            {r.replyText}
                          </div>
                        </section>
                      )}

                      <div className="grid gap-4 md:grid-cols-2">
                        {/* 3. 数据库读取审计记录 */}
                        <section className="space-y-1.5">
                          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                            <Layers className="size-3.5 text-sky-600" />
                            数据库信息读取记录（{r.dataReads.length}）
                          </h4>
                          {r.dataReads.length === 0 ? (
                            <p className="rounded-xl bg-card p-3 text-xs text-muted-foreground ring-1 ring-border/70">本次未读取额外数据库记录</p>
                          ) : (
                            <ul className="space-y-1.5 rounded-xl bg-card p-3 ring-1 ring-border/70">
                              {r.dataReads.map((d, idx) => (
                                <li key={`${d.source}-${idx}`} className="flex items-start gap-2 text-xs">
                                  <Badge variant="secondary" className="shrink-0 text-[10px]">
                                    {d.label}
                                  </Badge>
                                  <span className="min-w-0 flex-1 text-muted-foreground">{d.summary}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </section>

                        {/* 4. 操作执行审计记录 */}
                        <section className="space-y-1.5">
                          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                            <ListChecks className="size-3.5 text-violet-600" />
                            已执行操作记录（{r.actionsTaken.length}）
                          </h4>
                          {r.actionsTaken.length === 0 ? (
                            <p className="rounded-xl bg-card p-3 text-xs text-muted-foreground ring-1 ring-border/70">本次未执行外部写入或发送操作</p>
                          ) : (
                            <ul className="space-y-2 rounded-xl bg-card p-3 ring-1 ring-border/70">
                              {r.actionsTaken.map((a, idx) => (
                                <li key={`${a.type}-${idx}`} className="space-y-0.5 text-xs">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                                      <CheckCircle2 className={cn("size-3.5 shrink-0", a.lab ? "text-amber-600" : "text-emerald-600")} />
                                      {a.label}
                                    </span>
                                    {a.link && (
                                      <Link href={a.link} className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-primary hover:underline">
                                        查看
                                        <ExternalLink className="size-3" />
                                      </Link>
                                    )}
                                  </div>
                                  {a.detail && <p className="pl-5 text-muted-foreground">{a.detail}</p>}
                                </li>
                              ))}
                            </ul>
                          )}
                        </section>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-muted/50 px-4 py-3">
        <div className="flex items-center gap-2.5 text-sm">
          <Bell className="size-4 text-primary" />
          <span>
            {dailyDigestEnabled
              ? `每日 ${dailyDigestTime} 自动汇总托管客户聊天记录，并通过站内通知与浏览器推送主动发送给你。`
              : "每日定时主动推送当前已关闭，可在「AI 设置」中开启并设定推送时间。"}
          </span>
        </div>
        <Button size="sm" variant="outline" disabled={busy} onClick={onGenerateNow}>
          {busy ? <LoaderCircle className="size-4" /> : <RefreshCw className="size-4" />}
          立即生成并推送今日总结
        </Button>
      </div>

      {digests.length === 0 ? (
        <EmptyState icon={FileText}>
          <p className="font-medium text-foreground">还没有每日托管总结</p>
          <p className="mt-1 text-xs">
            系统会在你设定的时间自动汇总全托管客户的聊天进展并推送给你，也可以点击上方按钮立即生成一份。
          </p>
        </EmptyState>
      ) : (
        <div className="space-y-3">
          {digests.map((d) => {
            const isOpen = openId === d.id;
            return (
              <Card key={d.id} className={cn(initialDigestId === d.id && "ring-2 ring-primary/50")}>
                <CardContent className="p-0">
                  <button
                    type="button"
                    onClick={() => setOpenId(isOpen ? null : d.id)}
                    className="flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted/40"
                  >
                    <span className="mt-0.5 text-muted-foreground">
                      {isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium tabular-nums">{d.dateKey} 托管日报</span>
                        <Badge variant="secondary" className="text-[11px] tabular-nums">
                          托管客户 {d.chatCount}
                        </Badge>
                        <Badge variant="outline" className="text-[11px] tabular-nums">
                          AI 回复 {d.replyCount}
                        </Badge>
                        <Badge variant="outline" className="text-[11px] tabular-nums">
                          建待办 {d.todoCount}
                        </Badge>
                        {d.followupCount > 0 && (
                          <Badge variant="outline" className="text-[11px] tabular-nums">
                            写跟进 {d.followupCount}
                          </Badge>
                        )}
                        {d.escalatedCount > 0 && (
                          <Badge variant="outline" className="border-rose-200 bg-rose-50 text-[11px] text-rose-700 tabular-nums">
                            转人工 {d.escalatedCount}
                          </Badge>
                        )}
                        {d.labPushCount > 0 && (
                          <Badge variant="outline" className="border-amber-200 bg-amber-50 text-[11px] text-amber-800 tabular-nums">
                            实验室推送 {d.labPushCount}
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground">{d.summary}</p>
                      <p className="text-[11px] text-muted-foreground tabular-nums">
                        统计区间：{formatDateTime(d.periodStart, tz)} ～ {formatDateTime(d.periodEnd, tz)}
                      </p>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="space-y-3 border-t border-border/70 bg-muted/20 px-4 py-4">
                      {d.chatSummaries.length === 0 ? (
                        <p className="text-xs text-muted-foreground">该时段内没有触发托管对话的客户。</p>
                      ) : (
                        <div className="grid gap-3 md:grid-cols-2">
                          {d.chatSummaries.map((c) => (
                            <div key={c.chatId} className="space-y-2 rounded-xl bg-card p-3.5 ring-1 ring-border/70">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="truncate text-sm font-medium">
                                    {c.customerName || c.chatName}
                                    {c.customerName && c.chatName !== c.customerName && (
                                      <span className="ml-1 text-xs font-normal text-muted-foreground">({c.chatName})</span>
                                    )}
                                  </p>
                                  <div className="mt-1 flex flex-wrap gap-1.5">
                                    <Badge variant="secondary" className="text-[11px]">
                                      {c.intent}
                                    </Badge>
                                    <span className="text-[11px] text-muted-foreground tabular-nums">
                                      消息 {c.messageCount} · AI 回复 {c.aiReplyCount}
                                    </span>
                                    {c.escalated && (
                                      <Badge variant="outline" className="border-rose-200 bg-rose-50 text-[10px] text-rose-700">
                                        需人工介入
                                      </Badge>
                                    )}
                                    {c.labPushes > 0 && (
                                      <Badge variant="outline" className="border-amber-200 bg-amber-50 text-[10px] text-amber-800">
                                        主动推资料 ×{c.labPushes}
                                      </Badge>
                                    )}
                                  </div>
                                </div>
                                <Button asChild size="xs" variant="ghost">
                                  <Link href={`/whatsapp?chat=${c.chatId}`}>
                                    去会话
                                    <ExternalLink className="size-3" />
                                  </Link>
                                </Button>
                              </div>
                              <p className="text-xs leading-relaxed text-foreground/90">{c.highlight}</p>
                              <p className="rounded-lg bg-muted/60 px-2.5 py-1.5 text-xs text-muted-foreground">
                                <span className="font-medium text-foreground">建议下一步：</span>
                                {c.nextStep}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
