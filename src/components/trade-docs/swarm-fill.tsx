"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Archive, Check, Download, FileSpreadsheet, FileText, LoaderCircle, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  anchorOf,
  colNumber,
  parseRef,
  shiftDocxRef,
  type FillDocxModel,
  type FillMissing,
  type FillSheetModel,
  type FillTable,
} from "@/lib/trade-docs/fill-types";
import { fillFileUrl, type FillState, type FillTask } from "@/app/(app)/doc/fill-state";
import { SWARM_CSS, startSwarmEngine, type SwarmJob, type SwarmTarget } from "./swarm-engine";

/*
 * AI 蜂群直填画布：
 * - 思考/等待期间显示正常加载状态，光标绝不乱跳；
 * - 写入指令一到，小弟们丝滑入场逐格敲入，写完后干净退场；
 * - 生成完成后（若服务端有 LibreOffice）自动切入与导出文件 100% 一致的原版 PDF 保真预览（印章、签名、边框、字体分毫不差），
 *   并可在「原版预览 / 表格视图」间随时切换。
 */

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// 同一轮演示过一次就记下来，避免切回标签页重放
const seenRuns = new Set<string>();

// ─────────────────────────── Excel 网格布局 ───────────────────────────

type DCell = {
  key: string;
  r: number;
  c: number;
  rs: number;
  cs: number;
  base: string;
  b?: boolean;
  a?: "l" | "c" | "r";
  fs?: number;
  bg?: string;
  fc?: string;
  bd?: [boolean, boolean, boolean, boolean];
  w?: boolean;
  merged: boolean;
};

type SheetDisplay = {
  colX: number[];
  rowY: number[];
  width: number;
  height: number;
  cells: DCell[];
  images: { key: string; x: number; y: number; w: number; h: number; src?: string }[];
  writeKey: (ref: string) => string;
  itemKey: (idx: number, col: string) => string;
};

