/**
 * 共享的 AI 蜂群协作光标引擎（致敬 swarm-cursors）：
 * - 思考/等待阶段完全静止隐藏（绝不乱跳抽搐），只在有真实写入任务时丝滑入场；
 * - 曲线飞行 → 点击按下 → 切 I 形光标逐字敲入（带闪烁竖线）→ 格子高亮落定；
 * - 全部写完后优雅淡出退场，绝不遮挡印章、签名或单据正文；
 * - 同时提供轻量版图表/数据块蜂群动效（用于 AI 生成新图表/数据表格时）。
 */

export const SWARM_AGENTS = [
  { name: "小橙", color: "#F24E1E" },
  { name: "小蓝", color: "#0D99FF" },
  { name: "小紫", color: "#A259FF" },
  { name: "小绿", color: "#0ACF83" },
  { name: "小粉", color: "#F24E9B" },
  { name: "小黄", color: "#E5A000" },
] as const;

const ARROW_D =
  "M5.5 2.5L5.5 20.5L10.2 15.8L13.5 22.8L16.3 21.5L13 14.5L19.2 14.5Z";
const IBEAM_D =
  "M10.5 5H17.5M14 5V23M10.5 23H17.5";
const HOT: Record<"arrow" | "ibeam", [number, number]> = {
  arrow: [5.5, 2.5],
  ibeam: [14, 14],
};

