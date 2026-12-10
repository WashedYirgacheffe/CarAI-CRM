"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Archive,
  Check,
  ChevronDown,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  History,
  LoaderCircle,
  Plus,
  Printer,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  WandSparkles,
} from "@/components/icons";
import { ConfirmDialog } from "@/components/crm/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { VoiceAvailability } from "@/components/ai/ai-dock";
import { DocSwarmPreview, buildDocSwarmTargets, type DocSwarmBatch } from "@/components/trade-docs/doc-swarm-preview";
import { SwarmFill } from "@/components/trade-docs/swarm-fill";
import {
  DOC_TYPES,
  FIELDS,
  KEEP_CASE,
  TEMPLATES,
  applyPatch,
  docTitle,
  emptyDoc,
  fieldLabel,
  missingFields,
  type DocCharge,
  type DocData,
  type DocItem,
  type DocPatch,
  type DocType,
  type FieldKey,
} from "@/lib/trade-docs/schema";
import type { TradeDocTemplateSummary } from "@/lib/trade-docs/template-types";
import type { TradeDocRow } from "@/server/trade-docs";
import { cn } from "@/lib/utils";
import { deleteTradeDocAction, loadTradeDocAction, saveTradeDocAction, searchTradeDocsAction } from "./actions";
import { AI_NAME, DocChat, type ChatMsg } from "./doc-chat";
import { DocForm } from "./doc-form";
import { fillReducer } from "./fill-state";
import { TemplateDialog } from "./template-dialog";

type Mode = "form" | "ai";

const A4_PX = 794; // 210mm

