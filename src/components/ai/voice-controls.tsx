"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Mic, Send, X } from "@/components/icons";
import { PixelSpinner } from "@/components/agentes/pixel-spinner";
import type { VoiceStatus } from "@/hooks/use-voice-input";
import { formatVoiceDuration } from "@/lib/volc-asr";
import { cn } from "@/lib/utils";

/** 按住超过该时间判定为手机端「按住说话」手势，短按则切换点按录音 */
const HOLD_DELAY_MS = 220;
/** 上滑超过该距离触发「松开取消」 */
const CANCEL_SLIDE_PX = 56;

const BAR_WEIGHTS = [0.45, 0.82, 1, 0.76, 0.5] as const;
const HUD_BAR_WEIGHTS = [0.35, 0.65, 0.9, 1, 0.88, 0.62, 0.38] as const;

/** 实时音频电平波纹条（随麦克风音量跳动） */
export function VoiceWave({ level, bars = BAR_WEIGHTS, className }: { level: number; bars?: readonly number[]; className?: string }) {
  const clamped = Math.max(0.08, Math.min(1, level));
  return (
    <span aria-hidden className={cn("inline-flex h-4 items-center gap-[2.5px]", className)}>
      {bars.map((w, i) => {
        const h = Math.round(4 + clamped * w * 12);
        return (
          <span
            key={i}
            className="w-[2.5px] rounded-full bg-current transition-[height] duration-75"
            style={{ height: `${h}px` }}
          />
        );
      })}
    </span>
  );
}

/**
 * 麦克风按钮：
 * - 电脑端：单击开始 / 单击完成
 * - 手机触屏：短按切换点按录音；按住说话，上滑取消，松开完成/发送
 */
export function VoiceMicButton({
  status,
  busy,
  configured,
  autoSend,
  onStartTap,
  onStartHold,
  onFinish,
  onCancel,
  onHoldStateChange,
  tabIndex = 0,
}: {
  status: VoiceStatus;
  busy: boolean;
  configured: boolean;
  autoSend: boolean;
  onStartTap: () => void;
  onStartHold: () => void;
  onFinish: (opts?: { submit?: boolean }) => void;
  onCancel: () => void;
  onHoldStateChange: (state: { holding: boolean; canceling: boolean }) => void;
  tabIndex?: number;
}) {
  const active = status !== "idle";
  const [holding, setHolding] = useState(false);
  const [canceling, setCanceling] = useState(false);

  const gestureRef = useRef<{
    pointerId: number | null;
    startY: number;
    timer: ReturnType<typeof setTimeout> | null;
    held: boolean;
    canceling: boolean;
    swallowClick: boolean;
  }>({
    pointerId: null,
    startY: 0,
    timer: null,
    held: false,
    canceling: false,
    swallowClick: false,
  });

  useEffect(() => {
    const g = gestureRef.current;
    return () => {
      if (g.timer) clearTimeout(g.timer);
    };
  }, []);

  const resetGesture = () => {
    const g = gestureRef.current;
    if (g.timer) {
      clearTimeout(g.timer);
      g.timer = null;
    }
    g.pointerId = null;
    g.held = false;
    g.canceling = false;
    setHolding(false);
    setCanceling(false);
    onHoldStateChange({ holding: false, canceling: false });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType !== "touch" || busy) return;
    // 已经处于点按录音中时，再点一下直接走 onClick 完成
    if (active) return;
    if (!configured) return;

    const g = gestureRef.current;
    g.pointerId = e.pointerId;
    g.startY = e.clientY;
    g.held = false;
    g.canceling = false;
    g.swallowClick = false;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }

    g.timer = setTimeout(() => {
      g.timer = null;
      if (g.pointerId !== e.pointerId) return;
      g.held = true;
      g.swallowClick = true;
      setHolding(true);
      onHoldStateChange({ holding: true, canceling: false });
      navigator.vibrate?.(12);
      onStartHold();
    }, HOLD_DELAY_MS);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = gestureRef.current;
    if (g.pointerId !== e.pointerId) return;
    const dy = g.startY - e.clientY;
    if (!g.held) {
      // 还没进入长按前手指大幅滑动，取消长按判定
      if (Math.abs(dy) > 16 && g.timer) {
        clearTimeout(g.timer);
        g.timer = null;
      }
      return;
    }
    const nextCancel = dy >= CANCEL_SLIDE_PX;
    if (nextCancel !== g.canceling) {
      g.canceling = nextCancel;
      setCanceling(nextCancel);
      onHoldStateChange({ holding: true, canceling: nextCancel });
      if (nextCancel) navigator.vibrate?.(8);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = gestureRef.current;
    if (g.pointerId !== e.pointerId) return;
    const wasHeld = g.held;
    const shouldCancel = g.canceling;
    if (g.timer) {
      clearTimeout(g.timer);
      g.timer = null;
    }
    resetGesture();
    if (!wasHeld) return;
    if (shouldCancel) {
      onCancel();
    } else {
      onFinish({ submit: autoSend });
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = gestureRef.current;
    if (g.pointerId !== e.pointerId) return;
    const wasHeld = g.held;
    resetGesture();
    if (wasHeld) onCancel();
  };

  const handleClick = () => {
    const g = gestureRef.current;
    if (g.swallowClick) {
      g.swallowClick = false;
      return;
    }
    if (busy) return;
    if (active) {
      onFinish();
    } else {
      onStartTap();
    }
  };

  const label = active
    ? status === "finishing"
      ? "正在完成语音识别"
      : "完成语音输入"
    : "语音输入（点击实时转文字，手机可按住说话）";

  return (
    <button
      type="button"
      data-voice-control=""
      disabled={busy || status === "finishing"}
      tabIndex={tabIndex}
      aria-label={label}
      aria-pressed={active}
      title={active ? "点击完成语音输入" : "实时语音输入（边说边出字，手机可按住说话）"}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onContextMenu={(e) => e.preventDefault()}
      className={cn(
        "relative inline-flex size-8 shrink-0 touch-none items-center justify-center rounded-md transition-colors select-none max-md:size-9 disabled:opacity-40",
        active
          ? canceling
            ? "bg-destructive/15 text-destructive"
            : "bg-brand-soft text-brand-ink ring-1 ring-brand/35"
          : "text-muted-foreground hover:bg-muted hover:text-foreground",
        holding && !canceling && "scale-105",
      )}
    >
      {status === "connecting" || status === "finishing" ? (
        <PixelSpinner size={14} className="text-brand" />
      ) : (
        <Mic className="size-[18px]" />
      )}
      {status === "listening" && !canceling && (
        <span aria-hidden className="ac-voice-dot absolute top-1 right-1 size-1.5 rounded-full bg-brand" />
      )}
    </button>
  );
}

