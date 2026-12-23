import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { buildCarcrmSkillMd, CARCRM_VERSION } from "../../../src/lib/carcrm-skill";

type Config = {
  url?: string;
  token?: string;
};

type ParsedArgs = {
  positionals: string[];
  flags: Record<string, string | boolean>;
};

const CONFIG_DIR = path.join(homedir(), ".carcrm");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");

const EXIT = {
  OK: 0,
  BAD_ARGS: 2,
  AUTH: 3,
  CONFIRM: 4,
  NETWORK: 5,
} as const;

function loadConfig(): Config {
  try {
    if (!existsSync(CONFIG_FILE)) return {};
    return JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as Config;
  } catch {
    return {};
  }
}

function saveConfig(cfg: Config) {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(CONFIG_FILE, 0o600);
  } catch {}
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (cur.startsWith("--")) {
      const body = cur.slice(2);
      const eq = body.indexOf("=");
      if (eq >= 0) {
        flags[body.slice(0, eq)] = body.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[body] = next;
          i++;
        } else {
          flags[body] = true;
        }
      }
    } else if (cur === "-h") {
      flags.help = true;
    } else if (cur === "-v") {
      flags.version = true;
    } else if (cur === "-j") {
      flags.json = true;
    } else {
      positionals.push(cur);
    }
  }
  return { positionals, flags };
}

function toCamel(k: string): string {
  return k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

function flagStr(flags: Record<string, string | boolean>, ...names: string[]): string | undefined {
  for (const n of names) {
    const v = flags[n];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return undefined;
}

function flagBool(flags: Record<string, string | boolean>, ...names: string[]): boolean | undefined {
  for (const n of names) {
    const v = flags[n];
    if (v === true) return true;
    if (typeof v === "string") {
      if (v === "true" || v === "1" || v === "yes") return true;
      if (v === "false" || v === "0" || v === "no") return false;
    }
  }
  return undefined;
}

const RESERVED_FLAGS = new Set(["json", "dry-run", "confirm-token", "url", "token", "json-params", "help", "version", "pretty"]);

/** 把 CLI 剩余 flag 自动转成 camelCase 参数对象，并合并 --json-params */
function extractParams(flags: Record<string, string | boolean>, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const rawJson = flagStr(flags, "json-params");
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      if (parsed && typeof parsed === "object") Object.assign(out, parsed);
    } catch {
      throw new CliError("--json-params 不是合法 JSON", EXIT.BAD_ARGS);
    }
  }
  for (const [k, v] of Object.entries(flags)) {
    if (RESERVED_FLAGS.has(k)) continue;
    out[toCamel(k)] = v;
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined && v !== null && v !== "") out[k] = v;
  }
  return out;
}

class CliError extends Error {
  code: number;
  payload?: unknown;
  constructor(message: string, code: number, payload?: unknown) {
    super(message);
    this.code = code;
    this.payload = payload;
  }
}

function getConn(flags: Record<string, string | boolean>): { url: string; token: string } {
  const cfg = loadConfig();
  const url = (flagStr(flags, "url") || process.env.CARCRM_URL || cfg.url || "https://crm.caraicrm.com").replace(/\/+$/, "");
  const token = (flagStr(flags, "token") || process.env.CARCRM_TOKEN || cfg.token || "").trim();
  if (!token) {
    throw new CliError("尚未登录。请先执行：carcrm login --url https://crm.caraicrm.com --token <你的访问令牌>", EXIT.AUTH);
  }
  return { url, token };
}

function isJsonMode(flags: Record<string, string | boolean>): boolean {
  if (flags.json === true) return true;
  if (flags.pretty === true) return false;
  return !process.stdout.isTTY;
}

function printOutput(data: unknown, flags: Record<string, string | boolean>) {
  if (isJsonMode(flags)) {
    process.stdout.write(JSON.stringify(data, null, 2) + "\n");
    return;
  }
  // 人类终端友好格式
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.ok === true) {
      console.log(`✓ ${obj.message}`);
      if (typeof obj.href === "string") console.log(`  链接: ${obj.href}`);
      if (typeof obj.entityId === "string") console.log(`  ID: ${obj.entityId}`);
      return;
    }
  }
  console.log(JSON.stringify(data, null, 2));
}

