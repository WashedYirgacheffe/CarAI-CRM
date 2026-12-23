"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, CircleAlert, LoaderCircle, Send, Trash2 } from "@/components/icons";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/native-select";
import { executeAiAction } from "@/lib/ai-action-client";
import type { ActionCard, ActionResult } from "@/lib/ai-actions";
import { CUSTOMER_GRADES } from "@/lib/crm";
import { cn } from "@/lib/utils";
import { burstFrom, CardSky } from "@/components/agentes/sky";

export type CardState = {
  card: ActionCard;
  params: Record<string, string>;
  state: "pending" | "running" | "done" | "failed" | "cancelled";
  result?: ActionResult;
};

/** 一张卡片在历史里的说法：让 AI 下一轮知道用户确认了没有 */
export const cardSummary = (c: CardState) =>
  `（起草了「${c.card.title}」：${
    c.state === "done"
      ? `用户已确认，${c.result?.message}`
      : c.state === "failed"
        ? `执行失败：${c.result?.message}`
        : c.state === "cancelled"
          ? "用户取消了"
          : "用户还没确认"
  }）`;

const GRADE_PILL_STYLE: Record<string, string> = {
  S: "border-rose-300 bg-rose-50 text-rose-700",
  A: "border-amber-300 bg-amber-50 text-amber-800",
  B: "border-sky-300 bg-sky-50 text-sky-700",
  C: "border-emerald-300 bg-emerald-50 text-emerald-700",
  D: "border-slate-300 bg-slate-100 text-slate-700",
};

