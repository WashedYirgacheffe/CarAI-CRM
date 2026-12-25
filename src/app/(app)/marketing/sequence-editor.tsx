"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Clock, Languages, LoaderCircle, Plus, Trash2 } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TokenEditor, type TokenEditorHandle } from "@/components/crm/token-editor";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/native-select";
import { FieldErrors, FormMessage } from "@/components/form-bits";
import { useActionForm } from "@/hooks/use-action-form";
import { cn } from "@/lib/utils";
import { MAX_SEQUENCE_STEPS, SEQUENCE_PRESETS, SEQUENCE_VARS, renderTemplate } from "@/lib/sequences";
import { saveSequenceAction } from "./actions";
import { translateTextsAction } from "../translate-actions";
import { AiSequenceDialog, type CatalogCategory, type CatalogProduct } from "./ai-sequence-dialog";

type Step = { key: number; delayDays: number; subject: string; body: string };
export type EditableSequence = {
  id?: string;
  name: string;
  accountId: string;
  dailyLimit: number;
  workHours: boolean;
  stopOnReply: boolean;
  unopenedFallback: boolean;
  unopenedDelayDays: number;
  unopenedMaxSends: number;
  steps: { delayDays: number; subject: string; body: string }[];
};

let seed = 1;

export function SequenceEditor({
  sequence,
  accounts,
  senderName,
  aiEnabled = false,
  categories = [],
  products = [],
}: {
  sequence: EditableSequence;
  accounts: { id: string; email: string }[];
  senderName: string;
  aiEnabled?: boolean;
  categories?: CatalogCategory[];
  products?: CatalogProduct[];
}) {
  const router = useRouter();
  const [steps, setSteps] = useState<Step[]>(() => sequence.steps.map((s) => ({ ...s, key: seed++ })));
  const [active, setActive] = useState(0);
  const [name, setName] = useState(sequence.name);
  const [unopenedFallback, setUnopenedFallback] = useState(sequence.unopenedFallback);
  const [unopenedDelayDays, setUnopenedDelayDays] = useState(sequence.unopenedDelayDays);
  const [unopenedMaxSends, setUnopenedMaxSends] = useState(sequence.unopenedMaxSends);
  const focused = useRef<{ i: number; field: "subject" | "body" } | null>(null);
  const editors = useRef(new Map<string, TokenEditorHandle>());
  const [state, submit, pending] = useActionForm(saveSequenceAction, (_f, r) => {
    router.push(`/marketing/${r.id}`);
  });

  const update = (i: number, patch: Partial<Step>) => setSteps((list) => list.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, d: -1 | 1) =>
    setSteps((list) => {
      const next = [...list];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      setActive(i + d);
      return next;
    });

  function insertVar(key: string) {
    const f = focused.current && focused.current.i === active ? focused.current : { i: active, field: "body" as const };
    const step = steps[f.i];
    const ed = step && editors.current.get(`${step.key}:${f.field}`);
    if (ed) ed.insert(key);
    else update(f.i, { body: `${step?.body ?? ""}{{${key}}}` });
  }

  function applyPreset(key: string) {
    const p = SEQUENCE_PRESETS.find((x) => x.key === key);
    if (!p) return;
    setSteps(p.steps.map((s) => ({ ...s, key: seed++ })));
    if (!name.trim()) setName(p.name);
    if (p.unopenedFallback !== undefined) setUnopenedFallback(p.unopenedFallback);
    if (p.unopenedDelayDays !== undefined) setUnopenedDelayDays(p.unopenedDelayDays);
    if (p.unopenedMaxSends !== undefined) setUnopenedMaxSends(p.unopenedMaxSends);
    setActive(0);
  }

  const sample = Object.fromEntries(SEQUENCE_VARS.map((v) => [v.key, v.key === "sender" ? senderName : v.sample]));
  const vars = SEQUENCE_VARS.map((v) => ({ key: v.key, label: v.label, sample: sample[v.key] }));
  const preview = steps[active];
  const pSubject = preview ? renderTemplate(preview.subject, sample) : "";
  const pParas = preview
    ? renderTemplate(preview.body, sample)
        .split(/\n\s*\n/)
        .map((x) => x.trim())
        .filter(Boolean)
    : [];

  // 预览区实时对照翻译：停止输入 0.7 秒后翻译当前这封
  const [bilingual, setBilingual] = useState(true);
  const [tr, setTr] = useState<{ src: string; t: string[]; to?: string } | null>(null);
  const [trBusy, setTrBusy] = useState(false);
  const trSrc = JSON.stringify([pSubject, ...pParas]);
  useEffect(() => {
    if (!bilingual) return;
    const texts = JSON.parse(trSrc) as string[];
    if (!texts.some((x) => x.trim())) return;
    let alive = true;
    const t = setTimeout(async () => {
      setTrBusy(true);
      const r = await translateTextsAction(texts).catch(() => null);
      if (!alive) return;
      setTrBusy(false);
      if (r?.ok && r.t) setTr({ src: trSrc, t: r.t, to: r.to });
    }, 700);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [bilingual, trSrc]);
  // 旧译文对不上当前文本时按段对齐显示，避免整块闪烁
  const trList = bilingual && tr ? tr.t : null;
  const trStale = tr?.src !== trSrc;
  // 第 N 封相对加入的累计天数
  const dayOf = (i: number) => steps.slice(0, i + 1).reduce((n, s) => n + (Number(s.delayDays) || 0), 0);

  return (
    <form onSubmit={submit} className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      {sequence.id && <input type="hidden" name="id" value={sequence.id} />}
      <input type="hidden" name="steps" value={JSON.stringify(steps.map(({ delayDays, subject, body }) => ({ delayDays, subject, body })))} />

      <div className="flex min-w-0 flex-col gap-4">
        <section className="surface p-4 md:p-5">
          <FieldGroup className="gap-4">
            <FormMessage state={state} />
            <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
              <Field>
                <FieldLabel htmlFor="s-name">序列名称</FieldLabel>
                <Input id="s-name" name="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：德国经销商开发信" required />
                <FieldErrors state={state} name="name" />
              </Field>
              <Field>
                <FieldLabel htmlFor="s-account">发件邮箱</FieldLabel>
                <NativeSelect id="s-account" name="accountId" defaultValue={sequence.accountId} required>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.email}
                    </option>
                  ))}
                </NativeSelect>
                <FieldErrors state={state} name="accountId" />
              </Field>
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
              <label className="flex items-center gap-2">
                每天最多发
                <Input name="dailyLimit" type="number" min={1} max={2000} defaultValue={sequence.dailyLimit} className="h-8 w-20 tabular-nums" />封
              </label>
              <label className="flex items-center gap-2">
                <Checkbox name="workHours" defaultChecked={sequence.workHours} />
                只在工作日 9–18 点发送
              </label>
              <label className="flex items-center gap-2">
                <Checkbox name="stopOnReply" defaultChecked={sequence.stopOnReply} />
                客户回复后停止后续邮件并提示「客户已激活」
              </label>
            </div>
            <div className="rounded-xl border border-border/70 bg-muted/30 p-3.5 text-sm">
              <label className="flex items-center gap-2 font-medium">
                <Checkbox name="unopenedFallback" checked={unopenedFallback} onCheckedChange={(v) => setUnopenedFallback(!!v)} />
                未打开自动降频唤醒（已送达但一直未打开时自动拉长间隔）
              </label>
              {unopenedFallback && (
                <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 pl-6 text-sm">
                  <label className="flex items-center gap-1.5">
                    <span className="text-muted-foreground">未打开时每</span>
                    <Input
                      name="unopenedDelayDays"
                      type="number"
                      min={1}
                      max={365}
                      value={unopenedDelayDays}
                      onChange={(e) => setUnopenedDelayDays(Math.max(1, Number(e.target.value) || 30))}
                      className="h-8 w-16 tabular-nums"
                    />
                    <span className="text-muted-foreground">天发 1 次，连续</span>
                  </label>
                  <label className="flex items-center gap-1.5">
                    <Input
                      name="unopenedMaxSends"
                      type="number"
                      min={1}
                      max={60}
                      value={unopenedMaxSends}
                      onChange={(e) => setUnopenedMaxSends(Math.max(1, Number(e.target.value) || 12))}
                      className="h-8 w-16 tabular-nums"
                    />
                    <span className="text-muted-foreground">次仍未打开自动放弃</span>
                  </label>
                  <p className="w-full text-xs text-muted-foreground">
                    说明：没退信即算“已触达”；客户一旦打开过任意一封邮件，会自动切回下方设定的正常间隔（如 7 天）继续轮推新主题。
                  </p>
                </div>
              )}
            </div>
            <FieldErrors state={state} name="dailyLimit" />
          </FieldGroup>
        </section>

        <section className="surface p-4 md:p-5">
          <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-medium">邮件内容（共 {steps.length} 封，最多 {MAX_SEQUENCE_STEPS} 封）</h2>
            <div className="flex flex-wrap items-center gap-2">
              {aiEnabled && (
                <AiSequenceDialog
                  categories={categories}
                  products={products}
                  onApply={({ suggestedName, steps: generated, enableFallback }) => {
                    setSteps(generated.map((s) => ({ ...s, key: seed++ })));
                    if (!name.trim() && suggestedName) setName(suggestedName);
                    if (enableFallback) {
                      setUnopenedFallback(true);
                      setUnopenedDelayDays(30);
                      setUnopenedMaxSends(12);
                    }
                    setActive(0);
                  }}
                />
              )}
              <NativeSelect aria-label="套用模板" className="h-8 w-auto text-sm" value="" onChange={(e) => applyPreset(e.target.value)}>
                <option value="">套用模板…</option>
                {SEQUENCE_PRESETS.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </header>
          <div className="mb-3 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">插入变量：</span>
            {SEQUENCE_VARS.map((v) => (
              <button
                key={v.key}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertVar(v.key)}
                className="inline-flex items-center gap-1 rounded-md bg-brand-soft px-2 py-1 font-medium text-brand-ink transition-colors hover:bg-brand/25"
                title={`示例：${sample[v.key]}`}
              >
                <Plus className="size-3" />
                {v.label}
              </button>
            ))}
            <span className="text-muted-foreground">点一下插到光标处；没有值时自动用 there / your company 兜底</span>
          </div>

          <ol className="flex flex-col gap-3">
            {steps.map((s, i) => (
              <li
                key={s.key}
                onFocusCapture={() => setActive(i)}
                className={cn(
                  "rounded-xl border p-3 transition-colors md:p-4",
                  active === i ? "border-brand/50 bg-brand-soft/30" : "border-border/70",
                )}
              >
                <div className="mb-2.5 flex flex-wrap items-center gap-2 text-sm">
                  <span className="flex size-6 items-center justify-center rounded-full bg-brand-soft text-xs font-semibold text-brand-ink">
                    {i + 1}
                  </span>
                  <Clock className="size-3.5 text-muted-foreground" />
                  <span className="text-muted-foreground">{i === 0 ? "加入后" : "上一封后"}</span>
                  <Input
                    type="number"
                    min={0}
                    max={365}
                    value={s.delayDays}
                    onChange={(e) => update(i, { delayDays: Math.max(0, Number(e.target.value) || 0) })}
                    className="h-7 w-16 tabular-nums"
                    aria-label="间隔天数"
                  />
                  <span className="text-muted-foreground">天发送{s.delayDays === 0 && i === 0 ? "（立即）" : ""}</span>
                  <span className="text-xs text-muted-foreground/80">· 第 {dayOf(i)} 天</span>
                  <span className="ml-auto flex">
                    <Button type="button" variant="ghost" size="icon-xs" disabled={i === 0} onClick={() => move(i, -1)} aria-label="上移">
                      <ArrowUp />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={i === steps.length - 1}
                      onClick={() => move(i, 1)}
                      aria-label="下移"
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={steps.length === 1}
                      onClick={() => {
                        setSteps((list) => list.filter((_, j) => j !== i));
                        setActive(Math.max(0, i - 1));
                      }}
                      aria-label="删除这封"
                    >
                      <Trash2 />
                    </Button>
                  </span>
                </div>
                <TokenEditor
                  ref={(h) => {
                    if (h) editors.current.set(`${s.key}:subject`, h);
                    else editors.current.delete(`${s.key}:subject`);
                  }}
                  vars={vars}
                  value={s.subject}
                  placeholder="主题"
                  onChange={(v) => update(i, { subject: v })}
                  onFocus={() => (focused.current = { i, field: "subject" })}
                  className="mb-2 font-medium"
                  aria-label={`第 ${i + 1} 封主题`}
                />
                <TokenEditor
                  ref={(h) => {
                    if (h) editors.current.set(`${s.key}:body`, h);
                    else editors.current.delete(`${s.key}:body`);
                  }}
                  multiline
                  vars={vars}
                  value={s.body}
                  placeholder="正文（签名会自动附在末尾）"
                  onChange={(v) => update(i, { body: v })}
                  onFocus={() => (focused.current = { i, field: "body" })}
                  className={active === i ? "min-h-56" : "max-h-32 overflow-hidden"}
                  aria-label={`第 ${i + 1} 封正文`}
                />
              </li>
            ))}
          </ol>
          {steps.length < MAX_SEQUENCE_STEPS && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                setSteps((list) => [...list, { key: seed++, delayDays: 7, subject: "", body: "" }]);
                setActive(steps.length);
              }}
            >
              <Plus /> 再加一封新主题
            </Button>
          )}
        </section>
      </div>

      <aside className="flex flex-col gap-4 lg:sticky lg:top-4">
        <section className="surface p-4">
          <header className="flex items-center justify-between gap-2">
            <h2 className="text-sm text-muted-foreground">预览 · 第 {active + 1} 封</h2>
            <button
              type="button"
              aria-pressed={bilingual}
              onClick={() => setBilingual((v) => !v)}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-[10px] px-2.5 text-xs font-medium transition-colors",
                bilingual ? "bg-brand-soft text-brand-ink" : "text-muted-foreground hover:bg-muted",
              )}
            >
              {bilingual && trBusy ? <LoaderCircle className="size-3.5 animate-spin" /> : <Languages className="size-3.5" />}
              {tr?.to === "English" ? "英文对照" : "中文对照"}
            </button>
          </header>
          {preview ? (
            <div className="mt-3 text-sm">
              <p className="font-medium break-words">{pSubject || "（无主题）"}</p>
              {trList?.[0] && <p className={cn("mt-0.5 text-[13px] break-words text-brand-ink/80", trStale && "opacity-50")}>{trList[0]}</p>}
              <p className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                <span>发给 {sample.name}</span>
                <span>{sample.company}</span>
              </p>
              <div className="mt-3 flex max-h-[28rem] flex-col gap-3 overflow-y-auto border-t border-border/70 pt-3 leading-relaxed break-words whitespace-pre-wrap">
                {pParas.length ? (
                  pParas.map((p, k) => (
                    <div key={k}>
                      <p>{p}</p>
                      {trList?.[k + 1] && (
                        <p
                          className={cn(
                            "mt-1 rounded-lg bg-muted/50 px-2.5 py-1.5 text-[13px] text-foreground/75 transition-opacity",
                            trStale && "opacity-50",
                          )}
                        >
                          {trList[k + 1]}
                        </p>
                      )}
                    </div>
                  ))
                ) : (
                  <span className="text-muted-foreground">（无正文）</span>
                )}
              </div>
              <p className="mt-3 border-t border-border/70 pt-2 text-xs text-muted-foreground">末尾自动附退订链接，并追踪打开和点击</p>
            </div>
          ) : null}
        </section>
        <div className="flex gap-2">
          <Button type="submit" disabled={pending} className="flex-1">
            {pending ? "保存中…" : sequence.id ? "保存序列" : "创建并添加收件人"}
          </Button>
          <Button type="button" variant="outline" asChild>
            <Link href={sequence.id ? `/marketing/${sequence.id}` : "/marketing"}>取消</Link>
          </Button>
        </div>
      </aside>
    </form>
  );
}
