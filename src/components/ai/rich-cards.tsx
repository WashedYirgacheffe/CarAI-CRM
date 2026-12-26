"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Award,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Layers,
  ListChecks,
  LoaderCircle,
  Scale,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  TriangleAlert,
} from "@/components/icons";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/native-select";
import { EntityAvatar } from "@/components/crm/entity-avatar";
import { AvatarUpload } from "@/components/crm/avatar-upload";
import { burstFrom, CardSky } from "@/components/agentes/sky";
import { executeAiAction } from "@/lib/ai-action-client";
import { CUSTOMER_GRADES, GRADE_META, countryName, matchCountryCode } from "@/lib/crm";
import { LEAD_INTENT_OPTIONS, splitRuleTokens, type LeadIntakeRules } from "@/lib/lead-rules";
import type { RichCard } from "@/lib/ai-cards";
import { cn } from "@/lib/utils";

const BADGE_TONE = {
  brand: "bg-brand-soft text-brand-ink",
  emerald: "bg-emerald-50 text-emerald-700",
  amber: "bg-amber-50 text-amber-800",
  rose: "bg-rose-50 text-rose-700",
  muted: "bg-muted text-muted-foreground",
} as const;

const GRADE_STYLE: Record<string, string> = {
  S: "border-rose-300 bg-rose-50 text-rose-700",
  A: "border-amber-300 bg-amber-50 text-amber-800",
  B: "border-sky-300 bg-sky-50 text-sky-700",
  C: "border-emerald-300 bg-emerald-50 text-emerald-700",
  D: "border-slate-300 bg-slate-100 text-slate-700",
};

export function RichCardView({
  card,
  busy,
  last,
  onReply,
  onNavigate,
}: {
  card: RichCard;
  busy: boolean;
  last: boolean;
  onReply: (text: string) => void;
  onNavigate?: () => void;
}) {
  switch (card.kind) {
    case "grade_picker":
      return <GradePickerCard card={card} onNavigate={onNavigate} />;
    case "task_plan":
      return <TaskPlanCard card={card} />;
    case "select_list":
      return <SelectListCard card={card} busy={busy} onReply={onReply} onNavigate={onNavigate} />;
    case "batch_preview":
      return <BatchPreviewCard card={card} onNavigate={onNavigate} />;
    case "entity_card":
      return <EntityCard card={card} busy={busy} onReply={onReply} onNavigate={onNavigate} />;
    case "multi_choice":
      return <MultiChoiceCard card={card} busy={busy} last={last} onReply={onReply} />;
    case "compare_card":
      return <CompareCard card={card} busy={busy} onReply={onReply} />;
    case "avatar_card":
      return <AvatarSetCard card={card} />;
    case "lead_rules_card":
      return <LeadRulesConfigCard card={card} />;
    case "scorecard":
      return <ScorecardView card={card} onNavigate={onNavigate} />;
    case "action_grid":
      return <ActionGridCard card={card} busy={busy} onReply={onReply} onNavigate={onNavigate} />;
  }
}

/* ---------------- 1. 客户 S/A/B/C/D 评级互动卡 ---------------- */

