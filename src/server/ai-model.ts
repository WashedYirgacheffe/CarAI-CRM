/**
 * 上游 AI 模型自动同步：
 * 1. 定时同步：每天在固定时间（默认北京时间 04:00，可通过 AI_MODEL_REFRESH_TIME=HH:MM 调整）
 *    拉取上游 `${AI_BASE_URL}/v1/models`，按同系列最新日期版本自动更新内存中的当前模型。
 * 2. 进程启动 / 首次调用时自动拉取一次，避免重启后还停留在旧后缀。
 * 3. 调用报错兜底：如果上游在非定时窗口切换了模型（如 403 does not support the requested model），
 *    立即强制刷新一次模型列表并自动重试，避免业务中断。
 */

const DATE_SUFFIX_RE = /^(.+?)-(\d{4}|\d{6}|\d{8})$/;
const VERSION_TOKEN_RE = /v\d+(?:\.\d+)*/gi;
const MODEL_ERROR_RE =
  /does not support the requested model|model.*not.*(found|supported|available)|unknown model|invalid model/i;

/** 默认北京时间（UTC+8）每天 04:00 同步一次 */
const DEFAULT_REFRESH_TIME = "04:00";
const DEFAULT_TZ_OFFSET_MINUTES = 8 * 60;
/** 强制刷新冷却时间，防止并发报错时打爆上游 /v1/models */
const FORCE_REFRESH_COOLDOWN_MS = 30_000;

export type ModelSyncState = {
  models: string[];
  lastSyncedAt: number;
  lastError: string | null;
  inFlight: Promise<string[]> | null;
  timer: ReturnType<typeof setTimeout> | null;
  started: boolean;
};

const g = globalThis as unknown as { __aiModelSync?: ModelSyncState };

function getState(): ModelSyncState {
  if (!g.__aiModelSync) {
    g.__aiModelSync = {
      models: [],
      lastSyncedAt: 0,
      lastError: null,
      inFlight: null,
      timer: null,
      started: false,
    };
  }
  return g.__aiModelSync;
}

function getBaseUrl() {
  return (process.env.AI_BASE_URL || "https://moonup.dev").replace(/\/+$/, "");
}

function getDefaultModel() {
  return process.env.AI_MODEL || "deepseek-v4.1-flash-1214";
}

/** 解析模型名：拆出系列前缀与尾部日期后缀（如 deepseek-v4.1-flash-1017 -> family=deepseek-v4.1-flash, date=1017） */
function parseModelName(id: string): { family: string; date: string | null } {
  const m = DATE_SUFFIX_RE.exec(id.trim());
  if (!m) return { family: id.trim(), date: null };
  return { family: m[1], date: m[2] };
}

/** 把 4 位 MMDD 映射到最接近当前时间的真实日期时间戳（跨年时 0115 晚于上年 1214） */
function dateSuffixScore(s: string, now: Date): number {
  if (s.length === 8) {
    const t = Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
    if (Number.isFinite(t)) return t;
  }
  if (s.length === 6) {
    const t = Date.UTC(2000 + Number(s.slice(0, 2)), Number(s.slice(2, 4)) - 1, Number(s.slice(4, 6)));
    if (Number.isFinite(t)) return t;
  }
  if (s.length === 4) {
    const mm = Number(s.slice(0, 2));
    const dd = Number(s.slice(2, 4));
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      const y = now.getUTCFullYear();
      const candidate = Date.UTC(y, mm - 1, dd);
      // 超过当前日期 45 天以上的 MMDD 视为上一年发布（例如 1 月看到 1214 是去年 12 月）
      return candidate > now.getTime() + 45 * 86_400_000 ? Date.UTC(y - 1, mm - 1, dd) : candidate;
    }
  }
  return Number(s) || 0;
}

/** 比较日期后缀（较新版本排前面，支持 4 位 MMDD 跨年比较） */
function compareDateDesc(a: string, b: string, now = new Date()): number {
  const diff = dateSuffixScore(b, now) - dateSuffixScore(a, now);
  if (diff !== 0) return diff;
  return b.localeCompare(a);
}