function cursorSvg(shape: "arrow" | "ibeam", color: string) {
  if (shape === "arrow") {
    return `<path d="${ARROW_D}" fill="${color}" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/>`;
  }
  return `<path d="${IBEAM_D}" fill="none" stroke="#fff" stroke-width="4.2" stroke-linecap="round"/><path d="${IBEAM_D}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round"/>`;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export type SwarmTarget = {
  /** 目标元素上的 data-fk 值 */
  key: string;
  /** 逐字敲入的展示文本 */
  text: string;
  /** 敲完后回调给调用方的 revealId */
  revealId: string;
};

export type SwarmJob = {
  id: string;
  targets: SwarmTarget[];
};

export type SwarmControllerOptions = {
  /** 滚动容器（用于自动跟随和视口坐标） */
  scroller: HTMLElement;
  /** 覆盖在文档/画布正上方的绝对定位层 */
  overlay: HTMLElement;
  /** 查询目标元素的根容器（默认为 overlay.parentElement） */
  scope?: HTMLElement | null;
  /** 每帧读取最新待执行任务与流是否结束 */
  getLive: () => { jobs: SwarmJob[]; streamDone: boolean };
  /** 某格子开始被小弟编辑 */
  onStart?: (key: string, color: string) => void;
  /** 某格子结束编辑 */
  onEnd?: (key: string) => void;
  /** 某子目标敲完，正式显示真值 */
  onReveal?: (revealId: string) => void;
  /** 所有任务全部演示完成（且流已结束）时回调一次 */
  onAllFinished?: () => void;
  /** 最多派出多少个小弟（默认 6） */
  maxAgents?: number;
  /** 是否在目标离开视口时自动平滑滚动跟随（默认 true） */
  autoScroll?: boolean;
};

/**
 * 启动蜂群光标引擎，返回清理函数。
 * 规则：无任务时小弟全部隐身在画布外，绝不在等待/思考期间抽搐乱跳。
 */
export function startSwarmEngine(opts: SwarmControllerOptions): () => void {
  const { scroller, overlay, getLive, onStart, onEnd, onReveal, onAllFinished, autoScroll = true } = opts;
  const scope = opts.scope ?? overlay.parentElement;
  const agentList = SWARM_AGENTS.slice(0, clamp(opts.maxAgents ?? SWARM_AGENTS.length, 1, SWARM_AGENTS.length));

  let userScrolledAt = 0;
  const markUser = () => (userScrolledAt = performance.now());
  scroller.addEventListener("wheel", markUser, { passive: true });
  scroller.addEventListener("touchmove", markUser, { passive: true });

  const findEl = (key: string) => scope?.querySelector<HTMLElement>(`[data-fk="${CSS.escape(key)}"]`) ?? null;
  const rectOf = (el: HTMLElement | null) => {
    if (!el) return null;
    const o = overlay.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return null;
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
    active: boolean;
    el: HTMLDivElement;
    svg: SVGSVGElement;
    sel: HTMLDivElement;
    ghost: HTMLDivElement;
    gen: Generator<void, void, number> | null;
    lastShape: string;
    selKey: string | null;
  };

  const claimed = new Set<string>();
  const finished = new Set<string>();
  let allNotified = false;
  let everWorked = false;

  const v0 = view();
  const agents: Agent[] = agentList.map((a, i) => {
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
      x: v0.x - 48 - i * 16,
      y: v0.y + Math.max(80, v0.h * (0.18 + 0.12 * i)),
      vx: 0,
      angle: 0,
      press: 0,
      shape: "arrow",
      opacity: 0, // 初始隐藏，绝不在思考时乱跳
      active: false,
      el,
      svg: el.firstChild as SVGSVGElement,
      sel,
      ghost,
      gen: null,
      lastShape: "",
      selKey: null,
    };
  });

  const tempo = () => {
    const pending = getLive().jobs.filter((t) => !claimed.has(t.id)).length;
    return clamp(1 + pending * 0.14, 1, 3.6);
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
    const dur = clamp(0.14 + Math.sqrt(dist) * 0.018, 0.14, 0.72) / (speed * tempo() ** 0.45);
    const bend = (Math.random() < 0.5 ? -1 : 1) * rand(0.05, 0.15) * Math.min(dist, 560);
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
    yield* wait(0.06);
  }

  const follow = (key: string) => {
    if (!autoScroll || performance.now() - userScrolledAt < 2500) return;
    const r = rectOf(findEl(key));
    if (!r) return;
    const v = view();
    if (r.y < v.y + 40 || r.y + r.h > v.y + v.h - 40) {
      scroller.scrollTo({ top: Math.max(0, r.y - v.h * 0.35), behavior: "smooth" });
    }
    if (r.x < v.x || r.x + r.w > v.x + v.w) {
      scroller.scrollTo({ left: Math.max(0, r.x - 40), behavior: "smooth" });
    }
  };

  function* typeInto(a: Agent, t: SwarmTarget): Generator<void, void, number> {
    const el = findEl(t.key);
    if (!el) {
      onReveal?.(t.revealId);
      return;
    }
    const cs = getComputedStyle(el);
    const g = a.ghost;
    g.style.fontSize = cs.fontSize;
    g.style.fontWeight = cs.fontWeight;
    g.style.textAlign = cs.textAlign;
    g.style.fontFamily = cs.fontFamily;
    g.style.lineHeight = cs.lineHeight;
    g.style.justifyContent = cs.justifyContent || "flex-start";
    g.classList.add("on");
    const text = t.text;
    const N = text.length;
    const k = clamp(32 / Math.max(1, N), 0.06, 1);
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
        let d = rand(0.014, 0.036);
        if (ch === " ") d += rand(0, 0.02);
        if (ch === "\n") d += 0.06;
        if (Math.random() < 0.02) d += rand(0.05, 0.12);
        budget -= d * k;
        i++;
        changed = true;
      }
      if (changed) paint();
    }
    yield* wait(0.06);
    onReveal?.(t.revealId);
    g.classList.remove("on");
    el.classList.remove("swf-pop");
    void el.offsetWidth;
    el.style.setProperty("--ag", a.color);
    el.classList.add("swf-pop");
  }

  function* work(a: Agent, job: SwarmJob): Generator<void, void, number> {
    everWorked = true;
    // 如果小弟之前是隐藏的，从当前视口左侧优雅入场
    if (!a.active) {
      const v = view();
      a.x = v.x - 32;
      a.y = v.y + Math.max(60, v.h * (0.16 + 0.12 * a.i));
      a.active = true;
    }
    a.opacity = 1;
    for (let n = 0; n < job.targets.length; n++) {
      const t = job.targets[n];
      if (!t.key) continue;
      if (!findEl(t.key)) {
        onReveal?.(t.revealId);
        continue;
      }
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
      onStart?.(t.key, a.color);
      yield* typeInto(a, t);
      onEnd?.(t.key);
      a.selKey = null;
    }
    a.shape = "arrow";
    finished.add(job.id);
    yield* wait(rand(0.03, 0.1));
  }

  function* exitStage(a: Agent): Generator<void, void, number> {
    if (!a.active) {
      a.opacity = 0;
      yield* wait(0.4);
      return;
    }
    const v = view();
    const outX = v.x + v.w + 48;
    const outY = clamp(a.y + rand(-60, 60), v.y + 40, v.y + Math.max(120, v.h - 40));
    a.shape = "arrow";
    a.selKey = null;
    a.opacity = 0;
    yield* moveTo(a, () => ({ x: outX, y: outY }), 1.25);
    a.active = false;
    yield* wait(0.4);
  }

  const nextScript = (a: Agent): Generator<void, void, number> | null => {
    const L = getLive();
    const pending = L.jobs.filter((t) => !claimed.has(t.id));
    if (pending.length) {
      // 就近认领
      let best = pending[0];
      let bestD = Infinity;
      for (const t of pending.slice(0, 8)) {
        const tg = t.targets[0];
        const r = tg ? rectOf(findEl(tg.key)) : null;
        const d = r ? Math.hypot(r.x - a.x, r.y - a.y) : 1e6;
        if (d < bestD) {
          bestD = d;
          best = t;
        }
      }
      claimed.add(best.id);
      return work(a, best);
    }

    const allDone = L.jobs.every((t) => finished.has(t.id));
    if (L.streamDone && allDone) {
      if (!allNotified) {
        allNotified = true;
        if (everWorked || L.jobs.length === 0) onAllFinished?.();
      }
      if (a.active) return exitStage(a);
      return wait(0.25);
    }

    // 思考中或等待下一条流式指令：保持原地安静淡出/隐藏，绝不左右横跳
    if (a.active && a.opacity > 0) {
      a.opacity = 0;
      a.active = false;
    }
    return wait(0.12);
  };

  let raf = 0;
  let last = performance.now();
  const frame = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    // 如果全部完成后又来了新任务，重新唤醒
    if (allNotified && getLive().jobs.some((t) => !claimed.has(t.id))) {
      allNotified = false;
      for (const b of agents) b.gen = null;
    }
    for (const a of agents) {
      if (!a.gen) a.gen = nextScript(a);
      if (a.gen) {
        const r = a.gen.next(dt);
        if (r.done) a.gen = null;
      }
      a.press = Math.max(0, a.press - dt * 7);
      a.angle += (clamp(a.vx * 1.6, -14, 14) - a.angle) * Math.min(1, dt * 10);
      a.vx *= 0.8;
      if (a.lastShape !== a.shape) {
        a.svg.innerHTML = cursorSvg(a.shape, a.color);
        a.lastShape = a.shape;
      }
      const [hx, hy] = HOT[a.shape];
      a.el.style.willChange = a.active ? "transform" : "auto";
      a.el.style.transform = `translate(${a.x.toFixed(1)}px,${a.y.toFixed(1)}px)`;
      a.el.style.opacity = String(a.opacity);
      a.svg.style.transform = `translate(${-hx}px,${-hy}px) rotate(${(a.shape === "arrow" ? a.angle : 0).toFixed(1)}deg) scale(${(1 - a.press * 0.14).toFixed(3)})`;
      if (a.selKey) {
        const r = rectOf(findEl(a.selKey));
        if (r) {
          a.sel.style.transform = `translate(${r.x}px,${r.y}px)`;
          a.sel.style.width = `${r.w}px`;
          a.sel.style.height = `${r.h}px`;
          a.sel.classList.add("on");
          a.ghost.style.transform = `translate(${r.x}px,${r.y}px)`;
          a.ghost.style.width = `${r.w}px`;
          a.ghost.style.height = `${r.h}px`;
        }
      } else {
        a.sel.classList.remove("on");
      }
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
}

