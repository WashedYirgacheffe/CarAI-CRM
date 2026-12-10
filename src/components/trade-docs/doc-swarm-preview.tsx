"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { LoaderCircle } from "@/components/icons";
import { TradeDocView } from "@/components/trade-docs/doc-render";
import { fmtDate, type DocData, type DocPatch, type DocType } from "@/lib/trade-docs/schema";
import { SWARM_CSS, startSwarmEngine, type SwarmJob, type SwarmTarget } from "./swarm-engine";

export type DocSwarmBatch = {
  id: number;
  targets: SwarmTarget[];
};

const EXTRA_CSS = `
${SWARM_CSS}
.swf-wait{color:transparent !important;transition:color .22s ease}
.swf-wait *{color:transparent !important}
`;

function fieldDisplayText(key: string, val: string): string {
  if (key === "date" || key === "onBoardDate" || key === "eta" || key === "lcDate") return fmtDate(val) || val;
  return val;
}

/** 把内置单据 AI 返回的 DocPatch 转成蜂群光标要逐项填写的目标清单 */
export function buildDocSwarmTargets(patch: DocPatch, nextData: DocData): SwarmTarget[] {
  const targets: SwarmTarget[] = [];
  const seen = new Set<string>();
  const push = (key: string, text: string) => {
    const t = text.trim();
    if (!t || seen.has(key)) return;
    seen.add(key);
    targets.push({ key, text: t.slice(0, 180), revealId: key });
  };

  for (const [k, raw] of Object.entries(patch.set ?? {})) {
    if (typeof raw === "string" && raw.trim()) {
      push(k, fieldDisplayText(k, raw));
    }
  }
  if (Array.isArray(patch.items) && nextData.items.length) {
    nextData.items.slice(0, 12).forEach((it, i) => {
      if (it.itemNo?.trim()) push(`item:${i}:itemNo`, it.itemNo);
      if (it.name?.trim()) push(`item:${i}:name`, it.name);
      if (it.spec?.trim()) push(`item:${i}:spec`, it.spec);
      if (it.qty?.trim()) push(`item:${i}:qty`, it.qty);
      if (it.unitPrice?.trim()) push(`item:${i}:unitPrice`, it.unitPrice);
      if (it.cartons?.trim()) push(`item:${i}:cartons`, it.cartons);
      if (it.nw?.trim()) push(`item:${i}:nw`, it.nw);
      if (it.gw?.trim()) push(`item:${i}:gw`, it.gw);
      if (it.cbm?.trim()) push(`item:${i}:cbm`, it.cbm);
    });
  }
  return targets;
}

export function DocSwarmPreview({
  type,
  data,
  zoom,
  scrollerRef,
  batch,
  aiBusy,
  aiStatus,
}: {
  type: DocType;
  data: DocData;
  zoom: number;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  batch: DocSwarmBatch | null;
  aiBusy: boolean;
  aiStatus: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<{ jobs: SwarmJob[]; streamDone: boolean }>({ jobs: [], streamDone: true });
  const pendingElsRef = useRef<Map<string, HTMLElement>>(new Map());

  useLayoutEffect(() => {
    if (!batch || !batch.targets.length) {
      liveRef.current = { jobs: [], streamDone: true };
      return;
    }
    liveRef.current = {
      jobs: batch.targets.map((t, i) => ({ id: `${batch.id}:${i}`, targets: [t] })),
      streamDone: true,
    };
  }, [batch]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const wrap = wrapRef.current;
    const overlay = overlayRef.current;
    if (!scroller || !wrap || !overlay || !batch || !batch.targets.length) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    // 只筛选出当前单据版式里真实存在的 data-fk 元素
    const matched: SwarmTarget[] = [];
    const pendingMap = new Map<string, HTMLElement>();
    for (const t of batch.targets) {
      const el = wrap.querySelector<HTMLElement>(`[data-fk="${CSS.escape(t.key)}"]`);
      if (!el) continue;
      el.classList.add("swf-wait");
      pendingMap.set(t.revealId, el);
      matched.push(t);
    }
    pendingElsRef.current = pendingMap;
    if (!matched.length) return;

    liveRef.current = {
      jobs: matched.map((t, i) => ({ id: `${batch.id}:${i}`, targets: [t] })),
      streamDone: true,
    };

    const stop = startSwarmEngine({
      scroller,
      overlay,
      scope: wrap,
      getLive: () => liveRef.current,
      onReveal: (id) => {
        const el = pendingElsRef.current.get(id);
        if (el) {
          el.classList.remove("swf-wait");
          pendingElsRef.current.delete(id);
        }
      },
      onAllFinished: () => {
        for (const el of pendingElsRef.current.values()) el.classList.remove("swf-wait");
        pendingElsRef.current.clear();
      },
    });

    return () => {
      stop();
      for (const el of pendingElsRef.current.values()) el.classList.remove("swf-wait");
      pendingElsRef.current.clear();
    };
  }, [batch, scrollerRef, type]);

  return (
    <div ref={wrapRef} className="relative mx-auto w-fit">
      <style>{EXTRA_CSS}</style>
      <div style={{ zoom }}>
        <TradeDocView type={type} data={data} />
      </div>
      <div ref={overlayRef} className="pointer-events-none absolute inset-0 z-20" />
      {aiBusy && (
        <div className="pointer-events-none sticky top-3 z-30 mx-auto -mt-2 flex w-fit items-center gap-2 rounded-full border border-line bg-card/95 px-3.5 py-1.5 text-[12.5px] font-medium text-foreground shadow-md backdrop-blur">
          <LoaderCircle className="size-3.5 animate-spin text-brand" />
          <span>{aiStatus || "正在分析资料…"}</span>
        </div>
      )}
    </div>
  );
}
