import "server-only";
import { prisma, tenantDb } from "@/server/db";
import { scopeOwnerIds } from "@/server/scope";
import { can, type CurrentUser } from "@/server/auth";
import { getOrderForUser } from "@/server/documents";
import { round2 } from "@/lib/docs";
import { fmtDate, isDocType, normalizeDoc, type DocData, type DocItem, type DocType } from "@/lib/trade-docs/schema";

/*
 * AI 单据工作台的数据：存取单据、单据套装（setId）、从订单 / 客户 / 产品带数据。
 * 单据只有负责人和其数据范围内的上级能看到（和报价单、订单的范围规则一致）。
 */

export type TradeDocRow = {
  id: string;
  setId: string | null;
  orderId: string | null;
  customerId: string | null;
  templateId: string | null;
  type: DocType;
  no: string | null;
  buyer: string | null;
  updatedAt: Date;
};

export type ChatLog = { role: "user" | "assistant"; text: string; card?: unknown; steps?: string[]; ms?: number }[];

/** 是否有权使用外贸单据工作台（具备订单 / 报价单 / 客户任一查看权限即可；管理员默认拥有） */
export function canUseTradeDocs(user: CurrentUser) {
  return can(user, "order.view") || can(user, "quotation.view") || can(user, "customer.view");
}

async function ownerWhere(user: CurrentUser) {
  const ids = await scopeOwnerIds(user);
  return ids ? { ownerId: { in: ids } } : {};
}

const cleanLines = (s: string | null | undefined) => (s ? s.replace(/\r\n/g, "\n").trim() : undefined);

/** 卖方默认值：来自「设置 → 单据设置」（含 Logo、电子公章、手写签名与业务员底栏） */
export async function sellerDefaults(tenantId: string): Promise<Partial<DocData>> {
  const t = await prisma.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: {
      name: true,
      docCompanyName: true,
      docAddress: true,
      docPhone: true,
      docEmail: true,
      docWebsite: true,
      docBankInfo: true,
      docLogoUrl: true,
      docStampUrl: true,
      docSignatureUrl: true,
      docSalesContact: true,
    },
  });
  const out: Partial<DocData> = {
    sellerName: (t.docCompanyName || t.name).toUpperCase(),
    sellerAddress: cleanLines(t.docAddress)?.toUpperCase(),
    sellerTel: cleanLines(t.docPhone),
    sellerEmail: cleanLines(t.docEmail),
    sellerWebsite: cleanLines(t.docWebsite),
    bankInfo: cleanLines(t.docBankInfo),
    sellerLogoUrl: cleanLines(t.docLogoUrl),
    sellerStampUrl: cleanLines(t.docStampUrl),
    sellerSignatureUrl: cleanLines(t.docSignatureUrl),
    sellerSalesContact: cleanLines(t.docSalesContact),
  };
  if (t.docCompanyName && t.name !== t.docCompanyName && /[一-龥]/.test(t.name)) out.sellerNameCn = t.name;
  for (const k of Object.keys(out) as (keyof typeof out)[]) if (!out[k]) delete out[k];
  return out;
}

export async function listTradeDocs(user: CurrentUser, opts?: { q?: string; setId?: string; take?: number }): Promise<TradeDocRow[]> {
  const query = opts?.q?.trim();
  const rows = await tenantDb(user.tenantId).tradeDoc.findMany({
    where: {
      ...(await ownerWhere(user)),
      ...(opts?.setId ? { setId: opts.setId } : {}),
      ...(query
        ? {
            OR: [
              { no: { contains: query, mode: "insensitive" as const } },
              { buyer: { contains: query, mode: "insensitive" as const } },
              { type: { contains: query, mode: "insensitive" as const } },
            ],
          }
        : {}),
    },
    orderBy: { updatedAt: "desc" },
    take: opts?.take ?? 120,
    select: { id: true, setId: true, orderId: true, customerId: true, templateId: true, type: true, no: true, buyer: true, updatedAt: true },
  });
  return rows.filter((r) => isDocType(r.type)) as TradeDocRow[];
}

