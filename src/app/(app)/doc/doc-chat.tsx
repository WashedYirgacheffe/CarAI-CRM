"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowUp, Check, ChevronDown, Download, FileSpreadsheet, FileText, LoaderCircle, Paperclip, Square, Undo2, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { WorkLine, WorkSummary } from "@/components/ai/agent-bits";
import type { VoiceAvailability } from "@/components/ai/ai-dock";
import { RichText } from "@/components/ai/ai-visual";
import { AiMascot } from "@/components/ai/ai-look";
import { VoiceHoldHud, VoiceListeningBar, VoiceMicButton } from "@/components/ai/voice-controls";
import { useVoiceInput } from "@/hooks/use-voice-input";
import { noAutofill } from "@/lib/no-autofill";
import { DOC_TYPES, KEEP_CASE, TEMPLATES, isFieldKey, type DocData, type DocPatch, type DocType } from "@/lib/trade-docs/schema";
import { TEMPLATE_NAME_RE, type FillEvent, type FillPrior, type FillTemplateRef } from "@/lib/trade-docs/fill-types";
import type { DocAttachment, DocCard, DocEvent } from "@/server/doc-ai";
import { cn } from "@/lib/utils";
import { FieldInput } from "./doc-form";
import { fillFileUrl, type FillAction, type FillState } from "./fill-state";

export const AI_NAME = "车车AI";

export type ChatCard = DocCard & { done?: boolean; values?: Record<string, string> };
export type ChatMsg = {
  role: "user" | "assistant";
  text: string;
  attachments?: { name: string; role?: "template" | "data" }[];
  thinking?: string;
  card?: ChatCard;
  steps?: string[];
  ms?: number;
  error?: string;
  changed?: string[];
  /** 本轮 AI 修改前的单据快照（支持一键撤销） */
  undoData?: DocData;
  undone?: boolean;
  /** 模板直填生成的文件 */
  fillFile?: { key: string; name: string; format: "xlsx" | "docx" };
};

/** 发给模型的历史：卡片折成一句话，思考过程不带 */
function historyOf(msgs: ChatMsg[]) {
  return msgs
    .map((m) => {
      let text = m.text.trim();
      if (m.attachments?.length) {
        const list = m.attachments.map((a) => `${a.role === "template" ? "[模板] " : ""}${a.name}`).join("、");
        text += `${text ? "\n" : ""}[附件：${list}]`;
      }
      if (m.card) {
        const asked = m.card.fields.map((f) => f.label).join("、");
        text += `${text ? "\n" : ""}[已发填写卡片「${m.card.title}」：${asked}]`;
      }
      if (m.error && !text) text = `[出错：${m.error}]`;
      return { role: m.role, text };
    })
    .filter((m) => m.text);
}

const typeByLabel = (v: string): DocType | null => {
  const s = v.trim().toLowerCase();
  return (
    DOC_TYPES.find((t) => t === s || TEMPLATES[t].name === v.trim() || TEMPLATES[t].short.toLowerCase() === s || TEMPLATES[t].en.toLowerCase() === s) ?? null
  );
};

// ── 填写卡片 ──

function CardView({ card, live, onSubmit }: { card: ChatCard; live: boolean; onSubmit: (values: Record<string, string>) => void }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(card.fields.map((f) => [f.key, card.values?.[f.key] ?? f.value ?? ""])),
  );
  const done = !!card.done;
  const missing = card.fields.filter((f) => f.required && !values[f.key]?.trim());
  return (
    <div className="ac-rise max-w-[34rem] rounded-2xl bg-card p-3.5 shadow-e1">
      <div className="mb-2.5 flex items-start gap-2">
        <FileText className="mt-0.5 size-4 shrink-0 text-brand" />
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium">{card.title}</p>
          {card.note && <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground">{card.note}</p>}
        </div>
        {done && (
          <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[12px] text-ok">
            <Check className="size-3.5" /> 已提交
          </span>
        )}
      </div>
      <fieldset disabled={done || !live} className="space-y-3 disabled:opacity-80">
        {card.fields.map((f) => (
          <div key={f.key} className="space-y-1">
            <label htmlFor={`card-${f.key}`} className="flex items-center gap-1 text-[12px] text-muted-foreground">
              {f.label}
              {f.required && (
                <>
                  <span aria-hidden className="text-warn">*</span>
                  <span className="sr-only">（必填）</span>
                </>
              )}
            </label>
            <FieldInput
              id={`card-${f.key}`}
              meta={{
                label: f.label,
                kind: f.key === "doc_type" ? "select" : f.kind,
                options: f.key === "doc_type" && !f.options ? DOC_TYPES.map((t) => TEMPLATES[t].name) : f.options,
                placeholder: f.placeholder,
              }}
              value={values[f.key] ?? ""}
              upper={!KEEP_CASE.has(f.key) && f.key !== "items_text"}
              onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))}
            />
          </div>
        ))}
      </fieldset>
      {!done && live && (
        <div className="mt-3 flex items-center gap-2">
          <Button type="button" size="sm" variant="brand" disabled={missing.length > 0} onClick={() => onSubmit(values)}>
            填好了，继续
          </Button>
          {missing.length > 0 && <span className="text-[12px] text-muted-foreground">还有 {missing.length} 项必填</span>}
          <button type="button" className="ml-auto text-[12px] text-muted-foreground hover:text-foreground" onClick={() => onSubmit({})}>
            先跳过
          </button>
        </div>
      )}
    </div>
  );
}

