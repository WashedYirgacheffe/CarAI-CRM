"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma, tenantDb } from "@/server/db";
import { can, requireUser, type CurrentUser } from "@/server/auth";
import { getCustomerForUser, logActivity } from "@/server/customers";
import {
  buildDocMoney,
  canEditOrderRecord,
  docBaseSchema,
  docInScope,
  getRates,
  sanitizeProductIds,
  withDocNo,
} from "@/server/documents";
import { fieldErrorsOf, type ActionState } from "@/lib/action";
import { parseLocalInput } from "@/lib/crm";
import { ORDER_STATUSES, dateInput, formatAmount, orderStatus, round2 } from "@/lib/docs";
import type { SaveDocResult } from "@/app/(app)/quotations/actions";
import { audit } from "@/server/audit";
import { clearDocApproval, docApprovalDecision, submitDocApproval } from "@/server/approvals";

/** 保存后按折扣决定审批状态，返回提示语后缀。confirm = 审批通过后把草稿改成已确认 */
async function applyApproval(
  user: CurrentUser,
  o: { id: string; no: string; customerId: string; status?: string },
  next: { subtotal: number; discount: number },
  prev: { approval: string; subtotal: number; discount: number } | null,
  confirm = false,
) {
  const { decision, pct, limit } = await docApprovalDecision(user, next, prev);
  if (decision === "pending") {
    // 若已确认订单被编辑提高折扣超过审批阈值，强制退回草稿等待审批通过后再自动确认
    const revertToDraft = o.status && o.status !== "DRAFT" && o.status !== "CANCELLED";
    const autoConfirm = confirm || !!revertToDraft;
    await prisma.order.updateMany({
      where: { tenantId: user.tenantId, id: o.id },
      data: { approval: "PENDING", ...(revertToDraft ? { status: "DRAFT" } : {}) },
    });
    await submitDocApproval(user, "order", o, pct, limit, { confirm: autoConfirm });
    revalidatePath("/approvals");
    return `；折扣 ${pct}% 超过 ${limit}%，已提交审批${autoConfirm ? "，通过后自动确认订单" : ""}`;
  }
  if (decision === "clear") {
    await prisma.order.updateMany({ where: { tenantId: user.tenantId, id: o.id }, data: { approval: "NONE" } });
    await clearDocApproval(user.tenantId, "order", o.id);
    revalidatePath("/approvals");
  }
  return "";
}

const denied = (message = "没有操作权限"): ActionState => ({ ok: false, message });
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || null);

const orderSchema = docBaseSchema.extend({
  quotationId: z.string().optional().transform((v) => v || null),
  orderDate: z.string().min(1, "请选择下单日期"),
  deliveryDate: z.string().optional(),
  shippingMark: optText(1000),
  asDraft: z.string().optional(),
});

function revalidate(id?: string, customerId?: string | null) {
  revalidatePath("/orders");
  revalidatePath("/dashboard");
  if (id) revalidatePath(`/orders/${id}`);
  if (customerId) revalidatePath(`/customers/${customerId}`);
}

/** 具备 order.edit 权限（收款、回款计划、常规订单状态流转用） */
async function editableOrder(user: CurrentUser, id: string) {
  if (!can(user, "order.edit")) return null;
  const o = await tenantDb(user.tenantId).order.findFirst({ where: { id } });
  if (!o || !(await docInScope(user, o.ownerId))) return null;
  return o;
}

/** 可编辑订单内容（含业务员本人创建的 DRAFT / 被驳回订单） */
async function editableOrderContent(user: CurrentUser, id: string) {
  const o = await tenantDb(user.tenantId).order.findFirst({ where: { id } });
  if (!o) return null;
  return (await canEditOrderRecord(user, o)) ? o : null;
}