/** 语音输入进行中：嵌在输入框上方的紧凑状态条（实时声波、计时、自动发送开关、取消/完成） */
export function VoiceListeningBar({
  status,
  level,
  duration,
  autoSend,
  onToggleAutoSend,
  onCancel,
  onFinish,
}: {
  status: VoiceStatus;
  level: number;
  duration: number;
  autoSend: boolean;
  onToggleAutoSend: (next: boolean) => void;
  onCancel: () => void;
  onFinish: () => void;
}) {
  if (status === "idle") return null;

  const statusLabel =
    status === "connecting" ? "正在连接语音…" : status === "finishing" ? "正在整理最后一句话…" : "实时聆听中";

  return (
    <div
      data-voice-control=""
      role="status"
      aria-live="polite"
      className="ac-rise flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line/70 pt-1 pb-2 text-xs"
    >
      <span className="inline-flex items-center gap-2 font-medium text-brand-ink">
        {status === "listening" ? (
          <VoiceWave level={level} className="text-brand" />
        ) : (
          <PixelSpinner size={12} className="text-brand" />
        )}
        <span>{statusLabel}</span>
        {status === "listening" && (
          <span className="font-normal tabular-nums text-muted-foreground">{formatVoiceDuration(duration)}</span>
        )}
      </span>

      <button
        type="button"
        aria-pressed={autoSend}
        onClick={() => onToggleAutoSend(!autoSend)}
        title="开启后，说完停顿片刻或点击完成会自动发给 AI"
        className={cn(
          "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] transition-colors",
          autoSend
            ? "border-brand/35 bg-brand-soft/80 font-medium text-brand-ink"
            : "border-line bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
        )}
      >
        <span className={cn("size-1.5 rounded-full", autoSend ? "bg-brand" : "bg-muted-foreground/45")} aria-hidden />
        说完自动发
      </button>

      <span className="ml-auto flex items-center gap-1">
        <button
          type="button"
          onClick={onCancel}
          disabled={status === "finishing"}
          title="取消并丢弃本次语音（Esc）"
          className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          <X className="size-3.5" />
          取消
        </button>
        <button
          type="button"
          onClick={onFinish}
          disabled={status === "finishing"}
          title={autoSend ? "完成语音并发送" : "完成语音，保留文字在输入框"}
          className="inline-flex h-6 items-center gap-1 rounded-md bg-brand px-2.5 text-[11.5px] font-medium text-brand-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {autoSend ? <Send className="size-3" /> : <Check className="size-3.5" />}
          {autoSend ? "说完发送" : "完成"}
        </button>
      </span>
    </div>
  );
}

/** 手机端「按住说话 / 上滑取消」悬浮实时字幕条 */
export function VoiceHoldHud({
  open,
  status,
  level,
  duration,
  spoken,
  canceling,
  autoSend,
}: {
  open: boolean;
  status: VoiceStatus;
  level: number;
  duration: number;
  spoken: string;
  canceling: boolean;
  autoSend: boolean;
}) {
  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-[calc(6.25rem+env(safe-area-inset-bottom))] z-[70] flex justify-center"
    >
      <div
        className={cn(
          "ac-rise w-full max-w-sm rounded-[18px] border px-4 py-3.5 shadow-e3 backdrop-blur-md transition-colors",
          canceling ? "border-destructive/40 bg-destructive/95 text-white" : "border-line bg-popover/95 text-foreground",
        )}
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-2 font-medium">
            {status === "listening" ? (
              <VoiceWave level={level} bars={HUD_BAR_WEIGHTS} className={canceling ? "text-white" : "text-brand"} />
            ) : (
              <PixelSpinner size={12} className={canceling ? "text-white" : "text-brand"} />
            )}
            <span>{canceling ? "松开手指，取消本次语音" : status === "connecting" ? "正在连接…" : "正在聆听…"}</span>
          </span>
          <span className={cn("tabular-nums", canceling ? "text-white/80" : "text-muted-foreground")}>
            {formatVoiceDuration(duration)}
          </span>
        </div>

        <p
          className={cn(
            "mt-2 line-clamp-3 min-h-[2.5rem] text-sm leading-relaxed",
            canceling ? "text-white/80 line-through" : spoken ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {spoken || "请开始说话，识别文字会实时显示在这里…"}
        </p>

        <p
          className={cn(
            "mt-2 text-center text-[11.5px]",
            canceling ? "font-medium text-white" : "text-muted-foreground",
          )}
        >
          {canceling ? "已进入取消区域" : `上滑取消 · 松开${autoSend ? "直接发送" : "填入输入框"}`}
        </p>
      </div>
    </div>,
    document.body,
  );
}
