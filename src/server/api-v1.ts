import "server-only";
import { can, getCurrentUser, type CurrentUser } from "@/server/auth";
import { checkApiRateLimit } from "@/server/api-tokens";
import { prisma, tenantDb } from "@/server/db";
import { findDuplicates, getCustomerForUser } from "@/server/customers";
import { scopeOwnerIds } from "@/server/scope";
import { MetricError, queryMetric, teamSummary } from "@/server/metrics";
import { isDim, isMetric, isRange } from "@/lib/metrics";
import { countryName } from "@/lib/crm";
import { AI_ACTION_KINDS, isAiActionKind } from "@/lib/ai-actions";
import { DELETE_ACTION_KINDS, OUTWARD_ACTION_KINDS, issueConfirmToken, verifyConfirmToken } from "@/lib/cli-confirm";
import { prepareAction } from "@/server/canvas-actions";
import { runAiActionAction } from "@/app/(app)/dashboard/ai-actions";
import { listFilesTool, readFileTool } from "@/server/canvas-files";
import { forgetMemory, recallMemory, remember, updateMemory } from "@/server/ai-memory";
import { researchBrief, runResearch, startResearch } from "@/server/ai-research";
import {
  customerContext,
  getCrmWorkspaceContext,
  getLeadIntakeRulesTool,
  getOrderDetail,
  getQuotationDetail,
  listApprovals,
  listCustomers,
  listLeads,
  listMail,
  listOpportunities,
  listOrders,
  listPayments,
  listQuotations,
  listSequences,
  listShipments,
  listSocialThreads,
  listTasks,
  listTradeDocs,
  listWaChats,
  readMail,
  readWaChat,
  searchProducts,
} from "@/server/canvas-tools";

type P = Record<string, unknown>;
const str = (v: unknown, max = 500) => (v == null ? "" : String(v).trim().slice(0, max));