export async function saveOrderAction(_p: ActionState, fd: FormData): Promise<SaveDocResult> {
  const user = await requireUser();
  const parsed = orderSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fieldErrorsOf(parsed.error);
  const d = parsed.data;
  const tz = user.timezone;
  const orderDate = parseLocalInput(d.orderDate, tz);
  if (!orderDate) return { ok: false, fieldErrors: { orderDate: ["日期格式不正确"] } };
  const deliveryDate = parseLocalInput(d.deliveryDate, tz);

  const db = tenantDb(user.tenantId);
  const { items: rawItems, fees, subtotal, total } = buildDocMoney(d);
  if (fees.discount > subtotal) {
    return { ok: false, fieldErrors: { discount: ["折扣不能大于商品小计"] } };
  }
  if (total < 0) {
    return { ok: false, message: "订单总金额不能为负数" };
  }
  const items = await sanitizeProductIds(user.tenantId, rawItems, { allowInactive: !!d.id });
  const rates = await getRates(user.tenantId);
  if (!rates[d.currency]) {
    return { ok: false, message: `币种 ${d.currency} 尚未配置汇率，请先在「设置 → 单据设置」中维护汇率` };
  }
  const baseHeader = {
    buyerName: d.buyerName,
    buyerContact: d.buyerContact,
    buyerEmail: d.buyerEmail,
    buyerPhone: d.buyerPhone,
    buyerAddress: d.buyerAddress,
    currency: d.currency,
    orderDate,
    deliveryDate,
    tradeTerm: d.tradeTerm,
    port: d.port,
    paymentTerm: d.paymentTerm,
    shippingMark: d.shippingMark,
    ...fees,
    subtotal,
    total,
    terms: d.terms,
    remark: d.remark,
  };

  if (d.id) {
    const o = await editableOrderContent(user, d.id);
    if (!o) return denied("没有编辑该订单的权限（业务员仅可编辑本人草稿或被驳回的订单）");
    if (o.status === "COMPLETED" || o.status === "CANCELLED") {
      return denied(`订单已${orderStatus(o.status).label}，不可修改金额与明细`);
    }
    const [payCount, planCount, pendingReq] = await Promise.all([
      db.orderPayment.count({ where: { orderId: o.id } }),
      db.paymentPlan.count({ where: { orderId: o.id } }),
      db.approvalRequest.findFirst({ where: { kind: "order", targetId: o.id, status: "PENDING" }, select: { payload: true } }),
    ]);
    if (d.currency !== o.currency && (payCount > 0 || planCount > 0)) {
      return denied("该订单已有收款记录或收款计划，禁止切换币种（请先清空收款与计划后再修改）");
    }
    if (payCount > 0 && total < round2(Number(o.paidAmount))) {
      return denied(`订单总额（${formatAmount(total, d.currency)}）不能小于已收/已核销金额（${formatAmount(Number(o.paidAmount), o.currency)}）`);
    }
    const opportunityId = await checkOpportunity(user, o.customerId, d.opportunityId);
    // 币种未变时保留建单时锁定的历史汇率，不溯及篡改历史业绩与回款折算
    const exchangeRate = d.currency === o.currency ? o.exchangeRate : rates[d.currency];
    await prisma.$transaction([
      prisma.order.updateMany({ where: { tenantId: user.tenantId, id: o.id }, data: { ...baseHeader, exchangeRate, opportunityId } }),
      prisma.orderItem.deleteMany({ where: { orderId: o.id } }),
      prisma.orderItem.createMany({ data: items.map((it) => ({ ...it, orderId: o.id })) }),
    ]);
    const prevConfirm = !!((pendingReq?.payload ?? {}) as { confirm?: boolean }).confirm;
    const tip = await applyApproval(
      user,
      o,
      { subtotal, discount: fees.discount },
      { approval: o.approval, subtotal: Number(o.subtotal), discount: Number(o.discount) },
      prevConfirm,
    );
    await audit(user, {
      action: "update",
      entity: "order",
      entityId: o.id,
      entityName: o.no,
      summary: `修改了订单 ${o.no}（${formatAmount(total, d.currency)}${Number(o.total) !== total ? `，原 ${formatAmount(Number(o.total), o.currency)}` : ""}）`,
    });
    revalidate(o.id, o.customerId);
    return { ok: true, message: `订单已保存${tip}`, id: o.id };
  }

  if (!can(user, "order.create")) return denied();
  const found = await getCustomerForUser(user, d.customerId);
  if (!found?.access.edit) return denied("只能给自己（或下属）负责的客户建订单");
  const opportunityId = await checkOpportunity(user, d.customerId, d.opportunityId);

  // 来源报价单：必须是同一个客户、在范围内、且未转单/未拒绝/未过期/未在待审或驳回态
  let quotation: { id: string; no: string; status: string } | null = null;
  if (d.quotationId) {
    const q = await db.quotation.findFirst({ where: { id: d.quotationId, customerId: d.customerId } });
    if (!q || !(await docInScope(user, q.ownerId))) return denied("来源报价单不存在或无权访问");
    if (q.status === "CONVERTED") return denied("该报价单已转为订单，请勿重复转单");
    if (q.status === "REJECTED" || q.status === "EXPIRED") return denied("已拒绝或已失效的报价单不能直接转为订单");
    if (q.approval === "PENDING" || q.approval === "REJECTED") return denied("报价单折扣审批未通过，不能转为订单");
    quotation = q;
  }

  const pre = await docApprovalDecision(user, { subtotal, discount: fees.discount }, null);
  const needApproval = pre.decision === "pending";
  // 折扣超限：先存成草稿，审批通过后自动确认
  const draft = !!d.asDraft || needApproval;
  const created = await withDocNo(user.tenantId, "order", tz, (no) =>
    prisma.$transaction(async (tx) => {
      const o = await tx.order.create({
        data: {
          ...baseHeader,
          exchangeRate: rates[d.currency],
          no,
          tenantId: user.tenantId,
          customerId: d.customerId,
          opportunityId,
          quotationId: quotation?.id ?? null,
          status: draft ? "DRAFT" : "CONFIRMED",
          ownerId: found.customer.ownerId ?? user.id,
          createdById: user.id,
        },
      });
      await tx.orderItem.createMany({ data: items.map((it) => ({ ...it, orderId: o.id })) });
      // 仅在订单正式确认（非草稿）时将报价单标记为已转订单，避免草稿删除导致报价单锁死
      if (quotation && !draft) {
        await tx.quotation.updateMany({ where: { tenantId: user.tenantId, id: quotation.id }, data: { status: "CONVERTED" } });
      }
      return o;
    }),
  );

  await logActivity({
    tenantId: user.tenantId,
    customerId: d.customerId,
    opportunityId,
    event: "order",
    content: `新建${draft ? "草稿" : ""}订单 ${created.no}（${formatAmount(total, d.currency)}）${quotation ? `，来自报价单 ${quotation.no}` : ""}`,
    userId: user.id,
  });
  const tip = await applyApproval(user, created, { subtotal, discount: fees.discount }, null, needApproval && !d.asDraft);
  await audit(user, {
    action: "create",
    entity: "order",
    entityId: created.id,
    entityName: created.no,
    summary: `新建了${draft ? "草稿" : ""}订单 ${created.no}（${found.customer.name}，${formatAmount(total, d.currency)}）`,
  });
  // 草稿不推进商机，确认后再推进
  const won = opportunityId && !draft ? await winOpportunity(user, opportunityId) : null;

  revalidate(created.id, d.customerId);
  if (quotation) revalidatePath(`/quotations/${quotation.id}`);
  if (won) revalidatePath("/opportunities");
  return {
    ok: true,
    message: `${draft ? "草稿" : ""}订单 ${created.no} 已创建${won ? `，商机已移到「${won}」` : ""}${tip}`,
    id: created.id,
  };
}