export async function getTradeDoc(user: CurrentUser, id: string) {
  const r = await tenantDb(user.tenantId).tradeDoc.findFirst({ where: { id, ...(await ownerWhere(user)) } });
  if (!r || !isDocType(r.type)) return null;
  return {
    id: r.id,
    setId: r.setId,
    orderId: r.orderId,
    customerId: r.customerId,
    templateId: r.templateId,
    type: r.type,
    data: normalizeDoc(r.data),
    chat: (Array.isArray(r.chat) ? r.chat : []) as ChatLog,
    updatedAt: r.updatedAt,
  };
}

/** 国家代码 → 英文大写国名（单据用英文） */
function countryEn(code: string | null | undefined) {
  if (!code) return undefined;
  try {
    return (new Intl.DisplayNames(["en"], { type: "region" }).of(code.toUpperCase()) ?? code).toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

const isoDate = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : undefined);
const dec = (v: { toString(): string } | null | undefined) => (v == null ? undefined : String(Number(v.toString())));

/** "60x40x30cm" / "60*40*30" → 立方米 */
function cartonCbm(size: string | null | undefined) {
  const m = /(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*(mm|cm|m)?/i.exec(size || "");
  if (!m) return 0;
  const k = { mm: 1e-9, cm: 1e-6, m: 1 }[(m[4] || "cm").toLowerCase() as "mm" | "cm" | "m"];
  return Number(m[1]) * Number(m[2]) * Number(m[3]) * k;
}

type ProductPack = { hsCode: string | null; cartonQty: number | null; cartonSize: string | null; grossWeight: unknown; netWeight: unknown; nameEn: string | null };

/** 按产品的装箱资料推算箱数、净毛重、体积 */
function packOf(qty: number, p: ProductPack | null | undefined): Partial<DocItem> {
  if (!p?.cartonQty || !qty) return p?.hsCode ? { hsCode: p.hsCode } : {};
  const cartons = Math.ceil(qty / p.cartonQty);
  const n = (v: unknown) => (v == null ? 0 : Number(String(v)));
  const cbm = cartonCbm(p.cartonSize);
  return {
    hsCode: p.hsCode ?? undefined,
    cartons: String(cartons),
    ...(n(p.netWeight) ? { nw: String(round2(cartons * n(p.netWeight))) } : {}),
    ...(n(p.grossWeight) ? { gw: String(round2(cartons * n(p.grossWeight))) } : {}),
    ...(cbm ? { cbm: String(Math.round(cartons * cbm * 1000) / 1000) } : {}),
  };
}

const SHIP_MODE: Record<string, string> = { sea: "BY SEA", air: "BY AIR", express: "BY EXPRESS", rail: "BY RAIL", truck: "BY TRUCK" };

export type PrefillResult = {
  data: Partial<DocData>;
  orderId?: string;
  customerId?: string;
};

/** 订单（+ 最近一票物流）→ 单据数据（带 orderId / customerId 关联） */
export async function orderPrefillWithMeta(user: CurrentUser, orderId: string): Promise<PrefillResult | null> {
  const o = await getOrderForUser(user, orderId);
  if (!o) return null;
  const productIds = o.items.map((i) => i.productId).filter(Boolean) as string[];
  const [products, customer] = await Promise.all([
    productIds.length
      ? tenantDb(user.tenantId).product.findMany({
          where: { id: { in: productIds } },
          select: { id: true, hsCode: true, cartonQty: true, cartonSize: true, grossWeight: true, netWeight: true, nameEn: true },
        })
      : [],
    tenantDb(user.tenantId).customer.findFirst({ where: { id: o.customerId }, select: { country: true, website: true } }),
  ]);
  const pmap = new Map(products.map((p) => [p.id, p]));
  const items: DocItem[] = o.items.map((i) => {
    const qty = Number(i.quantity.toString());
    const p = i.productId ? pmap.get(i.productId) : null;
    // 外贸单据优先取英文品名，避免直接带入中文商品名
    const nameEn = (p?.nameEn || i.name || "").trim();
    return {
      itemNo: i.sku ?? undefined,
      name: nameEn.toUpperCase(),
      spec: i.spec ?? undefined,
      imageUrl: i.imageUrl ?? undefined,
      unit: (i.unit || "pcs").toUpperCase(),
      qty: String(qty),
      unitPrice: String(Number(i.unitPrice.toString())),
      ...packOf(qty, p),
    };
  });
  const charges = [
    Number(o.shippingFee) ? { label: "FREIGHT", amount: dec(o.shippingFee) } : null,
    Number(o.otherFee) ? { label: "OTHER CHARGES", amount: dec(o.otherFee) } : null,
    Number(o.discount) ? { label: "DISCOUNT", amount: String(-Number(o.discount)) } : null,
  ].filter(Boolean) as DocData["charges"];
  const hs = [...new Set(items.map((i) => i.hsCode).filter(Boolean))];
  const s = o.shipments.filter((x) => x.status !== "CANCELLED").at(-1);
  const itemsHaveCartons = items.some((i) => !!i.cartons);
  const itemsHaveGw = items.some((i) => !!i.gw);
  const itemsHaveCbm = items.some((i) => !!i.cbm);
  const delivIso = isoDate(o.deliveryDate);
  const data: Partial<DocData> = {
    no: o.no,
    contractNo: o.no,
    date: isoDate(new Date()),
    buyerName: o.buyerName.toUpperCase(),
    buyerAddress: cleanLines(o.buyerAddress)?.toUpperCase(),
    buyerContact: o.buyerContact ?? undefined,
    buyerTel: o.buyerPhone ?? undefined,
    buyerEmail: o.buyerEmail ?? undefined,
    buyerWebsite: customer?.website ?? undefined,
    currency: o.currency,
    tradeTerm: o.tradeTerm ?? undefined,
    tradePlace: o.port?.toUpperCase() ?? undefined,
    paymentTerm: o.paymentTerm?.toUpperCase() ?? undefined,
    deliveryTime: delivIso ? `BEFORE ${fmtDate(delivIso, "upper")}` : undefined,
    marks: o.shippingMark ?? undefined,
    terms: cleanLines(o.terms),
    destCountry: countryEn(customer?.country),
    origin: "CHINA",
    hsCode: hs.length === 1 ? hs[0] : undefined,
    items,
    charges,
  };
  if (s) {
    const ob = isoDate(s.atd ?? s.etd);
    Object.assign(data, {
      shipMode: SHIP_MODE[s.mode] ?? undefined,
      forwarder: s.forwarder ?? undefined,
      carrier: s.carrier ?? undefined,
      bookingNo: s.bookingNo ?? undefined,
      blNo: s.blNo ?? undefined,
      vessel: s.vessel ?? undefined,
      containerType: s.containerType ?? undefined,
      containers: s.containerNo
        ? s.containerNo
            .split(/[,，\s]+/)
            .filter(Boolean)
            .map((c) => [c, s.sealNo, s.containerType].filter(Boolean).join("/"))
            .join("\n")
        : undefined,
      loadingPort: s.portLoading?.toUpperCase() ?? undefined,
      dischargePort: s.portDischarge?.toUpperCase() ?? undefined,
      onBoardDate: ob,
      blIssueDate: ob,
      coDeclDate: ob,
      eta: isoDate(s.eta),
      // 仅在明细本身无装箱推算时写入表头总数，避免锁死明细修改后的自动求和
      ...(s.packages && !itemsHaveCartons ? { totalPackages: String(s.packages) } : {}),
      ...(dec(s.grossWeight) && !itemsHaveGw ? { totalGw: dec(s.grossWeight) } : {}),
      ...(dec(s.volume) && !itemsHaveCbm ? { totalCbm: dec(s.volume) } : {}),
    });
  }
  for (const k of Object.keys(data) as (keyof DocData)[]) if (data[k] === undefined) delete data[k];
  return { data, orderId: o.id, customerId: o.customerId };
}

/** 订单 → 单据数据（兼容旧调用方） */
export async function orderPrefill(user: CurrentUser, orderId: string): Promise<Partial<DocData> | null> {
  const res = await orderPrefillWithMeta(user, orderId);
  return res?.data ?? null;
}

/** 客户 → 买方信息（含 customerId） */
export async function customerPrefillWithMeta(user: CurrentUser, customerId: string): Promise<PrefillResult | null> {
  if (!can(user, "customer.view")) return null;
  const c = await tenantDb(user.tenantId).customer.findFirst({
    where: { id: customerId, ...(await ownerWhere(user)) },
    select: {
      id: true,
      name: true,
      address: true,
      country: true,
      website: true,
      contacts: { orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }], take: 1, select: { name: true, email: true, phone: true } },
    },
  });
  if (!c) return null;
  const ct = c.contacts[0];
  const out: Partial<DocData> = {
    buyerName: c.name.toUpperCase(),
    buyerAddress: cleanLines(c.address)?.toUpperCase(),
    buyerContact: ct?.name ?? undefined,
    buyerEmail: ct?.email ?? undefined,
    buyerTel: ct?.phone ?? undefined,
    buyerWebsite: c.website ?? undefined,
    destCountry: countryEn(c.country),
  };
  for (const k of Object.keys(out) as (keyof DocData)[]) if (out[k] === undefined) delete out[k];
  return { data: out, customerId: c.id };
}

