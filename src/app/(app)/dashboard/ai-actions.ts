"use server";

import { deleteFileAction, saveAttachmentAction, updateFileAction } from "@/app/(app)/files/actions";
import { requireUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { sendMailAction, setMailDoneAction } from "@/app/(app)/mail/actions";
import { sendCrmFileAction, sendFormAction, sendProductAction, sendQuotationAction, sendWaMessageAction } from "@/app/(app)/whatsapp/actions";
import { deleteTaskAction, saveTaskAction, snoozeTaskAction, toggleTaskAction } from "@/app/(app)/schedule/actions";
import {
  addFollowUpAction,
  claimCustomersAction,
  createCustomerAction,
  deleteContactAction,
  deleteCustomerAction,
  releaseCustomersAction,
  saveContactAction,
  setCustomerAvatarAction,
  setGradeAction,
  setStarAction,
  transferCustomersAction,
  updateCustomerAction,
} from "@/app/(app)/customers/actions";
import {
  assignLeadsAction,
  batchClaimLeadsAction,
  batchConvertLeadsAction,
  batchDeleteLeadsAction,
  batchSetLeadStatusAction,
  batchUnassignLeadsAction,
  batchUpdateLeadsMetaAction,
  convertLeadAction,
  deleteLeadAction,
  rescanMailLeadsAction,
  saveLeadAction,
  saveLeadIntakeRulesAction,
  setLeadStatusAction,
} from "@/app/(app)/leads/actions";
import { deleteQuotationAction, saveQuotationAction, setQuotationStatusAction } from "@/app/(app)/quotations/actions";
import { addPaymentAction, deleteOrderAction, setOrderStatusAction } from "@/app/(app)/orders/actions";
import { saveShipmentAction, setShipmentStatusAction } from "@/app/(app)/orders/shipment-actions";
import { deleteOpportunityAction, moveOpportunityAction, saveOpportunityAction } from "@/app/(app)/opportunities/actions";
import { deleteProductAction, saveProductAction } from "@/app/(app)/products/actions";
import { enrollAction, setSequenceStatusAction } from "@/app/(app)/marketing/actions";
import { reviewApprovalAction } from "@/app/(app)/approvals/actions";
import { sendSocialReplyAction } from "@/app/(app)/inbox/actions";
import { setUserAvatarAction, updateProfileAction } from "@/app/(app)/settings/actions";
import { isAiActionKind, type ActionResult } from "@/lib/ai-actions";
import type { ActionState } from "@/lib/action";
import type { TimePreset } from "@/lib/reminders";

const form = (p: Record<string, string>, keys: string[]) => {
  const fd = new FormData();
  for (const k of keys) if (p[k] != null && p[k] !== "") fd.set(k, String(p[k]));
  return fd;
};

const CUSTOMER_KEYS = [
  "name",
  "grade",
  "avatarUrl",
  "companyPending",
  "country",
  "website",
  "address",
  "source",
  "customerType",
  "mainProducts",
  "annualVolume",
  "remark",
  "statusId",
  "groupId",
  "star",
  "tags",
];
const ids = (v: string | undefined) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);

const out = (r: ActionState, fallback: string, extra?: Partial<ActionResult>): ActionResult => {
  const fields = r.fieldErrors ? Object.values(r.fieldErrors).flat().filter(Boolean).join("；") : "";
  return { ok: !!r.ok, message: r.message || fields || (r.ok ? fallback : "操作失败"), ...(r.ok ? extra : {}) };
};

/**
 * 用户在 AI 卡片上点了「确认」：交给原有的业务动作执行。
 * 权限、数据范围、校验都由这些动作自己负责，和在页面里手动操作完全一样。
 */