async function checkOpportunity(user: CurrentUser, customerId: string, opportunityId: string | null) {
  if (!opportunityId) return null;
  const n = await tenantDb(user.tenantId).opportunity.count({ where: { id: opportunityId, customerId } });
  return n ? opportunityId : null;
}

/** 下单后把进行中的商机移到第一个「赢单」阶段，返回阶段名 */
async function winOpportunity(user: CurrentUser, opportunityId: string) {
  const db = tenantDb(user.tenantId);
  const opp = await db.opportunity.findFirst({ where: { id: opportunityId }, include: { stage: true } });
  if (!opp || opp.stage.kind !== "OPEN") return null;
  const won = await db.stage.findFirst({ where: { kind: "WON" }, orderBy: { sort: "asc" } });
  if (!won) return null;
  const now = new Date();
  await db.opportunity.updateMany({ where: { id: opp.id }, data: { stageId: won.id, stageChangedAt: now, closedAt: now } });
  await logActivity({
    tenantId: user.tenantId,
    customerId: opp.customerId,
    opportunityId: opp.id,
    event: "stage",
    content: `商机「${opp.name}」阶段：${opp.stage.name} → ${won.name}（已下单）`,
    userId: user.id,
  });
  return won.name;
}

const statusValues = ORDER_STATUSES.map((s) => s.value) as [string, ...string[]];