/** 去掉版本号做模糊系列匹配（兼容如 deepseek-v4.1-flash -> deepseek-v4.2-flash） */
function looseFamilyKey(family: string): string {
  return family.toLowerCase().replace(VERSION_TOKEN_RE, "v*");
}

/**
 * 从上游可用模型列表里挑出最匹配 preferred 的模型：
 * - 若 preferred 带日期后缀（如 deepseek-v4.1-flash-1017）：优先同系列最新日期版本（如 deepseek-v4.1-flash-1214）
 * - 若 preferred 不带日期后缀（如 deepseek-v4-pro）：优先精确匹配，其次同系列最新日期版本
 * - 若系列版本号也升级（如 v4.1 -> v4.2）：按去掉版本号后的系列名匹配最新日期版本
 * - 均不匹配时原样返回 preferred，避免误切到其他定位的模型
 */
export function pickBestModel(preferred: string, available: string[]): string {
  const target = preferred.trim();
  if (!target || available.length === 0) return target;

  const { family, date } = parseModelName(target);
  const familyLower = family.toLowerCase();
  const targetLower = target.toLowerCase();

  const exactCase = available.find((m) => m === target);
  const exactInsensitive = available.find((m) => m.toLowerCase() === targetLower);

  const sameFamilyDated = available
    .map((id) => ({ id, ...parseModelName(id) }))
    .filter((x) => x.date !== null && x.family.toLowerCase() === familyLower)
    .sort((a, b) => compareDateDesc(a.date!, b.date!));

  const sameFamilyExact =
    available.find((m) => m === family) ?? available.find((m) => m.toLowerCase() === familyLower);

  if (date !== null) {
    // 配置本身是带日期后缀的版本：始终跟进同系列最新日期版本
    if (sameFamilyDated.length > 0) return sameFamilyDated[0].id;
    if (exactCase) return exactCase;
    if (exactInsensitive) return exactInsensitive;
    if (sameFamilyExact) return sameFamilyExact;
  } else {
    // 配置不带日期后缀：先尊重精确匹配，再退回同系列最新日期版本
    if (exactCase) return exactCase;
    if (exactInsensitive) return exactInsensitive;
    if (sameFamilyDated.length > 0) return sameFamilyDated[0].id;
  }

  // 同系列前缀匹配
  const prefixMatch = available.find((m) => m.toLowerCase().startsWith(`${familyLower}-`));
  if (prefixMatch) return prefixMatch;

  // 兼容小版本号升级（如 deepseek-v4.1-flash -> deepseek-v4.2-flash-0115）
  const looseTarget = looseFamilyKey(family);
  if (looseTarget !== familyLower) {
    const looseDated = available
      .map((id) => ({ id, ...parseModelName(id) }))
      .filter((x) => x.date !== null && looseFamilyKey(x.family) === looseTarget)
      .sort((a, b) => compareDateDesc(a.date!, b.date!) || b.id.localeCompare(a.id));
    if (looseDated.length > 0) return looseDated[0].id;

    const looseExact = available.find((m) => looseFamilyKey(parseModelName(m).family) === looseTarget);
    if (looseExact) return looseExact;
  }

  return target;
}

/** 判断上游错误是否是「模型不存在 / 当前分组不支持该模型」 */
export function isModelUnsupportedError(status: number, body: string): boolean {
  if (status !== 400 && status !== 403 && status !== 404) return false;
  return MODEL_ERROR_RE.test(body);
}

/** 解析 HH:MM 格式，非法时回退到 04:00 */
export function parseRefreshTime(value?: string): { hour: number; minute: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec((value || DEFAULT_REFRESH_TIME).trim());
  if (!m) return { hour: 4, minute: 0 };
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return { hour: 4, minute: 0 };
  return { hour, minute };
}