function GradePickerCard({
  card,
  onNavigate,
}: {
  card: Extract<RichCard, { kind: "grade_picker" }>;
  onNavigate?: () => void;
}) {
  const [grades, setGrades] = useState<Record<string, string>>(
    Object.fromEntries(card.items.map((i) => [i.customerId, i.currentGrade ?? ""])),
  );
  const [stars, setStars] = useState<Record<string, number>>(
    Object.fromEntries(card.items.map((i) => [i.customerId, i.star ?? 0])),
  );
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [batchBusy, setBatchBusy] = useState(false);

  const hasRec = card.items.some((i) => i.recommendedGrade);

  async function applyOne(customerId: string, grade: string, star?: number, el?: HTMLElement) {
    setSaving((s) => ({ ...s, [customerId]: true }));
    try {
      const r = await executeAiAction("set_customer_grade", {
        customerId,
        grade,
        ...(star !== undefined ? { star: String(star) } : {}),
      });
      if (r.ok) {
        setGrades((g) => ({ ...g, [customerId]: grade }));
        if (star !== undefined) setStars((st) => ({ ...st, [customerId]: star }));
        setSaved((sv) => ({ ...sv, [customerId]: true }));
        burstFrom(el);
        toast.success(r.message);
      } else {
        toast.error(r.message);
      }
    } finally {
      setSaving((s) => ({ ...s, [customerId]: false }));
    }
  }

  async function applyAllRecommended(el?: HTMLElement) {
    setBatchBusy(true);
    let okCount = 0;
    for (const item of card.items) {
      if (!item.recommendedGrade) continue;
      const r = await executeAiAction("set_customer_grade", {
        customerId: item.customerId,
        grade: item.recommendedGrade,
        ...(item.star ? { star: String(item.star) } : {}),
      });
      if (r.ok) {
        okCount++;
        setGrades((g) => ({ ...g, [item.customerId]: item.recommendedGrade! }));
        setSaved((sv) => ({ ...sv, [item.customerId]: true }));
      }
    }
    setBatchBusy(false);
    if (okCount) {
      burstFrom(el);
      toast.success(`已为 ${okCount} 位客户应用推荐等级`);
    }
  }

  return (
    <div className="relative max-w-[40rem] overflow-hidden rounded-2xl border border-line bg-card p-4 shadow-e1">
      <CardSky color="sky" />
      <div className="relative mb-3 flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[15px] font-semibold">
            <Award className="size-4 shrink-0 text-brand" />
            <span>{card.title}</span>
          </div>
          {card.subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{card.subtitle}</p>}
        </div>
        {hasRec && card.items.length > 1 && (
          <Button size="xs" variant="brand" disabled={batchBusy} onClick={(e) => void applyAllRecommended(e.currentTarget)}>
            {batchBusy ? <LoaderCircle className="size-3.5" /> : <CheckCircle2 className="size-3.5" />}
            一键采纳 AI 推荐
          </Button>
        )}
      </div>

      <div className="relative space-y-2.5">
        {card.items.map((item) => {
          const cur = grades[item.customerId] ?? "";
          const curStar = stars[item.customerId] ?? 0;
          const busyItem = !!saving[item.customerId];
          return (
            <div key={item.customerId} className="rounded-xl border border-border/70 bg-muted/25 p-3">
              <div className="flex items-center gap-2.5">
                <EntityAvatar src={item.avatarUrl} name={item.name} shape="rounded" size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <Link
                      href={`/customers/${item.customerId}`}
                      onClick={onNavigate}
                      className="truncate text-sm font-medium hover:text-primary hover:underline"
                    >
                      {item.name}
                    </Link>
                    {saved[item.customerId] && (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-1.5 py-px text-[11px] font-medium text-emerald-700">
                        <Check className="size-3" /> 已保存
                      </span>
                    )}
                  </div>
                  {item.subtitle && <p className="truncate text-xs text-muted-foreground">{item.subtitle}</p>}
                </div>
                {item.recommendedGrade && (
                  <span className="shrink-0 rounded-md bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand-ink">
                    推荐 {item.recommendedGrade} 级
                  </span>
                )}
              </div>

              {item.reason && <p className="mt-1.5 text-xs text-muted-foreground">{item.reason}</p>}

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {CUSTOMER_GRADES.map((g) => {
                  const active = cur === g;
                  const meta = GRADE_META[g];
                  return (
                    <button
                      key={g}
                      type="button"
                      disabled={busyItem}
                      title={meta ? `${g} 级 · ${meta.label}` : `${g} 级`}
                      onClick={(e) => void applyOne(item.customerId, g, undefined, e.currentTarget)}
                      className={cn(
                        "inline-flex h-7 min-w-11 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-semibold transition-all active:scale-95 disabled:opacity-50",
                        active ? GRADE_STYLE[g] : "border-border bg-card text-foreground/80 hover:bg-muted",
                        item.recommendedGrade === g && !active && "border-brand/50 ring-1 ring-brand/25",
                      )}
                    >
                      {g} 级
                    </button>
                  );
                })}

                {/* 星级同步评定 */}
                <span className="ml-auto flex items-center gap-0.5 pl-2">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      disabled={busyItem}
                      aria-label={`设为 ${n} 星`}
                      onClick={() => void applyOne(item.customerId, cur, n)}
                      className="p-0.5 text-muted-foreground/40 transition-colors hover:text-amber-500"
                    >
                      <Star className={cn("size-3.5", n <= curStar && "fill-amber-400 text-amber-500")} />
                    </button>
                  ))}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------------- 2. 多任务顺序规划进度卡 ---------------- */

function TaskPlanCard({ card }: { card: Extract<RichCard, { kind: "task_plan" }> }) {
  const doneCount = card.steps.filter((s) => s.status === "done").length;
  const pct = card.steps.length ? Math.round((doneCount / card.steps.length) * 100) : 0;

  return (
    <div className="max-w-[40rem] rounded-2xl border border-line bg-card p-3.5 shadow-e1">
      <div className="flex items-center gap-2">
        <ListChecks className="size-4 shrink-0 text-brand" />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{card.title}</span>
        <span className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
          {doneCount} / {card.steps.length}
        </span>
      </div>
      {card.summary && <p className="mt-1 text-xs text-muted-foreground">{card.summary}</p>}
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </div>
      <ol className="mt-2.5 space-y-1.5">
        {card.steps.map((step, idx) => (
          <li key={step.id} className="flex items-start gap-2 rounded-lg px-1.5 py-1 text-[13px]">
            <span className="mt-0.5 shrink-0">
              {step.status === "done" ? (
                <CheckCircle2 className="size-4 text-emerald-600" />
              ) : step.status === "running" ? (
                <LoaderCircle className="size-4 text-brand" />
              ) : step.status === "failed" ? (
                <CircleAlert className="size-4 text-destructive" />
              ) : (
                <span className="grid size-4 place-items-center rounded-full border border-border text-[10px] text-muted-foreground tabular-nums">
                  {idx + 1}
                </span>
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  "block leading-snug font-medium",
                  step.status === "done" && "text-foreground/75",
                  step.status === "skipped" && "line-through text-muted-foreground",
                )}
              >
                {step.title}
              </span>
              {(step.result || step.detail) && (
                <span className="block text-xs text-muted-foreground">{step.result || step.detail}</span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/* ---------------- 3. 可勾选富列表选择卡 ---------------- */

function SelectListCard({
  card,
  busy,
  onReply,
  onNavigate,
}: {
  card: Extract<RichCard, { kind: "select_list" }>;
  busy: boolean;
  onReply: (text: string) => void;
  onNavigate?: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(card.items.filter((i) => i.selected).map((i) => i.id)));
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const toggle = (id: string) => {
    setSelected((prev) => {
      if (card.mode === "single") return prev.has(id) ? new Set() : new Set([id]);
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };

  const pickedItems = card.items.filter((i) => selected.has(i.id));
  const allPicked = card.items.length > 0 && pickedItems.length === card.items.length;

  async function triggerAction(act: Extract<RichCard, { kind: "select_list" }>["actions"][number], el?: HTMLElement) {
    if (!pickedItems.length) return;
    const idsStr = pickedItems.map((i) => i.id).join(",");
    const titlesStr = pickedItems.map((i) => i.title).join("、");
    if (act.mode === "prompt") {
      const msg = act.target.replace(/\{\{ids\}\}/g, idsStr).replace(/\{\{titles\}\}/g, titlesStr);
      onReply(msg);
      return;
    }
    setRunningAction(act.label);
    setActionMsg(null);
    try {
      const params: Record<string, string> = {
        ...(act.extraParams ?? {}),
        leadIds: idsStr,
        customerIds: idsStr,
      };
      const r = await executeAiAction(act.target, params);
      setActionMsg({ ok: r.ok, text: r.message });
      if (r.ok) {
        burstFrom(el);
        toast.success(r.message);
        window.dispatchEvent(new Event("crm:widgets-refresh"));
      } else {
        toast.error(r.message);
      }
    } finally {
      setRunningAction(null);
    }
  }

  return (
    <div className="max-w-[40rem] overflow-hidden rounded-2xl border border-line bg-card shadow-e1">
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold">{card.title}</div>
          {card.subtitle && <div className="truncate text-xs text-muted-foreground">{card.subtitle}</div>}
        </div>
        {card.mode === "multi" && (
          <button
            type="button"
            onClick={() => setSelected(allPicked ? new Set() : new Set(card.items.map((i) => i.id)))}
            className="shrink-0 text-xs text-primary hover:underline"
          >
            {allPicked ? "取消全选" : `全选 (${card.items.length})`}
          </button>
        )}
      </div>

      <ul className="max-h-80 divide-y divide-border/50 overflow-y-auto">
        {card.items.map((it) => {
          const checked = selected.has(it.id);
          return (
            <li
              key={it.id}
              onClick={() => toggle(it.id)}
              className={cn(
                "flex cursor-pointer items-center gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-muted/50",
                checked && "bg-brand-soft/25",
              )}
            >
              <Checkbox checked={checked} onCheckedChange={() => toggle(it.id)} onClick={(e) => e.stopPropagation()} aria-label={`选择 ${it.title}`} />
              <EntityAvatar src={it.avatarUrl} name={it.title} shape="rounded" size="sm" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-medium">{it.title}</span>
                  {it.badge && (
                    <span className={cn("shrink-0 rounded-md px-1.5 py-px text-[11px] font-medium", BADGE_TONE[it.badgeTone ?? "muted"])}>
                      {it.badge}
                    </span>
                  )}
                </div>
                {it.subtitle && <p className="truncate text-xs text-muted-foreground">{it.subtitle}</p>}
              </div>
              {it.meta && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{it.meta}</span>}
              {it.href && (
                <Link
                  href={it.href}
                  onClick={(e) => {
                    e.stopPropagation();
                    onNavigate?.();
                  }}
                  aria-label="打开详情"
                  className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <ChevronRight className="size-4" />
                </Link>
              )}
            </li>
          );
        })}
      </ul>

      {actionMsg && (
        <p className={cn("border-t border-border/60 px-3.5 py-2 text-xs", actionMsg.ok ? "text-emerald-700" : "text-destructive")}>
          {actionMsg.text}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/20 px-3.5 py-2.5">
        <span className="mr-auto text-xs text-muted-foreground">
          已选 <b className="font-semibold text-foreground tabular-nums">{pickedItems.length}</b> {card.entityLabel ?? "项"}
        </span>
        {card.actions.map((act) => (
          <Button
            key={act.label}
            type="button"
            size="xs"
            variant={act.variant ?? "outline"}
            disabled={!pickedItems.length || busy || !!runningAction}
            onClick={(e) => void triggerAction(act, e.currentTarget)}
          >
            {runningAction === act.label && <LoaderCircle className="size-3" />}
            {act.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

/* ---------------- 4. 批量名片 / 多记录建档顺序执行卡 ---------------- */

type RowStatus = {
  state: "pending" | "running" | "done" | "failed";
  message?: string;
  href?: string;
  entityId?: string;
  grade?: string;
};

function BatchPreviewCard({
  card,
  onNavigate,
}: {
  card: Extract<RichCard, { kind: "batch_preview" }>;
  onNavigate?: () => void;
}) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set(card.items.filter((i) => i.selected !== false).map((i) => i.id)));
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>(() => {
    const nameKey = card.entity === "lead" ? "companyName" : "name";
    return Object.fromEntries(
      card.items.map((i) => [
        i.id,
        {
          ...i.params,
          ...(!i.params[nameKey] && i.title ? { [nameKey]: i.title } : {}),
          ...(i.recommendedGrade && !i.params.grade ? { grade: i.recommendedGrade } : {}),
        },
      ]),
    );
  });
  const [statuses, setStatuses] = useState<Record<string, RowStatus>>({});
  const [runningAll, setRunningAll] = useState(false);

  const selectedIds = card.items.filter((i) => checked.has(i.id) && statuses[i.id]?.state !== "done").map((i) => i.id);
  const doneCount = card.items.filter((i) => statuses[i.id]?.state === "done").length;

  const setField = (id: string, key: string, value: string) =>
    setEdits((prev) => ({ ...prev, [id]: { ...(prev[id] ?? {}), [key]: value } }));

  async function runSequential(el?: HTMLElement) {
    if (!selectedIds.length || runningAll) return;
    setRunningAll(true);
    const actionKind = card.entity === "lead" ? "create_lead" : "create_customer";
    const nameKey = card.entity === "lead" ? "companyName" : "name";
    let okCount = 0;
    for (const id of selectedIds) {
      setStatuses((s) => ({ ...s, [id]: { state: "running" } }));
      try {
        const item = card.items.find((x) => x.id === id);
        const rawParams = edits[id] ?? {};
        const normCountry = rawParams.country ? (matchCountryCode(rawParams.country) ?? rawParams.country) : rawParams.country;
        const params: Record<string, string> = {
          ...rawParams,
          ...(rawParams[nameKey]?.trim() ? {} : item?.title ? { [nameKey]: item.title } : {}),
          ...(normCountry ? { country: normCountry } : {}),
        };
        const r = await executeAiAction(actionKind, params);
        setStatuses((s) => ({
          ...s,
          [id]: {
            state: r.ok ? "done" : "failed",
            message: r.message,
            href: r.href,
            entityId: r.entityId,
            grade: params.grade ?? "",
          },
        }));
        if (r.ok) okCount++;
      } catch {
        setStatuses((s) => ({ ...s, [id]: { state: "failed", message: "执行失败" } }));
      }
    }
    setRunningAll(false);
    if (okCount) {
      burstFrom(el);
      toast.success(`已按顺序创建 ${okCount} 条${card.entity === "lead" ? "线索" : "客户"}`);
      window.dispatchEvent(new Event("crm:widgets-refresh"));
    }
  }

  async function gradeAfterCreate(rowId: string, customerId: string, grade: string) {
    const r = await executeAiAction("set_customer_grade", { customerId, grade });
    if (r.ok) {
      setStatuses((s) => ({ ...s, [rowId]: { ...s[rowId], grade } }));
      toast.success(`已设为 ${grade} 级`);
    } else {
      toast.error(r.message);
    }
  }

  return (
    <div className="relative max-w-[42rem] overflow-hidden rounded-2xl border border-line bg-card shadow-e1">
      <CardSky color="sky" />
      <div className="relative flex items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[15px] font-semibold">
            <Layers className="size-4 shrink-0 text-brand" />
            <span>{card.title}</span>
          </div>
          {card.subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{card.subtitle}</p>}
        </div>
        <span className="shrink-0 rounded-md bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand-ink tabular-nums">
          已完成 {doneCount}/{card.items.length}
        </span>
      </div>

      <div className="divide-y divide-border/60">
        {card.items.map((item, idx) => {
          const st = statuses[item.id];
          const isDone = st?.state === "done";
          const isRunning = st?.state === "running";
          const p = edits[item.id] ?? {};
          const nameKey = card.entity === "lead" ? "companyName" : "name";
          const emailKey = card.entity === "lead" ? "email" : "contactEmail";
          const contactKey = card.entity === "lead" ? "contactName" : "contactName";

          return (
            <div key={item.id} className={cn("space-y-2 px-4 py-3", isDone && "bg-emerald-50/35")}>
              <div className="flex items-start gap-2.5">
                <Checkbox
                  checked={checked.has(item.id)}
                  disabled={isDone || runningAll}
                  onCheckedChange={(v) =>
                    setChecked((prev) => {
                      const n = new Set(prev);
                      if (v) n.add(item.id);
                      else n.delete(item.id);
                      return n;
                    })
                  }
                  className="mt-1"
                  aria-label={`选择第 ${idx + 1} 条`}
                />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-muted px-1.5 py-px text-[11px] font-medium text-muted-foreground tabular-nums">#{idx + 1}</span>
                    <Input
                      value={p[nameKey] ?? item.title}
                      disabled={isDone || runningAll}
                      onChange={(e) => setField(item.id, nameKey, e.target.value)}
                      className="h-7 min-w-36 flex-1 text-sm font-medium"
                      placeholder={card.entity === "lead" ? "公司名称" : "客户名称"}
                    />
                    {p.country && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{countryName(p.country)}</span>
                    )}
                    {isRunning && <LoaderCircle className="size-4 text-brand" />}
                    {isDone && st.href && (
                      <Link href={st.href} onClick={onNavigate} className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline">
                        打开 <ArrowRight className="size-3" />
                      </Link>
                    )}
                  </div>

                  <div className="grid gap-1.5 sm:grid-cols-2">
                    <Input
                      value={p[contactKey] ?? ""}
                      disabled={isDone || runningAll}
                      onChange={(e) => setField(item.id, contactKey, e.target.value)}
                      className="h-7 text-xs"
                      placeholder="联系人"
                    />
                    <Input
                      value={p[emailKey] ?? ""}
                      disabled={isDone || runningAll}
                      onChange={(e) => setField(item.id, emailKey, e.target.value)}
                      className="h-7 text-xs"
                      placeholder="邮箱"
                    />
                  </div>

                  {item.subtitle && <p className="text-xs text-muted-foreground">{item.subtitle}</p>}
                  {item.warning && !isDone && (
                    <p className="flex items-center gap-1 text-xs text-amber-700">
                      <TriangleAlert className="size-3.5 shrink-0" /> {item.warning}
                    </p>
                  )}

                  {/* 创建前预选等级 或 创建后一键直接写库评级 */}
                  {card.entity === "customer" && card.promptGrade && (
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      <span className="mr-1 text-[11px] text-muted-foreground">{isDone ? "调整等级：" : "预设等级："}</span>
                      {CUSTOMER_GRADES.map((g) => {
                        const active = (isDone ? st.grade : p.grade) === g;
                        return (
                          <button
                            key={g}
                            type="button"
                            disabled={runningAll}
                            onClick={() => {
                              if (isDone && st.entityId) void gradeAfterCreate(item.id, st.entityId, g);
                              else setField(item.id, "grade", active ? "" : g);
                            }}
                            className={cn(
                              "h-6 rounded-md border px-2 text-[11px] font-semibold transition-colors",
                              active ? GRADE_STYLE[g] : "border-border bg-card text-foreground/75 hover:bg-muted",
                            )}
                          >
                            {g}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {st?.message && (
                    <p className={cn("text-xs", st.state === "done" ? "text-emerald-700" : "text-destructive")}>{st.message}</p>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/20 px-4 py-2.5">
        <span className="mr-auto text-xs text-muted-foreground">
          待创建 <b className="font-semibold text-foreground tabular-nums">{selectedIds.length}</b> 条（按顺序逐条落库）
        </span>
        <Button type="button" size="sm" variant="brand" disabled={!selectedIds.length || runningAll} onClick={(e) => void runSequential(e.currentTarget)}>
          {runningAll ? <LoaderCircle className="size-4" /> : <Check className="size-4" />}
          {runningAll ? "按顺序创建中…" : `一键依次创建 (${selectedIds.length})`}
        </Button>
      </div>
    </div>
  );
}

/* ---------------- 5. 实体档案速览卡 ---------------- */

function EntityCard({
  card,
  busy,
  onReply,
  onNavigate,
}: {
  card: Extract<RichCard, { kind: "entity_card" }>;
  busy: boolean;
  onReply: (text: string) => void;
  onNavigate?: () => void;
}) {
  return (
    <div className="max-w-[40rem] rounded-2xl border border-line bg-card p-4 shadow-e1">
      <div className="flex items-start gap-3">
        <EntityAvatar
          src={card.avatarUrl}
          name={card.title}
          shape={card.entity === "user" ? "circle" : "rounded"}
          size="md"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="truncate text-[15px] font-semibold">{card.title}</h4>
            {card.grade && (
              <span className={cn("rounded-md border px-1.5 py-px text-[11px] font-semibold", GRADE_STYLE[card.grade] ?? "bg-muted")}>
                {card.grade} 级
              </span>
            )}
            {card.badges?.map((b) => (
              <span key={b} className="rounded-md bg-muted px-1.5 py-px text-[11px] text-muted-foreground">
                {b}
              </span>
            ))}
          </div>
          {card.subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{card.subtitle}</p>}
          {card.star !== undefined && card.star > 0 && (
            <div className="mt-1 flex items-center gap-0.5">
              {Array.from({ length: 5 }, (_, i) => (
                <Star key={i} className={cn("size-3", i < card.star! ? "fill-amber-400 text-amber-500" : "text-muted-foreground/30")} />
              ))}
            </div>
          )}
        </div>
      </div>

      {card.fields.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border/60 pt-3 text-xs sm:grid-cols-3">
          {card.fields.map((f, i) => (
            <div key={i} className="min-w-0">
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd className="mt-0.5 truncate font-medium text-foreground" title={f.value}>
                {f.value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {card.buttons && card.buttons.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border/60 pt-2.5">
          {card.buttons.map((b) =>
            b.href ? (
              <Button key={b.label} asChild size="xs" variant={b.variant ?? "outline"}>
                <Link href={b.href} onClick={onNavigate}>
                  {b.label} <ArrowRight />
                </Link>
              </Button>
            ) : (
              <Button key={b.label} type="button" size="xs" variant={b.variant ?? "outline"} disabled={busy} onClick={() => b.reply && onReply(b.reply)}>
                {b.label}
              </Button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------- 6. 富交互单选/多选确认卡 ---------------- */

function MultiChoiceCard({
  card,
  busy,
  last,
  onReply,
}: {
  card: Extract<RichCard, { kind: "multi_choice" }>;
  busy: boolean;
  last: boolean;
  onReply: (text: string) => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [submitted, setSubmitted] = useState(false);

  const toggle = (reply: string) => {
    setPicked((prev) => {
      const n = new Set(prev);
      if (n.has(reply)) n.delete(reply);
      else n.add(reply);
      return n;
    });
  };

  return (
    <div className="max-w-[40rem] rounded-2xl border border-line bg-card p-3.5 shadow-e1">
      <p className="text-sm font-semibold">{card.question}</p>
      {card.subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{card.subtitle}</p>}
      <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
        {card.options.map((opt) => {
          const on = picked.has(opt.reply);
          return (
            <button
              key={opt.reply}
              type="button"
              disabled={busy || submitted || (!last && card.mode === "single")}
              onClick={() => {
                if (card.mode === "single") {
                  setSubmitted(true);
                  onReply(opt.reply);
                } else {
                  toggle(opt.reply);
                }
              }}
              className={cn(
                "flex items-start gap-2 rounded-xl border px-3 py-2 text-left transition-all enabled:hover:bg-muted/60 disabled:opacity-60",
                on ? "border-brand bg-brand-soft/35" : opt.recommended ? "border-brand/40 bg-card" : "border-border bg-card",
              )}
            >
              {card.mode === "multi" && <Checkbox checked={on} className="mt-0.5 pointer-events-none" />}
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-[13px] font-medium">
                  <span className="truncate">{opt.label}</span>
                  {opt.recommended && <span className="rounded bg-brand-soft px-1.5 py-px text-[10px] font-semibold text-brand-ink">推荐</span>}
                  {opt.tag && <span className="rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">{opt.tag}</span>}
                </span>
                {opt.detail && <span className="mt-0.5 block text-xs text-muted-foreground">{opt.detail}</span>}
              </span>
            </button>
          );
        })}
      </div>
      {card.mode === "multi" && (
        <div className="mt-3 flex items-center justify-between">
          <span className="text-xs text-muted-foreground">可多选 · 已选 {picked.size} 项</span>
          <Button
            type="button"
            size="xs"
            variant="brand"
            disabled={!picked.size || busy || submitted}
            onClick={() => {
              setSubmitted(true);
              const selectedOpts = card.options.filter((o) => picked.has(o.reply));
              onReply(`我选择了：${selectedOpts.map((o) => o.reply).join("；")}`);
            }}
          >
            <Check className="size-3.5" />
            {card.submitLabel ?? `确认已选 (${picked.size})`}
          </Button>
        </div>
      )}
    </div>
  );
}

/* ---------------- 7. 横向对比决策卡 ---------------- */

function CompareCard({
  card,
  busy,
  onReply,
}: {
  card: Extract<RichCard, { kind: "compare_card" }>;
  busy: boolean;
  onReply: (text: string) => void;
}) {
  return (
    <div className="max-w-[44rem] rounded-2xl border border-line bg-card p-4 shadow-e1">
      <div className="mb-3 flex items-center gap-1.5">
        <Scale className="size-4 text-brand" />
        <div>
          <h4 className="text-sm font-semibold">{card.title}</h4>
          {card.subtitle && <p className="text-xs text-muted-foreground">{card.subtitle}</p>}
        </div>
      </div>
      <div className={cn("grid gap-2.5", card.columns.length === 2 ? "sm:grid-cols-2" : "sm:grid-cols-3")}>
        {card.columns.map((col, idx) => (
          <div
            key={idx}
            className={cn(
              "flex flex-col rounded-xl border p-3",
              col.recommended ? "border-brand bg-brand-soft/20" : "border-border/70 bg-muted/15",
            )}
          >
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-semibold">{col.title}</span>
              {(col.recommended || col.badge) && (
                <span className="ml-auto shrink-0 rounded-md bg-brand-soft px-1.5 py-px text-[10.5px] font-medium text-brand-ink">
                  {col.badge ?? "推荐"}
                </span>
              )}
            </div>
            {col.subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{col.subtitle}</p>}
            <dl className="mt-2.5 flex-1 space-y-1.5 border-t border-border/50 pt-2 text-xs">
              {col.metrics.map((m, mi) => (
                <div key={mi} className="flex items-baseline justify-between gap-2">
                  <dt className="text-muted-foreground">{m.label}</dt>
                  <dd className="text-right font-medium text-foreground tabular-nums">{m.value}</dd>
                </div>
              ))}
            </dl>
            {col.actionReply && (
              <Button
                type="button"
                size="xs"
                variant={col.recommended ? "brand" : "outline"}
                disabled={busy}
                className="mt-3 w-full"
                onClick={() => onReply(col.actionReply!)}
              >
                {col.actionLabel ?? `选择「${col.title}」`}
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------- 8. 客户 / 用户头像互动设置卡 ---------------- */

function AvatarSetCard({ card }: { card: Extract<RichCard, { kind: "avatar_card" }> }) {
  const [url, setUrl] = useState(card.currentAvatarUrl ?? "");
  const [applyingSuggested, setApplyingSuggested] = useState(false);

  async function saveAvatar(nextUrl: string | null) {
    const r =
      card.target === "customer" && card.targetId
        ? await executeAiAction("set_customer_avatar", { customerId: card.targetId, avatarUrl: nextUrl ?? "" })
        : await executeAiAction("update_profile", { onlyAvatar: "true", avatarUrl: nextUrl ?? "" });
    if (r.ok) setUrl(nextUrl ?? "");
    return r;
  }

  return (
    <div className="max-w-[38rem] rounded-2xl border border-line bg-card p-4 shadow-e1">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold">{card.title ?? `设置${card.target === "user" ? "我的" : `客户「${card.targetName}」`}头像`}</h4>
          <p className="text-xs text-muted-foreground">可直接拖入或点击上传图片，支持裁剪缩放和预设风格</p>
        </div>
        {card.suggestedAvatarUrl && card.suggestedAvatarUrl !== url && (
          <Button
            type="button"
            size="xs"
            variant="brand"
            disabled={applyingSuggested}
            onClick={async (e) => {
              setApplyingSuggested(true);
              const r = await saveAvatar(card.suggestedAvatarUrl!);
              setApplyingSuggested(false);
              if (r.ok) {
                burstFrom(e.currentTarget);
                toast.success("已套用刚上传的图片为头像");
              } else {
                toast.error(r.message);
              }
            }}
          >
            {applyingSuggested ? <LoaderCircle className="size-3" /> : <Check className="size-3" />}
            一键套用刚发的图
          </Button>
        )}
      </div>
      <AvatarUpload
        value={url}
        displayName={card.targetName}
        shape={card.target === "user" ? "circle" : "rounded"}
        onSave={saveAvatar}
      />
    </div>
  );
}

/* ---------------- 9. 线索入池规则可视化配置卡 ---------------- */

function LeadRulesConfigCard({ card }: { card: Extract<RichCard, { kind: "lead_rules_card" }> }) {
  const [rules, setRules] = useState<LeadIntakeRules>(card.rules);
  const [incText, setIncText] = useState(card.rules.includeKeywords.join(", "));
  const [excText, setExcText] = useState(card.rules.excludeKeywords.join(", "));
  const [domText, setDomText] = useState(card.rules.excludeDomains.join(", "));
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);

  const toggleIntent = (v: string) =>
    setRules((r) => ({
      ...r,
      mailIntents: r.mailIntents.includes(v) ? r.mailIntents.filter((x) => x !== v) : [...r.mailIntents, v],
    }));

  async function save(el?: HTMLElement) {
    setSaving(true);
    // 仅提交本卡片可视化编辑的字段，交由服务端与现有规则合并，避免清空未展示的高级字段（指定邮箱/国家/去重天数/固定负责人等）
    const patch: Partial<LeadIntakeRules> = {
      mailEnabled: rules.mailEnabled,
      formEnabled: rules.formEnabled,
      excludeFreeMail: rules.excludeFreeMail,
      mailIntents: rules.mailIntents,
      defaultOwnerMode: rules.defaultOwnerMode,
      includeKeywords: splitRuleTokens(incText),
      excludeKeywords: splitRuleTokens(excText),
      excludeDomains: splitRuleTokens(domText, true).map((d) => d.replace(/^@/, "")),
    };
    const r = await executeAiAction("update_lead_intake_rules", { rules: JSON.stringify(patch) });
    setSaving(false);
    if (r.ok) {
      setDone(true);
      burstFrom(el);
      toast.success(r.message);
    } else {
      toast.error(r.message);
    }
  }

  return (
    <div className="relative max-w-[40rem] overflow-hidden rounded-2xl border border-line bg-card p-4 shadow-e1">
      {!done && <CardSky color="sky" />}
      <div className="relative mb-3 flex items-center gap-2">
        <SlidersHorizontal className="size-4 text-brand" />
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold">{card.title}</h4>
          {card.subtitle && <p className="text-xs text-muted-foreground">{card.subtitle}</p>}
        </div>
        {done && <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">已生效</span>}
      </div>

      <div className="relative space-y-3 text-xs">
        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-1.5">
            <Checkbox checked={rules.mailEnabled} onCheckedChange={(v) => setRules((r) => ({ ...r, mailEnabled: v === true }))} />
            陌生来信自动入线索
          </label>
          <label className="flex items-center gap-1.5">
            <Checkbox checked={rules.formEnabled} onCheckedChange={(v) => setRules((r) => ({ ...r, formEnabled: v === true }))} />
            询价表单自动入线索
          </label>
          <label className="flex items-center gap-1.5">
            <Checkbox checked={rules.excludeFreeMail} onCheckedChange={(v) => setRules((r) => ({ ...r, excludeFreeMail: v === true }))} />
            排除个人免费邮箱
          </label>
        </div>

        <div>
          <span className="mb-1 block text-muted-foreground">限定 AI 邮件意图（不选 = 全部意图）</span>
          <div className="flex flex-wrap gap-1.5">
            {LEAD_INTENT_OPTIONS.map((o) => {
              const on = rules.mailIntents.includes(o.value);
              return (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => toggleIntent(o.value)}
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 font-medium transition-colors",
                    on ? "border-brand bg-brand-soft text-brand-ink" : "border-border bg-card text-foreground/75 hover:bg-muted",
                  )}
                >
                  {o.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-muted-foreground">必须包含关键词</span>
            <Input value={incText} onChange={(e) => setIncText(e.target.value)} className="h-8 text-xs" placeholder="quote, MOQ, 报价" />
          </label>
          <label className="block space-y-1">
            <span className="text-muted-foreground">排除关键词</span>
            <Input value={excText} onChange={(e) => setExcText(e.target.value)} className="h-8 text-xs" placeholder="unsubscribe, spam" />
          </label>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-muted-foreground">排除发件域名</span>
            <Input value={domText} onChange={(e) => setDomText(e.target.value)} className="h-8 text-xs" placeholder="linkedin.com" />
          </label>
          <label className="block space-y-1">
            <span className="text-muted-foreground">默认归属方式</span>
            <NativeSelect
              value={rules.defaultOwnerMode}
              onChange={(e) => setRules((r) => ({ ...r, defaultOwnerMode: e.target.value as LeadIntakeRules["defaultOwnerMode"] }))}
              className="h-8 text-xs"
            >
              <option value="source_user">归属来源业务员</option>
              <option value="unassigned">统一进「待分配」池</option>
              <option value="fixed">指定固定负责人</option>
            </NativeSelect>
          </label>
        </div>

        <div className="flex items-center gap-2 pt-1">
          <Button type="button" size="xs" variant="brand" disabled={saving} onClick={(e) => void save(e.currentTarget)}>
            {saving ? <LoaderCircle className="size-3.5" /> : <Check className="size-3.5" />}
            保存入池规则
          </Button>
          <Button asChild size="xs" variant="ghost" className="ml-auto">
            <Link href="/leads">
              去线索页完整配置 <ArrowRight />
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- 10. 客户背调 / 询盘潜力评分卡 ---------------- */

function ScorecardView({
  card,
  onNavigate,
}: {
  card: Extract<RichCard, { kind: "scorecard" }>;
  onNavigate?: () => void;
}) {
  const [grade, setGrade] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const max = card.maxScore ?? 100;
  const ratio = Math.min(1, card.score / max);
  const tone = ratio >= 0.75 ? "text-emerald-700 bg-emerald-50" : ratio >= 0.5 ? "text-amber-800 bg-amber-50" : "text-rose-700 bg-rose-50";

  async function applyGrade(g: string, el?: HTMLElement) {
    if (!card.customerId) return;
    setBusy(true);
    const r = await executeAiAction("set_customer_grade", { customerId: card.customerId, grade: g });
    setBusy(false);
    if (r.ok) {
      setGrade(g);
      burstFrom(el);
      toast.success(`已将「${card.customerName ?? "客户"}」评定为 ${g} 级`);
    } else {
      toast.error(r.message);
    }
  }

  return (
    <div className="max-w-[40rem] rounded-2xl border border-line bg-card p-4 shadow-e1">
      <div className="flex items-start gap-3">
        <div className={cn("grid size-12 shrink-0 place-items-center rounded-xl text-center font-semibold tabular-nums", tone)}>
          <span className="text-lg leading-none">{card.score}</span>
          <span className="text-[10px] opacity-75">/{max}</span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="text-sm font-semibold">{card.title}</h4>
            {card.recommendedGrade && (
              <span className={cn("rounded-md border px-1.5 py-px text-[11px] font-semibold", GRADE_STYLE[card.recommendedGrade] ?? "bg-muted")}>
                建议 {card.recommendedGrade} 级
              </span>
            )}
          </div>
          {card.verdict && <p className="mt-0.5 text-xs text-foreground/80">{card.verdict}</p>}
          {card.subtitle && <p className="text-xs text-muted-foreground">{card.subtitle}</p>}
        </div>
      </div>

      {card.dimensions.length > 0 && (
        <div className="mt-3 space-y-2">
          {card.dimensions.map((d, i) => {
            const pct = Math.round((d.score / (d.max ?? 100)) * 100);
            return (
              <div key={i} className="space-y-0.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground/85">{d.label}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {d.score}/{d.max ?? 100}
                    {d.note ? ` · ${d.note}` : ""}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-brand" style={{ width: `${Math.min(100, pct)}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {((card.highlights?.length ?? 0) > 0 || (card.risks?.length ?? 0) > 0) && (
        <div className="mt-3 grid gap-2 border-t border-border/60 pt-2.5 text-xs sm:grid-cols-2">
          {card.highlights?.length ? (
            <div className="space-y-1">
              <p className="flex items-center gap-1 font-medium text-emerald-700">
                <ShieldCheck className="size-3.5" /> 优势亮点
              </p>
              {card.highlights.map((h, i) => (
                <p key={i} className="text-muted-foreground">
                  · {h}
                </p>
              ))}
            </div>
          ) : null}
          {card.risks?.length ? (
            <div className="space-y-1">
              <p className="flex items-center gap-1 font-medium text-amber-700">
                <TriangleAlert className="size-3.5" /> 风险留意
              </p>
              {card.risks.map((r, i) => (
                <p key={i} className="text-muted-foreground">
                  · {r}
                </p>
              ))}
            </div>
          ) : null}
        </div>
      )}

      {card.customerId && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5">
          <span className="mr-1 text-xs text-muted-foreground">直接定级：</span>
          {CUSTOMER_GRADES.map((g) => (
            <button
              key={g}
              type="button"
              disabled={busy}
              onClick={(e) => void applyGrade(g, e.currentTarget)}
              className={cn(
                "h-6 rounded-md border px-2 text-xs font-semibold transition-colors",
                grade === g ? GRADE_STYLE[g] : "border-border bg-card text-foreground/80 hover:bg-muted",
                card.recommendedGrade === g && grade !== g && "border-brand/50 ring-1 ring-brand/25",
              )}
            >
              {g} 级
            </button>
          ))}
          <Link href={`/customers/${card.customerId}`} onClick={onNavigate} className="ml-auto inline-flex items-center gap-0.5 text-xs text-primary hover:underline">
            客户详情 <ArrowRight className="size-3" />
          </Link>
        </div>
      )}
    </div>
  );
}

/* ---------------- 11. 宫格快捷导航与指令卡 ---------------- */

function ActionGridCard({
  card,
  busy,
  onReply,
  onNavigate,
}: {
  card: Extract<RichCard, { kind: "action_grid" }>;
  busy: boolean;
  onReply: (text: string) => void;
  onNavigate?: () => void;
}) {
  return (
    <div className="max-w-[40rem] rounded-2xl border border-line bg-card p-3.5 shadow-e1">
      <div className="mb-2.5">
        <h4 className="text-sm font-semibold">{card.title}</h4>
        {card.subtitle && <p className="text-xs text-muted-foreground">{card.subtitle}</p>}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {card.items.map((it, idx) => {
          const inner = (
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                  <span className="truncate">{it.title}</span>
                  {it.badge && <span className="rounded bg-brand-soft px-1.5 py-px text-[10px] text-brand-ink">{it.badge}</span>}
                </div>
                {it.description && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{it.description}</p>}
              </div>
              <ArrowRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            </div>
          );
          const cls = "block w-full rounded-xl border border-border/70 bg-muted/20 p-2.5 text-left transition-colors hover:border-brand/40 hover:bg-muted/50";
          return it.href ? (
            <Link key={idx} href={it.href} onClick={onNavigate} className={cls}>
              {inner}
            </Link>
          ) : (
            <button key={idx} type="button" disabled={busy} onClick={() => it.reply && onReply(it.reply)} className={cn(cls, "disabled:opacity-50")}>
              {inner}
            </button>
          );
        })}
      </div>
    </div>
  );
}
