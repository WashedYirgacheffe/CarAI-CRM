import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma, tenantDb } from "@/server/db";
import { can, type CurrentUser } from "@/server/auth";
import { audit } from "@/server/audit";
import { logActivity } from "@/server/customers";
import { allMembers, inScope, scopeOwnerIds } from "@/server/scope";
import { deleteCustomers, privateRows, releaseCustomers, transferCustomers } from "@/server/customer-ops";
import { createNotification } from "@/server/notifications";

export const APPROVAL_KINDS: Record<string, string> = {
  quotation: "报价单折扣",
  order: "订单折扣",
  customer_release: "退回公海",
  customer_delete: "删除客户",
  customer_transfer: "转移客户",
};

export type ApprovalRules = { discountPct: number; release: boolean; del: boolean; transfer: boolean };

export async function approvalRules(tenantId: string): Promise<ApprovalRules> {
  const t = await prisma.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { approvalDiscountPct: true, approvalRelease: true, approvalDelete: true, approvalTransfer: true },
  });
  return { discountPct: t.approvalDiscountPct, release: t.approvalRelease, del: t.approvalDelete, transfer: t.approvalTransfer };
}

/** 折扣占小计的百分比（保留一位小数） */
export function discountPct(subtotal: number, discount: number) {
  if (!(subtotal > 0) || !(discount > 0)) return 0;
  return Math.round((discount / subtotal) * 1000) / 10;
}

/** 审批数据范围：仅限有权限审批的部门/公司范围（按申请人归属部门隔离） */
export async function approvalScopeWhere(user: CurrentUser): Promise<Prisma.ApprovalRequestWhereInput> {
  const ids = await scopeOwnerIds(user);
  return ids ? { requesterId: { in: ids } } : {};
}

/** 通知有审批权限的管理员/上级有新的待审批申请 */
async function notifyApprovers(requester: CurrentUser, reqId: string, title: string, reason?: string | null) {
  const candidates = await prisma.user.findMany({
    where: { tenantId: requester.tenantId, status: "ACTIVE", id: { not: requester.id } },
    select: {
      id: true,
      isOwner: true,
      departmentId: true,
      role: { select: { dataScope: true, permissions: true } },
    },
  });
  // 找出拥有 approval.review 且数据范围覆盖申请人的审批人
  const depts = await prisma.department.findMany({
    where: { tenantId: requester.tenantId },
    select: { id: true, parentId: true },
  });
  const isInDeptSubtree = (rootDeptId: string | null, targetDeptId: string | null) => {
    if (!rootDeptId || !targetDeptId) return false;
    let cur: string | null = targetDeptId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      if (cur === rootDeptId) return true;
      seen.add(cur);
      cur = depts.find((d) => d.id === cur)?.parentId ?? null;
    }
    return false;
  };

  for (const c of candidates) {
    const canReview = c.isOwner || c.role.permissions.includes("approval.review");
    if (!canReview) continue;
    const scope = c.isOwner ? "ALL" : c.role.dataScope;
    const covers =
      scope === "ALL" ||
      (scope === "DEPARTMENT" && isInDeptSubtree(c.departmentId, requester.departmentId));
    if (!covers) continue;
    await createNotification({
      tenantId: requester.tenantId,
      userId: c.id,
      type: "approval",
      title: `待审批：${title}`.slice(0, 200),
      body: reason ? `${requester.name} 提交：${reason}` : `${requester.name} 提交了新的审批申请，请及时处理`,
      link: "/approvals",
      dedupeKey: `approval_req:${reqId}:${c.id}`,
    }).catch(() => {});
  }
}

/**
 * 报价单 / 订单保存时判断要不要审批。
 * 返回 "pending"（要提交审批）、"clear"（不再需要，去掉审批状态）、"keep"（保持原样，如已批准且折扣率与折扣金额均未变大）
 */