/** 计算距离下一次固定刷新时间点还有多少毫秒（默认按 UTC+8 计算） */
export function msUntilNextRefresh(
  now: Date = new Date(),
  refreshTime: string = process.env.AI_MODEL_REFRESH_TIME || DEFAULT_REFRESH_TIME,
  tzOffsetMinutes: number = DEFAULT_TZ_OFFSET_MINUTES,
): number {
  const { hour, minute } = parseRefreshTime(refreshTime);
  const offsetMs = tzOffsetMinutes * 60_000;
  const shiftedNow = new Date(now.getTime() + offsetMs);
  const nextShifted = Date.UTC(
    shiftedNow.getUTCFullYear(),
    shiftedNow.getUTCMonth(),
    shiftedNow.getUTCDate(),
    hour,
    minute,
    0,
    0,
  );
  let delay = nextShifted - shiftedNow.getTime();
  if (delay <= 1000) {
    delay += 24 * 60 * 60_000;
  }
  return delay;
}

/** 拉取上游 /v1/models 并更新缓存；并发调用会复用同一次请求 */
export async function refreshUpstreamModels(
  reason: string,
  opts?: { force?: boolean },
): Promise<string[]> {
  const apiKey = process.env.AI_API_KEY;
  const state = getState();
  if (!apiKey) return state.models;

  if (state.inFlight) return state.inFlight;
  if (opts?.force && state.lastSyncedAt > 0 && Date.now() - state.lastSyncedAt < FORCE_REFRESH_COOLDOWN_MS) {
    return state.models;
  }

  const run = (async () => {
    const prevDefault = state.models.length ? pickBestModel(getDefaultModel(), state.models) : getDefaultModel();
    try {
      const res = await fetch(`${getBaseUrl()}/v1/models`, {
        method: "GET",
        headers: { authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${text.replace(/\s+/g, " ").slice(0, 120)}`.trim());
      }
      const json = (await res.json()) as { data?: { id?: string }[] };
      const ids = (json.data ?? [])
        .map((m) => (typeof m?.id === "string" ? m.id.trim() : ""))
        .filter(Boolean);
      if (ids.length === 0) throw new Error("上游返回空模型列表");

      state.models = ids;
      state.lastSyncedAt = Date.now();
      state.lastError = null;

      const nextDefault = pickBestModel(getDefaultModel(), ids);
      if (nextDefault !== prevDefault) {
        console.log(`[ai-model] (${reason}) 模型已更新：${prevDefault} -> ${nextDefault}（共 ${ids.length} 个可用模型）`);
      } else {
        console.log(`[ai-model] (${reason}) 已同步上游模型，当前使用：${nextDefault}（共 ${ids.length} 个可用模型）`);
      }
      return ids;
    } catch (e) {
      state.lastError = e instanceof Error ? e.message : String(e);
      console.warn(`[ai-model] (${reason}) 同步上游模型失败：${state.lastError}`);
      return state.models;
    } finally {
      state.inFlight = null;
    }
  })();

  state.inFlight = run;
  return run;
}

/** 解析实际要发给上游的模型 ID；若尚未同步过，会先拉取一次 */
export async function resolveAiModel(preferred?: string): Promise<string> {
  const target = (preferred || getDefaultModel()).trim();
  const state = getState();
  if (state.lastSyncedAt === 0 && process.env.AI_API_KEY) {
    await refreshUpstreamModels("init");
  }
  return pickBestModel(target, state.models);
}

/** 启动每日固定时间同步任务（在 src/instrumentation.ts 中注册） */
export function startAiModelScheduler() {
  if (process.env.AI_MODEL_AUTO_SYNC === "0") return;
  const state = getState();
  if (state.started) return;
  state.started = true;

  const refreshTime = process.env.AI_MODEL_REFRESH_TIME || DEFAULT_REFRESH_TIME;

  const scheduleNext = () => {
    const delay = msUntilNextRefresh(new Date(), refreshTime);
    const nextAt = new Date(Date.now() + delay).toISOString();
    console.log(`[ai-model] 下次定时同步上游模型时间：${nextAt}（每日 ${refreshTime} UTC+8）`);
    state.timer = setTimeout(async () => {
      await refreshUpstreamModels("daily-schedule");
      scheduleNext();
    }, delay);
    state.timer.unref?.();
  };

  // 启动时立即同步一次（不阻塞启动），并排好每日固定时间同步
  if (process.env.AI_API_KEY) {
    void refreshUpstreamModels("startup");
  }
  scheduleNext();
}
