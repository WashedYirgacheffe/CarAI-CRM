"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Archive, Check, Download, FileSpreadsheet, FileText, LoaderCircle, RefreshCw, X } from "@/components/icons";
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

/*
 * AI 蜂群直填动画（动效设计致敬 Joel Califa 的 Swarm / swarm-cursors）：
 * 多个带名字的协作光标从左侧对话区飞进来，AI 还在读资料时它们在模板标签之间来回「扫读」；
 * 写入指令一到，空闲光标就近认领格子：曲线飞过去 → 按下 → 变成 I 形光标逐字敲进去 → 格子亮一下落定。
 * 明细超出样本行时，下面的内容整体平滑下移让出新行。全部写完后光标聚拢绕一圈，退到角落待命。
 */

// ─────────────────────────── 常量与工具 ───────────────────────────

const AGENTS = [
  { name: "小橙", color: "#F24E1E" },
  { name: "小蓝", color: "#0D99FF" },
  { name: "小紫", color: "#A259FF" },
  { name: "小绿", color: "#0ACF83" },
  { name: "小粉", color: "#E8467C" },
  { name: "小黄", color: "#E5A000" },
];

const ARROW_D =
  "M4.6 3.9 C4.2 3.1 4.9 2.4 5.7 2.8 L20.6 9.4 C21.5 9.8 21.4 11.1 20.4 11.3 L13.9 12.9 C13.4 13 13 13.4 12.9 13.9 L11.3 20.4 C11.1 21.4 9.8 21.5 9.4 20.6 Z";
const IBEAM_D = "M8.5 4.5 H10.5 Q12 4.5 12 6 Q12 4.5 13.5 4.5 H15.5 M12 6 V18 M8.5 19.5 H10.5 Q12 19.5 12 18 Q12 19.5 13.5 19.5 H15.5";

function cursorSvg(shape: "arrow" | "ibeam", c: string) {
  if (shape === "ibeam")
    return `<g fill="none" stroke-linecap="round"><path d="${IBEAM_D}" stroke="#fff" stroke-width="3.6"/><path d="${IBEAM_D}" stroke="${c}" stroke-width="1.6"/></g>`;
  return `<path d="${ARROW_D}" fill="${c}" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/>`;
}
const HOT = { arrow: [5, 3.5], ibeam: [12, 12] } as const;

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** 已经完整演示过的轮次：切走再切回来时不再重播 */
const seenRuns = new Set<string>();

// ─────────────────────────── 显示模型 ───────────────────────────

