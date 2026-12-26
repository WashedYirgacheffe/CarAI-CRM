import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/server/db";
import { ALL_PERMISSIONS, type DataScopeValue, type Permission } from "@/lib/permissions";

export const API_TOKEN_PREFIX = "cc_pat_";

export function hashApiToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function generateApiToken(): { raw: string; hash: string; prefix: string } {
  const secret = randomBytes(28).toString("base64url");
  const raw = `${API_TOKEN_PREFIX}${secret}`;
  return {
    raw,
    hash: hashApiToken(raw),
    prefix: raw.slice(0, 15),
  };
}

export type ApiTokenMeta = {
  id: string;
  name: string;
  prefix: string;
  readonly: boolean;
  allowOutward: boolean;
  allowDelete: boolean;
};

export type ApiResolvedUser = {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  isOwner: boolean;
  tenantId: string;
  tenantName: string;
  timezone: string;
  departmentId: string | null;
  departmentName: string | null;
  roleId: string;
  roleName: string;
  dataScope: DataScopeValue;
  permissions: Permission[];
  apiToken: ApiTokenMeta;
};

const lastTouchMap = new Map<string, number>();

/** 校验 Bearer cc_pat_... 访问令牌，返回带作用域裁剪的 CurrentUser 结构 */
export async function resolveApiTokenUser(rawToken: string, ip?: string | null): Promise<ApiResolvedUser | null> {
  const token = rawToken.trim();
  if (!token.startsWith(API_TOKEN_PREFIX) || token.length < 24) return null;
  const hash = hashApiToken(token);

  const row = await prisma.apiToken.findUnique({
    where: { id: hash },
    include: {
      user: { include: { role: true, tenant: true, department: true } },
    },
  });
  if (!row || row.revokedAt) return null;
  if (row.expiresAt && row.expiresAt.getTime() < Date.now()) return null;

  const u = row.user;
  if (u.status !== "ACTIVE") return null;
  if (!u.tenant.cliEnabled) return null;

  // 节流更新最近使用时间与来源 IP（每分钟最多写一次，不阻塞主请求）
  const now = Date.now();
  const prevTouch = lastTouchMap.get(row.id) ?? 0;
  if (now - prevTouch > 60_000) {
    lastTouchMap.set(row.id, now);
    void prisma.apiToken
      .update({
        where: { id: row.id },
        data: { lastUsedAt: new Date(now), ...(ip ? { lastIp: ip.slice(0, 80) } : {}) },
      })
      .catch(() => {});
  }

  const basePerms: Permission[] = u.isOwner ? ALL_PERMISSIONS : (u.role.permissions as Permission[]);
  const scopes = row.scopes.length > 0 ? new Set(row.scopes) : null;
  const effectivePerms = scopes ? basePerms.filter((p) => scopes.has(p)) : basePerms;

  return {
    id: u.id,
    name: u.name,
    email: u.email,
    avatarUrl: u.avatarUrl,
    isOwner: u.isOwner,
    tenantId: u.tenantId,
    tenantName: u.tenant.name,
    timezone: u.tenant.timezone,
    departmentId: u.departmentId,
    departmentName: u.department?.name ?? null,
    roleId: u.roleId,
    roleName: u.role.name,
    dataScope: u.isOwner ? "ALL" : u.role.dataScope,
    permissions: effectivePerms,
    apiToken: {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      readonly: row.readonly,
      allowOutward: row.allowOutward,
      allowDelete: row.allowDelete,
    },
  };
}

// ── 简单高效的每令牌滑动窗口限流 ──

const BUCKETS = new Map<string, number[]>();
const LIMITS = {
  read: { max: 180, windowMs: 60_000 },
  write: { max: 90, windowMs: 60_000 },
  outward: { max: 20, windowMs: 60_000 },
} as const;

export function checkApiRateLimit(
  tokenId: string,
  bucket: keyof typeof LIMITS,
): { ok: true } | { ok: false; retryAfterSec: number } {
  const { max, windowMs } = LIMITS[bucket];
  const key = `${tokenId}:${bucket}`;
  const now = Date.now();
  const cutoff = now - windowMs;
  const arr = (BUCKETS.get(key) ?? []).filter((t) => t > cutoff);
  if (arr.length >= max) {
    const oldest = arr[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    BUCKETS.set(key, arr);
    return { ok: false, retryAfterSec };
  }
  arr.push(now);
  BUCKETS.set(key, arr);
  // 防止内存表无限增长
  if (BUCKETS.size > 2000) {
    for (const [k, v] of BUCKETS) {
      if (!v.length || v[v.length - 1] < cutoff) BUCKETS.delete(k);
    }
  }
  return { ok: true };
}
