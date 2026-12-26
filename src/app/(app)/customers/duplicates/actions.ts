"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/server/db";
import { can, requireUser } from "@/server/auth";
import { getCustomerForUser } from "@/server/customers";
import { customerNeedsApproval } from "@/server/approvals";
import { audit } from "@/server/audit";
import { syncCustomerTimes } from "@/server/pool";
import type { ActionState } from "@/lib/action";

const FILL_FIELDS = [
  "grade",
  "avatarUrl",
  "country",
  "website",
  "domain",
  "address",
  "source",
  "customerType",
  "mainProducts",
  "annualVolume",
  "statusId",
  "groupId",
  "nextFollowAt",
] as const;

/**
 * 把 otherIds 合并进 primaryId：迁移全部关联表（联系人、跟进、商机、日程、线索、报价单、订单、
 * 发货批次、客户文件、邮件、WhatsApp、微信、社媒账号/动态/私信、AI 记忆/穿透、分享追踪、外贸单据、营销序列）；
 * 主客户空着的资料用被合并客户补齐，标签取并集，星级取最高；被合并的客户删除。
 */
export async function mergeCustomersAction(primaryId: string, otherIds: string[]): Promise<ActionState> {
  const user = await requireUser();
  if (!can(user, "customer.delete")) return { ok: false, message: "合并客户需要「删除客户」权限" };
  if (await customerNeedsApproval(user, "customer_delete")) {
    return { ok: false, message: "当前企业已开启「删除客户需要审批」，合并客户需由具备审批权限的管理员操作" };
  }
  const ids = [...new Set(otherIds)].filter((id) => id !== primaryId);
  if (!ids.length) return { ok: false, message: "请至少选择一个要合并的客户" };

  const all = await Promise.all([primaryId, ...ids].map((id) => getCustomerForUser(user, id)));
  if (all.some((f) => !f || (!f.access.edit && !f.access.inPool))) return { ok: false, message: "只能合并你有权限编辑的客户" };
  const [primary, ...others] = all.map((f) => f!.customer);
  // 禁止把私海活跃客户并入公海客户（避免活跃客户及订单意外丢失负责人）
  if (!primary.ownerId && others.some((o) => !!o.ownerId)) {
    return { ok: false, message: "不能把私海客户合并到公海客户中，请选择私海客户作为保留对象" };
  }
  const t = user.tenantId;

  const fill: Record<string, unknown> = {};
  for (const k of FILL_FIELDS) {
    if (primary[k] == null) {
      const v = others.find((o) => o[k] != null)?.[k];
      if (v != null) fill[k] = v;
    }
  }
  // 若主客户是临时无公司名档案，而被合并客户已有正式公司名，则取消 companyPending 标记
  if (primary.companyPending && others.some((o) => !o.companyPending)) {
    fill.companyPending = false;
  }
  const remark = [primary.remark, ...others.map((o) => o.remark)].filter(Boolean).join("\n");
  const tags = [...new Set([primary.tags, ...others.map((o) => o.tags)].flat())];
  const star = Math.max(primary.star, ...others.map((o) => o.star));
  const poolCount = primary.poolCount + others.reduce((n, o) => n + o.poolCount, 0);
  const where = { tenantId: t, customerId: { in: ids } };

  await prisma.$transaction(async (tx) => {
    await tx.contact.updateMany({ where, data: { customerId: primaryId, isPrimary: false } });
    await tx.opportunity.updateMany({ where, data: { customerId: primaryId } });
    // 进行中商机同步归属到主客户负责人，避免新负责人无权编辑
    if (primary.ownerId) {
      await tx.opportunity.updateMany({
        where: { tenantId: t, customerId: primaryId, stage: { kind: "OPEN" } },
        data: { ownerId: primary.ownerId },
      });
    }
    await tx.activity.updateMany({ where, data: { customerId: primaryId } });
    await tx.task.updateMany({ where, data: { customerId: primaryId } });
    await tx.lead.updateMany({ where, data: { customerId: primaryId } });
    await tx.quotation.updateMany({ where, data: { customerId: primaryId } });
    await tx.order.updateMany({ where, data: { customerId: primaryId } });
    await tx.shipment.updateMany({ where, data: { customerId: primaryId } });
    await tx.crmFile.updateMany({ where, data: { customerId: primaryId } });
    await tx.mailMessage.updateMany({ where, data: { customerId: primaryId } });
    await tx.waChat.updateMany({ where, data: { customerId: primaryId } });
    await tx.wxChat.updateMany({ where, data: { customerId: primaryId } });
    await tx.socialThread.updateMany({ where, data: { customerId: primaryId } });
    await tx.shareVisit.updateMany({ where, data: { customerId: primaryId } });
    await tx.aiMemory.updateMany({ where, data: { customerId: primaryId } });
    await tx.aiResearch.updateMany({ where, data: { customerId: primaryId } });
    await tx.tradeDoc.updateMany({ where, data: { customerId: primaryId } });
    await tx.mailEnrollment.updateMany({ where, data: { customerId: primaryId } });

    // CustomerSocial 有 (tenantId, customerId, url) 唯一索引：逐条迁移，同 URL 去重并迁 SocialPost
    const existingSocials = await tx.customerSocial.findMany({
      where: { tenantId: t, customerId: primaryId },
      select: { id: true, url: true },
    });
    const byUrl = new Map(existingSocials.map((s) => [s.url, s.id]));
    const otherSocials = await tx.customerSocial.findMany({
      where,
      select: { id: true, url: true },
    });
    for (const s of otherSocials) {
      const keepSocialId = byUrl.get(s.url);
      if (keepSocialId) {
        // 先删掉同 externalId 的冲突动态，再迁移剩余动态
        const keepExtIds = (
          await tx.socialPost.findMany({ where: { socialId: keepSocialId }, select: { externalId: true } })
        ).map((p) => p.externalId);
        if (keepExtIds.length) {
          await tx.socialPost.deleteMany({ where: { socialId: s.id, externalId: { in: keepExtIds } } });
        }
        await tx.socialPost.updateMany({ where: { socialId: s.id }, data: { socialId: keepSocialId, customerId: primaryId } });
        await tx.customerSocial.delete({ where: { id: s.id } });
      } else {
        await tx.customerSocial.update({ where: { id: s.id }, data: { customerId: primaryId } });
        await tx.socialPost.updateMany({ where: { socialId: s.id }, data: { customerId: primaryId } });
        byUrl.set(s.url, s.id);
      }
    }

    await tx.aiInsight.deleteMany({ where: { tenantId: t, targetId: { in: [primaryId, ...ids] } } });

    // 同一邮箱的联系人优先保留主联系人，其次最早创建的一个；补齐所有字段并迁移全部外键引用
    const contacts = await tx.contact.findMany({
      where: { tenantId: t, customerId: primaryId },
      orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
    });
    const keep = new Map<string, (typeof contacts)[number]>();
    for (const c of contacts) {
      const key = c.email?.toLowerCase();
      if (!key) continue;
      const k = keep.get(key);
      if (!k) {
        keep.set(key, c);
        continue;
      }
      const kept = k.id;
      const patch = {
        nickname: k.nickname ?? c.nickname,
        phone: k.phone ?? c.phone,
        whatsapp: k.whatsapp ?? c.whatsapp,
        wechat: k.wechat ?? c.wechat,
        title: k.title ?? c.title,
        isPrimary: k.isPrimary || c.isPrimary,
        remark: [k.remark, c.remark].filter(Boolean).join("\n") || null,
      };
      Object.assign(k, patch);
      await tx.contact.updateMany({ where: { tenantId: t, id: kept }, data: patch });
      await tx.mailMessage.updateMany({ where: { tenantId: t, contactId: c.id }, data: { contactId: kept } });
      await tx.waChat.updateMany({ where: { tenantId: t, contactId: c.id }, data: { contactId: kept } });
      await tx.wxChat.updateMany({ where: { tenantId: t, contactId: c.id }, data: { contactId: kept } });
      await tx.mailEnrollment.updateMany({ where: { tenantId: t, contactId: c.id }, data: { contactId: kept } });
      await tx.contact.deleteMany({ where: { tenantId: t, id: c.id } });
    }

    await tx.customer.deleteMany({ where: { tenantId: t, id: { in: ids } } });
    await tx.customer.updateMany({
      where: { tenantId: t, id: primaryId },
      data: { ...fill, remark: remark || null, tags, star, poolCount },
    });
    await tx.activity.create({
      data: {
        tenantId: t,
        customerId: primaryId,
        type: "SYSTEM",
        event: "merged",
        content: `合并了客户：${others.map((o) => o.name).join("、")}`,
        userId: user.id,
      },
    });
  });
  await syncCustomerTimes(t, primaryId);
  await audit(user, {
    action: "merge",
    entity: "customer",
    entityId: primaryId,
    entityName: primary.name,
    summary: `将 ${others.map((o) => `「${o.name}」`).join("、")} 合并至「${primary.name}」`,
    detail: { mergedIds: ids },
  });
  revalidatePath("/customers", "layout");
  revalidatePath(`/customers/${primaryId}`);
  return { ok: true, message: `已把 ${others.length} 个客户合并到「${primary.name}」` };
}