export function jsonOk(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

export function jsonErr(message: string, status = 400, extra?: Record<string, unknown>) {
  return Response.json({ ok: false, message, ...extra }, { status, headers: { "cache-control": "no-store" } });
}

/** 校验 Open API v1 鉴权（Bearer cc_pat_... 或登录态）与限流 */
export async function requireV1Auth(bucket: "read" | "write" | "outward" = "read"): Promise<{ user: CurrentUser } | { error: Response }> {
  const user = await getCurrentUser();
  if (!user) {
    return {
      error: jsonErr("未登录或访问令牌无效 / 已吊销 / 已过期，请重新执行 carcrm login 或检查 CRM_API_KEY", 401),
    };
  }
  if (user.apiToken) {
    const rl = checkApiRateLimit(user.apiToken.id, bucket);
    if (!rl.ok) {
      return {
        error: Response.json(
          { ok: false, message: `请求过于频繁，请 ${rl.retryAfterSec} 秒后重试`, retryAfterSec: rl.retryAfterSec },
          { status: 429, headers: { "retry-after": String(rl.retryAfterSec), "cache-control": "no-store" } },
        ),
      };
    }
  }
  return { user };
}

async function searchEntitiesV1(user: CurrentUser, raw: string) {
  const q = raw.trim().slice(0, 60);
  if (!q) return { error: "query 不能为空" };
  const has = { contains: q, mode: "insensitive" as const };
  const db = tenantDb(user.tenantId);
  const ids = await scopeOwnerIds(user);
  const owned = ids ? { ownerId: { in: ids } } : { ownerId: { not: null } };
  const canCustomers = can(user, "customer.view");
  const wa = can(user, "whatsapp.use") ? await prisma.waAccount.findUnique({ where: { userId: user.id }, select: { id: true } }) : null;
  const [customers, contacts, employees, chats] = await Promise.all([
    canCustomers
      ? db.customer.findMany({
          where: { ...owned, OR: [{ name: has }, { domain: has }] },
          select: { id: true, name: true, grade: true, country: true, owner: { select: { name: true } } },
          take: 10,
        })
      : [],
    canCustomers
      ? db.contact.findMany({
          where: { customer: owned, OR: [{ name: has }, { email: has }, { whatsapp: has }, { phone: has }] },
          select: { id: true, name: true, title: true, email: true, whatsapp: true, customer: { select: { id: true, name: true, country: true } } },
          take: 10,
        })
      : [],
    db.user.findMany({
      where: { status: "ACTIVE", OR: [{ name: has }, { email: has }] },
      select: { id: true, name: true, department: { select: { name: true } }, role: { select: { name: true } } },
      take: 10,
    }),
    wa
      ? db.waChat.findMany({
          where: { accountId: wa.id, OR: [{ name: has }, { phone: { contains: q.replace(/\D/g, "") || q } }, { customer: { name: has } }] },
          select: { id: true, name: true, phone: true, customer: { select: { id: true, name: true } } },
          orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
          take: 10,
        })
      : [],
  ]);
  return {
    customers: customers.map((c) => ({
      customerId: c.id,
      name: c.name,
      grade: c.grade,
      country: c.country ? countryName(c.country) : null,
      owner: c.owner?.name ?? null,
    })),
    contacts: contacts.map((c) => ({
      contactId: c.id,
      name: c.name,
      title: c.title,
      email: c.email,
      whatsapp: c.whatsapp,
      customerId: c.customer.id,
      company: c.customer.name,
    })),
    employees: employees.map((e) => ({
      userId: e.id,
      name: e.name,
      department: e.department?.name ?? null,
      role: e.role.name,
      isMe: e.id === user.id,
    })),
    whatsappChats: chats.map((c) => ({
      chatId: c.id,
      name: c.name || (c.phone ? `+${c.phone}` : null),
      customerId: c.customer?.id ?? null,
      company: c.customer?.name ?? null,
    })),
  };
}

export const V1_QUERIES = [
  "me",
  "context",
  "search",
  "customers.list",
  "customers.get",
  "customers.duplicates",
  "leads.list",
  "leads.rules",
  "opportunities.list",
  "quotations.list",
  "quotations.get",
  "orders.list",
  "orders.get",
  "shipments.list",
  "payments.list",
  "products.list",
  "tasks.list",
  "mail.list",
  "mail.read",
  "whatsapp.chats",
  "whatsapp.read",
  "inbox.list",
  "marketing.sequences",
  "files.list",
  "files.read",
  "trade_docs.list",
  "approvals.list",
  "metrics.query",
  "metrics.team",
  "memories.list",
] as const;

export type V1QueryName = (typeof V1_QUERIES)[number];

/** 统一只读查询分发器：继承当前用户角色、数据范围与多租户隔离 */
export async function runV1Query(user: CurrentUser, query: string, p: P = {}): Promise<{ ok: true; data: unknown } | { ok: false; message: string; status?: number }> {
  try {
    let data: unknown;
    switch (query) {
      case "me":
        data = {
          userId: user.id,
          name: user.name,
          email: user.email,
          avatarUrl: user.avatarUrl,
          tenantId: user.tenantId,
          tenantName: user.tenantName,
          timezone: user.timezone,
          roleName: user.roleName,
          dataScope: user.dataScope,
          isOwner: user.isOwner,
          permissions: user.permissions,
          token: user.apiToken
            ? {
                name: user.apiToken.name,
                prefix: user.apiToken.prefix,
                allowOutward: user.apiToken.allowOutward,
                allowDelete: user.apiToken.allowDelete,
              }
            : null,
        };
        break;
      case "context":
        data = await getCrmWorkspaceContext(user);
        break;
      case "search":
        data = await searchEntitiesV1(user, str(p.query ?? p.q, 80));
        break;
      case "customers.list":
        data = await listCustomers(user, {
          query: str(p.query ?? p.q, 80) || undefined,
          country: str(p.country, 4) || undefined,
          grade: str(p.grade, 4) || undefined,
          inPool: p.inPool === true || p.inPool === "true",
          idleDays: Number(p.idleDays) || undefined,
          minStar: Number(p.minStar) || undefined,
          sort: str(p.sort, 20) || undefined,
          limit: Number(p.limit) || undefined,
        });
        break;
      case "customers.get":
        data = await customerContext(user, str(p.customerId ?? p.id, 60));
        break;
      case "customers.duplicates":
        data = {
          duplicates: await findDuplicates(user, {
            name: str(p.name, 200) || undefined,
            website: str(p.website, 300) || undefined,
            email: str(p.email, 200) || undefined,
          }),
        };
        break;
      case "leads.list":
        data = await listLeads(user, {
          status: str(p.status, 20) || undefined,
          source: str(p.source, 100) || undefined,
          country: str(p.country, 4) || undefined,
          unassigned: p.unassigned === true || p.unassigned === "true",
          days: Number(p.days) || undefined,
          query: str(p.query ?? p.q, 80) || undefined,
          limit: Number(p.limit) || undefined,
        });
        break;
      case "leads.rules":
        data = await getLeadIntakeRulesTool(user);
        break;
      case "opportunities.list":
        data = await listOpportunities(user, {
          stage: str(p.stage, 20) || undefined,
          customerId: str(p.customerId, 60) || undefined,
        });
        break;
      case "quotations.list":
        data = await listQuotations(user, str(p.customerId, 60) || undefined);
        break;
      case "quotations.get":
        data = await getQuotationDetail(user, str(p.quotationId ?? p.id, 60));
        break;
      case "orders.list":
        data = await listOrders(user, {
          status: str(p.status, 30) || undefined,
          customerId: str(p.customerId, 60) || undefined,
          unpaid: p.unpaid === true || p.unpaid === "true",
        });
        break;
      case "orders.get":
        data = await getOrderDetail(user, str(p.orderId ?? p.id, 60));
        break;
      case "shipments.list":
        data = await listShipments(user, {
          orderId: str(p.orderId, 60) || undefined,
          status: str(p.status, 30) || undefined,
        });
        break;
      case "payments.list":
        data = await listPayments(user, { orderId: str(p.orderId, 60) || undefined });
        break;
      case "products.list":
        data = await searchProducts(user, str(p.query ?? p.q, 80));
        break;
      case "tasks.list":
        data = await listTasks(user, str(p.when, 20) || "week");
        break;
      case "mail.list":
        data = await listMail(user, {
          folder: str(p.folder, 20) || undefined,
          query: str(p.query ?? p.q, 80) || undefined,
          unread: p.unread === true || p.unread === "true",
          priority: str(p.priority, 20) || undefined,
          customerId: str(p.customerId, 60) || undefined,
          days: Number(p.days) || undefined,
        });
        break;
      case "mail.read":
        data = await readMail(user, str(p.mailId ?? p.id, 60));
        break;
      case "whatsapp.chats":
        data = await listWaChats(user, {
          query: str(p.query ?? p.q, 80) || undefined,
          unread: p.unread === true || p.unread === "true",
        });
        break;
      case "whatsapp.read":
        data = await readWaChat(user, str(p.chatId ?? p.id, 60), Number(p.limit) || 30);
        break;
      case "inbox.list":
        data = await listSocialThreads(user, {
          unread: p.unread === true || p.unread === "true",
          query: str(p.query ?? p.q, 80) || undefined,
        });
        break;
      case "marketing.sequences":
        data = await listSequences(user);
        break;
      case "files.list":
        data = await listFilesTool(user, {
          customerId: str(p.customerId, 60) || undefined,
          query: str(p.query ?? p.q, 80) || undefined,
          category: str(p.category, 40) || undefined,
        });
        break;
      case "files.read": {
        const images: { url: string; note: string }[] = [];
        const res = await readFileTool(user, p, images);
        data = images.length ? { ...(res as Record<string, unknown>), pageImageCount: images.length } : res;
        break;
      }
      case "trade_docs.list":
        data = await listTradeDocs(user, { query: str(p.query ?? p.q, 80) || undefined });
        break;
      case "approvals.list":
        data = await listApprovals(user, { status: str(p.status, 20) || undefined });
        break;
      case "metrics.query": {
        const metric = str(p.metric, 40);
        const by = str(p.by, 20) || "time";
        const range = str(p.range, 20) || "30d";
        if (!isMetric(metric) || !isDim(by) || !isRange(range)) {
          return { ok: false, message: "metric / by / range 参数无效", status: 400 };
        }
        const r = await queryMetric(user, metric, by, range);
        data = { title: r.title, unit: r.unit, total: r.total, points: r.points };
        break;
      }
      case "metrics.team": {
        const range = str(p.range, 20) || "month";
        data = await teamSummary(user, isRange(range) ? range : "month");
        break;
      }
      case "memories.list":
        data = await recallMemory(user, str(p.query ?? p.q, 80), str(p.customerId, 60) || undefined);
        break;
      default:
        return { ok: false, message: `未知查询：${query}，可选：${V1_QUERIES.join(", ")}`, status: 400 };
    }
    if (data && typeof data === "object" && "error" in data && typeof (data as { error?: unknown }).error === "string") {
      return { ok: false, message: (data as { error: string }).error, status: 400 };
    }
    return { ok: true, data };
  } catch (e) {
    if (e instanceof MetricError) return { ok: false, message: e.message, status: 403 };
    console.error("[api-v1:query]", query, e);
    return { ok: false, message: e instanceof Error ? e.message : "查询失败", status: 500 };
  }
}

/** 额外开放的非 ActionCard 写操作（记忆增改删、客户背调穿透） */
const EXTRA_ACTIONS = new Set(["memory_add", "memory_update", "memory_forget", "research_company"]);

/** 统一写操作执行器：参数预演、令牌安全策略校验、高风险操作强制 HMAC 二次确认 */
export async function runV1Action(
  user: CurrentUser,
  kind: string,
  rawParams: P = {},
  opts: { dryRun?: boolean; confirmToken?: string } = {},
): Promise<Response> {
  // 只读令牌禁止一切写入、删除、外发操作（含 EXTRA_ACTIONS）
  if (user.apiToken?.readonly) {
    return jsonErr("当前为只读访问令牌，禁止执行任何写入、删除或外发操作", 403, { readonly: true });
  }

  // 额外写能力：记忆与 AI 穿透
  if (EXTRA_ACTIONS.has(kind)) {
    const extraParams: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawParams)) {
      if (v != null) extraParams[k] = typeof v === "string" ? v : String(v);
    }
    const isExtraDelete = kind === "memory_forget";
    if (isExtraDelete && user.apiToken && !user.apiToken.allowDelete) {
      return jsonErr("当前访问令牌未开启「删除数据」权限，请在 CRM 设置 → CLI 与外部 Agent 接入中开启后再试", 403, { risk: "danger" });
    }
    if (opts.dryRun) {
      const confirmToken = issueConfirmToken({ userId: user.id, kind, params: extraParams });
      return jsonOk({
        ok: true,
        dryRun: true,
        action: kind,
        risk: isExtraDelete ? "danger" : "normal",
        needsConfirmation: isExtraDelete,
        preview: { title: kind, fields: Object.entries(extraParams).map(([label, value]) => ({ label, value })), params: extraParams },
        confirmToken,
        expiresInSeconds: 300,
      });
    }
    if (isExtraDelete) {
      if (!opts.confirmToken) {
        const confirmToken = issueConfirmToken({ userId: user.id, kind, params: extraParams });
        return jsonOk(
          {
            ok: false,
            needsConfirmation: true,
            action: kind,
            risk: "danger",
            message: "删除记忆需要二次确认，请向用户确认后携带 confirmToken 重新提交。",
            preview: { title: "删除 AI 记忆", fields: [{ label: "记忆 ID", value: extraParams.id ?? "" }], params: extraParams },
            confirmToken,
            expiresInSeconds: 300,
          },
          409,
        );
      }
      const verified = verifyConfirmToken(opts.confirmToken, { userId: user.id, kind, params: extraParams }, { consume: true });
      if (!verified.ok) {
        const freshToken = issueConfirmToken({ userId: user.id, kind, params: extraParams });
        return jsonOk(
          {
            ok: false,
            needsConfirmation: true,
            action: kind,
            risk: "danger",
            message: verified.reason,
            preview: { title: "删除 AI 记忆", fields: [{ label: "记忆 ID", value: extraParams.id ?? "" }], params: extraParams },
            confirmToken: freshToken,
            expiresInSeconds: 300,
          },
          409,
        );
      }
    }
    try {
      const memCtx = { user, outside: false, userText: str(rawParams.title ?? rawParams.content, 500) };
      if (kind === "memory_add") {
        const r = await remember(memCtx, {
          kind: str(rawParams.kind, 20) || "fact",
          title: str(rawParams.title, 200),
          content: str(rawParams.content, 2000) || undefined,
          scope: str(rawParams.scope, 20) || "me",
          customerId: str(rawParams.customerId, 60) || undefined,
          basis: "user_said",
          keywords: str(rawParams.keywords, 300) || undefined,
        });
        return "error" in r ? jsonErr(r.error, 400) : jsonOk({ ok: true, result: r });
      }
      if (kind === "memory_update") {
        const r = await updateMemory(memCtx, str(rawParams.id, 60), {
          title: str(rawParams.title, 200) || undefined,
          content: str(rawParams.content, 2000) || undefined,
          basis: "user_said",
        });
        return "error" in r ? jsonErr(r.error, 400) : jsonOk({ ok: true, result: r });
      }
      if (kind === "memory_forget") {
        const r = await forgetMemory(memCtx, str(rawParams.id, 60), "user_said");
        return "error" in r ? jsonErr(r.error, 400) : jsonOk({ ok: true, result: r });
      }
      if (kind === "research_company") {
        if (!can(user, "ai.use")) return jsonErr("没有使用 AI 穿透的权限", 403);
        const cid = str(rawParams.customerId, 60) || null;
        const custAccess = cid ? await getCustomerForUser(user, cid) : null;
        if (cid && !custAccess) return jsonErr("客户不存在或无权访问", 404);
        const r = await startResearch({
          tenantId: user.tenantId,
          userId: user.id,
          customerId: cid,
          query: str(rawParams.query, 200) || undefined,
        });
        if ("error" in r) return jsonErr(r.error, 400);
        if (!r.reused) await runResearch(r.id, { website: str(rawParams.website, 300), actor: user, canEditCustomer: custAccess?.access.edit ?? false });
        const row = await tenantDb(user.tenantId).aiResearch.findFirst({ where: { id: r.id } });
        return jsonOk({ ok: true, research: row ? researchBrief(row) : null });
      }
    } catch (e) {
      console.error("[api-v1:extra]", kind, e);
      return jsonErr(e instanceof Error ? e.message : "操作失败", 500);
    }
  }

  if (!isAiActionKind(kind)) {
    return jsonErr(`未知操作：${kind}`, 400, { availableActions: [...AI_ACTION_KINDS, ...EXTRA_ACTIONS] });
  }

  // 1. 预演校验：生成规范化 ActionCard（自动解析状态名/分组名/成员名/阶段名等人类可读参数）
  const card = await prepareAction(user, kind, rawParams);
  if (typeof card === "string") {
    return jsonErr(card, 400);
  }

  const isOutward = !!card.outward || OUTWARD_ACTION_KINDS.has(kind);
  const isDelete = !!card.danger || DELETE_ACTION_KINDS.has(kind);
  const needsTwoStep = isOutward || isDelete;
  const risk = isDelete ? "danger" : isOutward ? "outward" : "normal";

  // 2. 令牌级安全开关拦截
  if (isOutward && user.apiToken && !user.apiToken.allowOutward) {
    return jsonErr("当前访问令牌未开启「对外发送」权限，请在 CRM 设置 → CLI 与外部 Agent 接入中开启后再试", 403, { risk: "outward" });
  }
  if (isDelete && user.apiToken && !user.apiToken.allowDelete) {
    return jsonErr("当前访问令牌未开启「删除数据」权限，请在 CRM 设置 → CLI 与外部 Agent 接入中开启后再试", 403, { risk: "danger" });
  }

  // 3. 外发操作叠加更严格限流
  if (isOutward && user.apiToken && !opts.dryRun) {
    const rl = checkApiRateLimit(user.apiToken.id, "outward");
    if (!rl.ok) {
      return Response.json(
        { ok: false, message: `对外发送过于频繁，请 ${rl.retryAfterSec} 秒后重试`, retryAfterSec: rl.retryAfterSec },
        { status: 429, headers: { "retry-after": String(rl.retryAfterSec) } },
      );
    }
  }

  // 4. --dry-run 模式：只返回预演结果 + 5 分钟确认令牌，不真正执行
  if (opts.dryRun) {
    const confirmToken = issueConfirmToken({ userId: user.id, kind, params: card.params });
    return jsonOk({
      ok: true,
      dryRun: true,
      action: kind,
      risk,
      needsConfirmation: needsTwoStep,
      preview: { title: card.title, fields: card.fields, params: card.params },
      confirmToken,
      expiresInSeconds: 300,
    });
  }

  // 5. 高风险操作（对外发送邮件 / WhatsApp / 社媒回复 / 启动群发 & 删除数据）强制二次确认
  if (needsTwoStep) {
    if (!opts.confirmToken) {
      const confirmToken = issueConfirmToken({ userId: user.id, kind, params: card.params });
      return jsonOk(
        {
          ok: false,
          needsConfirmation: true,
          action: kind,
          risk,
          message: isDelete
            ? "删除操作不可恢复，需要二次确认。请向用户确认后携带 confirmToken 重新提交。"
            : "对外发送操作发出后无法撤回，需要二次确认。请向用户展示预览并经确认后携带 confirmToken 重新提交。",
          preview: { title: card.title, fields: card.fields, params: card.params },
          confirmToken,
          expiresInSeconds: 300,
        },
        409,
      );
    }
    const verified = verifyConfirmToken(opts.confirmToken, { userId: user.id, kind, params: card.params }, { consume: true });
    if (!verified.ok) {
      const freshToken = issueConfirmToken({ userId: user.id, kind, params: card.params });
      return jsonOk(
        {
          ok: false,
          needsConfirmation: true,
          action: kind,
          risk,
          message: verified.reason,
          preview: { title: card.title, fields: card.fields, params: card.params },
          confirmToken: freshToken,
          expiresInSeconds: 300,
        },
        409,
      );
    }
  }

  // 6. 真正执行
  try {
    const result = await runAiActionAction(kind, card.params);
    return jsonOk({ ...result, action: kind, risk, title: card.title }, result.ok ? 200 : 400);
  } catch (e) {
    console.error("[api-v1:action]", kind, e);
    return jsonErr(e instanceof Error ? e.message : "操作执行失败", 500);
  }
}

export function capabilitiesPayload() {
  return {
    version: "1.0",
    cli: "carcrm",
    auth: "Authorization: Bearer cc_pat_...",
    endpoints: {
      me: "GET /api/v1/me",
      capabilities: "GET /api/v1/capabilities",
      query: "POST /api/v1/query",
      action: "POST /api/v1/action",
      upload: "POST /api/upload (media/avatar) | POST /api/upload/file (CRM document)",
      skill: "GET /api/cli/skill.md",
    },
    twoStepConfirmation: {
      requiredFor: {
        outward: [...OUTWARD_ACTION_KINDS, "enroll_sequence (when active)", "set_sequence_status (when active=true)"],
        delete: [...DELETE_ACTION_KINDS],
      },
      flow: "首次不带 confirmToken 调用返回 HTTP 409 与 preview + confirmToken（5 分钟有效）；向用户确认后带同一参数与 confirmToken 重调即可执行。",
    },
    queries: [...V1_QUERIES],
    actions: [...AI_ACTION_KINDS, ...EXTRA_ACTIONS],
  };
}
