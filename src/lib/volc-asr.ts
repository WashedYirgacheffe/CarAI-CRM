/**
 * 火山引擎（豆包）大模型流式语音识别 SAUC v3 二进制协议编解码 + 音频重采样工具。
 * 纯标准 Web / Node API（无 DOM 依赖），浏览器与单元测试可直接复用。
 *
 * 帧结构（Big-Endian）：
 *   Byte 0: [version:4 (0x1)] [headerSize:4 (0x1 = 4 bytes)]
 *   Byte 1: [messageType:4]   [flags:4]
 *   Byte 2: [serialization:4] [compression:4]
 *   Byte 3: [reserved:8 (0x00)]
 *   Optional 4B: sequence (int32BE, 当 flags & 0x01 时存在；末包为负值)
 *   4B: payloadSize (uint32BE)
 *   N bytes: payload（JSON 或 PCM，可能经 gzip 压缩）
 */

export const VOLC_PROTOCOL_VERSION = 0x1;
export const VOLC_HEADER_SIZE_UNITS = 0x1;

export const VOLC_MSG_FULL_CLIENT_REQUEST = 0x1;
export const VOLC_MSG_AUDIO_ONLY_REQUEST = 0x2;
export const VOLC_MSG_FULL_SERVER_RESPONSE = 0x9;
export const VOLC_MSG_SERVER_ACK = 0xb;
export const VOLC_MSG_SERVER_ERROR_RESPONSE = 0xf;

export const VOLC_FLAG_NO_SEQUENCE = 0x0;
export const VOLC_FLAG_POS_SEQUENCE = 0x1;
export const VOLC_FLAG_NEG_SEQUENCE = 0x2;
export const VOLC_FLAG_NEG_WITH_SEQUENCE = 0x3;

export const VOLC_SERIALIZE_NONE = 0x0;
export const VOLC_SERIALIZE_JSON = 0x1;

export const VOLC_COMPRESS_NONE = 0x0;
export const VOLC_COMPRESS_GZIP = 0x1;

export const TARGET_SAMPLE_RATE = 16000;

export type VolcInitialRequestInput = {
  uid: string;
  hotwords?: readonly string[];
  boostingTableId?: string;
  endWindowSizeMs?: number;
};

export type VolcUtterance = {
  text: string;
  definite?: boolean;
  start_time?: number;
  end_time?: number;
};

export type VolcServerFrame =
  | {
      kind: "result";
      sequence?: number;
      isLast: boolean;
      text: string;
      utterances: VolcUtterance[];
      definite: boolean;
    }
  | {
      kind: "error";
      code: number;
      message: string;
    }
  | {
      kind: "ack";
      sequence?: number;
    };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** 构造 Full Client Request 的 JSON 载荷 */
export function buildInitialPayload(input: VolcInitialRequestInput) {
  const corpus: Record<string, string> = {};
  if (input.boostingTableId) {
    corpus.boosting_table_id = input.boostingTableId;
  }
  const words = (input.hotwords ?? []).map((w) => w.trim()).filter(Boolean);
  if (words.length) {
    corpus.context = JSON.stringify({
      hotwords: words.map((word) => ({ word })),
    });
  }

  return {
    user: { uid: input.uid },
    audio: {
      format: "pcm",
      codec: "raw",
      rate: TARGET_SAMPLE_RATE,
      bits: 16,
      channel: 1,
    },
    request: {
      model_name: "bigmodel",
      enable_itn: true,
      enable_punc: true,
      enable_ddc: true,
      show_utterances: true,
      result_type: "full",
      end_window_size: input.endWindowSizeMs ?? 800,
      ...(Object.keys(corpus).length ? { corpus } : {}),
    },
  };
}

async function runStream(
  bytes: Uint8Array,
  stream: CompressionStream | DecompressionStream,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const writePromise = writer.write(copy).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  const reader = stream.readable.getReader();
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await writePromise;
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function gzipBytes(bytes: Uint8Array): Promise<{ data: Uint8Array; compressed: boolean }> {
  if (typeof CompressionStream === "undefined" || bytes.byteLength === 0) {
    return { data: bytes, compressed: false };
  }
  try {
    const data = await runStream(bytes, new CompressionStream("gzip"));
    return { data, compressed: true };
  } catch {
    return { data: bytes, compressed: false };
  }
}

export async function gunzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.byteLength === 0) return bytes;
  if (typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持 gzip 解压，请升级浏览器");
  }
  return runStream(bytes, new DecompressionStream("gzip"));
}