// ── 一条消息 ──

function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? live;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (live && shown && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text, live, shown]);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!shown)}
        aria-expanded={shown}
        className="-ml-2 inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        {live ? <span className="ai-shimmer">正在深度思考</span> : "思考过程"}
        <ChevronDown className={cn("size-3.5 transition-transform", shown && "rotate-180")} />
      </button>
      {shown && (
        <div
          ref={box}
          className="mt-1 max-h-48 overflow-y-auto border-l-2 border-line2 pl-3 text-[12.5px] leading-relaxed whitespace-pre-wrap text-muted-foreground"
        >
          {text}
        </div>
      )}
    </div>
  );
}

function Message({
  m,
  live,
  status,
  since,
  canCard,
  canUndo,
  officePdfEnabled,
  onCard,
  onUndo,
}: {
  m: ChatMsg;
  live: boolean;
  status: string;
  since?: number;
  canCard: boolean;
  canUndo: boolean;
  officePdfEnabled?: boolean;
  onCard: (values: Record<string, string>) => void;
  onUndo: () => void;
}) {
  if (m.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] space-y-1.5 rounded-[18px] bg-[var(--own-bubble)] px-3.5 py-[7px] text-[14px] leading-6 break-words">
          {m.text && (
            <p className="whitespace-pre-wrap">
              {m.text.length > 1200 ? `${m.text.slice(0, 1200)}…（共 ${m.text.length} 字）` : m.text}
            </p>
          )}
          {!!m.attachments?.length && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {m.attachments.map((a, idx) => (
                <span
                  key={`${a.name}-${idx}`}
                  className="inline-flex max-w-full items-center gap-1 rounded-full bg-card/85 px-2 py-0.5 text-[12px] leading-5 text-foreground/85"
                >
                  {a.role === "template" ? (
                    <>
                      <FileSpreadsheet className="size-3 shrink-0 text-brand" />
                      <span className="shrink-0 rounded-full bg-brand-soft px-1.5 text-[10.5px] font-medium text-brand-ink">模板</span>
                    </>
                  ) : (
                    <Paperclip className="size-3 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate">{a.name}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-2.5">
      <AiMascot size="xs" className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1 space-y-2 text-[14px] leading-6">
        {m.thinking && <Thinking text={m.thinking} live={live && !m.text && !m.card} />}
        {m.text && <RichText text={m.text} />}
        {m.error && <p className="text-[13px] text-destructive">{m.error}</p>}
        {!live && !!m.changed?.length && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-muted/40 px-2.5 py-1.5 text-[12px] text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">
              已更新：{m.changed.slice(0, 8).join("、")}
              {m.changed.length > 8 ? ` 等 ${m.changed.length} 项` : ""}
            </span>
            {canUndo && m.undoData && !m.undone && (
              <button
                type="button"
                onClick={onUndo}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-foreground hover:bg-card"
              >
                <Undo2 className="size-3" /> 撤销
              </button>
            )}
            {m.undone && <span className="shrink-0 text-[11px] text-muted-foreground">已撤销</span>}
          </div>
        )}
        {!live && m.fillFile && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-card px-3 py-2 text-[12.5px] shadow-e1">
            {m.fillFile.format === "xlsx" ? (
              <FileSpreadsheet className="size-4 shrink-0 text-ok" />
            ) : (
              <FileText className="size-4 shrink-0 text-brand" />
            )}
            <span className="min-w-0 flex-1 truncate font-medium">{m.fillFile.name}</span>
            <Button size="xs" variant="brand" asChild>
              <a href={fillFileUrl(m.fillFile)} download={m.fillFile.name}>
                <Download className="size-3" /> 下载 .{m.fillFile.format}
              </a>
            </Button>
            {officePdfEnabled && (
              <Button size="xs" variant="outline" asChild>
                <a href={fillFileUrl(m.fillFile, "pdf")} download={m.fillFile.name.replace(/\.(xlsx|docx)$/i, ".pdf")}>
                  <FileText className="size-3" /> PDF
                </a>
              </Button>
            )}
          </div>
        )}
        {m.card && <CardView card={m.card} live={canCard} onSubmit={onCard} />}
        {live && <WorkLine status={status || "正在思考"} since={since} />}
        {!live && !!m.steps?.length && <WorkSummary name={AI_NAME} steps={m.steps} ms={m.ms} />}
      </div>
    </div>
  );
}

// ── 对话面板 ──

const SUGGESTIONS: { label: string; text: string; send?: boolean }[] = [
  { label: "模板 A + 数据 B 直接填表", text: "请把数据文件里的信息直接填进模板，缺失项先留空并在最后列给我" },
  { label: "按订单出一套单据", text: "帮我按最近一张订单做形式发票，再告诉我还能接着出哪些单据", send: true },
  { label: "贴信用证出全套议付单据", text: "下面是信用证原文，请按 L/C 要求帮我做商业发票并把全套共用信息填好：\n\n" },
  { label: "做装箱单", text: "我要做一份装箱单", send: true },
  { label: "做订舱托书", text: "帮我做一份订舱托书（Booking Note）", send: true },
];

export function DocChat({
  type,
  data,
  messages,
  setMessages,
  enabled,
  voiceAvailability = "off",
  voiceStorageKey = "crm-ai:doc",
  fill,
  onFillAction,
  officePdfEnabled,
  prefill,
  onBusyChange,
  onPatch,
  onRestore,
  onType,
  onTurnEnd,
}: {
  type: DocType | null;
  data: DocData;
  messages: ChatMsg[];
  setMessages: (f: (m: ChatMsg[]) => ChatMsg[]) => void;
  enabled: boolean;
  voiceAvailability?: VoiceAvailability;
  voiceStorageKey?: string;
  fill?: FillState | null;
  onFillAction?: (a: FillAction) => void;
  officePdfEnabled?: boolean;
  prefill?: { id: number; text: string } | null;
  onBusyChange?: (busy: boolean, status: string) => void;
  onPatch: (p: DocPatch) => void;
  onRestore: (d: DocData) => void;
  onType: (t: DocType) => void;
  onTurnEnd: () => void;
}) {
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<DocAttachment[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [holdHud, setHoldHud] = useState({ holding: false, canceling: false });
  const [status, setStatus] = useState("");
  const [since, setSince] = useState<number>();
  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const latest = useRef({ type, data, messages, fill });
  useLayoutEffect(() => {
    latest.current = { type, data, messages, fill };
  });

  const [prevPrefillId, setPrevPrefillId] = useState<number | null>(null);
  if (prefill && prefill.id !== prevPrefillId) {
    setPrevPrefillId(prefill.id);
    setInput((cur) => (cur.trim() ? `${cur.trim()}\n${prefill.text}` : prefill.text));
  }
  useEffect(() => {
    if (prefill) inputRef.current?.focus();
  }, [prefill]);

  const showVoice = enabled && voiceAvailability !== "off";
  const voiceReady = enabled && voiceAvailability === "ready";
  const sendRef = useRef<(raw: string) => void>(() => {});
  const voice = useVoiceInput({
    storageKey: voiceStorageKey,
    enabled: voiceReady,
    onText: (next) => setInput(next),
    onSubmit: (text) => sendRef.current(text),
  });
  const voiceDetachRef = useRef(voice.detach);
  useEffect(() => {
    voiceDetachRef.current = voice.detach;
  });
  useEffect(() => {
    if (busy) voiceDetachRef.current();
  }, [busy]);
  const busyCbRef = useRef(onBusyChange);
  useLayoutEffect(() => {
    busyCbRef.current = onBusyChange;
  });
  useEffect(() => {
    busyCbRef.current?.(busy, status);
  }, [busy, status]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, status]);
  useEffect(() => () => abort.current?.abort(), []);

  const update = (f: (m: ChatMsg) => ChatMsg) =>
    setMessages((ms) => {
      const last = ms.at(-1);
      return last?.role === "assistant" ? [...ms.slice(0, -1), f(last)] : ms;
    });

  function toggleRole(idx: number) {
    setAttachments((list) =>
      list.map((item, j) => {
        if (!item.fileKey) return item;
        if (j === idx) return { ...item, role: item.role === "template" ? "data" : "template" };
        // 点亮某个文件为模板时，把其它模板降为数据，保证一次只填一份模板
        if (list[idx]?.role !== "template" && item.role === "template") return { ...item, role: "data" };
        return item;
      }),
    );
  }

  async function onAttachFiles(files: FileList | File[]) {
    const picked = Array.from(files).slice(0, Math.max(0, 4 - attachments.length));
    if (!picked.length) return;
    setExtracting(true);
    try {
      const added: DocAttachment[] = [];
      for (const f of picked) {
        const fd = new FormData();
        fd.set("file", f);
        const res = await fetch("/api/ai/doc/extract", { method: "POST", body: fd });
        const json = (await res.json().catch(() => ({}))) as DocAttachment & { error?: string };
        if (!res.ok) {
          toast.error(`${f.name}：${json.error || "解析失败"}`);
          continue;
        }
        added.push({
          name: json.name,
          mime: json.mime,
          ...(json.text ? { text: json.text } : {}),
          ...(json.imageDataUrl ? { imageDataUrl: json.imageDataUrl } : {}),
          ...(json.imageDataUrls?.length ? { imageDataUrls: json.imageDataUrls } : {}),
          ...(json.fileKey ? { fileKey: json.fileKey } : {}),
          ...(json.fileFormat ? { fileFormat: json.fileFormat } : {}),
          ...(json.role ? { role: json.role } : {}),
        });
      }
      if (!added.length) return;
      setAttachments((prev) => {
        const next = [...prev, ...added];
        // 多个 Office 文件里最多保留一个「模板」：优先已有模板 > 文件名像模板 > 第一个被判为模板的
        const tplIndices = next.map((a, i) => (a.role === "template" && a.fileKey ? i : -1)).filter((i) => i >= 0);
        if (tplIndices.length > 1) {
          const keep =
            tplIndices.find((i) => i < prev.length) ??
            tplIndices.find((i) => TEMPLATE_NAME_RE.test(next[i].name)) ??
            tplIndices[0];
          return next.map((a, i) => (a.role === "template" && i !== keep ? { ...a, role: "data" } : a));
        }
        return next;
      });
    } finally {
      setExtracting(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function send(raw: string, opts?: { type?: DocType | null; data?: DocData }) {
    const message = raw.trim();
    const curAtts = opts ? [] : attachments;
    if ((!message && !curAtts.length) || busy || extracting || !enabled) return;
    const history = historyOf(latest.current.messages);
    const snapshotBefore = structuredClone(opts?.data ?? latest.current.data);
    const started = Date.now();
    const tplAtt = !opts ? curAtts.find((a) => a.role === "template" && a.fileKey && a.fileFormat) : undefined;
    const curFill = latest.current.fill;
    const useFill = !!onFillAction && (!!tplAtt || (!opts && !!curFill));
    const msgAtts = curAtts.map((a) => ({
      name: a.name,
      ...(a.fileKey ? { role: a.role ?? ("data" as const) } : {}),
    }));
    stick.current = true;
    setInput("");
    if (!opts) setAttachments([]);
    setBusy(true);
    setStatus(useFill ? "正在读取模板" : "正在思考");
    setSince(started);
    setMessages((ms) => [
      ...ms,
      { role: "user", text: message, ...(msgAtts.length ? { attachments: msgAtts } : {}) },
      { role: "assistant", text: "", steps: [], changed: [] },
    ]);
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      if (useFill) {
        const template: FillTemplateRef = tplAtt
          ? { key: tplAtt.fileKey!, name: tplAtt.name, format: tplAtt.fileFormat! }
          : curFill!.template;
        const dataAtts = curAtts.filter((a) => a !== tplAtt);
        const continueFrom = !tplAtt && !!curFill;
        const prior: FillPrior | undefined = continueFrom
          ? { writes: curFill!.writes, table: curFill!.table, items: curFill!.items }
          : undefined;
        const sendAtts = dataAtts.length ? dataAtts : continueFrom ? curFill!.data : [];
        onFillAction({ type: "start", template, data: dataAtts, continueFrom });
        const res = await fetch("/api/ai/doc/fill", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            template,
            message: message || (continueFrom ? "请按最新要求更新模板。" : "请把数据文件里的信息直接填进模板，缺的项先留空并在最后列出来。"),
            attachments: sendAtts,
            ...(prior ? { prior } : {}),
            docData: latest.current.data,
            docType: latest.current.type,
            history,
          }),
          signal: ctrl.signal,
        });
        if (!res.ok || !res.body) throw new Error((await res.text().catch(() => "")) || `请求失败（${res.status}）`);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        let fillEnded = false;
        const handleFill = (e: FillEvent) => {
          if (e.t === "done" || e.t === "error") fillEnded = true;
          onFillAction({ type: "event", e });
          switch (e.t) {
            case "status":
              setStatus(e.text);
              update((m) => ({ ...m, steps: [...(m.steps ?? []), e.text] }));
              break;
            case "text":
              setStatus("正在汇总");
              update((m) => ({ ...m, text: m.text + e.text }));
              break;
            case "file":
              update((m) => ({ ...m, fillFile: { key: e.key, name: e.name, format: e.format } }));
              break;
            case "error":
              update((m) => ({ ...m, error: e.message }));
              break;
          }
        };
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line) continue;
            try {
              handleFill(JSON.parse(line) as FillEvent);
            } catch {
              /* 半行或坏行跳过 */
            }
          }
        }
        buf += dec.decode();
        if (buf.trim()) {
          try {
            handleFill(JSON.parse(buf.trim()) as FillEvent);
          } catch {
            /* 末尾半行忽略 */
          }
        }
        if (!fillEnded) onFillAction({ type: "event", e: { t: "done" } });
        return;
      }
      const res = await fetch("/api/ai/doc", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: opts?.type !== undefined ? opts.type : latest.current.type,
          data: opts?.data ?? latest.current.data,
          message: message || "请解析上传的资料并帮我填写单据。",
          history,
          ...(curAtts.length ? { attachments: curAtts } : {}),
        }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) throw new Error((await res.text().catch(() => "")) || `请求失败（${res.status}）`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      const handle = (e: DocEvent) => {
        switch (e.t) {
          case "thinking":
            update((m) => ({ ...m, thinking: (m.thinking ?? "") + e.text }));
            break;
          case "text":
            setStatus("正在回复");
            update((m) => ({ ...m, text: m.text + e.text }));
            break;
          case "status":
            setStatus(e.text);
            update((m) => ({ ...m, steps: [...(m.steps ?? []), e.done || e.text] }));
            break;
          case "type":
            onType(e.type);
            break;
          case "patch":
            setStatus("正在呼叫小弟填写");
            onPatch(e.patch);
            update((m) => ({
              ...m,
              undoData: m.undoData ?? snapshotBefore,
              changed: [...new Set([...(m.changed ?? []), ...(e.changed ?? [])])],
            }));
            break;
          case "card":
            update((m) => ({ ...m, card: e.card }));
            break;
          case "error":
            update((m) => ({ ...m, error: e.message }));
            break;
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          try {
            handle(JSON.parse(line) as DocEvent);
          } catch {
            /* 半行或坏行跳过 */
          }
        }
      }
      buf += dec.decode();
      if (buf.trim()) {
        try {
          handle(JSON.parse(buf.trim()) as DocEvent);
        } catch {
          /* 末尾半行忽略 */
        }
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        const msg = (err as Error).message || "网络出错了，请重试";
        update((m) => ({ ...m, error: msg }));
        if (useFill) onFillAction?.({ type: "fail", message: msg });
      } else {
        update((m) => ({ ...m, text: m.text || "（已停止）" }));
        if (useFill) onFillAction?.({ type: "fail", message: "已停止生成" });
      }
    } finally {
      abort.current = null;
      setBusy(false);
      setStatus("");
      update((m) => ({ ...m, text: m.text.trim(), ms: Date.now() - started }));
      onTurnEnd();
    }
  }

  /** 卡片提交：严格遵守 KEEP_CASE，不误把邮箱/网址转大写 */
  function submitCard(idx: number, values: Record<string, string>) {
    const card = messages[idx]?.card;
    if (!card) return;
    setMessages((ms) => ms.map((m, j) => (j === idx && m.card ? { ...m, card: { ...m.card, done: true, values } } : m)));
    const set: Record<string, string> = {};
    const lines: string[] = [];
    let nextType: DocType | null | undefined;
    for (const f of card.fields) {
      const v = (values[f.key] ?? "").trim();
      if (!v) continue;
      if (f.key === "doc_type") {
        const t = typeByLabel(v);
        if (t) {
          nextType = t;
          onType(t);
        }
      } else if (isFieldKey(f.key)) {
        set[f.key] = f.kind === "date" || KEEP_CASE.has(f.key) ? v : v.toUpperCase();
      }
      lines.push(`- ${f.label}：${v}`);
    }
    let nextData = latest.current.data;
    if (Object.keys(set).length) {
      const patch = { set };
      onPatch(patch);
      nextData = { ...nextData, ...set };
    }
    const msg = lines.length ? `我填好了：\n${lines.join("\n")}` : "这些先跳过，按现有信息继续，用默认值的地方标出来。";
    void send(msg, { type: nextType ?? latest.current.type, data: nextData });
  }

  function undoMessage(idx: number) {
    const target = messages[idx];
    if (!target?.undoData) return;
    onRestore(target.undoData);
    setMessages((ms) => ms.map((m, j) => (j === idx ? { ...m, undone: true } : m)));
    toast.success("已撤销本轮 AI 修改");
  }

  useEffect(() => {
    sendRef.current = (text) => {
      void send(text);
    };
  });

  const empty = messages.length === 0;
  const lastCardIdx = messages.findLastIndex((m) => !!m.card);
  const lastUndoIdx = messages.findLastIndex((m) => !!m.undoData && !m.undone);

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onDragOver={(e) => {
        if (!enabled || busy) return;
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (!enabled || busy) return;
        const files = e.dataTransfer.files;
        if (files?.length) void onAttachFiles(files);
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-brand bg-brand-soft/85 text-center backdrop-blur-xs">
          <Paperclip className="size-5 text-brand" />
          <p className="text-[13.5px] font-medium text-brand-ink">松手上传模板或数据文件</p>
          <p className="text-[12px] text-brand-ink/80">支持 Excel、Word、PDF 与截图</p>
        </div>
      )}
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4"
      >
        {empty ? (
          <div className="ac-rise pt-4">
            <div className="flex items-center gap-2.5">
              <AiMascot size="sm" />
              <p className="text-[15px] font-medium">我是{AI_NAME}，告诉我要做什么单据</p>
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
              直接上传<b>空白/旧版模板（Excel/Word）+ 数据文件</b>，AI 会把数据原样填进模板并生成可编辑文件；也可以说订单号或贴信用证，缺的项先留空标黄，绝不卡住你。
            </p>
            <div className="mt-4 flex flex-col items-start gap-1.5">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  disabled={!enabled}
                  onClick={() => {
                    if (s.send) void send(s.text);
                    else {
                      setInput(s.text);
                      requestAnimationFrame(() => inputRef.current?.focus());
                    }
                  }}
                  className="rounded-full border border-line2 bg-card px-3 py-1.5 text-[13px] text-foreground/80 transition-colors hover:border-foreground/25 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m, i) => (
            <Message
              key={i}
              m={m}
              live={busy && i === messages.length - 1}
              status={status}
              since={since}
              canCard={!busy && i === lastCardIdx}
              canUndo={!busy && i === lastUndoIdx}
              officePdfEnabled={officePdfEnabled}
              onCard={(v) => submitCard(i, v)}
              onUndo={() => undoMessage(i)}
            />
          ))
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (voice.active) {
            void voice.finish({ submit: true });
            return;
          }
          void send(input);
        }}
        className="relative shrink-0 border-t border-line px-3 pt-2.5 pb-3"
      >
        {!enabled && <p className="mb-2 text-[12px] text-muted-foreground">AI 还没开通或没有使用权限，可以先用「填表」做单据。</p>}
        {showVoice && (
          <VoiceHoldHud
            open={holdHud.holding || (voice.holdMode && voice.active)}
            status={voice.status}
            level={voice.level}
            duration={voice.duration}
            spoken={voice.spoken}
            canceling={holdHud.canceling}
            autoSend={voice.autoSend}
          />
        )}
        {showVoice && !voice.holdMode && (
          <VoiceListeningBar
            status={voice.status}
            level={voice.level}
            duration={voice.duration}
            autoSend={voice.autoSend}
            onToggleAutoSend={voice.setAutoSend}
            onCancel={voice.cancel}
            onFinish={() => void voice.finish()}
          />
        )}
        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {attachments.map((a, i) => {
              const isTpl = a.role === "template" && !!a.fileKey;
              return (
                <span
                  key={`${a.name}-${i}`}
                  className={cn(
                    "inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[12px]",
                    isTpl ? "border-brand/40 bg-brand-soft/40" : "border-line2 bg-muted/50",
                  )}
                >
                  {a.fileKey && a.fileFormat ? (
                    <button
                      type="button"
                      onClick={() => toggleRole(i)}
                      aria-pressed={isTpl}
                      title={isTpl ? "当前作为「要填的模板」，点此改为数据文件" : "当前作为「数据文件」，点此设为要填的模板"}
                      className={cn(
                        "inline-flex min-h-6 shrink-0 items-center rounded-full px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isTpl ? "bg-brand text-brand-foreground" : "bg-card text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {isTpl ? "模板" : "数据"}
                    </button>
                  ) : (
                    <Paperclip className="ml-1 size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate">{a.name}</span>
                  <button
                    type="button"
                    aria-label={`移除附件 ${a.name}`}
                    onClick={() => setAttachments((list) => list.filter((_, j) => j !== i))}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="size-3.5" />
                  </button>
                </span>
              );
            })}
          </div>
        )}
        <div className="flex items-end gap-1.5 rounded-2xl bg-card px-2.5 py-1.5 shadow-e1 ring-1 ring-line2 transition-[box-shadow,ring-color] focus-within:ring-foreground/25">
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".pdf,.xlsx,.xls,.docx,.doc,.txt,.csv,.png,.jpg,.jpeg,.webp"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void onAttachFiles(e.target.files);
            }}
          />
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={!enabled || busy || extracting || attachments.length >= 4}
            onClick={() => fileRef.current?.click()}
            title="上传 L/C PDF、Excel 装箱单、Word 或截图"
            aria-label="上传参考文件"
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            {extracting ? <LoaderCircle className="size-4" /> : <Paperclip className="size-4" />}
          </Button>
          <textarea
            {...noAutofill}
            ref={inputRef}
            value={input}
            rows={1}
            disabled={!enabled}
            onChange={(e) => {
              if (voice.active) voice.detach();
              setInput(e.target.value);
            }}
            onPaste={(e) => {
              const pasted = [...e.clipboardData.files];
              if (pasted.length) {
                e.preventDefault();
                void onAttachFiles(pasted);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (voice.active) {
                  void voice.finish({ submit: true });
                } else {
                  void send(input);
                }
              }
            }}
            placeholder={
              voice.active
                ? voice.status === "connecting"
                  ? "正在连接语音识别…"
                  : voice.status === "finishing"
                    ? "正在收尾识别…"
                    : "正在听你说话…"
                : fill
                  ? `继续修改「${fill.template.name}」，例如补充缺失项、改日期或上传新数据…`
                  : type
                    ? `跟${AI_NAME}说要改什么，或上传模板 A + 数据 B 直接填表…`
                    : "上传模板 + 数据文件直接填表，或说订单号 / 贴信用证…"
            }
            aria-label={`对${AI_NAME}说`}
            className="field-sizing-content max-h-40 min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[14px] leading-6 outline-none placeholder:text-muted-foreground max-md:text-base"
          />
          {showVoice && (
            <VoiceMicButton
              status={voice.status}
              busy={busy}
              configured={voiceReady}
              autoSend={voice.autoSend}
              onStartTap={() => void voice.start(input, { hold: false })}
              onStartHold={() => void voice.start(input, { hold: true })}
              onFinish={(opts) => void voice.finish(opts)}
              onCancel={voice.cancel}
              onHoldStateChange={setHoldHud}
            />
          )}
          {busy ? (
            <Button type="button" size="icon-sm" variant="outline" onClick={() => abort.current?.abort()} aria-label="停止" title="停止">
              <Square className="size-4 [&_rect]:fill-current" />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon-sm"
              variant="brand"
              disabled={(!input.trim() && !attachments.length && !voice.active) || extracting || !enabled}
              aria-label="发送"
              title={extracting ? "正在解析附件…" : "发送（Enter）"}
            >
              <ArrowUp />
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