/**
 * 轻量图表/数据卡片蜂群动效：AI 刚生成一张新图表/数据表时，2~3 个小弟轻快掠过各个数据项点亮落定，约 1.1 秒后干净淡出。
 */
export function playChartSwarm(container: HTMLElement): () => void {
  if (typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  const targets = [...container.querySelectorAll<HTMLElement>("[data-swf-item]")].slice(0, 12);
  if (!targets.length) return () => {};

  const overlay = document.createElement("div");
  overlay.className = "pointer-events-none absolute inset-0 z-20 overflow-hidden";
  container.append(overlay);

  const count = Math.min(3, Math.max(2, targets.length));
  const picks = SWARM_AGENTS.slice(0, count);
  const oRect = () => overlay.getBoundingClientRect();

  type Mini = {
    color: string;
    x: number;
    y: number;
    vx: number;
    angle: number;
    opacity: number;
    el: HTMLDivElement;
    svg: SVGSVGElement;
    gen: Generator<void, void, number> | null;
  };

  const minis: Mini[] = picks.map((a, i) => {
    const el = document.createElement("div");
    el.className = "swf-cursor";
    el.innerHTML = `<svg width="24" height="24" viewBox="0 0 28 28">${cursorSvg("arrow", a.color)}</svg><span class="swf-tag" style="background:${a.color};font-size:10px;padding:1px 5px">${a.name}</span>`;
    overlay.append(el);
    return {
      color: a.color,
      x: -24,
      y: 20 + i * 32,
      vx: 0,
      angle: 0,
      opacity: 1,
      el,
      svg: el.firstChild as SVGSVGElement,
      gen: null,
    };
  });

  function* run(m: Mini, items: HTMLElement[]): Generator<void, void, number> {
    for (const item of items) {
      const o = oRect();
      const r = item.getBoundingClientRect();
      const tx = r.left - o.left + Math.min(r.width * 0.45, 72);
      const ty = r.top - o.top + r.height * 0.5;
      const x0 = m.x;
      const y0 = m.y;
      const dur = rand(0.18, 0.3);
      const bend = (Math.random() < 0.5 ? -1 : 1) * rand(8, 26);
      let t = 0;
      while (t < dur) {
        t += yield;
        const e = easeOut(Math.min(1, t / dur));
        const nx = x0 + (tx - x0) * e;
        m.vx = nx - m.x;
        m.x = nx;
        m.y = y0 + (ty - y0) * e + Math.sin(Math.PI * e) * bend;
      }
      item.style.setProperty("--ag", m.color);
      item.classList.remove("swf-pop");
      void item.offsetWidth;
      item.classList.add("swf-pop");
      let w = 0;
      while (w < 0.08) w += yield;
    }
    const o = oRect();
    const x0 = m.x;
    const y0 = m.y;
    const tx = o.width + 36;
    const ty = y0 - 10;
    let t = 0;
    m.opacity = 0;
    while (t < 0.32) {
      t += yield;
      const e = easeOut(Math.min(1, t / 0.32));
      const nx = x0 + (tx - x0) * e;
      m.vx = nx - m.x;
      m.x = nx;
      m.y = y0 + (ty - y0) * e;
    }
  }

  // 轮流把图表条目分给几个小弟
  minis.forEach((m, i) => {
    const mine = targets.filter((_, idx) => idx % minis.length === i);
    m.gen = run(m, mine);
  });

  let raf = 0;
  let last = performance.now();
  const tick = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    let alive = false;
    for (const m of minis) {
      if (m.gen) {
        const res = m.gen.next(dt);
        if (!res.done) alive = true;
        else m.gen = null;
      }
      m.angle += (clamp(m.vx * 1.5, -14, 14) - m.angle) * Math.min(1, dt * 10);
      m.vx *= 0.8;
      m.el.style.transform = `translate(${m.x.toFixed(1)}px,${m.y.toFixed(1)}px)`;
      m.el.style.opacity = String(m.opacity);
      m.svg.style.transform = `translate(-5.5px,-2.5px) rotate(${m.angle.toFixed(1)}deg)`;
    }
    if (alive) raf = requestAnimationFrame(tick);
    else overlay.remove();
  };
  raf = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(raf);
    overlay.remove();
  };
}