export async function setOrderStatusAction(id: string, status: string): Promise<ActionState> {
  const user = await requireUser();
  const o = await editableOrderContent(user, id);
  if (!o) return denied();
  if (!can(user, "order.edit") && !(o.status === "DRAFT" && (status === "CONFIRMED" || status === "CANCELLED"))) {
    return denied("仅具备「编辑订单」权限的成员可执行此状态流转");
  }
  if (!z.enum(statusValues).safeParse(status).success) return denied("状态不正确");
  if (o.status === status) return { ok: true };
  if ((o.approval === "PENDING" || o.approval === "REJECTED") && status !== "DRAFT" && status !== "CANCELLED") {
    return denied(o.approval === "PENDING" ? "订单折扣还在审批中，通过后才能往下走" : "订单折扣审批被驳回，请修改折扣后重新保存");
  }
  // 禁止草稿/已取消订单直接跳到「已完成」，必须先确认
  if ((o.status === "DRAFT" || o.status === "CANCELLED") && status === "COMPLETED") {
    return denied("草稿或已取消的订单不能直接标记为「已完成」，请先确认订单");
  }
  const db = tenantDb(user.tenantId);
  await db.order.updateMany({
    where: { id },
    data: { status: status as (typeof ORDER_STATUSES)[number]["value"] },
  });
  // 草稿正式确认时同步将来源报价单标为 CONVERTED
  if (o.status === "DRAFT" && status !== "CANCELLED" && o.quotationId) {
    await db.quotation.updateMany({ where: { id: o.quotationId, status: { not: "CONVERTED" } }, data: { status: "CONVERTED" } });
    revalidatePath(`/quotations/${o.quotationId}`);
  }
  // 取消订单时自动关闭关联的到港与逾期催款待办
  if (status === "CANCELLED") {
    await db.task.updateMany({
      where: {
        done: false,
        kind: { in: ["arrival", "payment_overdue"] },
        OR: [{ link: `/orders/${o.id}` }, { link: { startsWith: `/orders/${o.id}#` } }],
      },
      data: { done: true, doneAt: new Date() },
    });
  }
  await logActivity({
    tenantId: user.tenantId,
    customerId: o.customerId,
    opportunityId: o.opportunityId,
    event: "order",
    content: `订单 ${o.no} 状态：${orderStatus(o.status).label} → ${orderStatus(status).label}`,
    userId: user.id,
  });
  await audit(user, {
    action: "status",
    entity: "order",
    entityId: o.id,
    entityName: o.no,
    summary: `订单 ${o.no} 状态：${orderStatus(o.status).label} → ${orderStatus(status).label}`,
  });
  // 草稿确认后才推进商机到赢单
  const won = o.status === "DRAFT" && status !== "CANCELLED" && o.opportunityId ? await winOpportunity(user, o.opportunityId) : null;
  if (won) revalidatePath("/opportunities");
  revalidate(id, o.customerId);
  revalidatePath("/payments");
  revalidatePath("/shipments");
  return { ok: true, message: `已标记为「${orderStatus(status).label}」${won ? `，商机已移到「${won}」` : ""}` };
}

export async function deleteOrderAction(id: string): Promise<ActionState> {
  const user = await requireUser();
  if (!can(user, "order.delete")) return denied();
  const db = tenantDb(user.tenantId);
  const o = await db.order.findFirst({
    where: { id },
    include: { _count: { select: { payments: true, shipments: true } } },
  });
  if (!o || !(await docInScope(user, o.ownerId))) return denied();
  if (o._count.payments > 0) return denied("该订单已有收款记录，请先删除收款记录或将订单改为「已取消」");
  if (o._count.shipments > 0) return denied("该订单已有发货批次，请先删除发货记录或将订单改为「已取消」");

  await prisma.$transaction(async (tx) => {
    await tx.order.deleteMany({ where: { tenantId: user.tenantId, id } });
    // 关闭关联催款/到港任务，清理 TradeDoc 悬空 orderId
    await tx.task.updateMany({
      where: {
        tenantId: user.tenantId,
        done: false,
        OR: [{ link: `/orders/${id}` }, { link: { startsWith: `/orders/${id}#` } }],
      },
      data: { done: true, doneAt: new Date() },
    });
    await tx.tradeDoc.updateMany({ where: { tenantId: user.tenantId, orderId: id }, data: { orderId: null } });
    if (o.quotationId) {
      const otherOrders = await tx.order.count({ where: { tenantId: user.tenantId, quotationId: o.quotationId } });
      if (otherOrders === 0) {
        await tx.quotation.updateMany({
          where: { tenantId: user.tenantId, id: o.quotationId, status: "CONVERTED" },
          data: { status: "ACCEPTED" },
        });
      }
    }
  });
  await clearDocApproval(user.tenantId, "order", id);
  await audit(user, {
    action: "delete",
    entity: "order",
    entityId: id,
    entityName: o.no,
    summary: `删除了订单 ${o.no}（${formatAmount(Number(o.total), o.currency)}）`,
  });
  revalidate(undefined, o.customerId);
  if (o.quotationId) revalidatePath(`/quotations/${o.quotationId}`);
  return { ok: true, message: `订单 ${o.no} 已删除` };
}

