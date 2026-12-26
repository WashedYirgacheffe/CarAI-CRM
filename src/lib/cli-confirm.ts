import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const PREFIX = "cc_cfm_";
const DEFAULT_TTL_MS = 5 * 60_000; // 5 分钟有效
const CONSUMED_TOKENS = new Map<string, number>();

function markTokenConsumed(tokenHash: string, exp: number, now: number) {
  CONSUMED_TOKENS.set(tokenHash, exp);
  if (CONSUMED_TOKENS.size > 2000) {
    for (const [k, v] of CONSUMED_TOKENS) {
      if (v <= now) CONSUMED_TOKENS.delete(k);
    }
  }
}

export const OUTWARD_ACTION_KINDS = new Set<string>([
  "send_email",
  "send_whatsapp",
  "send_quotation",
  "send_product",
  "send_form",
  "send_file_whatsapp",
  "reply_social_thread",
]);

export const DELETE_ACTION_KINDS = new Set<string>([
  "delete_customer",
  "delete_contact",
  "delete_lead",
  "batch_delete_leads",
  "delete_task",
  "delete_quotation",
  "delete_order",
  "delete_opportunity",
  "delete_product",
  "delete_file",
]);

/** 参数规范化哈希：确保二次确认提交的参数与预演时完全一致，防 Agent 篡改 */
export function hashActionParams(params: Record<string, string>): string {
  const keys = Object.keys(params).sort();
  const canonical = JSON.stringify(keys.map((k) => [k, String(params[k] ?? "")]));
  return createHash("sha256").update(canonical).digest("base64url").slice(0, 24);
}

function secretKey(override?: string): string {
  return override || process.env.APP_SECRET || process.env.DATABASE_URL || "carcrm-confirm-fallback-secret";
}

export function issueConfirmToken(
  input: { userId: string; kind: string; params: Record<string, string> },
  opts?: { ttlMs?: number; secret?: string; now?: number },
): string {
  const now = opts?.now ?? Date.now();
  const exp = now + (opts?.ttlMs ?? DEFAULT_TTL_MS);
  const payload = Buffer.from(
    JSON.stringify({
      u: input.userId,
      k: input.kind,
      h: hashActionParams(input.params),
      exp,
    }),
    "utf8",
  ).toString("base64url");
  const sig = createHmac("sha256", secretKey(opts?.secret)).update(payload).digest("base64url");
  return `${PREFIX}${payload}.${sig}`;
}

export function verifyConfirmToken(
  token: string | null | undefined,
  expected: { userId: string; kind: string; params: Record<string, string> },
  opts?: { secret?: string; now?: number; consume?: boolean },
): { ok: true } | { ok: false; reason: string } {
  const raw = (token ?? "").trim();
  if (!raw.startsWith(PREFIX)) return { ok: false, reason: "确认令牌格式无效" };
  const rest = raw.slice(PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot <= 0) return { ok: false, reason: "确认令牌格式无效" };
  const payload = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  const expectedSig = createHmac("sha256", secretKey(opts?.secret)).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "确认令牌签名无效" };
  }
  let parsed: { u?: string; k?: string; h?: string; exp?: number };
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as typeof parsed;
  } catch {
    return { ok: false, reason: "确认令牌解析失败" };
  }
  const now = opts?.now ?? Date.now();
  if (!parsed.exp || now > parsed.exp) return { ok: false, reason: "二次确认令牌已过期（有效期 5 分钟），请重新预演确认" };
  if (parsed.u !== expected.userId) return { ok: false, reason: "确认令牌与当前登录账号不匹配" };
  if (parsed.k !== expected.kind) return { ok: false, reason: "确认令牌与当前操作类型不匹配" };
  if (parsed.h !== hashActionParams(expected.params)) {
    return { ok: false, reason: "操作参数与预演内容不一致，请重新预演并确认" };
  }
  if (opts?.consume) {
    const tokenHash = createHash("sha256").update(raw).digest("hex");
    const prevExp = CONSUMED_TOKENS.get(tokenHash);
    if (prevExp && prevExp > now) {
      return { ok: false, reason: "该确认令牌已使用过，请重新预演并获取新的确认令牌" };
    }
    markTokenConsumed(tokenHash, parsed.exp, now);
  }
  return { ok: true };
}