export async function customerPrefill(user: CurrentUser, customerId: string): Promise<Partial<DocData> | null> {
  const res = await customerPrefillWithMeta(user, customerId);
  return res?.data ?? null;
}

// ── 给 AI 和表单下拉用的查找 ──

export async function findOrders(user: CurrentUser, q = "", take = 8) {
  if (!can(user, "order.view")) return [];
  const ids = await scopeOwnerIds(user);
  const query = q.trim();
  const rows = await tenantDb(user.tenantId).order.findMany({
    where: {
      ...(ids ? { ownerId: { in: ids } } : {}),
      ...(query ? { OR: [{ no: { contains: query, mode: "insensitive" as const } }, { buyerName: { contains: query, mode: "insensitive" as const } }] } : {}),
    },
    orderBy: { createdAt: "desc" },
    take,
    select: { id: true, no: true, buyerName: true, currency: true, total: true, status: true, orderDate: true },
  });
  return rows.map((r) => ({ ...r, total: Number(r.total), orderDate: isoDate(r.orderDate) }));
}

export async function findCustomers(user: CurrentUser, q = "", take = 8) {
  if (!can(user, "customer.view")) return [];
  const query = q.trim();
  return tenantDb(user.tenantId).customer.findMany({
    where: { ...(await ownerWhere(user)), ...(query ? { name: { contains: query, mode: "insensitive" as const } } : {}) },
    orderBy: { updatedAt: "desc" },
    take,
    select: { id: true, name: true, country: true },
  });
}

export async function findProducts(user: CurrentUser, q = "", take = 10) {
  if (!can(user, "product.view")) return [];
  const query = q.trim();
  const rows = await tenantDb(user.tenantId).product.findMany({
    where: {
      status: "ACTIVE",
      ...(query
        ? {
            OR: [
              { sku: { contains: query, mode: "insensitive" as const } },
              { name: { contains: query, mode: "insensitive" as const } },
              { nameEn: { contains: query, mode: "insensitive" as const } },
            ],
          }
        : {}),
    },
    orderBy: { updatedAt: "desc" },
    take,
    select: {
      sku: true,
      name: true,
      nameEn: true,
      spec: true,
      unit: true,
      price: true,
      currency: true,
      imageUrl: true,
      hsCode: true,
      cartonQty: true,
      cartonSize: true,
      grossWeight: true,
      netWeight: true,
    },
  });
  return rows.map((p) => ({
    ...p,
    price: Number(p.price),
    grossWeight: p.grossWeight == null ? null : Number(p.grossWeight),
    netWeight: p.netWeight == null ? null : Number(p.netWeight),
    cbmPerCarton: Math.round(cartonCbm(p.cartonSize) * 10000) / 10000 || null,
  }));
}