type DCell = {
  key: string;
  r: number;
  c: number;
  rs: number;
  cs: number;
  base: string;
  scan: boolean;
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
  /** 本轮 / 上一轮写入的格子坐标 → 显示 key */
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

  const mergeAt = new Map<string, { rs: number; cs: number }>();
  const covered = new Set<string>();
  const addMerge = (r1: number, c1: number, r2: number, c2: number) => {
    mergeAt.set(`${r1}:${c1}`, { rs: r2 - r1 + 1, cs: c2 - c1 + 1 });
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (r !== r1 || c !== c1) covered.add(`${r}:${c}`);
  };
  for (const m of model.merges) {
    addMerge(dRow(m.r1), m.c1, dRow(m.r2), m.c2);
    if (m.r1 === protoNum && m.r2 === protoNum) for (let k = 1; k <= extra; k++) addMerge(protoNum + k, m.c1, protoNum + k, m.c2);
  }

  const cells = new Map<string, DCell>();
  const put = (r: number, c: number, src: Partial<DCell>, base: string) => {
    const key = `${r}:${c}`;
    if (covered.has(key)) return;
    const span = mergeAt.get(key);
    cells.set(key, { key, r, c, rs: span?.rs ?? 1, cs: span?.cs ?? 1, base, scan: !!base, merged: !!span, ...src });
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
      cells.set(key, { key, r, c, rs: span.rs, cs: span.cs, base: "", scan: false, merged: true });
    }
  }
  for (const key of extraKeys) {
    if (cells.has(key) || covered.has(key)) continue;
    const [r, c] = key.split(":").map(Number);
    if (!r || !c || c > model.cols.length) continue;
    cells.set(key, { key, r, c, rs: 1, cs: 1, base: "", scan: false, merged: false });
  }

  const images = model.images.map((im, i) => {
    const r1 = dRow(im.r1);
    const r2 = dRow(im.r2);
    const x = colX[im.c1 - 1] ?? 0;
    const y = rowY[r1 - 1] ?? 0;
    const w = Math.max(24, (colX[Math.min(im.c2, model.cols.length)] ?? colX[colX.length - 1]) - x);
    const h = Math.max(24, (rowY[Math.min(r2, rowsPx.length)] ?? rowY[rowY.length - 1]) - y);
    return { key: `img${i}`, x, y, w, h, src: im.src };
  });

  return {
    colX,
    rowY,
    width: colX[colX.length - 1],
    height: rowY[rowY.length - 1],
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

type Reveal = { key: string; text: string; revealId: string };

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
  const [archiving, setArchiving] = useState(false);
  const [replayTick, setReplayTick] = useState(0);
  if (prevRunKey !== runKey) {
    setPrevRunKey(runKey);
    setRevealed(new Set());
    setActive(new Map());
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setRevealAll(seenRuns.has(runKey) || reduced);
  }

  // 每个任务对应的格子 key
  const model = state.model;
  const itemCount = state.tableInRun || !state.base.table ? state.items.length : state.base.items.length;
  const table = state.tableInRun ? state.table : (state.table ?? state.base.table);

  const taskTargets = useCallback(
    (t: FillTask, sheet: SheetDisplay | null): Reveal[] => {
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

  // 先算出所有目标 key（Excel 里没有格子的地方也要补一个格子出来）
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

  // 格子当前该显示的填写值
  const values = useMemo(() => {
    const out = new Map<string, string>();
    if (!model) return out;
    const pendingRefs = new Map<string, string>(); // ref → 本轮最后一个任务 id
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

  // ── 引擎需要的最新数据都放进 ref，动画循环每帧读 ──
  const scrollerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const live = useRef({ tasks: state.tasks, streamDone: state.streamDone, phase: state.phase, sheet, taskTargets });
  useLayoutEffect(() => {
    live.current = { tasks: state.tasks, streamDone: state.streamDone, phase: state.phase, sheet, taskTargets };
  });
  const cb = useRef({
    start: (key: string, color: string) => setActive((m) => new Map(m).set(key, color)),
    end: (key: string) =>
      setActive((m) => {
        const n = new Map(m);
        n.delete(key);
        return n;
      }),
    reveal: (id: string) => setRevealed((s) => new Set(s).add(id)),
  });

  // ── 缩放：宽表格按面板宽度缩小，光标层不缩放保证清晰 ──
  const [scale, setScale] = useState(1);
  const naturalW = sheet ? sheet.width : 794;
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const w = e.contentRect.width;
      if (w > 0) setScale(clamp((w - 48) / naturalW, 0.42, 1.25));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [naturalW]);

  // ── 蜂群引擎 ──
  useEffect(() => {
    const scroller = scrollerRef.current;
    const overlay = overlayRef.current;
    if (!scroller || !overlay || !model) return;
    if (revealAll || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let userScrolledAt = 0;
    const markUser = () => (userScrolledAt = performance.now());
    scroller.addEventListener("wheel", markUser, { passive: true });
    scroller.addEventListener("touchmove", markUser, { passive: true });

    const findEl = (key: string) => overlay.parentElement?.querySelector<HTMLElement>(`[data-fk="${CSS.escape(key)}"]`) ?? null;
    const rectOf = (el: HTMLElement | null) => {
      if (!el) return null;
      const o = overlay.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height };
    };
    const view = () => ({ x: scroller.scrollLeft, y: scroller.scrollTop, w: scroller.clientWidth, h: scroller.clientHeight });

    type Agent = {
      i: number;
      name: string;
      color: string;
      x: number;
      y: number;
      vx: number;
      angle: number;
      press: number;
      shape: "arrow" | "ibeam";
      opacity: number;
      el: HTMLDivElement;
      svg: SVGSVGElement;
      sel: HTMLDivElement;
      ghost: HTMLDivElement;
      gen: Generator<void, void, number> | null;
      lastShape: string;
      selKey: string | null;
      selScan: boolean;
    };

    const claimed = new Set<string>();
    const finished = new Set<string>();
    let finale = false;

    const v0 = view();
    const agents: Agent[] = AGENTS.map((a, i) => {
      const el = document.createElement("div");
      el.className = "swf-cursor";
      el.innerHTML = `<svg width="28" height="28" viewBox="0 0 28 28"></svg><span class="swf-tag" style="background:${a.color}">${a.name}</span>`;
      const sel = document.createElement("div");
      sel.className = "swf-sel";
      sel.style.setProperty("--ag", a.color);
      const ghost = document.createElement("div");
      ghost.className = "swf-ghost";
      ghost.style.setProperty("--ag", a.color);
      overlay.append(sel, ghost, el);
      return {
        i,
        name: a.name,
        color: a.color,
        x: v0.x - 40 - i * 18,
        y: v0.y + v0.h * (0.2 + 0.12 * i),
        vx: 0,
        angle: 0,
        press: 0,
        shape: "arrow",
        opacity: 1,
        el,
        svg: el.firstChild as SVGSVGElement,
        sel,
        ghost,
        gen: null,
        lastShape: "",
        selKey: null,
        selScan: false,
      };
    });

    const tempo = () => {
      const pending = live.current.tasks.filter((t) => !claimed.has(t.id)).length;
      return clamp(1 + pending * 0.12, 1, 3.2);
    };

    function* wait(t: number): Generator<void, void, number> {
      let n = 0;
      while (n < t) n += yield;
    }

    function* moveTo(a: Agent, get: () => { x: number; y: number } | null, speed = 1): Generator<void, void, number> {
      const x0 = a.x;
      const y0 = a.y;
      const p0 = get();
      if (!p0) return;
      const dist = Math.hypot(p0.x - x0, p0.y - y0);
      if (dist < 0.5) return;
      const dur = clamp(0.14 + Math.sqrt(dist) * 0.02, 0.16, 0.85) / (speed * tempo() ** 0.5);
      const bend = (Math.random() < 0.5 ? -1 : 1) * rand(0.05, 0.16) * Math.min(dist, 600);
      let t = 0;
      while (t < dur) {
        t += yield;
        const k = Math.min(1, t / dur);
        const e = k < 0.15 ? easeInOut(k) : easeOut(k);
        const p = get() ?? p0;
        const dx = p.x - x0;
        const dy = p.y - y0;
        const L = Math.hypot(dx, dy) || 1;
        const off = Math.sin(Math.PI * e) * bend;
        const nx = x0 + dx * e + (-dy / L) * off;
        a.vx = nx - a.x;
        a.x = nx;
        a.y = y0 + dy * e + (dx / L) * off;
      }
      const p = get() ?? p0;
      a.x = p.x;
      a.y = p.y;
    }

    function* click(a: Agent): Generator<void, void, number> {
      a.press = 1;
      yield* wait(0.07);
    }

    const follow = (key: string) => {
      if (performance.now() - userScrolledAt < 2500) return;
      const r = rectOf(findEl(key));
      if (!r) return;
      const v = view();
      if (r.y < v.y + 40 || r.y + r.h > v.y + v.h - 40) scroller.scrollTo({ top: Math.max(0, r.y - v.h * 0.35), behavior: "smooth" });
      if (r.x < v.x || r.x + r.w > v.x + v.w) scroller.scrollTo({ left: Math.max(0, r.x - 40), behavior: "smooth" });
    };

    function* typeInto(a: Agent, t: Reveal): Generator<void, void, number> {
      const el = findEl(t.key);
      if (!el) return;
      const cs = getComputedStyle(el);
      const g = a.ghost;
      g.style.fontSize = cs.fontSize;
      g.style.fontWeight = cs.fontWeight;
      g.style.textAlign = cs.textAlign;
      g.style.fontFamily = cs.fontFamily;
      g.style.lineHeight = cs.lineHeight;
      g.style.justifyContent = cs.justifyContent;
      g.classList.add("on");
      const text = t.text;
      const N = text.length;
      const k = clamp(36 / Math.max(1, N), 0.07, 1);
      let i = 0;
      let budget = 0;
      const paint = () => {
        g.innerHTML = "";
        const span = document.createElement("span");
        span.textContent = text.slice(0, i);
        const caret = document.createElement("i");
        caret.className = "swf-caret";
        g.append(span, caret);
      };
      paint();
      while (i < N) {
        budget += (yield) * tempo();
        let changed = false;
        while (i < N && budget > 0) {
          const ch = text[i];
          let d = rand(0.016, 0.042);
          if (ch === " ") d += rand(0, 0.025);
          if (ch === "\n") d += 0.08;
          if (Math.random() < 0.02) d += rand(0.06, 0.16);
          budget -= d * k;
          i++;
          changed = true;
        }
        if (changed) paint();
      }
      yield* wait(0.08);
      cb.current.reveal(t.revealId);
      g.classList.remove("on");
      el.classList.remove("swf-pop");
      void el.offsetWidth;
      el.style.setProperty("--ag", a.color);
      el.classList.add("swf-pop");
    }

    function* work(a: Agent, task: FillTask): Generator<void, void, number> {
      const targets = live.current.taskTargets(task, live.current.sheet);
      for (let n = 0; n < targets.length; n++) {
        const t = targets[n];
        if (!t.key) continue;
        follow(t.key);
        a.shape = "arrow";
        yield* moveTo(
          a,
          () => {
            const r = rectOf(findEl(t.key));
            return r ? { x: r.x + Math.min(14, r.w * 0.3), y: r.y + Math.min(r.h / 2, 18) } : null;
          },
          n > 0 ? 1.8 : 1,
        );
        yield* click(a);
        a.shape = "ibeam";
        a.selKey = t.key;
        a.selScan = false;
        cb.current.start(t.key, a.color);
        yield* typeInto(a, t);
        cb.current.end(t.key);
        a.selKey = null;
      }
      a.shape = "arrow";
      finished.add(task.id);
      yield* wait(rand(0.04, 0.16));
    }

    function* scan(a: Agent): Generator<void, void, number> {
      const v = view();
      const labels = [...(overlay?.parentElement?.querySelectorAll<HTMLElement>("[data-scan='1']") ?? [])].filter((el) => {
        const r = rectOf(el);
        return r && r.y > v.y - 20 && r.y < v.y + v.h - 20;
      });
      const el = labels[Math.floor(Math.random() * labels.length)];
      if (!el) {
        yield* wait(0.4);
        return;
      }
      yield* moveTo(a, () => {
        const r = rectOf(el);
        return r ? { x: r.x + r.w * rand(0.2, 0.7), y: r.y + r.h / 2 } : null;
      }, 0.7);
      const key = el.dataset.fk ?? null;
      a.selKey = key;
      a.selScan = true;
      yield* wait(rand(0.35, 0.9));
      a.selKey = null;
      yield* wait(rand(0.05, 0.25));
    }

    function* celebrate(a: Agent): Generator<void, void, number> {
      const v = view();
      const cx = v.x + v.w / 2;
      const cy = v.y + v.h * 0.42;
      const R = 54;
      const base = (a.i / agents.length) * Math.PI * 2;
      yield* moveTo(a, () => ({ x: cx + Math.cos(base) * R, y: cy + Math.sin(base) * R }), 0.9);
      let t = 0;
      while (t < 1.4) {
        t += yield;
        const ang = base + t * 2.6;
        a.x = cx + Math.cos(ang) * R;
        a.y = cy + Math.sin(ang) * R;
      }
      const restX = v.x + v.w - 40 - (a.i % 3) * 26;
      const restY = v.y + v.h - 40 - Math.floor(a.i / 3) * 26;
      yield* moveTo(a, () => ({ x: restX, y: restY }), 0.8);
      a.opacity = 0.5;
      for (;;) yield* wait(10);
    }

    const nextScript = (a: Agent): Generator<void, void, number> | null => {
      const L = live.current;
      const pending = L.tasks.filter((t) => !claimed.has(t.id));
      if (pending.length) {
        // 就近认领
        let best = pending[0];
        let bestD = Infinity;
        for (const t of pending.slice(0, 8)) {
          const tg = L.taskTargets(t, L.sheet)[0];
          const r = tg ? rectOf(findEl(tg.key)) : null;
          const d = r ? Math.hypot(r.x - a.x, r.y - a.y) : 1e6;
          if (d < bestD) {
            bestD = d;
            best = t;
          }
        }
        claimed.add(best.id);
        a.opacity = 1;
        return work(a, best);
      }
      const allDone = L.tasks.every((t) => finished.has(t.id));
      if (L.streamDone && allDone) {
        if (!finale) {
          finale = true;
          seenRuns.add(runKey);
        }
        return celebrate(a);
      }
      if (allDone) return scan(a);
      return wait(0.15);
    };

    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      for (const a of agents) {
        if (!a.gen) a.gen = nextScript(a);
        if (a.gen) {
          const r = a.gen.next(dt);
          if (r.done) a.gen = null;
        }
        // 新任务来了就打断庆祝 / 扫读
        if (finale && live.current.tasks.some((t) => !claimed.has(t.id))) {
          finale = false;
          for (const b of agents) b.gen = null;
        }
        a.press = Math.max(0, a.press - dt * 7);
        a.angle += (clamp(a.vx * 1.6, -14, 14) - a.angle) * Math.min(1, dt * 10);
        a.vx *= 0.8;
        // 渲染光标
        if (a.lastShape !== a.shape) {
          a.svg.innerHTML = cursorSvg(a.shape, a.color);
          a.lastShape = a.shape;
        }
        const [hx, hy] = HOT[a.shape];
        a.el.style.transform = `translate(${a.x.toFixed(1)}px,${a.y.toFixed(1)}px)`;
        a.el.style.opacity = String(a.opacity);
        a.svg.style.transform = `translate(${-hx}px,${-hy}px) rotate(${(a.shape === "arrow" ? a.angle : 0).toFixed(1)}deg) scale(${(1 - a.press * 0.14).toFixed(3)})`;
        // 选区框 + 打字层跟着格子走（插行时格子会平移）
        if (a.selKey) {
          const r = rectOf(findEl(a.selKey));
          if (r) {
            a.sel.style.transform = `translate(${r.x}px,${r.y}px)`;
            a.sel.style.width = `${r.w}px`;
            a.sel.style.height = `${r.h}px`;
            a.sel.classList.add("on");
            a.sel.classList.toggle("scan", a.selScan);
            if (!a.selScan) {
              a.ghost.style.transform = `translate(${r.x}px,${r.y}px)`;
              a.ghost.style.width = `${r.w}px`;
              a.ghost.style.height = `${r.h}px`;
            }
          }
        } else a.sel.classList.remove("on");
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      scroller.removeEventListener("wheel", markUser);
      scroller.removeEventListener("touchmove", markUser);
      for (const a of agents) {
        a.el.remove();
        a.sel.remove();
        a.ghost.remove();
      }
    };
    // 每一轮（或重播）重新起一批光标
  }, [runKey, replayTick, model, revealAll]);

  // ── 统计 ──
  const totalTasks = state.tasks.length;
  const doneTasks = state.tasks.filter((t) =>
    t.kind === "cell" ? revealAll || revealed.has(t.id) : Object.keys(t.cells).every((c) => revealAll || revealed.has(`${t.id}:${c}`)),
  ).length;
  const filledCount = state.writes.filter((w) => w.v).length;
  const working = !state.streamDone || doneTasks < totalTasks;
  const isX = state.template.format === "xlsx";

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
      {/* 顶栏：模板名、进度、导出 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-card px-3 py-2">
        {isX ? <FileSpreadsheet className="size-4 shrink-0 text-ok" /> : <FileText className="size-4 shrink-0 text-brand" />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium">{state.template.name}</p>
          <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-muted-foreground">
            {state.phase === "error" ? (
              <span className="text-destructive">{state.error}</span>
            ) : working ? (
              <>
                <span className="swf-dots" aria-hidden>
                  {AGENTS.slice(0, 4).map((a) => (
                    <i key={a.name} style={{ background: a.color }} />
                  ))}
                </span>
                <span className="ai-shimmer">{totalTasks ? `蜂群填写中 ${doneTasks}/${totalTasks}` : state.statusText || "蜂群正在读资料"}</span>
              </>
            ) : (
              <span className="inline-flex items-center gap-1 text-ok">
                <Check className="size-3.5" /> 已填 {filledCount} 格{state.items.length ? ` · 明细 ${state.items.length} 行` : ""}
                {state.missing.length ? ` · 待补 ${state.missing.length} 项` : ""}
              </span>
            )}
          </div>
          {totalTasks > 0 && (
            <div className="mt-1 h-[3px] w-full max-w-64 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-[linear-gradient(90deg,#F24E1E,#A259FF,#0D99FF,#0ACF83)] transition-[width] duration-300" style={{ width: `${(doneTasks / Math.max(1, totalTasks)) * 100}%` }} />
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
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
              <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-[11.5px] text-muted-foreground">
                <LoaderCircle className="size-3" /> 生成中
              </span>
            )
          )}
          {!working && totalTasks > 0 && (
            <Button
              size="icon-xs"
              variant="ghost"
              title="重播填写动画"
              aria-label="重播填写动画"
              onClick={() => {
                seenRuns.delete(runKey);
                setRevealed(new Set());
                setActive(new Map());
                setRevealAll(false);
                setReplayTick((n) => n + 1);
              }}
            >
              <RefreshCw className="size-3.5" />
            </Button>
          )}
          <Button size="icon-xs" variant="ghost" title="退出直填，回到内置单据" aria-label="退出直填" onClick={onClose}>
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* 画布 */}
      <div ref={scrollerRef} className="swf-stage relative min-h-0 flex-1 overflow-auto bg-muted/40 px-6 py-6">
        {!model ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-[13px] text-muted-foreground">
            <span className="swf-dots big" aria-hidden>
              {AGENTS.map((a) => (
                <i key={a.name} style={{ background: a.color }} />
              ))}
            </span>
            <span className="ai-shimmer">{state.statusText || "正在读取模板"}</span>
          </div>
        ) : (
          <div className="relative mx-auto" style={{ width: naturalW * scale, height: (sheet ? sheet.height : undefined) && sheet!.height * scale }}>
            <div ref={worldRef} className="origin-top-left" style={{ transform: `scale(${scale})`, width: naturalW }}>
              {sheet ? (
                <SheetView sheet={sheet} values={values} active={active} missing={missingKeys} onPickMissing={onPickMissing} />
              ) : (
                <DocxView model={model as FillDocxModel} table={table} itemCount={itemCount} values={values} active={active} missing={missingKeys} onPickMissing={onPickMissing} />
              )}
            </div>
            <div ref={overlayRef} className="pointer-events-none absolute inset-0 z-20" />
          </div>
        )}
      </div>

      {/* 底部：待补项 */}
      {state.phase === "done" && state.missing.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-line bg-card px-3 py-2 text-[12px]">
          <span className="text-muted-foreground">待补（点一下直接在对话里补）：</span>
          {state.missing.map((m, i) => (
            <button
              key={`${m.label}-${i}`}
              type="button"
              onClick={() => onPickMissing?.(m)}
              className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-amber-800 transition-colors hover:bg-amber-100 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200"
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
    <div className="swf-sheet relative bg-white text-neutral-900 shadow-[0_1px_3px_rgba(0,0,0,.08),0_8px_28px_rgba(0,0,0,.08)]" style={{ width: sheet.width, height: sheet.height }}>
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
            data-scan={showBase ? "1" : undefined}
            onClick={miss ? () => onPickMissing?.(miss) : undefined}
            className={cn("swf-cell swf-mv absolute flex overflow-hidden px-[3px]", multi ? "items-center whitespace-pre-wrap" : "items-center whitespace-pre", miss && "swf-miss pointer-events-auto cursor-pointer")}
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
          <img key={im.key} src={im.src} alt="" className="swf-mv pointer-events-none absolute z-[3] object-contain" style={{ left: im.x, top: im.y, width: im.w, height: im.h }} />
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
    if (fill !== undefined) return { text: fill, filled: true, scan: false };
    if (active.has(key) || sample) return { text: "", filled: false, scan: false };
    return { text: base, filled: false, scan: !!base };
  };
  return (
    <div className="swf-docx bg-white px-14 py-12 text-[13px] leading-relaxed text-neutral-900 shadow-[0_1px_3px_rgba(0,0,0,.08),0_8px_28px_rgba(0,0,0,.08)]" style={{ width: 794, minHeight: 1123 }}>
      {model.blocks.map((b) => {
        if (b.t === "p") {
          const v = cellText(b.id, b.text, false);
          const miss = missing.get(b.id);
          return (
            <p
              key={b.id}
              data-fk={b.id}
              data-scan={v.scan ? "1" : undefined}
              onClick={miss ? () => onPickMissing?.(miss) : undefined}
              className={cn("swf-cell min-h-[1.6em] whitespace-pre-wrap", miss && "swf-miss pointer-events-auto cursor-pointer")}
              style={{ fontWeight: b.b ? 700 : undefined, textAlign: b.a === "c" ? "center" : b.a === "r" ? "right" : undefined, fontSize: b.size ? Math.min(b.size, 32) : undefined }}
            >
              <span className={cn(v.filled && "swf-filled")}>{v.text}</span>
            </p>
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
                        data-scan={v.scan ? "1" : undefined}
                        onClick={miss ? () => onPickMissing?.(miss) : undefined}
                        className={cn("swf-cell border border-neutral-400 px-2 py-1 align-top whitespace-pre-wrap", cell.b && "font-semibold", miss && "swf-miss pointer-events-auto cursor-pointer")}
                      >
                        <span className={cn(v.filled && "swf-filled")}>{v.text || "\u00a0"}</span>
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

// ─────────────────────────── 样式 ───────────────────────────

const SWARM_CSS = `
.swf-sheet{font-family:Calibri,"Segoe UI",Arial,"PingFang SC","Microsoft YaHei",sans-serif}
.swf-gl{background:#e7e7ea;z-index:0}
.swf-mv{transition:top .5s cubic-bezier(.2,.8,.2,1),height .5s cubic-bezier(.2,.8,.2,1)}
.swf-cell.swf-pop{animation:swf-pop 1.1s cubic-bezier(.2,.8,.2,1)}
@keyframes swf-pop{0%{box-shadow:inset 0 0 0 2px var(--ag);background-color:color-mix(in srgb,var(--ag) 22%,#fff)}100%{box-shadow:inset 0 0 0 0 transparent}}
.swf-filled{animation:swf-in .35s ease}
@keyframes swf-in{from{opacity:.0;filter:blur(2px)}to{opacity:1;filter:none}}
.swf-miss{outline:1.5px dashed #f59e0b;outline-offset:-2px;background:#fffbeb !important}
.swf-miss-tag{position:absolute;right:2px;top:2px;font-size:10px;line-height:1;padding:2px 4px;border-radius:4px;background:#f59e0b;color:#fff}
.swf-cursor{position:absolute;left:0;top:0;will-change:transform;transition:opacity .6s ease}
.swf-cursor svg{position:absolute;overflow:visible;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.28))}
.swf-tag{position:absolute;left:14px;top:17px;padding:2px 6px;border-radius:999px 999px 999px 4px;color:#fff;font:600 11px/1.25 -apple-system,"PingFang SC",sans-serif;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,.18)}
.swf-sel{position:absolute;left:0;top:0;border:1.5px solid var(--ag);border-radius:2px;opacity:0;transition:opacity .18s ease;box-shadow:0 0 0 3px color-mix(in srgb,var(--ag) 14%,transparent);background:color-mix(in srgb,var(--ag) 6%,transparent)}
.swf-sel.on{opacity:1}
.swf-sel.scan{border-style:dashed;opacity:.55;box-shadow:none;background:transparent}
.swf-ghost{position:absolute;left:0;top:0;display:flex;align-items:center;padding:0 3px;overflow:hidden;white-space:pre-wrap;color:#18181b;opacity:0;line-height:1.25;background:#fff;transition:opacity .15s ease}
.swf-ghost.on{opacity:1}
.swf-caret{display:inline-block;width:1.5px;height:1.05em;margin-left:1px;vertical-align:text-bottom;background:var(--ag);animation:swf-blink 1s steps(1) infinite}
@keyframes swf-blink{50%{opacity:0}}
.swf-dots{display:inline-flex;gap:3px}
.swf-dots i{width:6px;height:6px;border-radius:999px;animation:swf-bob 1.2s ease-in-out infinite}
.swf-dots.big i{width:9px;height:9px}
.swf-dots i:nth-child(2){animation-delay:.12s}.swf-dots i:nth-child(3){animation-delay:.24s}.swf-dots i:nth-child(4){animation-delay:.36s}.swf-dots i:nth-child(5){animation-delay:.48s}.swf-dots i:nth-child(6){animation-delay:.6s}
@keyframes swf-bob{0%,100%{transform:translateY(0);opacity:.55}50%{transform:translateY(-4px);opacity:1}}
@media (prefers-reduced-motion: reduce){.swf-mv,.swf-cursor{transition:none}.swf-cell.swf-pop,.swf-filled{animation:none}}
`;
