"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
  buildInitialPayload,
  computeAudioLevel,
  decodeServerFrame,
  downsampleToPcm16,
  encodeAudioRequest,
  encodeFullClientRequest,
  mergeTranscript,
  TARGET_SAMPLE_RATE,
} from "@/lib/volc-asr";

export type VoiceStatus = "idle" | "connecting" | "listening" | "finishing";

type VoiceTokenResponse = {
  wsUrl: string;
  uid: string;
  boostingTableId?: string;
  hotwords?: string[];
  error?: string;
};

type DesktopBridge = {
  platform?: string;
  microphone?: {
    check: () => Promise<string>;
    request: () => Promise<boolean>;
    openSettings: () => Promise<boolean>;
  };
};

/** 约 160ms 一帧（16000Hz × 0.16s × 2B = 5120 字节），契合火山推荐的 100~200ms 分包间隔 */
const PCM_CHUNK_SAMPLES = 2560;
const PCM_CHUNK_BYTES = PCM_CHUNK_SAMPLES * 2;
/** 建连期间最多缓冲 5 秒音频，避免刚开口的第一个字被截掉 */
const MAX_PREOPEN_CHUNKS = 32;
/** 单次最长录音 2 分钟，防止忘关持续计费 */
const MAX_DURATION_MS = 120_000;
/** 自动发送模式：说完停顿多久触发提交（ms） */
const SILENCE_AUTO_SEND_MS = 1800;
const SILENCE_DEFINITE_AUTO_SEND_MS = 1250;
/** 一直没说话时的兜底超时（ms） */
const NO_SPEECH_TIMEOUT_MS = 12_000;
/** 停止后等待服务端吐完末包的最长时间（ms） */
const FINAL_FLUSH_WAIT_MS = 950;
/** 判定为人声活动的电平阈值 */
const VOICE_ACTIVITY_LEVEL = 0.09;

const WORKLET_CODE = `
class VoicePcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(2048);
    this._len = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch || !ch.length) return true;
    let offset = 0;
    while (offset < ch.length) {
      const room = this._buf.length - this._len;
      const take = Math.min(room, ch.length - offset);
      this._buf.set(ch.subarray(offset, offset + take), this._len);
      this._len += take;
      offset += take;
      if (this._len >= this._buf.length) {
        this.port.postMessage(this._buf);
        this._buf = new Float32Array(2048);
        this._len = 0;
      }
    }
    return true;
  }
}
registerProcessor("voice-pcm-capture", VoicePcmCaptureProcessor);
`;

function desktopBridge(): DesktopBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { chechedesktop?: DesktopBridge }).chechedesktop;
}

function micErrorMessage(err: unknown): { message: string; canOpenSettings?: boolean } {
  const name = err instanceof Error ? err.name : "";
  const isMacDesktop = desktopBridge()?.platform === "darwin" && Boolean(desktopBridge()?.microphone?.openSettings);
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return {
      message: isMacDesktop
        ? "还没有麦克风权限，请在「系统设置 → 隐私与安全性 → 麦克风」中允许车车 CRM"
        : "麦克风权限被拒绝，请在浏览器地址栏允许访问麦克风",
      canOpenSettings: isMacDesktop,
    };
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return { message: "没有检测到可用的麦克风设备" };
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return { message: "麦克风正被其他软件占用，请稍后重试" };
  }
  if (name === "SecurityError") {
    return { message: "语音输入需要在 HTTPS 或本机环境下使用" };
  }
  return { message: err instanceof Error && err.message ? err.message : "无法打开麦克风，请检查设备权限" };
}

export type UseVoiceInputOptions = {
  /** 用于本地记住「说完自动发送」偏好 */
  storageKey: string;
  /** 服务器是否已配置火山引擎语音密钥 */
  enabled: boolean;
  /** 实时更新输入框文字 */
  onText: (next: string) => void;
  /** 自动发送或长按松开发送时回调 */
  onSubmit: (text: string) => void;
};

const autoSendListeners = new Set<() => void>();