// ── 收款 ──

/** 在事务内重算订单已收/已核销总额（含勾选「我方承担/核销」的银行扣费） */
async function refreshPaidInTx(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], tenantId: string, orderId: string) {
  const rows = await tx.$queryRaw<{ settled: string }[]>`
    SELECT COALESCE(SUM("amount" + CASE WHEN "feeAbsorbed" THEN COALESCE("fee", 0) ELSE 0 END), 0)::text AS settled
    FROM "OrderPayment"
    WHERE "tenantId" = ${tenantId} AND "orderId" = ${orderId}`;
  const settled = round2(Number(rows[0]?.settled ?? 0));
  await tx.order.updateMany({ where: { tenantId, id: orderId }, data: { paidAmount: settled } });
  return settled;
}

const paymentSchema = z.object({
  orderId: z.string().min(1),
  amount: z.coerce.number({ message: "金额格式不正确" }).positive("金额要大于 0").max(1e11),
  fee: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? Number(v) : null))
    .pipe(z.number({ message: "手续费格式不正确" }).min(0, "不能为负").max(1e9).nullable()),
  feeAbsorbed: z
    .string()
    .optional()
    .transform((v) => v === "on" || v === "true" || v === "1"),
  receivedAt: z.string().min(1, "请选择收款日期"),
  method: optText(50),
  payer: optText(200),
  fileId: optText(40),
  remark: optText(500),
});

