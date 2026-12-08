"use server";

import { randomBytes } from "node:crypto";
import { tenantDb } from "@/server/db";
import { requireUser } from "@/server/auth";
import { scopeOwnerIds } from "@/server/scope";
import {
  canUseTradeDocs,
  customerPrefillWithMeta,
  findCustomers,
  findOrders,
  findProducts,
  getTradeDoc,
  listTradeDocs,
  orderPrefillWithMeta,
  type ChatLog,
} from "@/server/trade-docs";
import { isDocType, normalizeDoc } from "@/lib/trade-docs/schema";

const newSetId = () => `set_${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;

const cleanChat = (v: unknown): ChatLog =>
  (Array.isArray(v) ? v : [])
    .filter((m): m is ChatLog[number] => !!m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string")
    .slice(-80)
    .map((m) => ({
      role: m.role,
      text: m.text.slice(0, 20_000),
      ...(m.card ? { card: m.card } : {}),
      ...(Array.isArray(m.steps) && m.steps.length ? { steps: m.steps.slice(0, 20).map((s) => String(s).slice(0, 120)) } : {}),
      ...(typeof m.ms === "number" && Number.isFinite(m.ms) ? { ms: Math.max(0, Math.round(m.ms)) } : {}),
    }));

/** 保存单据（新建、覆盖或另存为同套新单据），返回 id 与 setId */
export async function saveTradeDocAction(input: {
  id?: string | null;
  setId?: string | null;
  orderId?: string | null;
  customerId?: string | null;
  templateId?: string | null;
  asCopy?: boolean;
  type: string;
  data: unknown;
  chat?: unknown;
}) {
  const user = await requireUser();
  if (!canUseTradeDocs(user)) return { ok: false as const, message: "没有访问单据工作台的权限" };
  if (!isDocType(input.type)) return { ok: false as const, message: "单据类型不对" };
  const data = normalizeDoc(input.data);
  const setId = input.setId?.trim() || newSetId();
  const row = {
    type: input.type,
    setId,
    orderId: input.orderId?.trim() || null,
    customerId: input.customerId?.trim() || null,
    templateId: input.templateId?.trim() || null,
    no: (data.no || data.blNo || data.contractNo || "").slice(0, 100) || null,
    buyer: (data.buyerName || "").split("\n")[0].slice(0, 200) || null,
    data: JSON.parse(JSON.stringify(data)),
    chat: JSON.parse(JSON.stringify(cleanChat(input.chat))),
  };
  const db = tenantDb(user.tenantId);
  if (input.id && !input.asCopy) {
    const ids = await scopeOwnerIds(user);
    const hit = await db.tradeDoc.updateMany({ where: { id: input.id, ...(ids ? { ownerId: { in: ids } } : {}) }, data: row });
    if (hit.count) return { ok: true as const, id: input.id, setId, docs: await listTradeDocs(user) };
  }
  const created = await db.tradeDoc.create({ data: { ...row, tenantId: user.tenantId, ownerId: user.id } });
  return { ok: true as const, id: created.id, setId, docs: await listTradeDocs(user) };
}

export async function loadTradeDocAction(id: string) {
  const user = await requireUser();
  if (!canUseTradeDocs(user)) return null;
  return getTradeDoc(user, id);
}

export async function deleteTradeDocAction(id: string) {
  const user = await requireUser();
  if (!canUseTradeDocs(user)) return [];
  const ids = await scopeOwnerIds(user);
  await tenantDb(user.tenantId).tradeDoc.deleteMany({ where: { id, ...(ids ? { ownerId: { in: ids } } : {}) } });
  return listTradeDocs(user);
}

export async function searchTradeDocsAction(q: string) {
  const user = await requireUser();
  if (!canUseTradeDocs(user)) return [];
  return listTradeDocs(user, { q, take: 120 });
}

export async function searchSourcesAction(q: string) {
  const user = await requireUser();
  if (!canUseTradeDocs(user)) return { orders: [], customers: [] };
  const [orders, customers] = await Promise.all([findOrders(user, q, 6), findCustomers(user, q, 6)]);
  return { orders, customers };
}

export async function orderPrefillAction(orderId: string) {
  const user = await requireUser();
  if (!canUseTradeDocs(user)) return null;
  return orderPrefillWithMeta(user, orderId);
}

export async function customerPrefillAction(customerId: string) {
  const user = await requireUser();
  if (!canUseTradeDocs(user)) return null;
  return customerPrefillWithMeta(user, customerId);
}

export async function searchProductsAction(q: string) {
  const user = await requireUser();
  if (!canUseTradeDocs(user)) return [];
  return findProducts(user, q, 8);
}