export async function docApprovalDecision(
  user: CurrentUser,
  next: { subtotal: number; discount: number },
  prev?: { approval: string; subtotal: number; discount: number } | null,
): Promise<{ decision: "pending" | "clear" | "keep"; pct: number; limit: number }> {
  const { discountPct: limit } = await approvalRules(user.tenantId);
  const pct = discountPct(next.subtotal, next.discount);
  if (!limit || pct <= limit || can(user, "approval.review")) {
    return { decision: prev && prev.approval !== "NONE" && prev.approval !== "APPROVED" ? "clear" : "keep", pct, limit };
  }
  // 防止先批小单再无限放大基数绕过审批：必须折扣比例和绝对折扣金额均未增加
  if (
    prev?.approval === "APPROVED" &&
    pct <= discountPct(prev.subtotal, prev.discount) &&
    next.discount <= prev.discount + 0.005
  ) {
    return { decision: "keep", pct, limit };
  }
  return { decision: "pending", pct, limit };
}

/** 报价单 / 订单提交审批（同一单据之前没处理的审批单作废） */
export async function submitDocApproval(
  user: CurrentUser,
  kind: "quotation" | "order",
  doc: { id: string; no: string; customerId: string },
  pct: number,
  limit: number,
  payload: Prisma.InputJsonValue = {},
) {
  const db = tenantDb(user.tenantId);
  await db.approvalRequest.deleteMany({ where: { kind, targetId: doc.id, status: "PENDING" } });
  const label = kind === "quotation" ? "报价单" : "订单";
  const title = `${label} ${doc.no} 折扣 ${pct}%（超过 ${limit}%）`;
  const req = await db.approvalRequest.create({
    data: { tenantId: user.tenantId, kind, targetId: doc.id, title, payload, requesterId: user.id },
  });
  await audit(user, { action: "submit", entity: "approval", entityId: doc.id, entityName: doc.no, summary: `提交审批：${title}` });
  await notifyApprovers(user, req.id, title);
}

/** 单据不再需要审批：作废没处理的审批单 */
export async function clearDocApproval(tenantId: string, kind: "quotation" | "order", targetId: string) {
  await tenantDb(tenantId).approvalRequest.deleteMany({ where: { kind, targetId, status: "PENDING" } });
}

/** 客户的退公海 / 删除 / 转移要不要审批 */
export async function customerNeedsApproval(user: CurrentUser, kind: "customer_release" | "customer_delete" | "customer_transfer") {
  if (can(user, "approval.review")) return false;
  const r = await approvalRules(user.tenantId);
  return kind === "customer_release" ? r.release : kind === "customer_delete" ? r.del : r.transfer;
}

export async function submitCustomerApproval(
  user: CurrentUser,
  kind: "customer_release" | "customer_delete" | "customer_transfer",
  rows: { id: string; name: string }[],
  extra: { reason?: string; toUserId?: string; toUserName?: string },
) {
  const names = rows.slice(0, 3).map((r) => r.name).join("、") + (rows.length > 3 ? ` 等 ${rows.length} 个客户` : "");
  const title =
    kind === "customer_release"
      ? `把 ${names} 退回公海`
      : kind === "customer_delete"
        ? `删除 ${names}`
        : `把 ${names} 转给 ${extra.toUserName ?? ""}`;
  const db = tenantDb(user.tenantId);
  const sortedIds = [...new Set(rows.map((r) => r.id))].sort();
  // 按精确客户 ID 集合查重（而非截断后的 title，避免前 3 个客户相同而误吞新申请）
  const pendings = await db.approvalRequest.findMany({
    where: { kind, status: "PENDING", requesterId: user.id },
    select: { id: true, payload: true },
  });
  const dup = pendings.find((p) => {
    const pay = (p.payload ?? {}) as { ids?: string[]; toUserId?: string | null };
    const pIds = [...new Set(pay.ids ?? [])].sort();
    return (
      pIds.length === sortedIds.length &&
      pIds.every((id, i) => id === sortedIds[i]) &&
      (kind !== "customer_transfer" || (pay.toUserId ?? null) === (extra.toUserId ?? null))
    );
  });
  if (dup) return dup;
  const req = await db.approvalRequest.create({
    data: {
      tenantId: user.tenantId,
      kind,
      title,
      reason: extra.reason?.slice(0, 500) || null,
      payload: { ids: sortedIds, toUserId: extra.toUserId ?? null },
      requesterId: user.id,
      targetId: sortedIds.length === 1 ? sortedIds[0] : null,
    },
  });
  await audit(user, { action: "submit", entity: "approval", entityId: req.id, entityName: APPROVAL_KINDS[kind], summary: `提交审批：${title}` });
  await notifyApprovers(user, req.id, title, extra.reason);
  return req;
}