/** 回款单号 RC20261117-01：按数值取当天最大序号 + 1，防删除凭证后重号 */
async function nextReceiptNoInTx(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], tenantId: string, tz: string) {
  const day = dateInput(tz).replaceAll("-", "");
  const prefix = `RC${day}-`;
  const rows = await tx.orderPayment.findMany({ where: { tenantId, no: { startsWith: prefix } }, select: { no: true } });
  let max = 0;
  for (const r of rows) {
    if (!r.no) continue;
    const n = Number(r.no.slice(prefix.length));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(2, "0")}`;
}

export async function addPaymentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = paymentSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return fieldErrorsOf(parsed.error);
  const d = parsed.data;
  const o = await editableOrder(user, d.orderId);
  if (!o) return denied();
  if (o.status === "DRAFT" || o.status === "CANCELLED") {
    return denied(`订单处于「${orderStatus(o.status).label}」状态，无法登记收款`);
  }
  if (o.approval === "PENDING" || o.approval === "REJECTED") {
    return denied("订单折扣审批未通过，暂不能登记收款");
  }
  const receivedAt = parseLocalInput(d.receivedAt, user.timezone);
  if (!receivedAt) return { ok: false, fieldErrors: { receivedAt: ["日期格式不正确"] } };
  const amount = round2(d.amount);
  const fee = d.fee === null ? null : round2(d.fee);
  const feeAbsorbed = !!(fee && fee > 0 && d.feeAbsorbed);

  // 水单只允许挂该客户的文件，或本人上传的临时文件（挂载时自动归档到该客户，确保财务/经理可正常打开）
  let fileId: string | null = null;
  if (d.fileId) {
    const f = await tenantDb(user.tenantId).crmFile.findFirst({
      where: { id: d.fileId, OR: [{ customerId: o.customerId }, { customerId: null, createdById: user.id }] },
      select: { id: true, customerId: true },
    });
    if (f) {
      fileId = f.id;
      if (!f.customerId) {
        await tenantDb(user.tenantId).crmFile.updateMany({ where: { id: f.id }, data: { customerId: o.customerId } });
      }
    }
  }

  const no = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order-pay:${user.tenantId}:${o.id}`}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`rc-no:${user.tenantId}`}))`;
    const receiptNo = await nextReceiptNoInTx(tx, user.tenantId, user.timezone);
    await tx.orderPayment.create({
      data: {
        tenantId: user.tenantId,
        orderId: o.id,
        no: receiptNo,
        amount,
        fee,
        feeAbsorbed,
        payer: d.payer,
        receivedAt,
        method: d.method,
        remark: d.remark,
        fileId,
        createdById: user.id,
      },
    });
    await refreshPaidInTx(tx, user.tenantId, o.id);
    return receiptNo;
  });

  const feeNote = feeAbsorbed && fee ? `，含银行扣费核销 ${formatAmount(fee, o.currency)}` : "";
  await logActivity({
    tenantId: user.tenantId,
    customerId: o.customerId,
    opportunityId: o.opportunityId,
    event: "payment",
    content: `订单 ${o.no} 收款 ${formatAmount(amount, o.currency)}${feeNote}${d.method ? `（${d.method}）` : ""}`,
    userId: user.id,
  });
  await audit(user, {
    action: "create",
    entity: "payment",
    entityId: o.id,
    entityName: no,
    summary: `订单 ${o.no} 登记收款 ${formatAmount(amount, o.currency)}${feeNote}（${no}${d.method ? `，${d.method}` : ""}）`,
  });
  revalidate(o.id, o.customerId);
  revalidatePath("/payments");
  return { ok: true, message: `收款已登记（${no}）` };
}

export async function deletePaymentAction(id: string): Promise<ActionState> {
  const user = await requireUser();
  const db = tenantDb(user.tenantId);
  const p = await db.orderPayment.findFirst({ where: { id } });
  if (!p) return denied("收款记录不存在");
  const o = await editableOrder(user, p.orderId);
  if (!o) return denied();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order-pay:${user.tenantId}:${o.id}`}))`;
    await tx.orderPayment.deleteMany({ where: { tenantId: user.tenantId, id } });
    await refreshPaidInTx(tx, user.tenantId, o.id);
  });
  await audit(user, {
    action: "delete",
    entity: "payment",
    entityId: o.id,
    entityName: p.no ?? o.no,
    summary: `删除了订单 ${o.no} 的收款 ${formatAmount(Number(p.amount), o.currency)}${p.no ? `（${p.no}）` : ""}`,
  });
  revalidate(o.id, o.customerId);
  revalidatePath("/payments");
  return { ok: true, message: "收款记录已删除" };
}

// ── 收款计划 ──

const planSchema = z
  .array(
    z.object({
      label: z.string().trim().min(1, "请填写每期的名称").max(60),
      amount: z.coerce.number({ message: "金额格式不正确" }).positive("每期金额要大于 0").max(1e11),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "请选择到期日"),
    }),
  )
  .max(24, "最多 24 期");

/** 整体替换订单的收款计划（传空数组 = 清空） */
export async function savePaymentPlanAction(orderId: string, rows: unknown): Promise<ActionState> {
  const user = await requireUser();
  const o = await editableOrder(user, orderId);
  if (!o) return denied();
  if (o.status === "DRAFT" || o.status === "CANCELLED") {
    return denied(`订单处于「${orderStatus(o.status).label}」状态，无法设置收款计划`);
  }
  const parsed = planSchema.safeParse(rows);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "收款计划格式不正确" };
  const plans = parsed.data.map((p, sort) => ({
    tenantId: user.tenantId,
    orderId: o.id,
    sort,
    label: p.label,
    amount: round2(p.amount),
    dueDate: parseLocalInput(`${p.dueDate}T00:00`, user.timezone)!,
  }));
  const sum = round2(plans.reduce((s, p) => s + p.amount, 0));
  const total = round2(Number(o.total));
  await prisma.$transaction([
    prisma.paymentPlan.deleteMany({ where: { tenantId: user.tenantId, orderId: o.id } }),
    prisma.paymentPlan.createMany({ data: plans }),
  ]);
  await audit(user, {
    action: "update",
    entity: "payment",
    entityId: o.id,
    entityName: o.no,
    summary: plans.length
      ? `设置了订单 ${o.no} 的收款计划：${parsed.data.map((p) => `${p.label} ${formatAmount(p.amount, o.currency)}（${p.dueDate}）`).join("；")}`
      : `清空了订单 ${o.no} 的收款计划`,
  });
  revalidate(o.id, o.customerId);
  revalidatePath("/payments");
  const diff = round2(total - sum);
  return {
    ok: true,
    message: !plans.length
      ? "收款计划已清空"
      : diff === 0
        ? "收款计划已保存"
        : `收款计划已保存（合计比订单金额${diff > 0 ? "少" : "多"} ${formatAmount(Math.abs(diff), o.currency)}）`,
  };
}