function packFrame(opts: {
  messageType: number;
  flags: number;
  serialization: number;
  compression: number;
  sequence?: number;
  payload: Uint8Array;
}): Uint8Array {
  const hasSeq = (opts.flags & 0x01) !== 0;
  const headerLen = VOLC_HEADER_SIZE_UNITS * 4;
  const totalLen = headerLen + (hasSeq ? 4 : 0) + 4 + opts.payload.byteLength;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);

  out[0] = (VOLC_PROTOCOL_VERSION << 4) | VOLC_HEADER_SIZE_UNITS;
  out[1] = (opts.messageType << 4) | (opts.flags & 0x0f);
  out[2] = (opts.serialization << 4) | (opts.compression & 0x0f);
  out[3] = 0x00;

  let offset = headerLen;
  if (hasSeq) {
    view.setInt32(offset, opts.sequence ?? 0, false);
    offset += 4;
  }
  view.setUint32(offset, opts.payload.byteLength, false);
  offset += 4;
  out.set(opts.payload, offset);
  return out;
}

/** 编码首包 Full Client Request（JSON 参数） */
export async function encodeFullClientRequest(
  payload: Record<string, unknown>,
  sequence = 1,
  opts?: { compress?: boolean },
): Promise<Uint8Array> {
  const raw = encoder.encode(JSON.stringify(payload));
  const useGzip = opts?.compress !== false;
  const { data, compressed } = useGzip ? await gzipBytes(raw) : { data: raw, compressed: false };
  return packFrame({
    messageType: VOLC_MSG_FULL_CLIENT_REQUEST,
    flags: VOLC_FLAG_POS_SEQUENCE,
    serialization: VOLC_SERIALIZE_JSON,
    compression: compressed ? VOLC_COMPRESS_GZIP : VOLC_COMPRESS_NONE,
    sequence: Math.abs(sequence),
    payload: data,
  });
}

/** 编码音频分片帧 Audio Only Request（末包带 NEG_WITH_SEQUENCE 与负序号） */
export async function encodeAudioRequest(
  pcmBytes: Uint8Array,
  sequence: number,
  isLast: boolean,
  opts?: { compress?: boolean },
): Promise<Uint8Array> {
  const useGzip = opts?.compress !== false && pcmBytes.byteLength > 0;
  const { data, compressed } = useGzip ? await gzipBytes(pcmBytes) : { data: pcmBytes, compressed: false };
  const absSeq = Math.max(1, Math.abs(sequence));
  return packFrame({
    messageType: VOLC_MSG_AUDIO_ONLY_REQUEST,
    flags: isLast ? VOLC_FLAG_NEG_WITH_SEQUENCE : VOLC_FLAG_POS_SEQUENCE,
    serialization: VOLC_SERIALIZE_NONE,
    compression: compressed ? VOLC_COMPRESS_GZIP : VOLC_COMPRESS_NONE,
    sequence: isLast ? -absSeq : absSeq,
    payload: data,
  });
}

export function volcErrorMessage(code: number, rawDetail?: string): string {
  const detail = (rawDetail ?? "").trim();
  if (code === 45000001 || code === 45000010 || /auth|token|permission|401|403/i.test(detail)) {
    return "火山语音鉴权失败，请检查 AppID、Access Token 和资源 ID 是否已开通";
  }
  if (code === 45000081 || /timeout/i.test(detail)) {
    return "语音连接超时，请重试";
  }
  if (code === 45000002 || /empty audio/i.test(detail)) {
    return "没有采集到有效语音，请检查麦克风是否静音";
  }
  if (code === 45000030 || /quota|limit|exceed/i.test(detail)) {
    return "火山语音额度不足或并发已达上限";
  }
  return detail ? `语音识别出错（${code}）：${detail.slice(0, 120)}` : `语音识别出错（错误码 ${code}）`;
}