export const SWARM_CSS = `
.swf-sheet{font-family:Calibri,"Segoe UI",Arial,"PingFang SC","Microsoft YaHei",sans-serif}
.swf-gl{background:#e7e7ea;z-index:0}
.swf-mv{transition:top .5s cubic-bezier(.2,.8,.2,1),height .5s cubic-bezier(.2,.8,.2,1)}
.swf-pop{animation:swf-pop 1.05s cubic-bezier(.2,.8,.2,1)}
@keyframes swf-pop{0%{box-shadow:inset 0 0 0 2px var(--ag);background-color:color-mix(in srgb,var(--ag) 18%,#fff)}100%{box-shadow:inset 0 0 0 0 transparent}}
.swf-filled{animation:swf-in .32s ease}
@keyframes swf-in{from{opacity:0;filter:blur(2px)}to{opacity:1;filter:none}}
.swf-miss{outline:1.5px dashed #f59e0b;outline-offset:-2px;background:#fffbeb !important}
.swf-miss-tag{position:absolute;right:2px;top:2px;font-size:10px;line-height:1;padding:2px 4px;border-radius:4px;background:#f59e0b;color:#fff}
.swf-cursor{position:absolute;left:0;top:0;transition:opacity .35s ease}
.swf-cursor svg{position:absolute;overflow:visible;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.28))}
.swf-tag{position:absolute;left:14px;top:17px;padding:2px 6px;border-radius:999px 999px 999px 4px;color:#fff;font:600 11px/1.25 -apple-system,"PingFang SC",sans-serif;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,.18)}
.swf-sel{position:absolute;left:0;top:0;border:1.5px solid var(--ag);border-radius:2px;opacity:0;transition:opacity .16s ease;box-shadow:0 0 0 3px color-mix(in srgb,var(--ag) 14%,transparent);background:color-mix(in srgb,var(--ag) 6%,transparent)}
.swf-sel.on{opacity:1}
.swf-ghost{position:absolute;left:0;top:0;display:flex;align-items:center;padding:0 3px;overflow:hidden;white-space:pre-wrap;color:#18181b;opacity:0;line-height:1.25;background:#fff;transition:opacity .14s ease}
.swf-ghost.on{opacity:1}
.swf-caret{display:inline-block;width:1.5px;height:1.05em;margin-left:1px;vertical-align:text-bottom;background:var(--ag);animation:swf-blink 1s steps(1) infinite}
@keyframes swf-blink{50%{opacity:0}}
@media (prefers-reduced-motion: reduce){.swf-mv,.swf-cursor{transition:none}.swf-pop,.swf-filled{animation:none}}
`;