function buildSheetDisplay(model: FillSheetModel, table: FillTable | null, itemCount: number, extraKeys: Set<string>): SheetDisplay {
  const extra = table ? Math.max(0, itemCount - table.sample) : 0;
  const tailStart = table ? table.start + table.sample : Infinity;
  const protoNum = table ? tailStart - 1 : -1;
  const dRow = (r: number) => (r >= tailStart ? r + extra : r);

  const rowsPx: number[] = [];
  model.rows.forEach((h, i) => {
    rowsPx.push(h);
    if (i + 1 === protoNum) for (let k = 0; k < extra; k++) rowsPx.push(Math.max(h, 22));
  });
  const colX = [0];
  for (const w of model.cols) colX.push(colX[colX.length - 1] + w);
  const rowY = [0];
  for (const h of rowsPx) rowY.push(rowY[rowY.length - 1] + h);

  // 先索引原始单元格，便于为合并区域收集四条外边缘的真实边框
  const rawByRc = new Map<string, (typeof model.cells)[number]>();
  for (const cell of model.cells) rawByRc.set(`${cell.r}:${cell.c}`, cell);

  const mergeAt = new Map<string, { rs: number; cs: number; bd?: [boolean, boolean, boolean, boolean] }>();
  const covered = new Set<string>();
  const addMerge = (r1: number, c1: number, r2: number, c2: number, origR1: number, origR2: number) => {
    let top = false;
    let right = false;
    let bottom = false;
    let left = false;
    for (let c = c1; c <= c2; c++) {
      if (rawByRc.get(`${origR1}:${c}`)?.bd?.[0]) top = true;
      if (rawByRc.get(`${origR2}:${c}`)?.bd?.[2]) bottom = true;
    }
    for (let r = origR1; r <= origR2; r++) {
      if (rawByRc.get(`${r}:${c2}`)?.bd?.[1]) right = true;
      if (rawByRc.get(`${r}:${c1}`)?.bd?.[3]) left = true;
    }
    const bd: [boolean, boolean, boolean, boolean] | undefined = top || right || bottom || left ? [top, right, bottom, left] : undefined;
    mergeAt.set(`${r1}:${c1}`, { rs: r2 - r1 + 1, cs: c2 - c1 + 1, bd });
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (r !== r1 || c !== c1) covered.add(`${r}:${c}`);
  };
  for (const m of model.merges) {
    addMerge(dRow(m.r1), m.c1, dRow(m.r2), m.c2, m.r1, m.r2);
    if (m.r1 === protoNum && m.r2 === protoNum) {
      for (let k = 1; k <= extra; k++) addMerge(protoNum + k, m.c1, protoNum + k, m.c2, m.r1, m.r2);
    }
  }

  const cells = new Map<string, DCell>();
  const put = (r: number, c: number, src: Partial<DCell>, base: string) => {
    const key = `${r}:${c}`;
    if (covered.has(key)) return;
    const span = mergeAt.get(key);
    const mergedBd = span?.bd ?? src.bd;
    cells.set(key, {
      key,
      r,
      c,
      rs: span?.rs ?? 1,
      cs: span?.cs ?? 1,
      base,
      merged: !!span,
      ...src,
      ...(mergedBd ? { bd: mergedBd } : {}),
    });
  };
  const inSample = (r: number) => !!table && r >= table.start && r < tailStart;
  for (const cell of model.cells) {
    const { r, c, v, ...st } = cell;
    put(dRow(r), c, st, inSample(r) ? "" : v);
    if (r === protoNum) for (let k = 1; k <= extra; k++) put(protoNum + k, c, st, "");
  }
  for (const [key, span] of mergeAt) {
    if (!cells.has(key)) {
      const [r, c] = key.split(":").map(Number);
      cells.set(key, { key, r, c, rs: span.rs, cs: span.cs, base: "", merged: true, ...(span.bd ? { bd: span.bd } : {}) });
    }
  }
  for (const key of extraKeys) {
    if (cells.has(key) || covered.has(key)) continue;
    const [r, c] = key.split(":").map(Number);
    if (!r || !c || c > model.cols.length) continue;
    cells.set(key, { key, r, c, rs: 1, cs: 1, base: "", merged: false });
  }

  const images = model.images.map((im, i) => {
    const r1 = dRow(im.r1);
    const r2 = dRow(im.r2);
    const x1 = (colX[im.c1 - 1] ?? 0) + (im.dx1 ?? 0);
    const y1 = (rowY[r1 - 1] ?? 0) + (im.dy1 ?? 0);
    let w: number;
    let h: number;
    if (im.dx2 !== undefined && im.dy2 !== undefined) {
      const x2 = (colX[Math.min(im.c2 - 1, colX.length - 1)] ?? x1) + im.dx2;
      const y2 = (rowY[Math.min(r2 - 1, rowY.length - 1)] ?? y1) + im.dy2;
      w = Math.max(20, x2 - x1);
      h = Math.max(20, y2 - y1);
    } else if (im.wPx && im.hPx) {
      w = im.wPx;
      h = im.hPx;
    } else {
      w = Math.max(24, (colX[Math.min(im.c2, model.cols.length)] ?? colX[colX.length - 1]) - x1);
      h = Math.max(24, (rowY[Math.min(r2, rowsPx.length)] ?? rowY[rowY.length - 1]) - y1);
    }
    return { key: `img${i}`, x: Math.max(0, x1), y: Math.max(0, y1), w, h, src: im.src };
  });

  return {
    colX,
    rowY,
    width: Math.max(colX[colX.length - 1] ?? 0, ...images.map((im) => im.x + im.w)),
    height: Math.max(rowY[rowY.length - 1] ?? 0, ...images.map((im) => im.y + im.h)),
    cells: [...cells.values()].filter((c) => c.r <= rowsPx.length),
    images,
    writeKey: (ref) => {
      const p = parseRef(ref);
      if (!p) return ref;
      const a = anchorOf(model.merges, p.r, p.c);
      return `${dRow(a.r)}:${a.c}`;
    },
    itemKey: (idx, col) => {
      if (!table) return "";
      const r = table.start + idx;
      const a = anchorOf(model.merges, Math.min(r, protoNum), colNumber(col));
      return `${r}:${a.c}`;
    },
  };
}