function subscribeAutoSend(listener: () => void) {
  autoSendListeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (!e.key || e.key.endsWith(":voice-auto-send")) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    autoSendListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useVoiceInput({ storageKey, enabled, onText, onSubmit }: UseVoiceInputOptions) {
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [level, setLevel] = useState(0);
  const [duration, setDuration] = useState(0);
  const [spoken, setSpoken] = useState("");
  const [holdMode, setHoldMode] = useState(false);

  const autoSendKey = `${storageKey}:voice-auto-send`;
  const autoSend = useSyncExternalStore(
    subscribeAutoSend,
    () => {
      try {
        return localStorage.getItem(autoSendKey) === "1";
      } catch {
        return false;
      }
    },
    () => false,
  );

  const setAutoSend = useCallback(
    (next: boolean) => {
      try {
        localStorage.setItem(autoSendKey, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      autoSendListeners.forEach((fn) => fn());
    },
    [autoSendKey],
  );

  // 最新回调放进 ref，避免在 WebSocket / 音频回调里拿到过期闭包
  const onTextRef = useRef(onText);
  const onSubmitRef = useRef(onSubmit);
  const autoSendRef = useRef(autoSend);
  const statusRef = useRef(status);
  useEffect(() => {
    onTextRef.current = onText;
    onSubmitRef.current = onSubmit;
    autoSendRef.current = autoSend;
    statusRef.current = status;
  });

  /** 每次启动递增，确保异步竞态或取消后不会串会话 */
  const genRef = useRef(0);
  const sessionRef = useRef<{
    ws: WebSocket | null;
    stream: MediaStream | null;
    ctx: AudioContext | null;
    source: MediaStreamAudioSourceNode | null;
    node: AudioWorkletNode | ScriptProcessorNode | null;
    gain: GainNode | null;
    timer: ReturnType<typeof setInterval> | null;
    flushResolve: (() => void) | null;
    baseText: string;
    spokenText: string;
    seq: number;
    wsReady: boolean;
    gotAnyResponse: boolean;
    finishAfterOpen: boolean;
    pendingBytes: number[];
    preOpenChunks: Uint8Array[];
    sendChain: Promise<void>;
    startedAt: number;
    lastVoiceAt: number;
    lastTextAt: number;
    lastDefinite: boolean;
    hold: boolean;
    finishing: boolean;
  } | null>(null);

  const stopAudioCapture = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    if (s.timer) {
      clearInterval(s.timer);
      s.timer = null;
    }
    try {
      s.node?.disconnect();
    } catch {}
    try {
      s.source?.disconnect();
    } catch {}
    try {
      s.gain?.disconnect();
    } catch {}
    if (s.stream) {
      for (const track of s.stream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
    }
    if (s.ctx) {
      void s.ctx.close().catch(() => {});
    }
    s.node = null;
    s.source = null;
    s.gain = null;
    s.stream = null;
    s.ctx = null;
    setLevel(0);
  }, []);

  const cleanupAll = useCallback(() => {
    stopAudioCapture();
    const s = sessionRef.current;
    if (s) {
      if (s.ws) {
        try {
          s.ws.onopen = null;
          s.ws.onmessage = null;
          s.ws.onerror = null;
          s.ws.onclose = null;
          if (s.ws.readyState === WebSocket.OPEN || s.ws.readyState === WebSocket.CONNECTING) {
            s.ws.close(1000, "done");
          }
        } catch {}
      }
      s.flushResolve?.();
      sessionRef.current = null;
    }
    setStatus("idle");
    setHoldMode(false);
    setLevel(0);
    setDuration(0);
    setSpoken("");
  }, [stopAudioCapture]);

  const queueSendPcm = useCallback((pcmBytes: Uint8Array, isLast: boolean) => {
    const s = sessionRef.current;
    if (!s || !s.ws) return;
    if (!s.wsReady && !isLast) {
      if (s.preOpenChunks.length < MAX_PREOPEN_CHUNKS) {
        s.preOpenChunks.push(pcmBytes);
      }
      return;
    }
    const ws = s.ws;
    const seq = ++s.seq;
    s.sendChain = s.sendChain.then(async () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const frame = await encodeAudioRequest(pcmBytes, seq, isLast);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(frame);
      }
    });
  }, []);

  const finish = useCallback(
    async (opts?: { submit?: boolean }) => {
      const s = sessionRef.current;
      if (!s || s.finishing) return;
      s.finishing = true;
      const myGen = genRef.current;
      setStatus("finishing");
      stopAudioCapture();

      // 把残留不足一帧的 PCM 连同末包标志一起发出
      const leftover = s.pendingBytes.length ? new Uint8Array(s.pendingBytes.splice(0)) : new Uint8Array(0);
      const waitMs = s.wsReady ? FINAL_FLUSH_WAIT_MS : 1800;
      if (s.ws && s.ws.readyState === WebSocket.OPEN && s.wsReady) {
        queueSendPcm(leftover, true);
        await Promise.race([
          s.sendChain.then(
            () =>
              new Promise<void>((resolve) => {
                if (genRef.current !== myGen || !sessionRef.current) return resolve();
                sessionRef.current.flushResolve = resolve;
              }),
          ),
          new Promise<void>((resolve) => setTimeout(resolve, waitMs)),
        ]);
      } else if (s.ws && (s.ws.readyState === WebSocket.CONNECTING || s.ws.readyState === WebSocket.OPEN)) {
        // 短按/弱网场景：WebSocket 仍在握手，先把尾包放进缓冲，连上后立刻发出并等最终识别
        if (leftover.byteLength) s.preOpenChunks.push(leftover);
        s.finishAfterOpen = true;
        await Promise.race([
          new Promise<void>((resolve) => {
            if (genRef.current !== myGen || !sessionRef.current) return resolve();
            sessionRef.current.flushResolve = resolve;
          }),
          new Promise<void>((resolve) => setTimeout(resolve, waitMs)),
        ]);
      }

      if (genRef.current !== myGen) return;
      const finalSpoken = sessionRef.current?.spokenText ?? s.spokenText;
      const baseText = sessionRef.current?.baseText ?? s.baseText;
      const merged = mergeTranscript(baseText, finalSpoken);
      const shouldSubmit = opts?.submit ?? (autoSendRef.current && Boolean(finalSpoken.trim()));

      cleanupAll();

      if (merged !== baseText) {
        onTextRef.current(merged);
      }
      if (shouldSubmit && merged.trim()) {
        onSubmitRef.current(merged);
      }
    },
    [cleanupAll, queueSendPcm, stopAudioCapture],
  );

  const finishRef = useRef(finish);
  useEffect(() => {
    finishRef.current = finish;
  });

  const cancel = useCallback(() => {
    const base = sessionRef.current?.baseText;
    genRef.current += 1;
    cleanupAll();
    if (base !== undefined) {
      onTextRef.current(base);
    }
  }, [cleanupAll]);

  /** 不回滚输入框文字，仅温和停止录音（用于用户开始手动打字或发送） */
  const detach = useCallback(() => {
    if (!sessionRef.current) return;
    genRef.current += 1;
    cleanupAll();
  }, [cleanupAll]);

  const start = useCallback(
    async (baseText: string, opts?: { hold?: boolean }) => {
      if (!enabled) {
        toast.error("语音输入尚未配置：请在服务器 .env 中填写 VOLC_ASR_APP_ID 和 VOLC_ASR_ACCESS_TOKEN");
        return false;
      }
      if (sessionRef.current) return false;
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        toast.error("当前环境不支持麦克风录音，请使用 HTTPS 或现代浏览器访问");
        return false;
      }

      const myGen = ++genRef.current;
      const hold = Boolean(opts?.hold);
      setHoldMode(hold);
      setStatus("connecting");
      setDuration(0);
      setSpoken("");
      setLevel(0);

      const now = Date.now();
      sessionRef.current = {
        ws: null,
        stream: null,
        ctx: null,
        source: null,
        node: null,
        gain: null,
        timer: null,
        flushResolve: null,
        baseText,
        spokenText: "",
        seq: 0,
        wsReady: false,
        gotAnyResponse: false,
        finishAfterOpen: false,
        pendingBytes: [],
        preOpenChunks: [],
        sendChain: Promise.resolve(),
        startedAt: now,
        lastVoiceAt: now,
        lastTextAt: 0,
        lastDefinite: false,
        hold,
        finishing: false,
      };

      // 在用户点击手势栈内立刻发起麦克风申请与服务端换签（满足 Safari 用户激活要求，同时节省首字延迟）
      const micPromise = (async () => {
        const bridge = desktopBridge()?.microphone;
        if (bridge?.request) {
          const granted = await bridge.request().catch(() => true);
          if (!granted) {
            const err = new Error("microphone denied");
            err.name = "NotAllowedError";
            throw err;
          }
        }
        return navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      })();

      const fetchToken = async (refresh: boolean): Promise<VoiceTokenResponse> => {
        const res = await fetch("/api/ai/voice-token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(refresh ? { refresh: true } : {}),
          cache: "no-store",
        });
        const data = (await res.json().catch(() => ({}))) as VoiceTokenResponse;
        if (!res.ok || !data.wsUrl) {
          throw new Error(data.error || "获取语音识别凭证失败，请稍后重试");
        }
        return data;
      };

      const tokenPromise = fetchToken(false);

      // 先建 AudioContext（必须在用户交互同步/微任务链里创建，iOS Safari 才能正常播放/采集）
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      let audioCtx: AudioContext | null = null;
      if (AudioCtx) {
        try {
          audioCtx = new AudioCtx({ sampleRate: TARGET_SAMPLE_RATE });
        } catch {
          try {
            audioCtx = new AudioCtx();
          } catch {
            audioCtx = null;
          }
        }
      }
      if (sessionRef.current && genRef.current === myGen) {
        sessionRef.current.ctx = audioCtx;
      }

      let stream: MediaStream;
      let tokenData: VoiceTokenResponse;
      try {
        [stream, tokenData] = await Promise.all([micPromise, tokenPromise]);
      } catch (err) {
        // 如果麦克风成功了但 token 失败，确保把麦克风轨道停掉
        void micPromise
          .then((s) => s.getTracks().forEach((t) => t.stop()))
          .catch(() => {});
        if (genRef.current !== myGen) return false;
        cleanupAll();
        const isMicErr = err instanceof Error && /NotAllowed|Permission|NotFound|NotReadable|Security|TrackStart|DevicesNotFound/i.test(err.name);
        if (isMicErr) {
          const info = micErrorMessage(err);
          toast.error(
            info.message,
            info.canOpenSettings
              ? {
                  action: {
                    label: "打开设置",
                    onClick: () => void desktopBridge()?.microphone?.openSettings(),
                  },
                }
              : undefined,
          );
        } else {
          toast.error(err instanceof Error ? err.message : "语音启动失败，请重试");
        }
        return false;
      }

      if (genRef.current !== myGen || !sessionRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        void audioCtx?.close().catch(() => {});
        return false;
      }

      const sess = sessionRef.current;
      sess.stream = stream;

      // 绑定音频采集管线（AudioWorklet 优先，自动降级 ScriptProcessor）
      try {
        const ctx = audioCtx ?? new AudioContext();
        sess.ctx = ctx;
        if (ctx.state === "suspended") {
          await ctx.resume();
        }
        const source = ctx.createMediaStreamSource(stream);
        const gain = ctx.createGain();
        gain.gain.value = 0;
        sess.source = source;
        sess.gain = gain;

        const handleSamples = (floatSamples: Float32Array) => {
          const cur = sessionRef.current;
          if (!cur || genRef.current !== myGen || cur.finishing) return;

          const lv = computeAudioLevel(floatSamples);
          setLevel((prev) => prev * 0.45 + lv * 0.55);
          if (lv >= VOICE_ACTIVITY_LEVEL) {
            cur.lastVoiceAt = Date.now();
          }

          const pcm16 = downsampleToPcm16(floatSamples, ctx.sampleRate, TARGET_SAMPLE_RATE);
          const bytes = new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
          for (let i = 0; i < bytes.byteLength; i++) {
            cur.pendingBytes.push(bytes[i]);
          }
          while (cur.pendingBytes.length >= PCM_CHUNK_BYTES) {
            const slice = new Uint8Array(cur.pendingBytes.splice(0, PCM_CHUNK_BYTES));
            queueSendPcm(slice, false);
          }
        };

        let attachedWorklet = false;
        if (ctx.audioWorklet && typeof Blob !== "undefined") {
          const blobUrl = URL.createObjectURL(new Blob([WORKLET_CODE], { type: "application/javascript" }));
          try {
            await ctx.audioWorklet.addModule(blobUrl);
            if (genRef.current !== myGen || !sessionRef.current) {
              URL.revokeObjectURL(blobUrl);
              return false;
            }
            const worklet = new AudioWorkletNode(ctx, "voice-pcm-capture", {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              channelCount: 1,
            });
            worklet.port.onmessage = (ev: MessageEvent<Float32Array>) => {
              if (ev.data instanceof Float32Array) handleSamples(ev.data);
            };
            source.connect(worklet);
            worklet.connect(gain);
            gain.connect(ctx.destination);
            sess.node = worklet;
            attachedWorklet = true;
          } catch {
            /* 回退 ScriptProcessor */
          } finally {
            URL.revokeObjectURL(blobUrl);
          }
        }

        if (!attachedWorklet) {
          const proc = ctx.createScriptProcessor(4096, 1, 1);
          proc.onaudioprocess = (ev) => {
            handleSamples(ev.inputBuffer.getChannelData(0));
          };
          source.connect(proc);
          proc.connect(gain);
          gain.connect(ctx.destination);
          sess.node = proc;
        }
      } catch (err) {
        if (genRef.current !== myGen) return false;
        cleanupAll();
        toast.error(err instanceof Error ? `音频初始化失败：${err.message}` : "音频初始化失败");
        return false;
      }

      // 连接火山 SAUC WebSocket（如果首连就断开且缓存 token 刚过期，自动 refresh 重连一次）
      const connectWs = (sessionCfg: VoiceTokenResponse, retried: boolean) => {
        if (genRef.current !== myGen || !sessionRef.current) return;
        const ws = new WebSocket(sessionCfg.wsUrl);
        ws.binaryType = "arraybuffer";
        sessionRef.current.ws = ws;
        sessionRef.current.wsReady = false;
        sessionRef.current.seq = 0;

        ws.onopen = () => {
          const cur = sessionRef.current;
          if (!cur || genRef.current !== myGen || cur.ws !== ws) {
            ws.close();
            return;
          }
          const initialPayload = buildInitialPayload({
            uid: sessionCfg.uid,
            hotwords: sessionCfg.hotwords,
            boostingTableId: sessionCfg.boostingTableId,
          });
          const seq = ++cur.seq;
          cur.sendChain = cur.sendChain.then(async () => {
            if (ws.readyState !== WebSocket.OPEN || genRef.current !== myGen) return;
            const frame = await encodeFullClientRequest(initialPayload, seq);
            if (ws.readyState !== WebSocket.OPEN || genRef.current !== myGen) return;
            ws.send(frame);
            cur.wsReady = true;
            cur.startedAt = Date.now();
            cur.lastVoiceAt = Date.now();
            if (!cur.finishing) setStatus("listening");
            // 立刻把建连前缓冲的首段音频发出去
            const queued = cur.preOpenChunks.splice(0);
            if (cur.finishAfterOpen) {
              for (let i = 0; i < queued.length; i++) {
                queueSendPcm(queued[i], i === queued.length - 1);
              }
              if (queued.length === 0) {
                queueSendPcm(new Uint8Array(0), true);
              }
            } else {
              for (const chunk of queued) {
                queueSendPcm(chunk, false);
              }
            }
          });
        };

        ws.onmessage = (ev: MessageEvent) => {
          const cur = sessionRef.current;
          if (!cur || genRef.current !== myGen || cur.ws !== ws) return;
          const handleBuf = async (buf: ArrayBuffer) => {
            try {
              const frame = await decodeServerFrame(buf);
              if (genRef.current !== myGen || !sessionRef.current) return;
              if (frame.kind === "error") {
                cleanupAll();
                toast.error(frame.message);
                return;
              }
              cur.gotAnyResponse = true;
              if (frame.kind === "result") {
                if (frame.text && frame.text !== cur.spokenText) {
                  cur.spokenText = frame.text;
                  cur.lastTextAt = Date.now();
                  cur.lastDefinite = frame.definite;
                  setSpoken(frame.text);
                  onTextRef.current(mergeTranscript(cur.baseText, frame.text));
                } else if (frame.definite) {
                  cur.lastDefinite = true;
                }
                if (frame.isLast && cur.finishing) {
                  cur.flushResolve?.();
                }
              }
            } catch (e) {
              console.warn("[ai-voice] decode frame failed", e);
            }
          };

          if (ev.data instanceof ArrayBuffer) {
            void handleBuf(ev.data);
          } else if (ev.data instanceof Blob) {
            void ev.data.arrayBuffer().then(handleBuf);
          }
        };

        ws.onerror = () => {
          /* 具体报错在 onclose 里统一判断（区分可重试与异常断开） */
        };

        ws.onclose = (ev: CloseEvent) => {
          const cur = sessionRef.current;
          if (!cur || genRef.current !== myGen || cur.ws !== ws) return;
          if (cur.finishing) {
            cur.flushResolve?.();
            return;
          }
          // 还没收到过服务端正常响应且没重试过：刷新 STS 临时凭证重连一次
          if (!cur.gotAnyResponse && !retried) {
            void fetchToken(true)
              .then((fresh) => {
                if (genRef.current === myGen && sessionRef.current && !sessionRef.current.finishing) {
                  connectWs(fresh, true);
                }
              })
              .catch((err) => {
                if (genRef.current !== myGen) return;
                cleanupAll();
                toast.error(err instanceof Error ? err.message : "语音连接失败，请检查火山语音配置");
              });
            return;
          }
          // 已识别出文字时，保留已识别内容
          const finalText = mergeTranscript(cur.baseText, cur.spokenText);
          cleanupAll();
          if (finalText !== cur.baseText) {
            onTextRef.current(finalText);
          }
          if (ev.code !== 1000) {
            toast.error("语音连接已断开，请重试");
          }
        };
      };

      connectWs(tokenData, false);

      // 计时器 + 最长时长保护 + 自动发送静音检测
      sess.timer = setInterval(() => {
        const cur = sessionRef.current;
        if (!cur || genRef.current !== myGen || cur.finishing) return;
        const elapsed = Date.now() - cur.startedAt;
        setDuration(Math.floor(elapsed / 1000));

        if (elapsed >= MAX_DURATION_MS) {
          toast.info("单次语音最长 2 分钟，已自动完成");
          void finishRef.current();
          return;
        }

        if (!cur.wsReady) return;

        const hasSpeech = cur.spokenText.trim().length > 0;
        // 非长按模式下，长时间无声音自动停掉，避免空挂连接
        if (!cur.hold && !hasSpeech && elapsed >= NO_SPEECH_TIMEOUT_MS) {
          toast.info("没有听到声音，已停止语音输入");
          void finishRef.current({ submit: false });
          return;
        }

        // 「说完自动发送」开启且处于点按模式：检测到人声停顿后自动收尾并发送
        if (autoSendRef.current && !cur.hold && hasSpeech) {
          const quietFor = Date.now() - Math.max(cur.lastVoiceAt, cur.lastTextAt);
          const threshold = cur.lastDefinite ? SILENCE_DEFINITE_AUTO_SEND_MS : SILENCE_AUTO_SEND_MS;
          if (quietFor >= threshold) {
            void finishRef.current({ submit: true });
          }
        }
      }, 200);

      return true;
    },
    [cleanupAll, enabled, queueSendPcm],
  );

  // 组件卸载时确保关闭麦克风和 WebSocket
  useEffect(() => {
    return () => {
      genRef.current += 1;
      cleanupAll();
    };
  }, [cleanupAll]);

  return {
    status,
    active: status !== "idle",
    level,
    duration,
    spoken,
    holdMode,
    autoSend,
    setAutoSend,
    start,
    finish,
    cancel,
    detach,
  };
}
