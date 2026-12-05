import "server-only";
import { randomUUID } from "node:crypto";

/**
 * 火山引擎（豆包）大模型流式语音识别 STS 临时凭证签发。
 * Access Token 只保存在服务端环境变量中，不发给前端；
 * 服务端调用 /api/v1/sts/token 换取短效 JWT，再拼出带 query 鉴权的 WebSocket 地址供浏览器直连。
 *
 * 环境变量：
 *   VOLC_ASR_APP_ID             语音技术控制台 AppID（必填）
 *   VOLC_ASR_ACCESS_TOKEN       语音技术控制台 Access Token（必填）
 *   VOLC_ASR_RESOURCE_ID        资源 ID，默认 volc.seedasr.sauc.duration（2.0 小时版；1.0 可设 volc.bigasr.sauc.duration）
 *   VOLC_ASR_ENDPOINT           WSS 地址，默认 wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async
 *   VOLC_ASR_STS_URL            STS 换签地址，默认 https://openspeech.bytedance.com/api/v1/sts/token
 *   VOLC_ASR_BOOSTING_TABLE_ID  可选，自学习平台热词表 ID
 */

const DEFAULT_ENDPOINT = "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async";
const DEFAULT_STS_URL = "https://openspeech.bytedance.com/api/v1/sts/token";
const DEFAULT_RESOURCE_ID = "volc.seedasr.sauc.duration";
const STS_DURATION_SEC = 300;

/** 外贸 CRM 高频术语热词：提升中英混说与缩写识别准确率 */
export const TRADE_VOICE_HOTWORDS = [
  "PI",
  "CI",
  "PL",
  "FOB",
  "CIF",
  "EXW",
  "DDP",
  "DDU",
  "MOQ",
  "L/C",
  "T/T",
  "HS Code",
  "WhatsApp",
  "CRM",
  "询盘",
  "报价单",
  "形式发票",
  "商业发票",
  "装箱单",
  "公海",
  "私海",
  "跟进提醒",
  "定金",
  "尾款",
  "提单",
  "货代",
  "报关",
  "回款",
] as const;

export class VoiceConfigError extends Error {
  status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.status = status;
  }
}

export type VoiceSessionConfig = {
  wsUrl: string;
  uid: string;
  resourceId: string;
  boostingTableId?: string;
  hotwords: readonly string[];
  expiresAt: number;
};

type CachedJwt = {
  cacheKey: string;
  token: string;
  expiresAt: number;
};

let cachedJwt: CachedJwt | null = null;
let inflightJwt: Promise<CachedJwt> | null = null;

function readEnv() {
  const appId = process.env.VOLC_ASR_APP_ID?.trim() || "";
  const accessToken = process.env.VOLC_ASR_ACCESS_TOKEN?.trim() || "";
  const resourceId = process.env.VOLC_ASR_RESOURCE_ID?.trim() || DEFAULT_RESOURCE_ID;
  const endpoint = process.env.VOLC_ASR_ENDPOINT?.trim() || DEFAULT_ENDPOINT;
  const stsUrl = process.env.VOLC_ASR_STS_URL?.trim() || DEFAULT_STS_URL;
  const boostingTableId = process.env.VOLC_ASR_BOOSTING_TABLE_ID?.trim() || undefined;
  return { appId, accessToken, resourceId, endpoint, stsUrl, boostingTableId };
}

export function voiceConfigured(): boolean {
  const { appId, accessToken } = readEnv();
  return Boolean(appId && accessToken);
}

async function fetchStsJwt(appId: string, accessToken: string, stsUrl: string, forceRefresh: boolean): Promise<CachedJwt> {
  const cacheKey = `${stsUrl}|${appId}`;
  const now = Date.now();
  // 留 60 秒余量，避免前端拿到即将过期的 token
  if (!forceRefresh && cachedJwt && cachedJwt.cacheKey === cacheKey && cachedJwt.expiresAt - now > 60_000) {
    return cachedJwt;
  }
  if (!forceRefresh && inflightJwt) {
    return inflightJwt;
  }

  const req = (async (): Promise<CachedJwt> => {
    let res: Response;
    try {
      res = await fetch(stsUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer; ${accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          appid: appId,
          duration: STS_DURATION_SEC,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      const timeout = (e as Error).name === "TimeoutError";
      throw new VoiceConfigError(timeout ? "语音服务鉴权超时，请稍后重试" : "无法连接火山语音服务，请检查服务器网络", 502);
    }

    const raw = await res.text().catch(() => "");
    let json: { jwt_token?: string; token?: string; message?: string; error?: string } | null = null;
    try {
      json = JSON.parse(raw) as { jwt_token?: string; token?: string; message?: string; error?: string };
    } catch {
      json = null;
    }

    if (!res.ok) {
      console.error(`[ai-voice] STS ${res.status}`, raw.replace(/\s+/g, " ").slice(0, 200));
      if (res.status === 401 || res.status === 403) {
        throw new VoiceConfigError("火山语音鉴权失败，请检查 VOLC_ASR_APP_ID 和 VOLC_ASR_ACCESS_TOKEN", 502);
      }
      throw new VoiceConfigError(`火山语音服务返回错误（${res.status}），请稍后重试`, 502);
    }

    const token = json?.jwt_token?.trim() || json?.token?.trim() || "";
    if (!token) {
      console.error("[ai-voice] STS missing jwt_token", raw.replace(/\s+/g, " ").slice(0, 200));
      throw new VoiceConfigError(json?.message || json?.error || "语音服务未返回临时凭证，请检查配置", 502);
    }

    const next: CachedJwt = {
      cacheKey,
      token,
      expiresAt: Date.now() + STS_DURATION_SEC * 1000,
    };
    cachedJwt = next;
    return next;
  })();

  inflightJwt = req;
  try {
    return await req;
  } finally {
    if (inflightJwt === req) inflightJwt = null;
  }
}

/** 生成浏览器直连火山引擎流式 ASR 的临时会话配置 */
export async function issueVoiceSession(userId: string, opts?: { refresh?: boolean }): Promise<VoiceSessionConfig> {
  const { appId, accessToken, resourceId, endpoint, stsUrl, boostingTableId } = readEnv();
  if (!appId || !accessToken) {
    throw new VoiceConfigError("尚未配置语音输入（请在服务器 .env 中设置 VOLC_ASR_APP_ID 和 VOLC_ASR_ACCESS_TOKEN）", 503);
  }

  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(endpoint);
  } catch {
    throw new VoiceConfigError("VOLC_ASR_ENDPOINT 格式不正确", 500);
  }
  if (parsedEndpoint.protocol !== "wss:" && parsedEndpoint.protocol !== "ws:") {
    throw new VoiceConfigError("VOLC_ASR_ENDPOINT 必须是 wss:// 地址", 500);
  }

  const jwt = await fetchStsJwt(appId, accessToken, stsUrl, Boolean(opts?.refresh));
  const wsUrl = new URL(parsedEndpoint.toString());
  wsUrl.searchParams.set("api_app_key", appId);
  wsUrl.searchParams.set("api_access_key", `Jwt; ${jwt.token}`);
  wsUrl.searchParams.set("api_resource_id", resourceId);
  wsUrl.searchParams.set("api_connect_id", randomUUID());

  return {
    wsUrl: wsUrl.toString(),
    uid: userId,
    resourceId,
    ...(boostingTableId ? { boostingTableId } : {}),
    hotwords: TRADE_VOICE_HOTWORDS,
    expiresAt: jwt.expiresAt,
  };
}