export async function runAiActionAction(kind: string, raw: Record<string, string>): Promise<ActionResult> {
  const user = await requireUser();
  if (!isAiActionKind(kind)) return { ok: false, message: "未知操作" };
  const p = Object.fromEntries(Object.entries(raw ?? {}).map(([k, v]) => [k, typeof v === "string" ? v : String(v ?? "")]));
  switch (kind) {
    case "send_whatsapp":
      return out(await sendWaMessageAction(p.chatId, p.text, null, "ai_assistant"), "已发送，几秒内送达");
    case "send_email": {
      const fd = form(p, ["accountId", "to", "subject", "text"]);
      for (const id of ids(p.fileIds)) fd.append("fileIds", id);
      return out(await sendMailAction({}, fd), "邮件已发送");
    }
    case "create_quotation": {
      const r = await saveQuotationAction(
        {},
        form(p, [
          "customerId",
          "buyerName",
          "buyerContact",
          "buyerEmail",
          "buyerPhone",
          "buyerAddress",
          "currency",
          "tradeTerm",
          "port",
          "paymentTerm",
          "title",
          "quoteDate",
          "validUntil",
          "terms",
          "remark",
          "items",
        ]),
      );
      return out(r, "报价单已保存", r.id ? { href: `/quotations/${r.id}`, hrefLabel: "打开报价单", entityId: r.id, entityKind: "quotation" } : {});
    }
    case "send_quotation":
      return out(await sendQuotationAction(p.chatId, p.quotationId), "报价单已发送");
    case "send_product":
      return out(await sendProductAction(p.chatId, p.productId, p.withPrice === "true"), "产品已发送");
    case "send_form":
      return out(await sendFormAction(p.chatId, p.form === "shipping" ? "shipping" : "inquiry"), "表单已发送");
    case "create_task":
      return out(await saveTaskAction({}, form(p, ["title", "dueAt", "customerId", "kind"])), "提醒已添加", {
        href: "/todo?view=list",
        hrefLabel: "看日程",
      });
    case "snooze_task":
      return out(await snoozeTaskAction(p.taskId, (p.preset || "tomorrow") as TimePreset), "已推迟提醒");
    case "add_followup":
      return out(await addFollowUpAction({}, form(p, ["customerId", "method", "content"])), "已记录跟进");
    case "create_lead":
      return out(
        await saveLeadAction({}, form(p, ["companyName", "contactName", "email", "phone", "whatsapp", "country", "source", "products", "inquiry", "unassigned"])),
        "线索已创建",
        { href: "/leads", hrefLabel: "看线索", entityKind: "lead" },
      );
    case "enroll_sequence":
      return out(await enrollAction(p.sequenceId, { kind: "customer", ids: ids(p.customerIds) }), "已加入序列", {
        href: `/marketing/${p.sequenceId}`,
        hrefLabel: "打开序列",
      });
    case "set_sequence_status":
      return out(await setSequenceStatusAction(p.sequenceId, p.active === "true"), p.active === "true" ? "序列已启动" : "序列已暂停");

    // ── 客户、等级、头像与联系人 ──
    case "create_customer": {
      const r = await createCustomerAction(
        {},
        form(p, [...CUSTOMER_KEYS, "contactName", "contactNickname", "contactTitle", "contactEmail", "contactPhone", "contactWhatsapp", "contactWechat"]),
      );
      return out(r, "客户已创建", r.id ? { href: `/customers/${r.id}`, hrefLabel: "打开客户", entityId: r.id, entityKind: "customer" } : {});
    }
    case "update_customer": {
      const fd = form(p, ["id", ...CUSTOMER_KEYS]);
      // 保留显式清空的 avatarUrl（空字符串）
      if ("avatarUrl" in p) fd.set("avatarUrl", p.avatarUrl);
      return out(await updateCustomerAction({}, fd), "客户资料已更新", {
        href: `/customers/${p.id}`,
        hrefLabel: "打开客户",
        entityId: p.id,
        entityKind: "customer",
      });
    }
    case "set_customer_grade": {
      const r = await setGradeAction(p.customerId, p.grade || null);
      if (r.ok && p.star !== undefined && p.star !== "") {
        await setStarAction(p.customerId, Math.max(0, Math.min(5, Math.round(Number(p.star) || 0))));
      }
      return out(r, p.grade ? `已评定为 ${p.grade} 级` : "已清除等级", {
        href: `/customers/${p.customerId}`,
        hrefLabel: "打开客户",
        entityId: p.customerId,
        entityKind: "customer",
      });
    }
    case "set_customer_avatar":
      return out(await setCustomerAvatarAction(p.customerId, p.avatarUrl || null), p.avatarUrl ? "客户头像已更新" : "已恢复默认头像", {
        href: `/customers/${p.customerId}`,
        hrefLabel: "打开客户",
        entityId: p.customerId,
        entityKind: "customer",
      });
    case "claim_customers":
      return out(await claimCustomersAction(ids(p.customerIds)), "已从公海领取客户", { href: "/customers", hrefLabel: "查看客户" });
    case "delete_customer":
      return out(await deleteCustomerAction(p.customerId), "客户已删除");
    case "transfer_customer":
      return out(await transferCustomersAction(ids(p.customerIds), p.toUserId), "已转移");
    case "release_customer":
      return out(await releaseCustomersAction(ids(p.customerIds), p.reason ?? ""), "已放入公海");
    case "save_contact":
      return out(
        await saveContactAction({}, form(p, ["id", "customerId", "name", "nickname", "title", "email", "phone", "whatsapp", "wechat", "remark", "isPrimary"])),
        "联系人已保存",
      );
    case "delete_contact":
      return out(await deleteContactAction(p.contactId), "联系人已删除");

    // ── 线索（单个 + 批量 + 入池规则） ──
    case "update_lead":
      return out(
        await saveLeadAction({}, form(p, ["id", "companyName", "contactName", "email", "phone", "whatsapp", "country", "source", "products", "inquiry", "unassigned"])),
        "线索已更新",
      );
    case "set_lead_status":
      return out(
        await setLeadStatusAction(p.leadId, p.status as "NEW" | "QUALIFYING" | "CONTACTED" | "INVALID", { reason: p.reason, note: p.note }),
        "线索状态已更新",
      );
    case "convert_lead": {
      const r = await convertLeadAction({}, form(p, ["id", "customerName", "withOpportunity", "oppName", "amount", "currency"]));
      return out(
        r,
        "已转为客户",
        r.customerId ? { href: `/customers/${r.customerId}`, hrefLabel: "打开客户", entityId: r.customerId, entityKind: "customer" } : {},
      );
    }
    case "delete_lead":
      return out(await deleteLeadAction(p.leadId), "线索已删除");
    case "claim_leads":
      return out(await batchClaimLeadsAction(ids(p.leadIds)), "已批量领取线索", { href: "/leads", hrefLabel: "查看线索" });
    case "assign_leads":
      return out(await assignLeadsAction(ids(p.leadIds), p.toUserId), "已批量分配线索", { href: "/leads", hrefLabel: "查看线索" });
    case "unassign_leads":
      return out(await batchUnassignLeadsAction(ids(p.leadIds)), "已退回待分配", { href: "/leads?tab=unassigned", hrefLabel: "查看待分配" });
    case "batch_set_lead_status":
      return out(
        await batchSetLeadStatusAction(ids(p.leadIds), p.status as "NEW" | "QUALIFYING" | "CONTACTED" | "INVALID", {
          reason: p.reason,
          note: p.note,
        }),
        "已批量修改线索状态",
        { href: "/leads", hrefLabel: "查看线索" },
      );
    case "batch_convert_leads":
      return out(await batchConvertLeadsAction(ids(p.leadIds), { withOpportunity: p.withOpportunity === "true" }), "已批量转为客户", {
        href: "/customers",
        hrefLabel: "查看客户",
      });
    case "batch_update_leads_meta":
      return out(
        await batchUpdateLeadsMetaAction(ids(p.leadIds), {
          ...(p.source ? { source: p.source } : {}),
          ...(p.country ? { country: p.country } : {}),
        }),
        "已批量更新线索信息",
      );
    case "batch_delete_leads":
      return out(await batchDeleteLeadsAction(ids(p.leadIds)), "已批量删除线索");
    case "update_lead_intake_rules": {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = p.rules ? (JSON.parse(p.rules) as Record<string, unknown>) : {};
      } catch {
        return { ok: false, message: "规则参数格式不正确" };
      }
      // 与现有企业规则合并，防止局部配置卡片误覆盖未展示的高级条件
      const tenant = await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { leadIntakeRules: true } });
      const current = (tenant?.leadIntakeRules && typeof tenant.leadIntakeRules === "object" ? tenant.leadIntakeRules : {}) as Record<string, unknown>;
      return out(await saveLeadIntakeRulesAction({ ...current, ...parsed }), "线索入池条件已保存", { href: "/leads", hrefLabel: "打开线索页" });
    }
    case "rescan_mail_leads":
      return out(await rescanMailLeadsAction(Number(p.days) || 14), "已按规则补扫邮件", { href: "/leads", hrefLabel: "查看线索" });

    // ── 日程、单据、商机、产品、回款、发货 ──
    case "complete_task":
      return out(await toggleTaskAction(p.taskId, true), "已完成");
    case "delete_task":
      return out(await deleteTaskAction(p.taskId), "日程已删除");
    case "set_quotation_status":
      return out(await setQuotationStatusAction(p.quotationId, p.status), "报价单状态已更新");
    case "delete_quotation":
      return out(await deleteQuotationAction(p.quotationId), "报价单已删除");
    case "set_order_status":
      return out(await setOrderStatusAction(p.orderId, p.status), "订单状态已更新");
    case "delete_order":
      return out(await deleteOrderAction(p.orderId), "订单已删除");
    case "record_payment":
      return out(
        await addPaymentAction({}, form(p, ["orderId", "amount", "fee", "feeAbsorbed", "receivedAt", "method", "payer", "fileId", "remark"])),
        "已登记回款",
        { href: `/orders/${p.orderId}`, hrefLabel: "打开订单" },
      );
    case "save_shipment":
      return out(
        await saveShipmentAction(
          {},
          form(p, [
            "id",
            "orderId",
            "mode",
            "forwarder",
            "carrier",
            "bookingNo",
            "blNo",
            "containerNo",
            "containerType",
            "sealNo",
            "vessel",
            "trackingNo",
            "trackingUrl",
            "portLoading",
            "portDischarge",
            "packages",
            "grossWeight",
            "volume",
            "freight",
            "freightCcy",
            "cutoffAt",
            "etd",
            "eta",
            "remark",
          ]),
        ),
        "出运批次已保存",
        { href: `/orders/${p.orderId}`, hrefLabel: "查看订单" },
      );
    case "set_shipment_status":
      return out(await setShipmentStatusAction(p.shipmentId, p.status, p.at ?? "", p.note ?? ""), "物流状态已更新", {
        href: "/shipments",
        hrefLabel: "查看出运",
      });
    case "create_opportunity":
    case "update_opportunity":
      return out(
        await saveOpportunityAction({}, form(p, ["id", "customerId", "name", "amount", "currency", "stageId", "expectedCloseAt", "remark"])),
        kind === "create_opportunity" ? "商机已创建" : "商机已更新",
        { href: "/opportunities", hrefLabel: "打开商机看板" },
      );
    case "move_opportunity":
      return out(await moveOpportunityAction(p.opportunityId, p.stageId), "商机阶段已更新");
    case "delete_opportunity":
      return out(await deleteOpportunityAction(p.opportunityId), "商机已删除");
    case "create_product":
    case "update_product":
      return out(
        await saveProductAction(
          {},
          form(p, [
            "id",
            "sku",
            "name",
            "nameEn",
            "categoryId",
            "model",
            "spec",
            "unit",
            "price",
            "currency",
            "costPrice",
            "moq",
            "hsCode",
            "cartonQty",
            "cartonSize",
            "grossWeight",
            "netWeight",
            "imageUrl",
            "images",
            "videoUrl",
            "status",
            "remark",
          ]),
        ),
        kind === "create_product" ? "产品已创建" : "产品已更新",
        { href: "/products", hrefLabel: "查看产品库" },
      );
    case "delete_product":
      return out(await deleteProductAction(p.productId), "产品已删除");

    // ── 邮件、社媒、审批、个人资料 ──
    case "mark_mail_done":
      return out(await setMailDoneAction(p.mailId, p.done !== "false"), p.done !== "false" ? "邮件已标为已处理" : "已恢复未处理");
    case "reply_social_thread":
      return out(await sendSocialReplyAction(p.threadId, p.text, p.translate === "true"), "社媒回复已排队发送", {
        href: `/inbox?t=${p.threadId}`,
        hrefLabel: "查看对话",
      });
    case "review_approval":
      return out(await reviewApprovalAction(p.approvalId, p.approve === "true", p.note ?? ""), p.approve === "true" ? "已同意审批" : "已驳回审批", {
        href: "/approvals",
        hrefLabel: "查看审批",
      });
    case "update_profile": {
      if ("onlyAvatar" in p && p.onlyAvatar === "true") {
        return out(await setUserAvatarAction(p.avatarUrl || null), p.avatarUrl ? "个人头像已更新" : "已恢复默认头像", {
          href: "/settings/profile",
          hrefLabel: "个人资料",
        });
      }
      const fd = form(p, ["name", "phone"]);
      if ("avatarUrl" in p) fd.set("avatarUrl", p.avatarUrl);
      return out(await updateProfileAction({}, fd), "个人资料已更新", { href: "/settings/profile", hrefLabel: "查看个人资料" });
    }

    // ── 文件 ──
    case "update_file": {
      const r = await updateFileAction(p.fileId, { name: p.name, category: p.category, note: p.note, customerId: p.customerId });
      return out(r, "文件已更新", r.ok && p.customerId ? { href: `/customers/${p.customerId}`, hrefLabel: "打开客户" } : {});
    }
    case "delete_file":
      return out(await deleteFileAction(p.fileId), "文件已删除");
    case "save_attachment": {
      const r = await saveAttachmentAction({ customerId: p.customerId, waMessageId: p.waMessageId, mailId: p.mailId, attId: p.attId, category: p.category, note: p.note });
      return out(r, "已存到客户资料", r.ok ? { href: `/customers/${p.customerId}`, hrefLabel: "打开客户" } : {});
    }
    case "send_file_whatsapp": {
      const list = ids(p.fileIds);
      let sent = 0;
      for (const [i, id] of list.entries()) {
        const r = await sendCrmFileAction(p.chatId, id, i === 0 ? (p.caption ?? "") : "");
        if (!r.ok) return { ok: false, message: sent ? `已发 ${sent} 个，第 ${i + 1} 个失败：${r.message}` : (r.message ?? "发送失败") };
        sent++;
      }
      return { ok: true, message: list.length > 1 ? `${list.length} 个文件已排队发送` : "文件已排队发送，几秒内送达" };
    }
  }
}