// ─────────────────────────── 组件 ───────────────────────────

export function SwarmFill({
  state,
  officePdfEnabled,
  customerId,
  onClose,
  onPickMissing,
}: {
  state: FillState;
  officePdfEnabled: boolean;
  customerId?: string | null;
  onClose: () => void;
  onPickMissing?: (m: FillMissing) => void;
}) {
  const runKey = `${state.template.key}#${state.run}`;
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set());
  const [active, setActive] = useState<Map<string, string>>(() => new Map());
  const [revealAll, setRevealAll] = useState(
    () => seenRuns.has(runKey) || (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches),
  );
  const [prevRunKey, setPrevRunKey] = useState(runKey);
  const [viewPref, setViewPref] = useState<"pdf" | "live" | null>(null);
  const [pdfPreview, setPdfPreview] = useState<{ key: string; url: string | null; failed: boolean } | null>(null);
  const [archiving, setArchiving] = useState(false);

  if (prevRunKey !== runKey) {
    setPrevRunKey(runKey);
    setRevealed(new Set());
    setActive(new Map());
    setViewPref(null);
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setRevealAll(seenRuns.has(runKey) || reduced);
  }

  const model = state.model;
  const itemCount = state.tableInRun || !state.base.table ? state.items.length : state.base.items.length;
  const table = state.tableInRun ? state.table : (state.table ?? state.base.table);

  const taskTargets = useCallback(
    (t: FillTask, sheet: SheetDisplay | null): SwarmTarget[] => {
      if (!model) return [];
      if (model.kind === "xlsx" && sheet) {
        if (t.kind === "cell") return [{ key: sheet.writeKey(t.ref), text: t.v, revealId: t.id }];
        return Object.entries(t.cells)
          .sort((a, b) => colNumber(a[0]) - colNumber(b[0]))
          .map(([col, v]) => ({ key: sheet.itemKey(t.idx, col), text: v, revealId: `${t.id}:${col}` }));
      }
      if (t.kind === "cell") return [{ key: shiftDocxRef(t.ref, table, itemCount), text: t.v, revealId: t.id }];
      if (!table || table.table === undefined) return [];
      return Object.entries(t.cells)
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map(([col, v]) => ({ key: `t:${table.table}:r:${table.start + t.idx}:c:${col}`, text: v, revealId: `${t.id}:${col}` }));
    },
    [model, table, itemCount],
  );

  const sheetPre = useMemo(
    () => (model?.kind === "xlsx" ? buildSheetDisplay(model, table, itemCount, new Set()) : null),
    [model, table, itemCount],
  );
  const extraKeys = useMemo(() => {
    const s = new Set<string>();
    if (!sheetPre) return s;
    for (const w of state.writes) s.add(sheetPre.writeKey(w.ref));
    state.items.forEach((it, i) => Object.keys(it).forEach((col) => s.add(sheetPre.itemKey(i, col))));
    return s;
  }, [sheetPre, state.writes, state.items]);
  const sheet = useMemo(
    () => (model?.kind === "xlsx" ? buildSheetDisplay(model, table, itemCount, extraKeys) : null),
    [model, table, itemCount, extraKeys],
  );

  const values = useMemo(() => {
    const out = new Map<string, string>();
    if (!model) return out;
    const pendingRefs = new Map<string, string>();
    for (const t of state.tasks) if (t.kind === "cell") pendingRefs.set(t.ref, t.id);
    const keyOfWrite = (ref: string) => (sheet ? sheet.writeKey(ref) : shiftDocxRef(ref, table, itemCount));
    for (const w of state.writes) {
      const tid = pendingRefs.get(w.ref);
      if (!tid || revealAll || revealed.has(tid)) out.set(keyOfWrite(w.ref), w.v);
      else if (state.base.writes[w.ref] !== undefined && !active.has(keyOfWrite(w.ref))) out.set(keyOfWrite(w.ref), state.base.writes[w.ref]);
    }
    const rowTask = new Map<number, string>();
    for (const t of state.tasks) if (t.kind === "row") rowTask.set(t.idx, t.id);
    const items = state.tableInRun || !state.base.table ? state.items : state.base.items;
    items.forEach((it, idx) => {
      if (!it) return;
      const tid = rowTask.get(idx);
      for (const [col, v] of Object.entries(it)) {
        if (tid && !revealAll && !revealed.has(`${tid}:${col}`)) continue;
        const key = sheet ? sheet.itemKey(idx, col) : table ? `t:${table.table}:r:${table.start + idx}:c:${col}` : "";
        if (key) out.set(key, v);
      }
    });
    return out;
  }, [model, sheet, state.tasks, state.writes, state.items, state.base, state.tableInRun, table, itemCount, revealed, revealAll, active]);

  const missingKeys = useMemo(() => {
    const m = new Map<string, FillMissing>();
    if (state.phase !== "done") return m;
    for (const x of state.missing) {
      if (!x.ref) continue;
      const key = sheet ? sheet.writeKey(x.ref) : shiftDocxRef(x.ref, table, itemCount);
      if (!values.get(key)) m.set(key, x);
    }
    return m;
  }, [state.missing, state.phase, sheet, table, itemCount, values]);

  const totalTasks = state.tasks.length;
  const doneTasks = state.tasks.filter((t) =>
    t.kind === "cell" ? revealAll || revealed.has(t.id) : Object.keys(t.cells).every((c) => revealAll || revealed.has(`${t.id}:${c}`)),
  ).length;
  const filledCount = state.writes.filter((w) => w.v).length;
  const working = !state.streamDone || doneTasks < totalTasks;
  const thinkingWait = working && totalTasks === 0;
  const isX = state.template.format === "xlsx";

  // 全部填完且生成最终文件后，静默预取服务端 LibreOffice 渲染的 100% 保真 PDF（失败时静默留在表格视图，绝不出现报错页）
  const fileKey = state.file?.key ?? null;
  const fileName = state.file?.name ?? null;
  useEffect(() => {
    if (!officePdfEnabled || !fileKey || !fileName || working) return;
    let cancelled = false;
    let blobUrl: string | null = null;
    void (async () => {
      try {
        const res = await fetch(fillFileUrl({ key: fileKey, name: fileName }, "pdf", true));
        const ct = res.headers.get("content-type") ?? "";
        if (!res.ok || !ct.includes("pdf")) {
          if (!cancelled) setPdfPreview({ key: fileKey, url: null, failed: true });
          return;
        }
        const blob = await res.blob();
        if (cancelled) return;
        blobUrl = URL.createObjectURL(blob);
        setPdfPreview({ key: fileKey, url: blobUrl, failed: false });
      } catch {
        if (!cancelled) setPdfPreview({ key: fileKey, url: null, failed: true });
      }
    })();
    return () => {
      cancelled = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [officePdfEnabled, fileKey, fileName, working]);

  const activePdfUrl = fileKey && pdfPreview?.key === fileKey && !pdfPreview.failed ? pdfPreview.url : null;
  const canShowPdf = !!activePdfUrl && !working;
  const showPdf = canShowPdf && (viewPref ?? "pdf") === "pdf";

  const scrollerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const jobs = useMemo<SwarmJob[]>(() => state.tasks.map((t) => ({ id: t.id, targets: taskTargets(t, sheet) })), [state.tasks, taskTargets, sheet]);
  const live = useRef({ jobs, streamDone: state.streamDone });
  useLayoutEffect(() => {
    live.current = { jobs, streamDone: state.streamDone };
  });

  const [scale, setScale] = useState(1);
  const naturalW = sheet ? sheet.width : 794;
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || showPdf) return;
    const ro = new ResizeObserver(([e]) => {
      const w = e.contentRect.width;
      if (w > 0) setScale(clamp((w - 48) / naturalW, 0.42, 1.25));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [naturalW, showPdf]);

  // 蜂群光标引擎：思考期完全静止隐藏，仅在收到写入任务时丝滑入场填写
  useEffect(() => {
    const scroller = scrollerRef.current;
    const overlay = overlayRef.current;
    if (!scroller || !overlay || !model || showPdf) return;
    if (revealAll || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    return startSwarmEngine({
      scroller,
      overlay,
      getLive: () => live.current,
      onStart: (key, color) => setActive((m) => new Map(m).set(key, color)),
      onEnd: (key) =>
        setActive((m) => {
          const n = new Map(m);
          n.delete(key);
          return n;
        }),
      onReveal: (id) => setRevealed((s) => new Set(s).add(id)),
      onAllFinished: () => {
        seenRuns.add(runKey);
        setRevealAll(true);
      },
    });
  }, [runKey, model, revealAll, showPdf]);

  async function archive() {
    if (!state.file) return;
    setArchiving(true);
    try {
      const res = await fetch("/api/ai/doc/fill/file", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: state.file.key, name: state.file.name, customerId: customerId ?? null }),
      });
      const j = (await res.json().catch(() => ({}))) as { fileName?: string };
      if (!res.ok) throw new Error("归档失败");
      toast.success(`已存到客户文件：${j.fileName ?? state.file.name}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "归档失败");
    } finally {
      setArchiving(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <style>{SWARM_CSS}</style>
      {/* 顶栏：模板名、正常加载进度、原版预览切换、导出（已移除重播按钮） */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-card px-3 py-2">
        {isX ? <FileSpreadsheet className="size-4 shrink-0 text-ok" /> : <FileText className="size-4 shrink-0 text-brand" />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium">{state.template.name}</p>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            {state.phase === "error" ? (
              <span className="text-destructive">{state.error}</span>
            ) : working ? (
              <>
                <LoaderCircle className="size-3 shrink-0 text-brand" />
                <span>
                  {totalTasks ? `小弟填写中 ${doneTasks}/${totalTasks}` : state.statusText || "正在读取模板与资料…"}
                </span>
              </>
            ) : (
              <span className="inline-flex items-center gap-1 text-ok">
                <Check className="size-3.5" /> 已填 {filledCount} 格{state.items.length ? ` · 明细 ${state.items.length} 行` : ""}
                {state.missing.length ? ` · 待补 ${state.missing.length} 项` : ""}
              </span>
            )}
          </div>
          {totalTasks > 0 && working && (
            <div className="mt-1 h-[3px] w-full max-w-64 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-[linear-gradient(90deg,#F24E1E,#A259FF,#0D99FF,#0ACF83)] transition-[width] duration-300"
                style={{ width: `${(doneTasks / Math.max(1, totalTasks)) * 100}%` }}
              />
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {canShowPdf && (
            <div className="inline-flex rounded-lg border border-line bg-muted/60 p-0.5 text-[11.5px]" role="tablist" aria-label="预览模式">
              <button
                type="button"
                role="tab"
                aria-selected={showPdf}
                onClick={() => setViewPref("pdf")}
                className={cn(
                  "rounded-md px-2 py-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  showPdf ? "bg-card font-medium text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                原版预览
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={!showPdf}
                onClick={() => setViewPref("live")}
                className={cn(
                  "rounded-md px-2 py-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  !showPdf ? "bg-card font-medium text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                表格视图
              </button>
            </div>
          )}
          {state.file ? (
            <>
              <Button size="xs" variant="brand" asChild>
                <a href={fillFileUrl(state.file)} download={state.file.name}>
                  <Download className="size-3" /> 下载 .{state.file.format}
                </a>
              </Button>
              {officePdfEnabled && (
                <Button size="xs" variant="outline" asChild>
                  <a href={fillFileUrl(state.file, "pdf")}>
                    <FileText className="size-3" /> PDF
                  </a>
                </Button>
              )}
              <Button size="xs" variant="outline" disabled={archiving} onClick={() => void archive()}>
                {archiving ? <LoaderCircle className="size-3" /> : <Archive className="size-3" />} 存到客户文件
              </Button>
            </>
          ) : (
            state.phase !== "error" && (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-muted px-2.5 py-1 text-[11.5px] text-muted-foreground">
                <LoaderCircle className="size-3" /> {totalTasks ? "填写中" : "加载中"}
              </span>
            )
          )}
          <Button size="icon-xs" variant="ghost" title="退出直填，回到内置单据" aria-label="退出直填" onClick={onClose}>
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* 画布：原版保真 PDF 预览 或 蜂群实时填表画布 */}
      {showPdf && activePdfUrl && state.file ? (
        <div className="relative min-h-0 flex-1 bg-muted/40 p-3">
          <iframe
            key={state.file.key}
            title={`${state.file.name} 原版保真预览`}
            src={`${activePdfUrl}#toolbar=0&navpanes=0&view=FitH`}
            className="h-full w-full rounded-xl border border-line bg-white shadow-sm"
          />
        </div>
      ) : (
        <div ref={scrollerRef} className="swf-stage relative min-h-0 flex-1 overflow-auto bg-muted/40 px-6 py-6">
          {!model ? (
            <div className="flex h-full flex-col items-center justify-center gap-2.5 text-[13px] text-muted-foreground">
              <LoaderCircle className="size-6 text-brand" />
              <span>{state.statusText || "正在读取模板…"}</span>
            </div>
          ) : (
            <div className="relative mx-auto" style={{ width: naturalW * scale, height: sheet ? sheet.height * scale : undefined }}>
              <div className="origin-top-left" style={{ transform: `scale(${scale})`, width: naturalW }}>
                {sheet ? (
                  <SheetView sheet={sheet} values={values} active={active} missing={missingKeys} onPickMissing={onPickMissing} />
                ) : (
                  <DocxView
                    model={model as FillDocxModel}
                    table={table}
                    itemCount={itemCount}
                    values={values}
                    active={active}
                    missing={missingKeys}
                    onPickMissing={onPickMissing}
                  />
                )}
              </div>
              <div ref={overlayRef} className="pointer-events-none absolute inset-0 z-20" />
              {/* AI 思考/读资料时显示正常的加载提示条，光标绝不乱跳 */}
              {thinkingWait && state.phase !== "error" && (
                <div className="pointer-events-none sticky top-3 z-30 mx-auto -mt-2 flex w-fit items-center gap-2 rounded-full bg-card/95 px-3.5 py-1.5 text-[12.5px] font-medium text-foreground shadow-e2 backdrop-blur">
                  <LoaderCircle className="size-3.5 text-brand" />
                  <span>{state.statusText || "正在分析资料，准备呼叫小弟填写…"}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 底部：待补项 */}
      {state.phase === "done" && state.missing.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-line bg-card px-3 py-2 text-[12px]">
          <span className="text-muted-foreground">待补（点一下直接在对话里补）：</span>
          {state.missing.map((m, i) => (
            <button
              key={`${m.label}-${i}`}
              type="button"
              onClick={() => onPickMissing?.(m)}
              className="inline-flex min-h-7 items-center rounded-full border border-warn/30 bg-warn-soft px-2.5 py-0.5 text-warn transition-colors hover:bg-warn-soft/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {m.label}
              {m.ref ? <span className="ml-1 text-[10.5px] opacity-60">{m.ref}</span> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────── Excel 网格 ───────────────────────────

function SheetView({
  sheet,
  values,
  active,
  missing,
  onPickMissing,
}: {
  sheet: SheetDisplay;
  values: Map<string, string>;
  active: Map<string, string>;
  missing: Map<string, FillMissing>;
  onPickMissing?: (m: FillMissing) => void;
}) {
  const { colX, rowY } = sheet;
  return (
    <div
      className="swf-sheet relative bg-white text-neutral-900 shadow-[0_1px_3px_rgba(0,0,0,.08),0_8px_28px_rgba(0,0,0,.08)]"
      style={{ width: sheet.width, height: sheet.height }}
    >
      {/* 网格线 */}
      {colX.slice(1, -1).map((x, i) => (
        <div key={`gc${i}`} className="swf-gl absolute top-0 bottom-0 w-px" style={{ left: x }} />
      ))}
      {rowY.slice(1, -1).map((y, i) => (
        <div key={`gr${i}`} className="swf-gl swf-mv absolute right-0 left-0 h-px" style={{ top: y }} />
      ))}
      {sheet.cells.map((c) => {
        const x = colX[c.c - 1] ?? 0;
        const y = rowY[c.r - 1] ?? 0;
        const w = (colX[Math.min(c.c - 1 + c.cs, colX.length - 1)] ?? x) - x;
        const h = (rowY[Math.min(c.r - 1 + c.rs, rowY.length - 1)] ?? y) - y;
        const fill = values.get(c.key);
        const isActive = active.has(c.key);
        const miss = missing.get(c.key);
        const showBase = !fill && !isActive && !!c.base;
        const text = fill ?? (showBase ? c.base : "");
        const multi = c.w || text.includes("\n") || h > 34;
        return (
          <div
            key={c.key}
            data-fk={c.key}
            onClick={miss ? () => onPickMissing?.(miss) : undefined}
            className={cn(
              "swf-cell swf-mv absolute flex overflow-hidden px-[3px]",
              multi ? "items-center whitespace-pre-wrap" : "items-center whitespace-pre",
              miss && "swf-miss pointer-events-auto cursor-pointer",
            )}
            style={{
              left: x,
              top: y,
              width: w,
              height: h,
              background: c.bg ?? (c.merged || c.bd || fill ? "#fff" : undefined),
              color: c.fc,
              fontWeight: c.b ? 700 : undefined,
              fontSize: c.fs ? Math.min(c.fs, 40) : 13,
              justifyContent: c.a === "c" ? "center" : c.a === "r" ? "flex-end" : "flex-start",
              textAlign: c.a === "c" ? "center" : c.a === "r" ? "right" : "left",
              borderTop: c.bd?.[0] ? "1px solid #3f3f46" : undefined,
              borderRight: c.bd?.[1] ? "1px solid #3f3f46" : undefined,
              borderBottom: c.bd?.[2] ? "1px solid #3f3f46" : undefined,
              borderLeft: c.bd?.[3] ? "1px solid #3f3f46" : undefined,
              zIndex: c.merged || c.bd || c.bg || fill ? 2 : 1,
              lineHeight: 1.25,
            }}
          >
            <span className={cn("min-w-0", fill && "swf-filled")}>{text}</span>
            {miss && !fill && <span className="swf-miss-tag">待补</span>}
          </div>
        );
      })}
      {sheet.images.map((im) =>
        im.src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={im.key}
            src={im.src}
            alt=""
            className="swf-mv pointer-events-none absolute z-[3] object-contain"
            style={{ left: im.x, top: im.y, width: im.w, height: im.h }}
          />
        ) : null,
      )}
    </div>
  );
}

// ─────────────────────────── Word 页面 ───────────────────────────

function DocxView({
  model,
  table,
  itemCount,
  values,
  active,
  missing,
  onPickMissing,
}: {
  model: FillDocxModel;
  table: FillTable | null;
  itemCount: number;
  values: Map<string, string>;
  active: Map<string, string>;
  missing: Map<string, FillMissing>;
  onPickMissing?: (m: FillMissing) => void;
}) {
  const cellText = (key: string, base: string, sample: boolean) => {
    const fill = values.get(key);
    if (fill !== undefined) return { text: fill, filled: true };
    if (active.has(key) || sample) return { text: "", filled: false };
    return { text: base, filled: false };
  };
  return (
    <div
      className="swf-docx bg-white px-14 py-12 text-[13px] leading-relaxed text-neutral-900 shadow-[0_1px_3px_rgba(0,0,0,.08),0_8px_28px_rgba(0,0,0,.08)]"
      style={{ width: 794, minHeight: 1123 }}
    >
      {model.blocks.map((b) => {
        if (b.t === "p") {
          const v = cellText(b.id, b.text, false);
          const miss = missing.get(b.id);
          return (
            <div
              key={b.id}
              data-fk={b.id}
              onClick={miss ? () => onPickMissing?.(miss) : undefined}
              className={cn("swf-cell min-h-[1.6em] whitespace-pre-wrap", miss && "swf-miss pointer-events-auto cursor-pointer")}
              style={{
                fontWeight: b.b ? 700 : undefined,
                textAlign: b.a === "c" ? "center" : b.a === "r" ? "right" : undefined,
                fontSize: b.size ? Math.min(b.size, 32) : undefined,
              }}
            >
              {v.text && <span className={cn(v.filled && "swf-filled")}>{v.text}</span>}
              {b.images?.map((im, ii) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={ii}
                  src={im.src}
                  alt=""
                  className="my-1 inline-block max-w-full object-contain align-middle"
                  style={{ width: im.w, height: im.h }}
                />
              ))}
            </div>
          );
        }
        const isItems = table && table.table === b.id;
        const extra = isItems ? Math.max(0, itemCount - table.sample) : 0;
        const rows: { ri: number; cells: (typeof b.rows)[number]; sample: boolean }[] = [];
        b.rows.forEach((row, ri) => {
          const sample = !!isItems && ri >= table.start && ri < table.start + table.sample;
          const dri = isItems && ri >= table.start + table.sample ? ri + extra : ri;
          rows.push({ ri: dri, cells: row, sample });
          if (isItems && ri === table.start + table.sample - 1) for (let k = 1; k <= extra; k++) rows.push({ ri: ri + k, cells: row, sample: true });
        });
        return (
          <table key={`t${b.id}`} className="my-3 w-full border-collapse text-[12.5px]">
            <tbody>
              {rows.map((row) => (
                <tr key={`${b.id}-${row.ri}`} className="swf-tr">
                  {row.cells.map((cell, ci) => {
                    const key = `t:${b.id}:r:${row.ri}:c:${ci}`;
                    const v = cellText(key, cell.text, row.sample);
                    const miss = missing.get(key);
                    return (
                      <td
                        key={key}
                        colSpan={cell.span}
                        data-fk={key}
                        onClick={miss ? () => onPickMissing?.(miss) : undefined}
                        className={cn(
                          "swf-cell border border-neutral-400 px-2 py-1 align-top whitespace-pre-wrap",
                          cell.b && "font-semibold",
                          miss && "swf-miss pointer-events-auto cursor-pointer",
                        )}
                      >
                        <span className={cn(v.filled && "swf-filled")}>{v.text || (!cell.images?.length ? "\u00a0" : "")}</span>
                        {cell.images?.map((im, ii) => (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            key={ii}
                            src={im.src}
                            alt=""
                            className="my-1 block max-w-full object-contain"
                            style={{ width: im.w, height: im.h }}
                          />
                        ))}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </div>
  );
}