async function apiFetch(
  conn: { url: string; token: string },
  pathname: string,
  init: RequestInit = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetch(`${conn.url}${pathname}`, {
      ...init,
      headers: {
        authorization: `Bearer ${conn.token}`,
        ...(init.body && !(init.body instanceof Uint8Array) ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch (e) {
    throw new CliError(`无法连接到 ${conn.url}：${e instanceof Error ? e.message : String(e)}`, EXIT.NETWORK);
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { ok: res.ok, raw: text.slice(0, 500) };
  }
  return { status: res.status, data };
}

async function callQuery(conn: { url: string; token: string }, query: string, params: Record<string, unknown>) {
  const { status, data } = await apiFetch(conn, "/api/v1/query", {
    method: "POST",
    body: JSON.stringify({ query, params }),
  });
  if (status === 401 || status === 403) throw new CliError(String(data.message || "权限不足或登录失效"), EXIT.AUTH, data);
  if (status >= 500) throw new CliError(String(data.message || `服务器错误 HTTP ${status}`), EXIT.NETWORK, data);
  if (status >= 400 || data.ok === false) throw new CliError(String(data.message || "查询失败"), EXIT.BAD_ARGS, data);
  return data;
}

async function promptInteractiveConfirm(preview: { title?: string; fields?: { label: string; value: string }[] }, risk: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    console.error("\n========================================");
    console.error(risk === "danger" ? "⚠️  高风险删除操作（不可恢复）" : "⚠️  对外发送操作（发出后无法撤回）");
    if (preview.title) console.error(`操作：${preview.title}`);
    for (const f of preview.fields ?? []) {
      console.error(`  ${f.label}：${f.value}`);
    }
    console.error("========================================");
    const ans = (await rl.question("请输入 yes 确认执行（直接回车取消）: ")).trim().toLowerCase();
    return ans === "yes" || ans === "y";
  } finally {
    rl.close();
  }
}

async function callAction(
  conn: { url: string; token: string },
  flags: Record<string, string | boolean>,
  action: string,
  params: Record<string, unknown>,
) {
  const dryRun = flagBool(flags, "dry-run") === true;
  let confirmToken = flagStr(flags, "confirm-token");

  for (let round = 0; round < 2; round++) {
    const { status, data } = await apiFetch(conn, "/api/v1/action", {
      method: "POST",
      body: JSON.stringify({ action, params, dryRun, ...(confirmToken ? { confirmToken } : {}) }),
    });

    if (status === 409 && data.needsConfirmation === true) {
      const canPrompt = process.stdin.isTTY && process.stderr.isTTY && !isJsonMode(flags) && round === 0;
      if (canPrompt && typeof data.confirmToken === "string") {
        const preview = (data.preview ?? {}) as { title?: string; fields?: { label: string; value: string }[] };
        const agreed = await promptInteractiveConfirm(preview, String(data.risk ?? "outward"));
        if (!agreed) {
          throw new CliError("已取消操作", EXIT.CONFIRM, { ok: false, cancelled: true });
        }
        confirmToken = data.confirmToken;
        continue;
      }
      // Agent / 非交互模式：直接输出含 confirmToken 的结构化 JSON 并以退出码 4 结束
      throw new CliError(String(data.message || "需要二次确认"), EXIT.CONFIRM, data);
    }

    if (status === 401 || status === 403) throw new CliError(String(data.message || "权限不足或令牌无效"), EXIT.AUTH, data);
    if (status >= 500) throw new CliError(String(data.message || `服务器错误 HTTP ${status}`), EXIT.NETWORK, data);
    if (status >= 400 || data.ok === false) throw new CliError(String(data.message || "执行失败"), EXIT.BAD_ARGS, data);
    return data;
  }
  throw new CliError("确认重试次数超出上限", EXIT.CONFIRM);
}

const EXT_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".pdf": "application/pdf",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".md": "text/markdown",
};

function mimeOfFile(filePath: string): string {
  return EXT_MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

async function uploadMediaLocal(conn: { url: string; token: string }, filePath: string): Promise<string> {
  if (!existsSync(filePath)) throw new CliError(`找不到本地文件：${filePath}`, EXIT.BAD_ARGS);
  const buf = readFileSync(filePath);
  const fileName = path.basename(filePath);
  const { status, data } = await apiFetch(conn, "/api/upload", {
    method: "POST",
    headers: {
      "content-type": mimeOfFile(filePath),
      "content-length": String(buf.length),
      "x-file-name": encodeURIComponent(fileName),
    },
    body: buf,
  });
  if (status >= 400 || typeof data.url !== "string") {
    throw new CliError(String(data.error || data.message || "图片上传失败"), status === 401 ? EXIT.AUTH : EXIT.BAD_ARGS, data);
  }
  return data.url;
}

async function uploadCrmDocLocal(
  conn: { url: string; token: string },
  filePath: string,
  opts: { customerId?: string; category?: string },
) {
  if (!existsSync(filePath)) throw new CliError(`找不到本地文件：${filePath}`, EXIT.BAD_ARGS);
  const buf = readFileSync(filePath);
  const fileName = path.basename(filePath);
  const headers: Record<string, string> = {
    "content-type": mimeOfFile(filePath),
    "content-length": String(buf.length),
    "x-file-name": encodeURIComponent(fileName),
  };
  if (opts.customerId) headers["x-customer-id"] = opts.customerId;
  if (opts.category) headers["x-category"] = opts.category;
  const { status, data } = await apiFetch(conn, "/api/upload/file", { method: "POST", headers, body: buf });
  if (status >= 400 || typeof data.id !== "string") {
    throw new CliError(String(data.error || data.message || "文件上传失败"), status === 401 ? EXIT.AUTH : EXIT.BAD_ARGS, data);
  }
  return { ok: true, file: data };
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks).toString("utf8");
}

function helpText(): string {
  return `carcrm v${CARCRM_VERSION} — 车车外贸 CRM CLI（支持人类终端与 WorkBuddy / Claude Code / Codex / GPT）

用法：
  carcrm <命令> [子命令] [参数] [选项]

认证与基础：
  login --url <地址> --token <cc_pat_...>    保存并验证访问令牌
  logout                                    清除本地令牌
  me | whoami                               查看当前登录账号、权限与令牌策略
  context                                   获取企业配置、客户状态/分组、商机阶段与成员名单
  search <关键词>                           全局搜索客户、联系人、同事与 WhatsApp 会话
  capabilities                              查看服务端开放的全部 query 与 action 目录
  skill [--install] [--dir <目录>]          输出或安装外部 Agent 专用的 SKILL.md

核心业务命令：
  customers  list|get|create|update|grade|avatar|followup|claim|transfer|release|duplicates|research|delete
  contacts   save|delete
  leads      list|create|update|status|convert|delete|claim|assign|unassign|batch-status|batch-convert|batch-meta|batch-delete|rules|rules-set|rescan
  opps       list|create|update|move|delete
  quotes     list|get|create|status|delete
  orders     list|get|status|delete
  shipments  list|save|status
  payments   list|add
  products   list|create|update|delete
  tasks      list|create|done|snooze|delete
  mail       list|read|send|done
  wa         chats|read|send|send-quote|send-product|send-form|send-file
  inbox      list|reply
  marketing  list|enroll|status
  files      list|read|upload|update|delete|save-attachment
  docs       list
  approvals  list|review
  metrics    query|team
  memory     list|add|update|forget
  profile    update|avatar

批量与通用直调：
  batch      --file <batch.json> | --stdin  按顺序批量执行多项操作
  query      <queryName> [--json-params '{}']
  action     <actionKind> [--json-params '{}']

通用选项：
  --json                                    强制输出纯 JSON（管道/Agent 模式默认开启）
  --pretty                                  强制人类友好格式输出
  --dry-run                                 写操作仅预演不真正执行
  --confirm-token <cc_cfm_...>              高风险操作（外发 / 删除）的二次确认令牌
  --url <URL> / --token <TOKEN>             临时覆盖本地配置（也可设 CARCRM_URL / CARCRM_TOKEN）
`;
}

async function run() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  if (flags.version) {
    console.log(`carcrm ${CARCRM_VERSION}`);
    return;
  }
  const [cmd, sub, ...rest] = positionals;
  if (!cmd || flags.help || cmd === "help") {
    console.log(helpText());
    return;
  }

  // ── 无需鉴权的命令 ──
  if (cmd === "logout") {
    saveConfig({});
    printOutput({ ok: true, message: "已清除本地登录凭证" }, flags);
    return;
  }

  if (cmd === "skill") {
    const cfg = loadConfig();
    const baseUrl = (flagStr(flags, "url") || process.env.CARCRM_URL || cfg.url || "https://crm.caraicrm.com").replace(/\/+$/, "");
    const md = buildCarcrmSkillMd(baseUrl);
    if (flagBool(flags, "install") || flagStr(flags, "dir")) {
      const targetDir = flagStr(flags, "dir") || path.join(homedir(), ".agents", "skills", "carcrm");
      mkdirSync(targetDir, { recursive: true });
      const file = path.join(targetDir, "SKILL.md");
      writeFileSync(file, md, "utf8");
      printOutput({ ok: true, message: `已安装 Agent 技能文件到 ${file}`, path: file }, flags);
    } else {
      process.stdout.write(md);
    }
    return;
  }

  if (cmd === "login") {
    const cfg = loadConfig();
    let url = (flagStr(flags, "url") || process.env.CARCRM_URL || cfg.url || "https://crm.caraicrm.com").replace(/\/+$/, "");
    let token = flagStr(flags, "token") || process.env.CARCRM_TOKEN || "";
    if (!token && process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      try {
        const u = (await rl.question(`CRM 地址（默认 ${url}）: `)).trim();
        if (u) url = u.replace(/\/+$/, "");
        token = (await rl.question("访问令牌（cc_pat_...）: ")).trim();
      } finally {
        rl.close();
      }
    }
    if (!token) throw new CliError("请通过 --token 传入访问令牌（在 CRM「设置 → CLI 与 Agent 接入」创建）", EXIT.BAD_ARGS);
    const { status, data } = await apiFetch({ url, token }, "/api/v1/me");
    if (status !== 200 || data.ok === false) {
      throw new CliError(String(data.message || "令牌验证失败，请检查地址和令牌"), EXIT.AUTH, data);
    }
    saveConfig({ url, token });
    printOutput(
      {
        ok: true,
        message: `登录成功：${String(data.name ?? "")}（${String(data.tenantName ?? "")} · ${String(data.roleName ?? "")}）`,
        user: data,
        configFile: CONFIG_FILE,
      },
      flags,
    );
    return;
  }

  if (cmd === "capabilities") {
    const cfg = loadConfig();
    const url = (flagStr(flags, "url") || process.env.CARCRM_URL || cfg.url || "https://crm.caraicrm.com").replace(/\/+$/, "");
    const { data } = await apiFetch({ url, token: "" }, "/api/v1/capabilities");
    printOutput(data, flags);
    return;
  }

  // ── 需要令牌鉴权的业务命令 ──
  const conn = getConn(flags);

  // 基础与通用直调
  if (cmd === "me" || cmd === "whoami") return printOutput(await callQuery(conn, "me", {}), flags);
  if (cmd === "context") return printOutput(await callQuery(conn, "context", {}), flags);
  if (cmd === "search") {
    const q = [sub, ...rest].filter(Boolean).join(" ") || flagStr(flags, "query", "q") || "";
    return printOutput(await callQuery(conn, "search", { query: q }), flags);
  }
  if (cmd === "query") {
    if (!sub) throw new CliError("用法：carcrm query <queryName> [--json-params '{}']", EXIT.BAD_ARGS);
    return printOutput(await callQuery(conn, sub, extractParams(flags)), flags);
  }
  if (cmd === "action") {
    if (!sub) throw new CliError("用法：carcrm action <actionKind> [--json-params '{}']", EXIT.BAD_ARGS);
    return printOutput(await callAction(conn, flags, sub, extractParams(flags)), flags);
  }

  // 批量顺序执行（适合多张名片 / 多条记录）
  if (cmd === "batch") {
    const filePath = flagStr(flags, "file");
    const raw = filePath ? readFileSync(filePath, "utf8") : await readStdinText();
    let tasks: { action?: string; params?: Record<string, unknown> }[];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) throw new Error("not array");
      tasks = parsed;
    } catch {
      throw new CliError("批量输入必须是 JSON 数组：[{ \"action\": \"create_customer\", \"params\": {...} }]", EXIT.BAD_ARGS);
    }
    const results: unknown[] = [];
    for (let i = 0; i < tasks.length; i++) {
      const item = tasks[i];
      if (!item?.action) {
        results.push({ index: i, ok: false, message: "缺少 action" });
        continue;
      }
      try {
        const res = await callAction(conn, flags, item.action, item.params ?? {});
        results.push({ index: i, ...res });
      } catch (e) {
        if (e instanceof CliError && e.code === EXIT.CONFIRM) {
          throw new CliError(`第 ${i + 1} 项「${item.action}」需要二次确认`, EXIT.CONFIRM, {
            completed: results,
            stoppedAt: i,
            confirmation: e.payload,
          });
        }
        results.push({ index: i, ok: false, message: e instanceof Error ? e.message : "失败" });
      }
    }
    return printOutput({ ok: true, total: tasks.length, results }, flags);
  }

  // ── 客户管理 ──
  if (cmd === "customers" || cmd === "customer") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "customers.list", extractParams(flags)), flags);
    if (sub === "get") return printOutput(await callQuery(conn, "customers.get", extractParams(flags, { customerId: rest[0] })), flags);
    if (sub === "duplicates") return printOutput(await callQuery(conn, "customers.duplicates", extractParams(flags)), flags);
    if (sub === "create") return printOutput(await callAction(conn, flags, "create_customer", extractParams(flags)), flags);
    if (sub === "update") return printOutput(await callAction(conn, flags, "update_customer", extractParams(flags, { customerId: rest[0] })), flags);
    if (sub === "grade") return printOutput(await callAction(conn, flags, "set_customer_grade", extractParams(flags, { customerId: rest[0] })), flags);
    if (sub === "avatar") {
      const customerId = rest[0] || flagStr(flags, "customer-id");
      const filePath = flagStr(flags, "file");
      const preset = flagStr(flags, "preset");
      const clear = flagBool(flags, "clear") === true;
      let avatarUrl = flagStr(flags, "avatar-url");
      if (filePath) avatarUrl = await uploadMediaLocal(conn, filePath);
      else if (preset) avatarUrl = preset.startsWith("preset:") ? preset : `preset:${preset}`;
      else if (clear) avatarUrl = "";
      if (avatarUrl === undefined) {
        throw new CliError("请指定 --file <本地图片>、--preset <风格>、--avatar-url <URL> 或 --clear", EXIT.BAD_ARGS);
      }
      return printOutput(await callAction(conn, flags, "set_customer_avatar", { customerId, avatarUrl }), flags);
    }
    if (sub === "followup") return printOutput(await callAction(conn, flags, "add_followup", extractParams(flags, { customerId: rest[0] })), flags);
    if (sub === "claim") return printOutput(await callAction(conn, flags, "claim_customers", extractParams(flags, { customerIds: rest[0] })), flags);
    if (sub === "transfer") {
      const to = flagStr(flags, "to", "to-user", "to-user-id");
      return printOutput(await callAction(conn, flags, "transfer_customer", extractParams(flags, { customerIds: rest[0], toUserId: to })), flags);
    }
    if (sub === "release") return printOutput(await callAction(conn, flags, "release_customer", extractParams(flags, { customerIds: rest[0] })), flags);
    if (sub === "research") return printOutput(await callAction(conn, flags, "research_company", extractParams(flags, { customerId: rest[0] })), flags);
    if (sub === "delete") return printOutput(await callAction(conn, flags, "delete_customer", extractParams(flags, { customerId: rest[0] })), flags);
  }

  // ── 联系人 ──
  if (cmd === "contacts" || cmd === "contact") {
    if (sub === "save" || sub === "create" || sub === "update") {
      const primary = flagBool(flags, "primary", "is-primary");
      return printOutput(await callAction(conn, flags, "save_contact", extractParams(flags, primary !== undefined ? { isPrimary: primary } : {})), flags);
    }
    if (sub === "delete") return printOutput(await callAction(conn, flags, "delete_contact", extractParams(flags, { contactId: rest[0] })), flags);
  }

  // ── 线索 / 询盘（含入池规则与批量管理） ──
  if (cmd === "leads" || cmd === "lead") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "leads.list", extractParams(flags)), flags);
    if (sub === "rules") return printOutput(await callQuery(conn, "leads.rules", {}), flags);
    if (sub === "rules-set") {
      const params = extractParams(flags);
      const splitArr = (v: unknown) =>
        Array.isArray(v)
          ? v
          : typeof v === "string"
            ? v
                .split(/[,，;\n]+/)
                .map((x) => x.trim())
                .filter(Boolean)
            : undefined;
      for (const k of ["allowedMailboxIds", "mailIntents", "includeKeywords", "excludeKeywords", "excludeDomains", "allowedCountries"]) {
        if (k in params) params[k] = splitArr(params[k]);
      }
      for (const k of ["mailEnabled", "formEnabled", "excludeFreeMail"]) {
        if (typeof params[k] === "string") params[k] = params[k] === "true" || params[k] === "1";
      }
      return printOutput(await callAction(conn, flags, "update_lead_intake_rules", params), flags);
    }
    if (sub === "rescan") return printOutput(await callAction(conn, flags, "rescan_mail_leads", extractParams(flags)), flags);
    if (sub === "create") {
      const p = extractParams(flags);
      if (p.company && !p.companyName) p.companyName = p.company;
      if (p.contact && !p.contactName) p.contactName = p.contact;
      return printOutput(await callAction(conn, flags, "create_lead", p), flags);
    }
    if (sub === "update") return printOutput(await callAction(conn, flags, "update_lead", extractParams(flags, { leadId: rest[0] })), flags);
    if (sub === "status") return printOutput(await callAction(conn, flags, "set_lead_status", extractParams(flags, { leadId: rest[0] })), flags);
    if (sub === "convert") return printOutput(await callAction(conn, flags, "convert_lead", extractParams(flags, { leadId: rest[0] })), flags);
    if (sub === "delete") return printOutput(await callAction(conn, flags, "delete_lead", extractParams(flags, { leadId: rest[0] })), flags);
    if (sub === "claim") return printOutput(await callAction(conn, flags, "claim_leads", extractParams(flags, { leadIds: rest[0] })), flags);
    if (sub === "assign") {
      const to = flagStr(flags, "to", "to-user", "to-user-id");
      return printOutput(await callAction(conn, flags, "assign_leads", extractParams(flags, { leadIds: rest[0], toUserId: to })), flags);
    }
    if (sub === "unassign") return printOutput(await callAction(conn, flags, "unassign_leads", extractParams(flags, { leadIds: rest[0] })), flags);
    if (sub === "batch-status") return printOutput(await callAction(conn, flags, "batch_set_lead_status", extractParams(flags, { leadIds: rest[0] })), flags);
    if (sub === "batch-convert") return printOutput(await callAction(conn, flags, "batch_convert_leads", extractParams(flags, { leadIds: rest[0] })), flags);
    if (sub === "batch-meta") return printOutput(await callAction(conn, flags, "batch_update_leads_meta", extractParams(flags, { leadIds: rest[0] })), flags);
    if (sub === "batch-delete") return printOutput(await callAction(conn, flags, "batch_delete_leads", extractParams(flags, { leadIds: rest[0] })), flags);
  }

  // ── 商机 / 报价单 / 订单 / 物流 / 回款 / 产品 ──
  if (cmd === "opps" || cmd === "opportunities") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "opportunities.list", extractParams(flags)), flags);
    if (sub === "create") return printOutput(await callAction(conn, flags, "create_opportunity", extractParams(flags)), flags);
    if (sub === "update") return printOutput(await callAction(conn, flags, "update_opportunity", extractParams(flags, { opportunityId: rest[0] })), flags);
    if (sub === "move") return printOutput(await callAction(conn, flags, "move_opportunity", extractParams(flags, { opportunityId: rest[0] })), flags);
    if (sub === "delete") return printOutput(await callAction(conn, flags, "delete_opportunity", extractParams(flags, { opportunityId: rest[0] })), flags);
  }
  if (cmd === "quotes" || cmd === "quotations") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "quotations.list", extractParams(flags)), flags);
    if (sub === "get") return printOutput(await callQuery(conn, "quotations.get", extractParams(flags, { quotationId: rest[0] })), flags);
    if (sub === "create") {
      const p = extractParams(flags);
      if (typeof p.items === "string") {
        try {
          p.items = JSON.parse(p.items);
        } catch {
          throw new CliError("--items 必须是 JSON 数组", EXIT.BAD_ARGS);
        }
      }
      return printOutput(await callAction(conn, flags, "create_quotation", p), flags);
    }
    if (sub === "status") return printOutput(await callAction(conn, flags, "set_quotation_status", extractParams(flags, { quotationId: rest[0] })), flags);
    if (sub === "delete") return printOutput(await callAction(conn, flags, "delete_quotation", extractParams(flags, { quotationId: rest[0] })), flags);
  }
  if (cmd === "orders" || cmd === "order") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "orders.list", extractParams(flags)), flags);
    if (sub === "get") return printOutput(await callQuery(conn, "orders.get", extractParams(flags, { orderId: rest[0] })), flags);
    if (sub === "status") return printOutput(await callAction(conn, flags, "set_order_status", extractParams(flags, { orderId: rest[0] })), flags);
    if (sub === "delete") return printOutput(await callAction(conn, flags, "delete_order", extractParams(flags, { orderId: rest[0] })), flags);
  }
  if (cmd === "shipments" || cmd === "shipment") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "shipments.list", extractParams(flags)), flags);
    if (sub === "save" || sub === "create") return printOutput(await callAction(conn, flags, "save_shipment", extractParams(flags)), flags);
    if (sub === "status") return printOutput(await callAction(conn, flags, "set_shipment_status", extractParams(flags, { shipmentId: rest[0] })), flags);
  }
  if (cmd === "payments" || cmd === "payment") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "payments.list", extractParams(flags)), flags);
    if (sub === "add" || sub === "record") return printOutput(await callAction(conn, flags, "record_payment", extractParams(flags)), flags);
  }
  if (cmd === "products" || cmd === "product") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "products.list", extractParams(flags)), flags);
    if (sub === "create") return printOutput(await callAction(conn, flags, "create_product", extractParams(flags)), flags);
    if (sub === "update") return printOutput(await callAction(conn, flags, "update_product", extractParams(flags, { productId: rest[0] })), flags);
    if (sub === "delete") return printOutput(await callAction(conn, flags, "delete_product", extractParams(flags, { productId: rest[0] })), flags);
  }

  // ── 日程、邮件、WhatsApp、社媒、营销、文件、单据、审批、统计、记忆、个人资料 ──
  if (cmd === "tasks" || cmd === "task") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "tasks.list", extractParams(flags)), flags);
    if (sub === "create" || sub === "add") return printOutput(await callAction(conn, flags, "create_task", extractParams(flags)), flags);
    if (sub === "done" || sub === "complete") return printOutput(await callAction(conn, flags, "complete_task", extractParams(flags, { taskId: rest[0] })), flags);
    if (sub === "snooze") return printOutput(await callAction(conn, flags, "snooze_task", extractParams(flags, { taskId: rest[0] })), flags);
    if (sub === "delete") return printOutput(await callAction(conn, flags, "delete_task", extractParams(flags, { taskId: rest[0] })), flags);
  }
  if (cmd === "mail") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "mail.list", extractParams(flags)), flags);
    if (sub === "read") return printOutput(await callQuery(conn, "mail.read", extractParams(flags, { mailId: rest[0] })), flags);
    if (sub === "send") return printOutput(await callAction(conn, flags, "send_email", extractParams(flags)), flags);
    if (sub === "done") return printOutput(await callAction(conn, flags, "mark_mail_done", extractParams(flags, { mailId: rest[0] })), flags);
  }
  if (cmd === "wa" || cmd === "whatsapp") {
    if (!sub || sub === "chats" || sub === "list") return printOutput(await callQuery(conn, "whatsapp.chats", extractParams(flags)), flags);
    if (sub === "read") return printOutput(await callQuery(conn, "whatsapp.read", extractParams(flags, { chatId: rest[0] })), flags);
    if (sub === "send") return printOutput(await callAction(conn, flags, "send_whatsapp", extractParams(flags, { chatId: rest[0] })), flags);
    if (sub === "send-quote") return printOutput(await callAction(conn, flags, "send_quotation", extractParams(flags, { chatId: rest[0] })), flags);
    if (sub === "send-product") return printOutput(await callAction(conn, flags, "send_product", extractParams(flags, { chatId: rest[0] })), flags);
    if (sub === "send-form") return printOutput(await callAction(conn, flags, "send_form", extractParams(flags, { chatId: rest[0] })), flags);
    if (sub === "send-file") return printOutput(await callAction(conn, flags, "send_file_whatsapp", extractParams(flags, { chatId: rest[0] })), flags);
  }
  if (cmd === "inbox") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "inbox.list", extractParams(flags)), flags);
    if (sub === "reply") return printOutput(await callAction(conn, flags, "reply_social_thread", extractParams(flags, { threadId: rest[0] })), flags);
  }
  if (cmd === "marketing") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "marketing.sequences", {}), flags);
    if (sub === "enroll") return printOutput(await callAction(conn, flags, "enroll_sequence", extractParams(flags, { sequenceId: rest[0] })), flags);
    if (sub === "status") return printOutput(await callAction(conn, flags, "set_sequence_status", extractParams(flags, { sequenceId: rest[0] })), flags);
  }
  if (cmd === "files" || cmd === "file") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "files.list", extractParams(flags)), flags);
    if (sub === "read") return printOutput(await callQuery(conn, "files.read", extractParams(flags, { fileId: rest[0] })), flags);
    if (sub === "upload") {
      const fp = rest[0] || flagStr(flags, "file");
      if (!fp) throw new CliError("用法：carcrm files upload <本地文件路径> [--customer-id <cid>] [--category <分类>]", EXIT.BAD_ARGS);
      const res = await uploadCrmDocLocal(conn, fp, {
        customerId: flagStr(flags, "customer-id"),
        category: flagStr(flags, "category"),
      });
      return printOutput(res, flags);
    }
    if (sub === "update") return printOutput(await callAction(conn, flags, "update_file", extractParams(flags, { fileId: rest[0] })), flags);
    if (sub === "delete") return printOutput(await callAction(conn, flags, "delete_file", extractParams(flags, { fileId: rest[0] })), flags);
    if (sub === "save-attachment") return printOutput(await callAction(conn, flags, "save_attachment", extractParams(flags)), flags);
  }
  if (cmd === "docs" || cmd === "trade-docs") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "trade_docs.list", extractParams(flags)), flags);
  }
  if (cmd === "approvals" || cmd === "approval") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "approvals.list", extractParams(flags)), flags);
    if (sub === "review") return printOutput(await callAction(conn, flags, "review_approval", extractParams(flags, { approvalId: rest[0] })), flags);
  }
  if (cmd === "metrics" || cmd === "metric") {
    if (sub === "team") return printOutput(await callQuery(conn, "metrics.team", extractParams(flags)), flags);
    return printOutput(await callQuery(conn, "metrics.query", extractParams(flags)), flags);
  }
  if (cmd === "memory" || cmd === "memories") {
    if (!sub || sub === "list") return printOutput(await callQuery(conn, "memories.list", extractParams(flags)), flags);
    if (sub === "add") return printOutput(await callAction(conn, flags, "memory_add", extractParams(flags)), flags);
    if (sub === "update") return printOutput(await callAction(conn, flags, "memory_update", extractParams(flags, { id: rest[0] })), flags);
    if (sub === "forget" || sub === "delete") return printOutput(await callAction(conn, flags, "memory_forget", extractParams(flags, { id: rest[0] })), flags);
  }
  if (cmd === "profile") {
    if (sub === "avatar") {
      const filePath = flagStr(flags, "file");
      const preset = flagStr(flags, "preset");
      const clear = flagBool(flags, "clear") === true;
      let avatarUrl = flagStr(flags, "avatar-url");
      if (filePath) avatarUrl = await uploadMediaLocal(conn, filePath);
      else if (preset) avatarUrl = preset.startsWith("preset:") ? preset : `preset:${preset}`;
      else if (clear) avatarUrl = "";
      if (avatarUrl === undefined) {
        throw new CliError("请指定 --file <本地图片>、--preset <风格>、--avatar-url <URL> 或 --clear", EXIT.BAD_ARGS);
      }
      return printOutput(await callAction(conn, flags, "update_profile", { avatarUrl }), flags);
    }
    return printOutput(await callAction(conn, flags, "update_profile", extractParams(flags)), flags);
  }

  throw new CliError(`未知命令：${[cmd, sub].filter(Boolean).join(" ")}。运行 carcrm --help 查看完整用法。`, EXIT.BAD_ARGS);
}

run().catch((e) => {
  const json = process.argv.includes("--json") || !process.stdout.isTTY;
  if (e instanceof CliError) {
    if (json) {
      const payload = e.payload ?? { ok: false, message: e.message, exitCode: e.code };
      process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
    } else {
      console.error(`✗ ${e.message}`);
    }
    process.exit(e.code);
  }
  if (json) {
    process.stdout.write(JSON.stringify({ ok: false, message: e instanceof Error ? e.message : String(e) }, null, 2) + "\n");
  } else {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
  }
  process.exit(EXIT.NETWORK);
});