/** AI 起草的操作：先给用户看、可以改（支持文本、多行、下拉、选项胶囊），确认后才执行；建客户成功后自动提供 S/A/B/C/D 快捷评级 */
export function ActionCardView({
  value,
  onChange,
  agentName = "AI 助手",
}: {
  value: CardState;
  onChange: (patch: Partial<CardState>) => void;
  agentName?: string;
}) {
  const { card, params, state, result } = value;
  const [confirmOutward, setConfirmOutward] = useState(false);
  const [quickGrade, setQuickGrade] = useState<string>(params.grade ?? "");
  const [grading, setGrading] = useState(false);
  const locked = state !== "pending" && state !== "failed";

  const run = async (from?: HTMLElement) => {
    onChange({ state: "running" });
    try {
      const r = await executeAiAction(card.kind, params);
      onChange({ state: r.ok ? "done" : "failed", result: r });
      if (r.ok) {
        burstFrom(from);
        window.dispatchEvent(new Event("crm:widgets-refresh"));
      }
    } catch (e) {
      onChange({ state: "failed", result: { ok: false, message: e instanceof Error && e.message ? e.message : "执行失败，请刷新页面后重试" } });
    }
  };

  const applyPostGrade = async (g: string, from?: HTMLElement) => {
    if (!result?.entityId || grading) return;
    setGrading(true);
    try {
      const r = await executeAiAction("set_customer_grade", { customerId: result.entityId, grade: g });
      if (r.ok) {
        setQuickGrade(g);
        burstFrom(from);
        toast.success(`已评定为 ${g} 级`);
      } else {
        toast.error(r.message);
      }
    } finally {
      setGrading(false);
    }
  };

  const chip =
    state === "done"
      ? { label: "已执行", cls: "bg-ok/12 text-ok" }
      : state === "cancelled"
        ? { label: "已取消", cls: "bg-muted text-muted-foreground" }
        : state === "failed"
          ? { label: "没成功", cls: "bg-destructive/10 text-destructive" }
          : state === "running"
            ? { label: "执行中", cls: "bg-brand-soft text-brand-ink" }
            : card.danger
              ? { label: "等你确认 · 删除后无法恢复", cls: "bg-destructive/10 text-destructive" }
              : card.outward
                ? { label: "等你确认 · 会发给对方", cls: "bg-warn-soft text-warn" }
                : { label: "等你确认", cls: "bg-brand-soft text-brand-ink" };

  const showPostGrade =
    state === "done" &&
    result?.ok &&
    result.entityKind === "customer" &&
    !!result.entityId &&
    (card.kind === "create_customer" || card.kind === "convert_lead");

  return (
    <div
      data-state={state}
      className={cn(
        "relative max-w-[40rem] overflow-hidden rounded-[10px] rounded-bl-[2px] border border-line bg-card p-4 shadow-e1",
        state === "cancelled" && "opacity-60",
      )}
    >
      {(state === "pending" || state === "running") && <CardSky color="sky" />}
      <div className="relative mb-2.5 flex items-center gap-2">
        <span className="text-[13px] text-muted-foreground">
          <b className="font-semibold text-foreground">{agentName}</b> {state === "done" ? "已经做好" : "想要"}
        </span>
        <span className={cn("ml-auto shrink-0 rounded-md px-2 py-0.5 text-[11.5px] font-medium", chip.cls)}>{chip.label}</span>
      </div>
      <h4 className="relative mb-2.5 text-[15px] leading-snug font-semibold tracking-[-0.005em]">{card.title}</h4>

      {card.fields.length > 0 && (
        <dl className="relative mb-3 grid grid-cols-[minmax(4rem,auto)_1fr] gap-x-3 gap-y-1 text-sm">
          {card.fields.map((f, i) => (
            <div key={i} className="contents">
              <dt className="truncate text-muted-foreground">{f.label}</dt>
              <dd className="min-w-0 break-words tabular-nums">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {card.edit?.map((e) => {
        const curVal = params[e.key] ?? "";
        if (e.type === "pills" && e.options?.length) {
          return (
            <div key={e.key} className="relative mb-2.5">
              <span className="mb-1.5 block text-xs text-muted-foreground">{e.label}</span>
              <div className="flex flex-wrap gap-1.5">
                {e.options.map((opt) => {
                  const active = curVal === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={locked}
                      onClick={() => onChange({ params: { ...params, [e.key]: opt.value } })}
                      className={cn(
                        "h-7 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:opacity-60",
                        active
                          ? (GRADE_PILL_STYLE[opt.value] ?? "border-brand bg-brand-soft text-brand-ink")
                          : "border-border bg-background text-foreground/80 hover:bg-muted",
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        }
        if (e.type === "select" && e.options?.length) {
          return (
            <label key={e.key} className="mb-2 block">
              <span className="mb-1 block text-xs text-muted-foreground">{e.label}</span>
              <NativeSelect
                value={curVal}
                disabled={locked}
                onChange={(ev) => onChange({ params: { ...params, [e.key]: ev.target.value } })}
              >
                {e.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          );
        }
        return (
          <label key={e.key} className="mb-2 block">
            <span className="mb-1 block text-xs text-muted-foreground">{e.label}</span>
            {e.multiline || e.type === "textarea" ? (
              <Textarea
                value={curVal}
                disabled={locked}
                placeholder={e.placeholder}
                onChange={(ev) => onChange({ params: { ...params, [e.key]: ev.target.value } })}
                rows={Math.min(10, Math.max(3, curVal.split("\n").length + 1))}
                className="text-sm"
              />
            ) : (
              <Input
                type={e.type === "number" ? "number" : e.type === "date" ? "date" : "text"}
                value={curVal}
                disabled={locked}
                placeholder={e.placeholder}
                onChange={(ev) => onChange({ params: { ...params, [e.key]: ev.target.value } })}
              />
            )}
          </label>
        );
      })}

      {result && (
        <p className={cn("mb-2 flex items-start gap-1.5 text-sm", result.ok ? "text-ok" : "text-destructive")}>
          {result.ok ? <Check className="mt-0.5 size-4 shrink-0" /> : <CircleAlert className="mt-0.5 size-4 shrink-0" />}
          {result.message}
        </p>
      )}

      {/* 客户建档 / 线索转客户成功后，直接内联提供 S/A/B/C/D 评级条 */}
      {showPostGrade && (
        <div className="mb-2.5 flex flex-wrap items-center gap-1.5 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-2">
          <span className="mr-1 text-xs text-muted-foreground">顺手评个等级：</span>
          {CUSTOMER_GRADES.map((g) => (
            <button
              key={g}
              type="button"
              disabled={grading}
              onClick={(e) => void applyPostGrade(g, e.currentTarget)}
              className={cn(
                "h-6 rounded-md border px-2 text-xs font-semibold transition-colors",
                quickGrade === g ? GRADE_PILL_STYLE[g] : "border-border bg-card text-foreground/80 hover:bg-muted",
              )}
            >
              {g} 级
            </button>
          ))}
        </div>
      )}

      <div className="relative flex flex-wrap items-center gap-2">
        {state === "done" ? (
          result?.href && (
            <Button asChild size="xs" variant="outline">
              <Link href={result.href}>
                {result.hrefLabel ?? "打开"} <ArrowRight />
              </Link>
            </Button>
          )
        ) : state === "cancelled" ? null : (card.outward || card.danger) && !confirmOutward ? (
          <Button
            size="sm"
            variant={card.danger ? "destructive" : "default"}
            disabled={state === "running"}
            onClick={() => setConfirmOutward(true)}
          >
            {card.danger ? <Trash2 /> : <Send />} {card.confirm}
          </Button>
        ) : (
          <>
            {card.danger ? (
              <span className="text-xs text-destructive">删除后无法恢复，确定吗？</span>
            ) : (
              card.outward && <span className="text-xs text-warn">确认后会立即发给对方，无法撤回</span>
            )}
            <Button
              size="sm"
              variant={card.danger ? "destructive" : "default"}
              disabled={state === "running"}
              onClick={(e) => run(e.currentTarget)}
            >
              {state === "running" ? <LoaderCircle /> : <Check />}
              {card.outward || card.danger ? `确认${card.confirm}` : card.confirm}
            </Button>
          </>
        )}
        {(state === "pending" || state === "failed") && (
          <Button size="sm" variant="ghost" onClick={() => onChange({ state: "cancelled" })}>
            取消
          </Button>
        )}
        {card.alt && state !== "done" && state !== "cancelled" && (
          <Button asChild size="xs" variant="ghost" className="ml-auto">
            <Link href={card.alt.href}>
              {card.alt.label} <ArrowRight />
            </Link>
          </Button>
        )}
      </div>
    </div>
  );
}