/** 解码服务端返回的二进制帧 */
export async function decodeServerFrame(input: ArrayBuffer | Uint8Array): Promise<VolcServerFrame> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 4) {
    throw new Error("语音服务返回了不完整的数据帧");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = (bytes[0] & 0x0f) * 4;
  if (headerLen < 4 || bytes.byteLength < headerLen) {
    throw new Error("语音数据帧头部无效");
  }

  const messageType = bytes[1] >> 4;
  const flags = bytes[1] & 0x0f;
  const serialization = bytes[2] >> 4;
  const compression = bytes[2] & 0x0f;
  let offset = headerLen;

  if (messageType === VOLC_MSG_SERVER_ERROR_RESPONSE) {
    if (bytes.byteLength < offset + 8) {
      return { kind: "error", code: -1, message: "语音服务返回未知错误" };
    }
    const code = view.getUint32(offset, false);
    offset += 4;
    const size = view.getUint32(offset, false);
    offset += 4;
    let payload = bytes.subarray(offset, Math.min(bytes.byteLength, offset + size));
    if (compression === VOLC_COMPRESS_GZIP && payload.byteLength > 0) {
      payload = await gunzipBytes(payload);
    }
    const raw = decoder.decode(payload);
    let detail = raw;
    try {
      const parsed = JSON.parse(raw) as { message?: string; error?: string };
      detail = parsed.message || parsed.error || raw;
    } catch {
      /* 非 JSON 文本 */
    }
    return { kind: "error", code, message: volcErrorMessage(code, detail) };
  }

  if (messageType === VOLC_MSG_FULL_SERVER_RESPONSE) {
    let sequence: number | undefined;
    const hasSeq = (flags & 0x01) !== 0;
    let isLast = (flags & 0x02) !== 0;
    if (hasSeq) {
      if (bytes.byteLength < offset + 4) throw new Error("语音响应缺少序号");
      sequence = view.getInt32(offset, false);
      offset += 4;
      if (sequence < 0) isLast = true;
    }
    if (bytes.byteLength < offset + 4) {
      return { kind: "result", sequence, isLast, text: "", utterances: [], definite: false };
    }
    const size = view.getUint32(offset, false);
    offset += 4;
    let payload = bytes.subarray(offset, Math.min(bytes.byteLength, offset + size));
    if (compression === VOLC_COMPRESS_GZIP && payload.byteLength > 0) {
      payload = await gunzipBytes(payload);
    }

    if (serialization !== VOLC_SERIALIZE_JSON || payload.byteLength === 0) {
      return { kind: "result", sequence, isLast, text: "", utterances: [], definite: false };
    }

    const raw = decoder.decode(payload);
    const json = JSON.parse(raw) as {
      error?: string;
      message?: string;
      code?: number;
      result?: { text?: string; utterances?: VolcUtterance[] };
    };
    if (json.error && !json.result) {
      return { kind: "error", code: json.code ?? -1, message: volcErrorMessage(json.code ?? -1, json.error || json.message) };
    }

    const utterances = Array.isArray(json.result?.utterances) ? json.result.utterances : [];
    const text =
      typeof json.result?.text === "string"
        ? json.result.text
        : utterances.map((u) => u.text ?? "").join("");
    const definite = utterances.length > 0 && utterances.every((u) => u.definite === true);

    return { kind: "result", sequence, isLast, text, utterances, definite };
  }

  if (messageType === VOLC_MSG_SERVER_ACK) {
    const sequence = (flags & 0x01) !== 0 && bytes.byteLength >= offset + 4 ? view.getInt32(offset, false) : undefined;
    return { kind: "ack", sequence };
  }

  return { kind: "ack" };
}

/**
 * 将任意采样率的 Float32 单声道音频重采样为 16kHz 16-bit PCM（小端）。
 * 降采样时采用区间均值滤波，避免直接抽点产生混叠失真。
 */
export function downsampleToPcm16(input: Float32Array, inputSampleRate: number, targetSampleRate = TARGET_SAMPLE_RATE): Int16Array {
  if (input.length === 0) return new Int16Array(0);

  if (inputSampleRate === targetSampleRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLen);

  if (ratio > 1) {
    let offsetBuffer = 0;
    for (let i = 0; i < outLen; i++) {
      const nextOffset = Math.min(input.length, Math.round((i + 1) * ratio));
      let acc = 0;
      let count = 0;
      for (let j = offsetBuffer; j < nextOffset; j++) {
        acc += input[j];
        count++;
      }
      const sample = count > 0 ? acc / count : input[Math.min(offsetBuffer, input.length - 1)];
      const clamped = Math.max(-1, Math.min(1, sample));
      out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
      offsetBuffer = nextOffset;
    }
    return out;
  }

  // 上采样（极少数 8kHz 麦克风场景）：线性插值
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[Math.min(idx, input.length - 1)];
    const b = input[Math.min(idx + 1, input.length - 1)];
    const clamped = Math.max(-1, Math.min(1, a + (b - a) * frac));
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return out;
}

/** 计算归一化音量电平（0~1），用于声波动画与静音检测 */
export function computeAudioLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i];
  }
  const rms = Math.sqrt(sum / samples.length);
  // 常见人声 RMS 在 0.01~0.25 之间，放大并平滑截断到 [0, 1]
  return Math.min(1, Math.pow(rms * 4.5, 0.75));
}

/** 合并输入框原有文字与本次语音识别文字 */
export function mergeTranscript(base: string, spoken: string): string {
  const s = spoken.trim();
  if (!s) return base;
  if (!base) return s;
  if (/\s$/.test(base)) return `${base}${s}`;
  // 前后都是英文/数字时补一个空格，中文直接衔接
  const needSpace = /[A-Za-z0-9]$/.test(base) && /^[A-Za-z0-9]/.test(s);
  return needSpace ? `${base} ${s}` : `${base}${s}`;
}

export function formatVoiceDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}