function fmtWhen(d: Date) {
  const x = new Date(d);
  const now = new Date();
  return x.toDateString() === now.toDateString()
    ? x.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    : x.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

const toChat = (v: unknown): ChatMsg[] =>
  (Array.isArray(v) ? v : []).map((m) => {
    const r = m as { role: "user" | "assistant"; text: string; card?: ChatMsg["card"]; steps?: string[]; ms?: number };
    return {
      role: r.role,
      text: r.text,
      ...(r.card ? { card: r.card } : {}),
      ...(r.steps?.length ? { steps: r.steps } : {}),
      ...(typeof r.ms === "number" ? { ms: r.ms } : {}),
    };
  });

/** 选单据类型（没选时铺满左栏） */
function TypePicker({ onPick }: { onPick: (t: DocType) => void }) {
  return (
    <div className="px-4 py-4">
      <p className="text-[13px] text-muted-foreground">选一种单据开始填。保存后再转成其他单据会自动生成同套新单据，绝不覆盖原单据。</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {DOC_TYPES.map((t) => {
          const tp = TEMPLATES[t];
          return (
            <button
              key={t}
              type="button"
              onClick={() => onPick(t)}
              className="group rounded-xl border border-line bg-card p-3 text-left transition-colors hover:border-foreground/20 hover:bg-muted/50"
            >
              <span className="flex items-baseline gap-1.5">
                <span className="text-[14px] font-medium">{tp.name}</span>
                <span className="text-[11px] text-muted-foreground">{tp.short}</span>
              </span>
              <span className="mt-1 line-clamp-2 block text-[12px] leading-snug text-muted-foreground">{tp.desc}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function Workbench({
  initial,
  seller,
  docs: initialDocs,
  templates: initialTemplates,
  aiEnabled,
  voiceAvailability = "off",
  voiceStorageKey = "crm-ai:doc",
  officePdfEnabled,
  today,
}: {
  initial: {
    id: string | null;
    setId: string | null;
    orderId: string | null;
    customerId: string | null;
    templateId: string | null;
    type: DocType | null;
    data: DocData;
    chat: unknown;
  };
  seller: Partial<DocData>;
  docs: TradeDocRow[];
  templates: TradeDocTemplateSummary[];
  aiEnabled: boolean;
  voiceAvailability?: VoiceAvailability;
  voiceStorageKey?: string;
  officePdfEnabled: boolean;
  today: string;
}) {
  const [docId, setDocId] = useState(initial.id);
  const [setId, setSetId] = useState(initial.setId);
  const [orderId, setOrderId] = useState(initial.orderId);
  const [customerId, setCustomerId] = useState(initial.customerId);
  const [templateId, setTemplateId] = useState(initial.templateId);
  const [type, setType] = useState<DocType | null>(initial.type);
  const [data, setData] = useState<DocData>(initial.data);
  const [messages, setMessages] = useState<ChatMsg[]>(() => toChat(initial.chat));
  const [docs, setDocs] = useState(initialDocs);
  const [templates, setTemplates] = useState(initialTemplates);
  const [mode, setMode] = useState<Mode>(aiEnabled && !initial.type ? "ai" : "form");
  const [view, setView] = useState<"edit" | "preview">("edit");
  const [focusKey, setFocusKey] = useState<{ key: string; n: number } | null>(null);
  const [session, setSession] = useState(0);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState<null | "native" | "pdf" | "archive">(null);
  const [fill, dispatchFill] = useReducer(fillReducer, null);
  const [chatPrefill, setChatPrefill] = useState<{ id: number; text: string } | null>(null);
  const [aiState, setAiState] = useState({ busy: false, status: "" });
  const [docSwarmBatch, setDocSwarmBatch] = useState<DocSwarmBatch | null>(null);
  const [tplPreviewUrl, setTplPreviewUrl] = useState<string | null>(null);
  const [tplPreviewLoading, setTplPreviewLoading] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [turnTick, setTurnTick] = useState(0);
  const [missOpen, setMissOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TradeDocRow | null>(null);

  // ── 保存：串行执行，始终用最新状态 ──
  const st = useRef({ docId, setId, orderId, customerId, templateId, type, data, messages });
  useLayoutEffect(() => {
    st.current = { docId, setId, orderId, customerId, templateId, type, data, messages };
  });
  const ver = useRef(0);
  const base = useRef({ type: initial.type, data: initial.data, messages, templateId: initial.templateId });
  const chain = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    const b = base.current;
    if (b.type === type && b.data === data && b.messages === messages && b.templateId === templateId) return;
    ver.current++;
    setDirty(true);
  }, [type, data, messages, templateId]);

  // 未保存的新建草稿离开页面提醒
  useEffect(() => {
    if (!dirty || !type || docId) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty, type, docId]);

  const save = useCallback((opts?: { quiet?: boolean; asCopy?: boolean; overrideType?: DocType; overrideTemplateId?: string | null }) => {
    const run = async (): Promise<{ id: string; setId: string } | null> => {
      const s = st.current;
      const targetType = opts?.overrideType ?? s.type;
      if (!targetType) return null;
      const v = ver.current;
      setSaving(true);
      try {
        const res = await saveTradeDocAction({
          id: opts?.asCopy ? null : s.docId,
          setId: s.setId,
          orderId: s.orderId,
          customerId: s.customerId,
          templateId: opts?.overrideTemplateId !== undefined ? opts.overrideTemplateId : s.templateId,
          asCopy: opts?.asCopy,
          type: targetType,
          data: s.data,
          chat: s.messages.map((m) => ({
            role: m.role,
            text: m.text || m.error || "",
            ...(m.card ? { card: m.card } : {}),
            ...(m.steps?.length ? { steps: m.steps } : {}),
            ...(typeof m.ms === "number" ? { ms: m.ms } : {}),
          })),
        });
        if (!res.ok) {
          toast.error(res.message);
          return null;
        }
        st.current.docId = res.id;
        st.current.setId = res.setId;
        setDocId(res.id);
        setSetId(res.setId);
        setDocs(res.docs);
        if (ver.current === v || opts?.asCopy) setDirty(false);
        if (window.location.search !== `?id=${res.id}`) window.history.replaceState(null, "", `/doc?id=${res.id}`);
        if (!opts?.quiet) toast.success(opts?.asCopy ? "已另存为同套新单据" : "已保存");
        return { id: res.id, setId: res.setId };
      } catch {
        toast.error("保存失败，请重试");
        return null;
      } finally {
        setSaving(false);
      }
    };
    const p = chain.current.then(run, run);
    chain.current = p.catch(() => undefined);
    return p;
  }, []);

  // 已存过的单据：改动后 1.5 秒自动保存
  useEffect(() => {
    if (!dirty || !docId || !type) return;
    const t = setTimeout(() => void save({ quiet: true }), 1500);
    return () => clearTimeout(t);
  }, [dirty, docId, type, data, templateId, save]);

  // AI 一轮结束：状态落地后保存
  useEffect(() => {
    if (turnTick && st.current.type) void save({ quiet: true });
  }, [turnTick, save]);

  // 历史记录实时搜索
  useEffect(() => {
    if (!historyOpen) return;
    const timer = setTimeout(async () => {
      setDocs(await searchTradeDocsAction(historyQuery));
    }, 200);
    return () => clearTimeout(timer);
  }, [historyQuery, historyOpen]);

  // ── 改单据 ──
  const onSet = useCallback((k: FieldKey, v: string) => {
    const kind = (FIELDS[k] as { kind: string }).kind;
    const val = (kind === "text" || kind === "textarea") && !KEEP_CASE.has(k) ? v.toUpperCase() : v;
    setData((d) => {
      const n = { ...d };
      if (val) n[k] = val;
      else delete n[k];
      return n;
    });
  }, []);
  const onItems = useCallback((next: DocItem[] | ((prev: DocItem[]) => DocItem[])) => {
    setData((d) => ({ ...d, items: typeof next === "function" ? next(d.items) : next }));
  }, []);
  const onCharges = useCallback((charges: DocCharge[]) => setData((d) => ({ ...d, charges })), []);
  const onApply = useCallback((p: Partial<DocData>, label: string, meta?: { orderId?: string; customerId?: string }) => {
    const { items, charges, ...rest } = p;
    setData((d) => ({ ...d, ...rest, items: items?.length ? items : d.items, charges: charges?.length ? charges : d.charges }));
    if (meta?.orderId) setOrderId(meta.orderId);
    if (meta?.customerId) setCustomerId(meta.customerId);
    toast.success(`已带入 ${label}`);
  }, []);
  const onPatch = useCallback((p: DocPatch) => {
    setTplPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setData((d) => {
      const next = applyPatch(d, p);
      const targets = buildDocSwarmTargets(p, next);
      if (targets.length) {
        queueMicrotask(() => setDocSwarmBatch({ id: Date.now(), targets }));
      }
      return next;
    });
  }, []);
  const onRestore = useCallback((prev: DocData) => setData(prev), []);
  const onAiBusyChange = useCallback((busy: boolean, status: string) => {
    setAiState({ busy, status });
  }, []);

  const fresh = useCallback((): DocData => ({ ...emptyDoc(), ...seller, date: today }), [seller, today]);

  const reset = (next: {
    id: string | null;
    setId: string | null;
    orderId: string | null;
    customerId: string | null;
    templateId: string | null;
    type: DocType | null;
    data: DocData;
    chat: ChatMsg[];
  }) => {
    base.current = { type: next.type, data: next.data, messages: next.chat, templateId: next.templateId };
    setDocId(next.id);
    setSetId(next.setId);
    setOrderId(next.orderId);
    setCustomerId(next.customerId);
    setTemplateId(next.templateId);
    st.current.docId = next.id;
    st.current.setId = next.setId;
    st.current.orderId = next.orderId;
    st.current.customerId = next.customerId;
    st.current.templateId = next.templateId;
    setType(next.type);
    setData(next.data);
    setMessages(next.chat);
    setDirty(false);
    setSession((n) => n + 1);
    setFocusKey(null);
    setDocSwarmBatch(null);
    setTplPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    dispatchFill({ type: "close" });
    window.history.replaceState(null, "", next.id ? `/doc?id=${next.id}` : "/doc");
  };

  const leave = async () => {
    if (dirty && type) await save({ quiet: true });
  };

  const newDoc = async () => {
    await leave();
    reset({ id: null, setId: null, orderId: null, customerId: null, templateId: null, type: null, data: fresh(), chat: [] });
    if (aiEnabled) setMode("ai");
  };

  const openDoc = async (id: string) => {
    if (id === docId) return;
    await leave();
    const d = await loadTradeDocAction(id);
    if (!d) {
      toast.error("这张单据找不到了");
      return;
    }
    setHistoryOpen(false);
    reset({
      id: d.id,
      setId: d.setId,
      orderId: d.orderId,
      customerId: d.customerId,
      templateId: d.templateId,
      type: d.type,
      data: d.data,
      chat: toChat(d.chat),
    });
  };

  /**
   * 关键修复：如果当前单据已经保存过（docId !== null），切到其他类型时「基于当前资料在同套内新建一张兄弟单据」，
   * 绝不原地覆盖销毁原单据！若尚未保存过（新建草稿），则直接切换类型。
   */
  const switchOrForkType = async (nextType: DocType, opts?: { replaceInPlace?: boolean }) => {
    if (nextType === type && !opts?.replaceInPlace) return;
    if (!docId || opts?.replaceInPlace) {
      setType(nextType);
      setView("edit");
      return;
    }
    // 先把当前单据的最新修改落库保存（确保拿到 setId）
    const savedCur = await save({ quiet: true });
    if (!savedCur) return;
    // 若当前绑定的自定义模板只针对旧类型且不是 multi，新单据先切回默认内置版
    const curTpl = templates.find((x) => x.id === st.current.templateId);
    const keepTplId = curTpl && (curTpl.docType === "multi" || curTpl.docType === nextType) ? curTpl.id : null;
    st.current.type = nextType;
    st.current.templateId = keepTplId;
    setType(nextType);
    setTemplateId(keepTplId);
    setView("edit");
    const created = await save({ quiet: true, asCopy: true, overrideType: nextType, overrideTemplateId: keepTplId });
    if (created) {
      toast.success(`已保留原单据，并生成同套「${TEMPLATES[nextType].name}」`);
    }
  };

  /** 复制一张同类型的同套单据（例如按 L/C 46A 连做 6 张不同的受益人证明） */
  const duplicateCurrent = async () => {
    if (!type) return;
    await save({ quiet: true });
    await save({ asCopy: true });
  };

  const print = async () => {
    const w = window.open("about:blank", "_blank");
    const saved = await save({ quiet: true });
    if (!saved) {
      w?.close();
      return;
    }
    const url = `/print/trade-docs/${saved.id}`;
    if (w) {
      w.location.href = url;
    } else {
      toast.warning("浏览器拦截了打印弹窗，请点击下方按钮打开打印页", {
        action: { label: "打开打印页", onClick: () => window.open(url, "_blank") },
      });
    }
  };

  /** 在右侧直接原版 PDF 预览当前选中的企业模板（与导出文件 100% 一致，含红章签名） */
  const toggleTplPreview = async () => {
    if (tplPreviewUrl) {
      URL.revokeObjectURL(tplPreviewUrl);
      setTplPreviewUrl(null);
      return;
    }
    if (!templateId || !type) return;
    setTplPreviewLoading(true);
    try {
      const res = await fetch("/api/trade-docs/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ templateId, type, data: st.current.data, format: "pdf" }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error || "原版预览生成失败");
      }
      const blob = await res.blob();
      setTplPreviewUrl(URL.createObjectURL(blob));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "原版预览生成失败");
    } finally {
      setTplPreviewLoading(false);
    }
  };

  useEffect(() => {
    return () => {
      if (tplPreviewUrl) URL.revokeObjectURL(tplPreviewUrl);
    };
  }, [tplPreviewUrl]);

  /** 导出自定义原版模板（.xlsx / .docx / PDF）或归档到 CRM 客户文件 */
  const exportCustom = async (kind: "native" | "pdf" | "archive") => {
    if (!templateId || !type) return;
    setExporting(kind);
    try {
      await save({ quiet: true });
      const res = await fetch("/api/trade-docs/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId,
          type,
          data: st.current.data,
          format: kind === "pdf" ? "pdf" : "native",
          archiveOnly: kind === "archive",
          archiveCustomerId: st.current.customerId,
        }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error || "导出失败");
      }
      if (kind === "archive") {
        const j = (await res.json()) as { fileName?: string };
        toast.success(`已归档到客户文件：${j.fileName || "单据文件"}`);
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get("content-disposition") || "";
      const fnMatch = /filename\*=UTF-8''([^;]+)/i.exec(cd);
      const fileName = fnMatch ? decodeURIComponent(fnMatch[1]) : `${docTitle(type, st.current.data) || "document"}.${kind === "pdf" ? "pdf" : "xlsx"}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast.success(`已按原版模板导出 ${fileName}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "导出失败");
    } finally {
      setExporting(null);
    }
  };

  const missing = useMemo(() => (type ? missingFields(type, data) : []), [type, data]);
  const jump = (k: string) => {
    setMode("form");
    setView("edit");
    setMissOpen(false);
    setFocusKey({ key: k, n: Date.now() });
  };

  // 同套单据列表（按创建时间/顺序展示，方便一键在 CI / PL / SI / B/L / CO / 证明 之间切换）
  const siblings = useMemo(() => (setId ? docs.filter((d) => d.setId === setId) : []), [docs, setId]);
  const activeTemplate = useMemo(() => templates.find((x) => x.id === templateId) ?? null, [templates, templateId]);
  const matchingTemplates = useMemo(
    () => (type ? templates.filter((x) => x.docType === type || x.docType === "multi") : templates),
    [templates, type],
  );

  // ── 预览缩放：A4 放不下就按宽度缩 ──
  const scroller = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const w = e.contentRect.width;
      if (w > 0) setZoom(Math.max(0.35, Math.min(1, (w - 32) / A4_PX)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const t = type ? TEMPLATES[type] : null;
  const saveText = saving ? "保存中…" : dirty ? (docId ? "未保存" : "未保存（填好后点保存）") : docId ? "已保存" : "";

  const typeMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className="max-w-[12rem]">
          <FileText className="text-muted-foreground" />
          <span className="truncate">{t ? t.name : "选择单据"}</span>
          <ChevronDown className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {docId ? "基于当前资料生成同套新单据（原单据保留）" : "选择单据类型"}
        </DropdownMenuLabel>
        {DOC_TYPES.map((k) => (
          <DropdownMenuItem key={k} onSelect={() => void switchOrForkType(k)} className={cn(k === type && "bg-accent font-medium")}>
            <span className="w-7 shrink-0 text-[11px] text-muted-foreground">{TEMPLATES[k].short}</span>
            <span className="flex-1">{TEMPLATES[k].name}</span>
            {docId && k !== type && <span className="text-[11px] text-muted-foreground">+ 新建</span>}
          </DropdownMenuItem>
        ))}
        {docId && type && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void duplicateCurrent()}>
              <Copy className="size-3.5" /> 复制一张「{TEMPLATES[type].name}」（如多张证明）
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div className="-mx-3 -mt-3 -mb-4 flex h-[calc(100svh-6.75rem-1px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] min-h-[26rem] flex-col overflow-hidden surface rounded-none shadow-none md:m-0 md:h-[calc(100svh-6.5rem)] md:min-h-[34rem] md:rounded-2xl lg:flex-row md:shadow-[var(--card-shadow)]">
      {/* 窄屏：编辑 / 预览 切换 */}
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-3 py-2 lg:hidden">
        <div className="flex items-center gap-1" role="tablist" aria-label="视图切换">
          {(["edit", "preview"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                view === v ? "bg-accent font-medium text-accent-foreground" : "text-foreground/70 hover:bg-muted",
              )}
            >
              {v === "edit" ? "编辑" : fill ? "直填预览" : "预览"}
              {v === "preview" && fill?.file && <span className="size-1.5 rounded-full bg-ok" aria-hidden />}
            </button>
          ))}
        </div>
        {fill ? (
          fill.missing.length > 0 && view === "edit" && (
            <button
              type="button"
              onClick={() => setView("preview")}
              className="ml-auto text-xs font-medium text-warn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              待补 {fill.missing.length} 项
            </button>
          )
        ) : (
          !!missing.length && view === "edit" && (
            <button
              type="button"
              onClick={() => jump(missing[0])}
              className="ml-auto text-xs font-medium text-warn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              还缺 {missing.length} 项
            </button>
          )
        )}
      </div>

      {/* 左：填表 / AI 对话 */}
      <aside className={cn("flex min-h-0 w-full min-w-0 flex-1 flex-col lg:w-[440px] lg:flex-none lg:border-r lg:border-line", view === "preview" && "max-lg:hidden")}>
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
          <WandSparkles className="size-4 text-brand" />
          <h1 className="text-[15px] font-semibold">AI 单据制作</h1>
          <div className="ml-auto">{typeMenu}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1 px-4 pt-2.5 pb-2" role="tablist">
          {(
            [
              ["ai", `${AI_NAME} 对话`],
              ["form", "填表"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={mode === k}
              onClick={() => setMode(k)}
              className={cn(
                "rounded-lg px-3 py-1.5 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                mode === k ? "bg-accent font-medium text-accent-foreground" : "text-foreground/70 hover:bg-muted",
              )}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setTemplateDialogOpen(true)}
            className="ml-auto inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title="上传和管理公司原版 Excel / Word 模板"
          >
            <Upload className="size-3.5" />
            公司模板{templates.length > 0 ? ` (${templates.length})` : ""}
          </button>
        </div>
        <div className={cn("min-h-0 flex-1 overflow-y-auto border-t border-line", mode !== "form" && "hidden")}>
          {type ? (
            <DocForm
              key={`${session}-${type}`}
              type={type}
              data={data}
              onSet={onSet}
              onItems={onItems}
              onCharges={onCharges}
              onApply={onApply}
              focusKey={focusKey}
            />
          ) : (
            <TypePicker onPick={(picked) => void switchOrForkType(picked, { replaceInPlace: true })} />
          )}
        </div>
        <div className={cn("min-h-0 flex-1 border-t border-line", mode !== "ai" && "hidden")}>
          <DocChat
            key={session}
            type={type}
            data={data}
            messages={messages}
            setMessages={setMessages}
            enabled={aiEnabled}
            voiceAvailability={voiceAvailability}
            voiceStorageKey={voiceStorageKey}
            fill={fill}
            onFillAction={dispatchFill}
            officePdfEnabled={officePdfEnabled}
            prefill={chatPrefill}
            onBusyChange={onAiBusyChange}
            onPatch={onPatch}
            onRestore={onRestore}
            onType={(next) => {
              // AI 在已有已保存单据时切换类型：若用户明确要求换单据，直接切当前或允许后续复制；这里保持平稳更新
              setType(next);
            }}
            onTurnEnd={() => setTurnTick((n) => n + 1)}
          />
        </div>
      </aside>

      {/* 右：模板直填蜂群预览 或 A4 预览 & 企业原版模板导出 */}
      <section className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-muted/40", view === "edit" && "max-lg:hidden")}>
        {fill ? (
          <SwarmFill
            state={fill}
            officePdfEnabled={officePdfEnabled}
            customerId={customerId}
            onClose={() => dispatchFill({ type: "close" })}
            onPickMissing={(m) => {
              setMode("ai");
              setView("edit");
              setChatPrefill({ id: Date.now(), text: `补充「${m.label}」：` });
            }}
          />
        ) : (
          <>
            <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line bg-card px-3">
          <p className="min-w-0 truncate text-[14px] font-medium">{type ? docTitle(type, data) : "单据预览"}</p>
          {saveText && <span className="hidden shrink-0 text-xs text-muted-foreground xl:inline">{saveText}</span>}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {type && (
              <Popover open={missOpen} onOpenChange={setMissOpen}>
                <PopoverTrigger asChild>
                  <Button size="sm" variant="ghost" className={cn(missing.length ? "text-warn" : "text-ok")}>
                    {missing.length ? `还缺 ${missing.length} 项` : "必填已齐"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-64 p-2">
                  {missing.length ? (
                    <>
                      <p className="px-1.5 pt-0.5 text-xs text-muted-foreground">点一项直接去填（预览里黄色的就是）</p>
                      <div className="flex flex-col">
                        {missing.map((k) => (
                          <button key={k} type="button" onClick={() => jump(k)} className="rounded-md px-1.5 py-1.5 text-left text-[13px] hover:bg-muted">
                            {fieldLabel(k)}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="px-1.5 py-1 text-[13px] text-muted-foreground">必填项都齐了，可以保存、打印或按原版模板导出。</p>
                  )}
                </PopoverContent>
              </Popover>
            )}

            {/* 模板切换器：内置 1:1 精修版 vs 企业上传原版模板 */}
            {type && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" className="max-w-[11rem]" title="切换内置 1:1 模板或企业原版模板">
                    {activeTemplate ? <FileSpreadsheet className="size-3.5 text-ok" /> : <Sparkles className="size-3.5 text-brand" />}
                    <span className="truncate">{activeTemplate ? activeTemplate.name : "1:1 精修版"}</span>
                    <ChevronDown className="size-3.5 text-muted-foreground" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">导出与套打模板</DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => setTemplateId(null)} className={cn(!templateId && "bg-accent font-medium")}>
                    <Sparkles className="size-3.5 text-brand" />
                    <span className="flex-1">内置 1:1 精修模板</span>
                    {!templateId && <Check className="size-3.5" />}
                  </DropdownMenuItem>
                  {matchingTemplates.length > 0 && <DropdownMenuSeparator />}
                  {matchingTemplates.map((tpl) => (
                    <DropdownMenuItem key={tpl.id} onSelect={() => setTemplateId(tpl.id)} className={cn(tpl.id === templateId && "bg-accent font-medium")}>
                      <FileSpreadsheet className="size-3.5 text-ok" />
                      <span className="min-w-0 flex-1 truncate">{tpl.name}</span>
                      <span className="text-[11px] text-muted-foreground">.{tpl.fileFormat}</span>
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setTemplateDialogOpen(true)}>
                    <Upload className="size-3.5" /> 上传 / 管理公司原版模板…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {/* 历史单据（带搜索与 ConfirmDialog） */}
            <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
              <PopoverTrigger asChild>
                <Button size="icon-sm" variant="ghost" title="我做过的单据" aria-label="我做过的单据">
                  <History />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 p-2">
                <div className="mb-2 flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={historyQuery}
                      onChange={(e) => setHistoryQuery(e.target.value)}
                      placeholder="搜单号、买方或类型…"
                      className="h-8 pl-8 text-[12.5px]"
                    />
                  </div>
                  <Button size="xs" variant="outline" onClick={() => { setHistoryOpen(false); void newDoc(); }}>
                    <Plus className="size-3" /> 新建
                  </Button>
                </div>
                <div className="max-h-80 space-y-0.5 overflow-y-auto">
                  {docs.length === 0 && <p className="py-5 text-center text-[12.5px] text-muted-foreground">没有找到已保存的单据</p>}
                  {docs.map((d) => (
                    <div
                      key={d.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => void openDoc(d.id)}
                      onKeyDown={(e) => e.key === "Enter" && void openDoc(d.id)}
                      className={cn(
                        "group flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted",
                        d.id === docId && "bg-accent",
                      )}
                    >
                      <span className="w-7 shrink-0 text-[11px] text-muted-foreground">{TEMPLATES[d.type].short}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px]">{d.no || TEMPLATES[d.type].name}</span>
                        {d.buyer && <span className="block truncate text-[11px] text-muted-foreground">{d.buyer}</span>}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{fmtWhen(d.updatedAt)}</span>
                      <button
                        type="button"
                        title="删除"
                        aria-label="删除"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteTarget(d);
                        }}
                        className="rounded p-1 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-destructive max-md:opacity-100"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </PopoverContent>
            </Popover>

            <Button size="sm" variant="ghost" onClick={() => void newDoc()} className="max-sm:hidden">
              <Plus /> 新建
            </Button>
            <Button size="sm" variant="outline" disabled={!type || saving} onClick={() => void save()}>
              保存
            </Button>
            <Button size="sm" disabled={!type} aria-label="打印 / PDF" onClick={() => void print()}>
              <Printer /> <span className="max-sm:hidden">打印 / PDF</span>
            </Button>
          </div>
        </div>

        {/* 本套单据快捷切换栏（同一笔单子拆出的多张单据并存，互不覆盖！） */}
        {siblings.length > 1 && (
          <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-line bg-card/70 px-3 py-1.5">
            <span className="shrink-0 text-[11.5px] text-muted-foreground">本套单据 ({siblings.length})：</span>
            {siblings.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => void openDoc(s.id)}
                className={cn(
                  "shrink-0 rounded-full border px-2.5 py-0.5 text-[12px] transition-colors",
                  s.id === docId
                    ? "border-brand bg-brand-soft font-medium text-brand"
                    : "border-line2 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground",
                )}
              >
                {TEMPLATES[s.type].short} · {TEMPLATES[s.type].name}
              </button>
            ))}
          </div>
        )}

        {/* 自定义原版模板导出控制条 */}
        {type && activeTemplate && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-brand-soft/35 px-3 py-2 text-[12.5px]">
            <FileSpreadsheet className="size-4 shrink-0 text-ok" />
            <span className="min-w-0 flex-1 truncate">
              企业原版模板：<b>{activeTemplate.name}</b>（.{activeTemplate.fileFormat}，100% 保留原字体、边框、公式与红章签名）
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {officePdfEnabled && (
                <Button size="xs" variant={tplPreviewUrl ? "brand" : "outline"} disabled={tplPreviewLoading || !!exporting} onClick={() => void toggleTplPreview()}>
                  {tplPreviewLoading ? <LoaderCircle className="size-3" /> : <FileText className="size-3" />}
                  {tplPreviewUrl ? "退出原版预览" : "原版预览"}
                </Button>
              )}
              <Button size="xs" variant="brand" disabled={!!exporting} onClick={() => void exportCustom("native")}>
                {exporting === "native" ? <LoaderCircle className="size-3" /> : <Download className="size-3" />}
                导出原样 .{activeTemplate.fileFormat}
              </Button>
              {officePdfEnabled && (
                <Button size="xs" variant="outline" disabled={!!exporting} onClick={() => void exportCustom("pdf")}>
                  {exporting === "pdf" ? <LoaderCircle className="size-3" /> : <FileText className="size-3" />}
                  导出原样 PDF
                </Button>
              )}
              <Button size="xs" variant="outline" disabled={!!exporting} onClick={() => void exportCustom("archive")}>
                {exporting === "archive" ? <LoaderCircle className="size-3" /> : <Archive className="size-3" />}
                存到客户文件
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setTemplateDialogOpen(true)}>
                <Settings2 className="size-3" /> 映射
              </Button>
            </div>
          </div>
        )}

        {type && activeTemplate && tplPreviewUrl ? (
          <div className="min-h-0 flex-1 bg-muted/40 p-3">
            <iframe
              title={`${activeTemplate.name} 原版保真预览`}
              src={`${tplPreviewUrl}#toolbar=0&navpanes=0&view=FitH`}
              className="h-full w-full rounded-xl border border-line bg-white shadow-sm"
            />
          </div>
        ) : (
        <div ref={scroller} className="min-h-0 flex-1 overflow-auto px-4 py-5">
          {type ? (
            <DocSwarmPreview
              type={type}
              data={data}
              zoom={zoom}
              scrollerRef={scroller}
              batch={docSwarmBatch}
              aiBusy={aiState.busy}
              aiStatus={aiState.status}
            />
          ) : aiState.busy ? (
            <div className="flex h-full flex-col items-center justify-center gap-2.5 text-center text-[13px] text-muted-foreground">
              <LoaderCircle className="size-6 text-brand" />
              <span>{aiState.status || "车车AI 正在分析资料…"}</span>
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <FileText className="size-8 text-muted-foreground/50" />
              <p className="mt-3 text-[14px] font-medium">还没选单据</p>
              <p className="mt-1 max-w-xs text-[13px] text-muted-foreground">
                {aiEnabled ? `在左边上传空白模板 + 数据文件直接让 AI 填好，也可以说订单号或切到「填表」选一种单据。` : "在左边选一种单据开始填。"}
              </p>
            </div>
          )}
        </div>
        )}
          </>
        )}
      </section>

      <TemplateDialog
        open={templateDialogOpen}
        onOpenChange={setTemplateDialogOpen}
        currentDocType={type}
        selectedId={templateId}
        templates={templates}
        onTemplatesChange={setTemplates}
        onSelectTemplate={(id) => setTemplateId(id)}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title="删除这张单据？"
        description={deleteTarget ? `将删除「${TEMPLATES[deleteTarget.type].name} ${deleteTarget.no || ""}」，删除后无法恢复。` : undefined}
        action={async () => {
          if (!deleteTarget) return { ok: true };
          const id = deleteTarget.id;
          const next = await deleteTradeDocAction(id);
          setDocs(next);
          if (id === docId) {
            reset({ id: null, setId: null, orderId: null, customerId: null, templateId: null, type: null, data: fresh(), chat: [] });
          }
          return { ok: true, message: "已删除" };
        }}
      />
    </div>
  );
}