export async function pendingApprovalCount(user: CurrentUser) {
  if (!can(user, "approval.review")) return 0;
  const scope = await approvalScopeWhere(user);
  return prisma.approvalRequest.count({ where: { tenantId: user.tenantId, status: "PENDING", ...scope } });
}

/** 审批通过自动确认订单后，把关联进行中商机推进到「赢单」 */
async function winOpportunityOnApproval(reviewer: CurrentUser, opportunityId: string) {
  const db = tenantDb(reviewer.tenantId);
  const opp = await db.opportunity.findFirst({ where: { id: opportunityId }, include: { stage: true } });
  if (!opp || opp.stage.kind !== "OPEN") return;
  const won = await db.stage.findFirst({ where: { kind: "WON" }, orderBy: { sort: "asc" } });
  if (!won) return;
  const now = new Date();
  await db.opportunity.updateMany({ where: { id: opp.id }, data: { stageId: won.id, stageChangedAt: now, closedAt: now } });
  await logActivity({
    tenantId: reviewer.tenantId,
    customerId: opp.customerId,
    opportunityId: opp.id,
    event: "stage",
    content: `商机「${opp.name}」阶段：${opp.stage.name} → ${won.name}（订单审批通过已确认）`,
    userId: reviewer.id,
  });
}

/** 审批：通过时执行；结果写一条提醒给申请人 */
export async function reviewApproval(reviewer: CurrentUser, id: string, approve: boolean, note: string): Promise<{ ok: boolean; message: string }> {
  const db = tenantDb(reviewer.tenantId);
  const req = await db.approvalRequest.findFirst({ where: { id } });
  if (!req) return { ok: false, message: "审批单不存在" };
  if (req.status !== "PENDING") return { ok: false, message: "这条审批已经处理过了" };
  // 数据范围隔离：部门经理仅能审批本部门及下级成员提交的申请
  if (!(await inScope(reviewer, req.requesterId))) {
    return { ok: false, message: "只能审批本部门数据范围内的申请" };
  }
  // 抢占：防止两个人同时审批
  const { count } = await db.approvalRequest.updateMany({
    where: { id, status: "PENDING" },
    data: { status: approve ? "APPROVED" : "REJECTED", reviewerId: reviewer.id, reviewNote: note.slice(0, 500) || null, reviewedAt: new Date() },
  });
  if (!count) return { ok: false, message: "这条审批已经处理过了" };

  const rollbackPending = () =>
    db.approvalRequest.updateMany({
      where: { id },
      data: { status: "PENDING", reviewerId: null, reviewNote: null, reviewedAt: null },
    });

  const payload = (req.payload ?? {}) as { ids?: string[]; toUserId?: string | null; confirm?: boolean };
  const tail = `（${reviewer.name} 审批通过）`;
  let result = approve ? "已通过" : "已驳回";
  let link: string | null = null;

  try {
    if (req.kind === "quotation" || req.kind === "order") {
      const status = approve ? "APPROVED" : "REJECTED";
      if (req.kind === "quotation" && req.targetId) {
        const q = await db.quotation.findFirst({ where: { id: req.targetId } });
        if (q) {
          await db.quotation.updateMany({ where: { id: q.id }, data: { approval: status } });
          await logActivity({
            tenantId: reviewer.tenantId,
            customerId: q.customerId,
            opportunityId: q.opportunityId,
            event: "quotation",
            content: `报价单 ${q.no} 折扣审批${approve ? "通过" : "被驳回"}${note ? `：${note}` : ""}`,
            userId: reviewer.id,
          });
          link = `/quotations/${q.id}`;
        }
      }
      if (req.kind === "order" && req.targetId) {
        const o = await db.order.findFirst({ where: { id: req.targetId } });
        if (o) {
          const confirm = approve && payload.confirm && o.status === "DRAFT";
          await db.order.updateMany({ where: { id: o.id }, data: { approval: status, ...(confirm ? { status: "CONFIRMED" as const } : {}) } });
          if (confirm && o.quotationId) {
            await db.quotation.updateMany({ where: { id: o.quotationId, status: { not: "CONVERTED" } }, data: { status: "CONVERTED" } });
          }
          if (confirm && o.opportunityId) {
            await winOpportunityOnApproval(reviewer, o.opportunityId);
          }
          await logActivity({
            tenantId: reviewer.tenantId,
            customerId: o.customerId,
            opportunityId: o.opportunityId,
            event: "order",
            content: `订单 ${o.no} 折扣审批${approve ? "通过" : "被驳回"}${confirm ? "，已确认" : ""}${note ? `：${note}` : ""}`,
            userId: reviewer.id,
          });
          link = `/orders/${o.id}`;
        }
      }
    } else if (approve) {
      const ids = payload.ids ?? [];
      const scopeIds = await scopeOwnerIds(reviewer);
      if (req.kind === "customer_delete") {
        // 核对客户仍在审批人范围内（或归属申请人），避免等待审批期间被转给其他部门后误删
        const rows = await db.customer.findMany({
          where: {
            id: { in: ids },
            ...(scopeIds ? { OR: [{ ownerId: { in: scopeIds } }, { ownerId: null }] } : {}),
          },
          select: { id: true, name: true },
        });
        if (rows.length) await deleteCustomers(reviewer, rows, tail);
        result = `已删除 ${rows.length} 个客户`;
        link = "/customers";
      } else if (req.kind === "customer_release") {
        const rows = await privateRows(reviewer.tenantId, ids);
        if (rows.length) await releaseCustomers(reviewer, rows, req.reason || "手动放入公海", tail);
        result = `已放入公海 ${rows.length} 个客户`;
        link = ids.length === 1 ? `/customers/${ids[0]}` : "/customers/pool";
      } else if (req.kind === "customer_transfer") {
        const target = (await allMembers(reviewer.tenantId)).find((m) => m.id === payload.toUserId);
        if (!target) {
          await rollbackPending();
          return { ok: false, message: "接收人已停用或不存在，没法执行，请驳回" };
        }
        const rows = await privateRows(reviewer.tenantId, ids);
        const toMove = rows.filter((r) => r.ownerId !== target.id);
        const tenant = await prisma.tenant.findUnique({ where: { id: reviewer.tenantId }, select: { privateCustomerLimit: true } });
        if (tenant?.privateCustomerLimit && toMove.length) {
          const held = await db.customer.count({ where: { ownerId: target.id } });
          if (held + toMove.length > tenant.privateCustomerLimit) {
            await rollbackPending();
            return { ok: false, message: `${target.name} 的私海客户已达上限（${tenant.privateCustomerLimit} 个），无法转移` };
          }
        }
        if (toMove.length) await transferCustomers(reviewer, toMove, target, tail);
        result = `已转移 ${toMove.length} 个客户给 ${target.name}`;
        link = ids.length === 1 ? `/customers/${ids[0]}` : "/customers";
      }
    }
  } catch (e) {
    await rollbackPending().catch(() => {});
    console.error("[approvals] execute failed", id, e);
    return { ok: false, message: "执行审批动作失败，审批单已恢复待审批状态，请重试" };
  }

  await audit(reviewer, {
    action: approve ? "approve" : "reject",
    entity: "approval",
    entityId: req.id,
    entityName: APPROVAL_KINDS[req.kind] ?? req.kind,
    summary: `${approve ? "通过" : "驳回"}了审批：${req.title}${note ? `（${note}）` : ""}`,
  });
  if (req.requesterId !== reviewer.id) {
    const dueAt = new Date();
    const taskTitle = `审批${approve ? "通过" : "被驳回"}：${req.title}`.slice(0, 200);
    const taskLink = link ?? "/approvals";
    const task = await prisma.task
      .create({
        data: {
          tenantId: reviewer.tenantId,
          title: taskTitle,
          note: note || null,
          dueAt,
          kind: "approval",
          link: taskLink,
          ownerId: req.requesterId,
          createdById: reviewer.id,
        },
        select: { id: true, dueAt: true },
      })
      .catch(() => null);
    await createNotification({
      tenantId: reviewer.tenantId,
      userId: req.requesterId,
      type: "approval",
      title: taskTitle,
      body: note || `${reviewer.name} ${approve ? "通过" : "驳回"}了你的审批申请`,
      link: taskLink,
      dedupeKey: task ? `task:${task.id}@${task.dueAt.toISOString()}` : `approval:${req.id}`,
    }).catch(() => {});
  }
  return { ok: true, message: result };
}
