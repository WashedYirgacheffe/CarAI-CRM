import "server-only";
import { prisma, tenantDb } from "@/server/db";
import { can, type CurrentUser } from "@/server/auth";
import { getCustomerForUser } from "@/server/customers";
import { canUseInbox, threadScope } from "@/server/inbox";
import { allMembers, inScope, scopeMembers, scopeOwnerIds } from "@/server/scope";
import {
  countryName,
  CURRENCIES,
  CUSTOMER_GRADES,
  LEAD_INVALID_REASONS,
  LEAD_STATUSES,
  normalizeGrade,
} from "@/lib/crm";
import { normalizeAvatarUrl } from "@/lib/avatar";
import { normalizeLeadIntakeRules, summarizeLeadIntakeRules } from "@/lib/lead-rules";
import { ORDER_STATUSES, QUOTATION_STATUSES, dateInput, formatAmount } from "@/lib/docs";
import { SHIPMENT_STATUSES, shipmentStatus } from "@/lib/shipping";
import { TIME_PRESETS } from "@/lib/reminders";
import type { ActionCard, AiActionKind } from "@/lib/ai-actions";

/*
 * AI 起草的改数据 / 删除类操作：这里只校验参数、把要改的内容摆到卡片上；
 * 用户确认后由 dashboard/ai-actions.ts 交给原有的业务动作执行，权限和页面上手动操作一样。
 */

type P = Record<string, unknown>;
const str = (v: unknown, max = 5000) =>
  v == null ? "" : String(v).trim().slice(0, max);
const has = (p: P, k: string) => k in p && p[k] != null;
const idList = (v: unknown, max = 200) =>
  (Array.isArray(v) ? v : str(v).split(","))
    .map((x) => str(x, 40))
    .filter(Boolean)
    .slice(0, max);
const nameList = (list: { name: string }[], unit = "个") =>
  list
    .slice(0, 8)
    .map((c) => c.name)
    .join("、") + (list.length > 8 ? ` 等 ${list.length} ${unit}` : "");
const yes = (v: unknown) => v === true || v === "true" || v === "on" || v === 1;

const CUSTOMER_TEXT: Record<string, { label: string; max: number }> = {
  name: { label: "名称", max: 200 },
  country: { label: "国家", max: 2 },
  website: { label: "官网", max: 300 },
  address: { label: "地址", max: 500 },
  source: { label: "来源", max: 100 },
  customerType: { label: "客户类型", max: 100 },
  mainProducts: { label: "主营产品", max: 500 },
  annualVolume: { label: "年采购额", max: 100 },
  remark: { label: "备注", max: 5000 },
};

function countryCode(v: string): string | null {
  const c = v.trim().toUpperCase();
  if (!c) return "";
  return c.length === 2 && countryName(c) !== c ? c : null;
}

/** 按名称找客户状态 / 分组；找不到时返回给模型看的可选项 */
async function refByName(
  user: CurrentUser,
  what: "status" | "group",
  name: string,
) {
  const db = tenantDb(user.tenantId);
  const rows =
    what === "status"
      ? await db.customerStatus.findMany({
          select: { id: true, name: true },
          orderBy: { sort: "asc" },
        })
      : await db.customerGroup.findMany({
          select: { id: true, name: true },
          orderBy: { sort: "asc" },
        });
  const hit =
    rows.find((r) => r.name === name) ??
    rows.find((r) => r.name.toLowerCase() === name.toLowerCase());
  return (
    hit ??
    `没有「${name}」这个${what === "status" ? "客户状态" : "分组"}，可选：${rows.map((r) => r.name).join("、") || "（还没有设置）"}`
  );
}

/** 数据范围内、有负责人的客户 */
async function scopedCustomers(user: CurrentUser, ids: string[]) {
  if (!ids.length) return [];
  const scope = await scopeOwnerIds(user);
  return tenantDb(user.tenantId).customer.findMany({
    where: {
      id: { in: ids },
      ...(scope ? { ownerId: { in: scope } } : { ownerId: { not: null } }),
    },
    select: { id: true, name: true, owner: { select: { name: true } } },
  });
}

async function workableLead(user: CurrentUser, id: string) {
  if (!id) return null;
  const lead = await tenantDb(user.tenantId).lead.findFirst({ where: { id } });
  if (!lead) return null;
  return !lead.ownerId || (await inScope(user, lead.ownerId)) ? lead : null;
}
const leadName = (l: {
  companyName: string | null;
  contactName: string | null;
  email: string | null;
}) => l.companyName || l.contactName || l.email || "这条线索";

export async function prepareDataAction(
  user: CurrentUser,
  kind: AiActionKind,
  p: P,
): Promise<ActionCard | string> {
  const db = tenantDb(user.tenantId);
  switch (kind) {
    // ── 客户 ──
    case "create_customer": {
      if (!can(user, "customer.create")) return "用户没有新建客户的权限";
      const params: Record<string, string> = {};
      const fields: ActionCard["fields"] = [];
      for (const [k, { label, max }] of Object.entries(CUSTOMER_TEXT)) {
        let v = str(p[k], max);
        if (k === "country" && v) {
          const c = countryCode(str(p[k], 10));
          if (c == null) return "country 用两位国家代码，如 US、DE";
          v = c;
        }
        if (!v) continue;
        params[k] = v;
        if (k !== "remark")
          fields.push({ label, value: k === "country" ? countryName(v) : v });
      }
      if (str(params.name).length < 2 && !yes(p.companyPending)) return "name（客户名称）至少 2 个字（暂不知道公司名可设 companyPending=true 并填联系人）";
      if (yes(p.companyPending)) params.companyPending = "on";
      const initGrade = normalizeGrade(str(p.grade, 10));
      if (initGrade) {
        params.grade = initGrade;
        fields.push({ label: "客户等级", value: `${initGrade} 级` });
      }
      const initAvatar = normalizeAvatarUrl(str(p.avatarUrl, 500));
      if (initAvatar) {
        params.avatarUrl = initAvatar;
        fields.push({ label: "头像", value: initAvatar.startsWith("preset:") ? `预设风格（${initAvatar.slice(7)}）` : "已关联图片" });
      }
      if (has(p, "star"))
        params.star = String(
          Math.max(0, Math.min(5, Math.round(Number(p.star)) || 0)),
        );
      if (str(p.status)) {
        const s = await refByName(user, "status", str(p.status, 50));
        if (typeof s === "string") return s;
        params.statusId = s.id;
        fields.push({ label: "状态", value: s.name });
      }
      if (str(p.group)) {
        const g = await refByName(user, "group", str(p.group, 50));
        if (typeof g === "string") return g;
        params.groupId = g.id;
        fields.push({ label: "分组", value: g.name });
      }
      const contact: Record<string, string> = {
        contactName: str(p.contactName, 100),
        contactNickname: str(p.contactNickname, 100),
        contactTitle: str(p.contactTitle, 100),
        contactEmail: str(p.contactEmail, 200),
        contactPhone: str(p.contactPhone, 50),
        contactWhatsapp: str(p.contactWhatsapp, 50),
        contactWechat: str(p.contactWechat, 100),
      };
      for (const [k, v] of Object.entries(contact)) if (v) params[k] = v;
      const who = [
        contact.contactName,
        contact.contactNickname && contact.contactNickname !== contact.contactName ? `(${contact.contactNickname})` : "",
        contact.contactTitle,
        contact.contactEmail,
        contact.contactWhatsapp || contact.contactPhone || contact.contactWechat,
      ].filter(Boolean);
      if (who.length) fields.push({ label: "联系人", value: who.join(" · ") });
      return {
        kind,
        title: `新建客户 ${params.name || contact.contactName || "待补公司"}`,
        fields,
        edit: [
          { key: "name", label: "客户名称" },
          {
            key: "grade",
            label: "客户等级（S/A/B/C/D，可选）",
            type: "pills",
            options: [{ value: "", label: "暂不定级" }, ...CUSTOMER_GRADES.map((g) => ({ value: g, label: `${g} 级` }))],
          },
          { key: "remark", label: "备注", multiline: true },
        ],
        params,
        confirm: "创建客户",
      };
    }
    case "update_customer": {
      const found = await getCustomerForUser(user, str(p.customerId));
      if (!found?.access.edit)
        return "customerId 无效，或只能改自己（或下属）负责的客户";
      const c = found.customer;
      const cur: Record<string, string> = {
        name: c.name,
        grade: c.grade ?? "",
        avatarUrl: c.avatarUrl ?? "",
        country: c.country ?? "",
        website: c.website ?? "",
        address: c.address ?? "",
        source: c.source ?? "",
        customerType: c.customerType ?? "",
        mainProducts: c.mainProducts ?? "",
        annualVolume: c.annualVolume ?? "",
        remark: c.remark ?? "",
        statusId: c.statusId ?? "",
        groupId: c.groupId ?? "",
        star: String(c.star),
        tags: c.tags.join(","),
        ...(c.companyPending ? { companyPending: "1" } : {}),
      };
      const next = { ...cur };
      const changes: ActionCard["fields"] = [];
      for (const [k, { label, max }] of Object.entries(CUSTOMER_TEXT)) {
        if (!has(p, k)) continue;
        let v = str(p[k], max);
        if (k === "country") {
          const code = countryCode(str(p[k], 10));
          if (code == null)
            return "country 用两位国家代码，如 US、DE（清空就传空字符串）";
          v = code;
        }
        if (k === "remark" && yes(p.appendRemark) && v && cur.remark)
          v = `${cur.remark}\n${v}`.slice(0, 5000);
        if (v === cur[k]) continue;
        if (k === "name" && v.length < 2) return "客户名称至少 2 个字";
        next[k] = v;
        changes.push({
          label,
          value: v ? (k === "country" ? countryName(v) : v) : "（清空）",
        });
      }
      if (has(p, "grade")) {
        const g = str(p.grade, 10) ? normalizeGrade(str(p.grade, 10)) : null;
        if (str(p.grade, 10) && !g) return "grade 必须是 S / A / B / C / D（清空传空字符串）";
        if ((g ?? "") !== cur.grade) {
          next.grade = g ?? "";
          changes.push({ label: "客户等级", value: g ? `${g} 级` : "（清空）" });
        }
      }
      if (has(p, "avatarUrl")) {
        const av = str(p.avatarUrl, 500) ? normalizeAvatarUrl(str(p.avatarUrl, 500)) : null;
        if (str(p.avatarUrl, 500) && !av) return "avatarUrl 格式不正确";
        if ((av ?? "") !== cur.avatarUrl) {
          next.avatarUrl = av ?? "";
          changes.push({ label: "头像", value: av ? (av.startsWith("preset:") ? `预设 ${av.slice(7)}` : "新图片") : "恢复默认" });
        }
      }
      if (has(p, "star") && str(p.star) !== "") {
        const s = Math.round(Number(p.star));
        if (!(s >= 0 && s <= 5)) return "star 是 0～5 的整数";
        if (String(s) !== cur.star) {
          next.star = String(s);
          changes.push({ label: "星级", value: s ? "★".repeat(s) : "无星" });
        }
      }
      if (has(p, "status")) {
        const name = str(p.status, 50);
        const s = name ? await refByName(user, "status", name) : null;
        if (typeof s === "string") return s;
        if ((s?.id ?? "") !== cur.statusId) {
          next.statusId = s?.id ?? "";
          changes.push({ label: "状态", value: s?.name ?? "（清空）" });
        }
      }
      if (has(p, "group")) {
        const name = str(p.group, 50);
        const g = name ? await refByName(user, "group", name) : null;
        if (typeof g === "string") return g;
        if ((g?.id ?? "") !== cur.groupId) {
          next.groupId = g?.id ?? "";
          changes.push({ label: "分组", value: g?.name ?? "（清空）" });
        }
      }
      if (has(p, "tags") || has(p, "addTags") || has(p, "removeTags")) {
        let tags = has(p, "tags") ? idList(p.tags, 20) : [...c.tags];
        tags = [...new Set([...tags, ...idList(p.addTags, 20)])]
          .filter((t) => !idList(p.removeTags, 20).includes(t))
          .slice(0, 20);
        if (tags.join(",") !== cur.tags) {
          next.tags = tags.join(",");
          changes.push({ label: "标签", value: tags.join("、") || "（清空）" });
        }
      }
      if (!changes.length) return "没有要改的字段（给的值和现在一样）";
      return {
        kind,
        title: `修改客户 ${c.name}`,
        fields: changes,
        params: { id: c.id, ...next },
        confirm: "保存修改",
        alt: { label: "打开客户", href: `/customers/${c.id}` },
      };
    }
    case "delete_customer": {
      if (!can(user, "customer.delete"))
        return "用户没有删除客户的权限（需要管理员在角色里开「删除客户」）";
      const found = await getCustomerForUser(user, str(p.customerId));
      if (!found || (!found.access.edit && !found.access.inPool))
        return "customerId 无效，或没有权限删除这个客户";
      const c = found.customer;
      const [contacts, quotes, orders, opps] = await Promise.all([
        db.contact.count({ where: { customerId: c.id } }),
        db.quotation.count({ where: { customerId: c.id } }),
        db.order.count({ where: { customerId: c.id } }),
        db.opportunity.count({ where: { customerId: c.id } }),
      ]);
      const lost = [
        contacts && `${contacts} 个联系人`,
        quotes && `${quotes} 张报价单`,
        orders && `${orders} 张订单`,
        opps && `${opps} 个商机`,
        "全部跟进记录",
      ].filter(Boolean);
      return {
        kind,
        title: `删除客户 ${c.name}`,
        fields: [
          { label: "负责人", value: c.owner?.name ?? "公海" },
          { label: "会一起删掉", value: lost.join("、") },
        ],
        params: { customerId: c.id },
        confirm: "删除客户",
        danger: true,
      };
    }
    case "transfer_customer": {
      if (!can(user, "customer.transfer")) return "用户没有转移客户的权限";
      const members = await scopeMembers(user);
      const to = str(p.toUserId, 40) || str(p.toUser, 60);
      const target =
        members.find((m) => m.id === to) ?? members.find((m) => m.name === to);
      if (!target)
        return `toUserId 无效：只能转给数据范围内的在用成员（${members.map((m) => m.name).join("、")}）`;
      const rows = await scopedCustomers(user, idList(p.customerIds));
      if (!rows.length)
        return "customerIds 里没有可转移的客户（数据范围内、私海里的客户 id）";
      return {
        kind,
        title: `把 ${rows.length} 个客户转给 ${target.name}`,
        fields: [
          { label: "客户", value: nameList(rows) },
          {
            label: "原负责人",
            value: [...new Set(rows.map((r) => r.owner?.name ?? "—"))].join(
              "、",
            ),
          },
        ],
        params: {
          customerIds: rows.map((r) => r.id).join(","),
          toUserId: target.id,
        },
        confirm: "转移",
      };
    }
    case "release_customer": {
      if (!can(user, "customer.edit")) return "用户没有编辑客户的权限";
      const rows = await scopedCustomers(user, idList(p.customerIds));
      if (!rows.length) return "customerIds 里没有可放入公海的客户";
      return {
        kind,
        title: `把 ${rows.length} 个客户放入公海`,
        fields: [{ label: "客户", value: nameList(rows) }],
        edit: [{ key: "reason", label: "原因" }],
        params: {
          customerIds: rows.map((r) => r.id).join(","),
          reason: str(p.reason, 200) || "手动放入公海",
        },
        confirm: "放入公海",
      };
    }
    case "save_contact": {
      const found = await getCustomerForUser(user, str(p.customerId));
      if (!found?.access.edit)
        return "customerId 无效，或只能改自己（或下属）负责的客户";
      const old = str(p.contactId)
        ? await db.contact.findFirst({
            where: { id: str(p.contactId), customerId: found.customer.id },
          })
        : null;
      if (str(p.contactId) && !old)
        return "contactId 不是这个客户的联系人（用 customer_context 查联系人）";
      const KEYS: Record<string, string> = {
        name: "姓名",
        nickname: "称呼/昵称",
        title: "职位",
        email: "邮箱",
        phone: "电话",
        whatsapp: "WhatsApp",
        wechat: "微信",
        remark: "备注",
      };
      const params: Record<string, string> = { customerId: found.customer.id };
      const fields: ActionCard["fields"] = [];
      for (const [k, label] of Object.entries(KEYS)) {
        const before = old ? str((old as Record<string, unknown>)[k]) : "";
        const v = has(p, k) ? str(p[k], k === "remark" ? 2000 : 200) : before;
        if (v) params[k] = v;
        if (v !== before) fields.push({ label, value: v || "（清空）" });
      }
      if (!params.name) return "name（联系人姓名）不能为空";
      const primary = has(p, "isPrimary") ? yes(p.isPrimary) : !!old?.isPrimary;
      if (primary) params.isPrimary = "on";
      if (primary !== !!old?.isPrimary)
        fields.push({ label: "主联系人", value: primary ? "是" : "否" });
      if (old) params.id = old.id;
      if (old && !fields.length) return "没有要改的内容";
      return {
        kind,
        title: old
          ? `修改联系人 ${old.name}（${found.customer.name}）`
          : `给 ${found.customer.name} 加联系人`,
        fields,
        params,
        confirm: old ? "保存" : "添加联系人",
      };
    }
    case "delete_contact": {
      const ct = await db.contact.findFirst({
        where: { id: str(p.contactId) },
        include: { customer: { select: { name: true } } },
      });
      if (!ct) return "contactId 无效（用 customer_context 查联系人）";
      const found = await getCustomerForUser(user, ct.customerId);
      if (!found?.access.edit)
        return "只能删除自己（或下属）负责的客户的联系人";
      return {
        kind,
        title: `删除联系人 ${ct.name}`,
        fields: [
          { label: "客户", value: ct.customer.name },
          ...(ct.email ? [{ label: "邮箱", value: ct.email }] : []),
        ],
        params: { contactId: ct.id },
        confirm: "删除联系人",
        danger: true,
      };
    }

    // ── 线索 ──
    case "update_lead": {
      if (!can(user, "lead.edit")) return "用户没有编辑线索的权限";
      const lead = await workableLead(user, str(p.leadId));
      if (!lead) return "leadId 无效，或这条线索不在你的数据范围里";
      const KEYS: Record<string, string> = {
        companyName: "公司",
        contactName: "联系人",
        email: "邮箱",
        phone: "电话",
        whatsapp: "WhatsApp",
        country: "国家",
        source: "来源",
        products: "意向产品",
        inquiry: "询盘内容",
      };
      const params: Record<string, string> = { id: lead.id };
      const fields: ActionCard["fields"] = [];
      for (const [k, label] of Object.entries(KEYS)) {
        const before = str((lead as Record<string, unknown>)[k]);
        let v = has(p, k) ? str(p[k], k === "inquiry" ? 10000 : 300) : before;
        if (k === "country" && has(p, k)) {
          const code = countryCode(v);
          if (code == null) return "country 用两位国家代码";
          v = code;
        }
        if (v) params[k] = v;
        if (v !== before)
          fields.push({ label, value: v ? clipText(v) : "（清空）" });
      }
      if (!fields.length) return "没有要改的字段";
      return {
        kind,
        title: `修改线索 ${leadName(lead)}`,
        fields,
        params,
        confirm: "保存修改",
        alt: { label: "看线索", href: "/leads" },
      };
    }
    case "set_lead_status": {
      if (!can(user, "lead.edit")) return "用户没有编辑线索的权限";
      const lead = await workableLead(user, str(p.leadId));
      if (!lead) return "leadId 无效，或这条线索不在你的数据范围里";
      if (lead.status === "CONVERTED")
        return "这条线索已经转成客户了，不能再改状态";
      const status = str(p.status).toUpperCase();
      if (!["NEW", "QUALIFYING", "CONTACTED", "INVALID"].includes(status))
        return "status 取 NEW / QUALIFYING / CONTACTED / INVALID";
      const reason = str(p.reason, 50);
      if (
        status === "INVALID" &&
        !(LEAD_INVALID_REASONS as readonly string[]).includes(reason)
      )
        return `标记无效要给 reason，取：${LEAD_INVALID_REASONS.join("、")}`;
      const label = LEAD_STATUSES.find((s) => s.value === status)!.label;
      return {
        kind,
        title: `线索 ${leadName(lead)} 改为「${label}」`,
        fields: status === "INVALID" ? [{ label: "原因", value: reason }] : [],
        edit:
          status === "INVALID"
            ? [{ key: "note", label: "补充说明" }]
            : undefined,
        params: {
          leadId: lead.id,
          status,
          reason: status === "INVALID" ? reason : "",
          note: str(p.note, 500),
        },
        confirm: "确认",
      };
    }
    case "convert_lead": {
      if (!can(user, "lead.edit")) return "用户没有编辑线索的权限";
      const lead = await workableLead(user, str(p.leadId));
      if (!lead) return "leadId 无效，或这条线索不在你的数据范围里";
      if (lead.status === "CONVERTED") return "这条线索已经转过客户了";
      const customerName =
        str(p.customerName, 200) || lead.companyName || lead.contactName || "";
      if (customerName.length < 2)
        return "给出 customerName（客户名称，至少 2 个字）";
      const withOpp = yes(p.withOpportunity);
      const currency = (CURRENCIES as readonly string[]).includes(
        str(p.currency).toUpperCase(),
      )
        ? str(p.currency).toUpperCase()
        : "USD";
      const amount = Math.max(0, Number(p.amount) || 0);
      return {
        kind,
        title: `把线索 ${leadName(lead)} 转为客户`,
        fields: [
          { label: "说明", value: "已有同名或同邮箱的客户时会并入老客户" },
          ...(withOpp
            ? [
                {
                  label: "同时建商机",
                  value: `${str(p.oppName, 100) || customerName}${amount ? `，${formatAmount(amount, currency)}` : ""}`,
                },
              ]
            : []),
        ],
        edit: [{ key: "customerName", label: "客户名称" }],
        params: {
          id: lead.id,
          customerName,
          ...(withOpp
            ? {
                withOpportunity: "on",
                oppName: str(p.oppName, 100),
                amount: String(amount),
                currency,
              }
            : {}),
        },
        confirm: "转为客户",
      };
    }
    case "delete_lead": {
      if (!can(user, "lead.delete")) return "用户没有删除线索的权限";
      const lead = await workableLead(user, str(p.leadId));
      if (!lead) return "leadId 无效，或这条线索不在你的数据范围里";
      return {
        kind,
        title: `删除线索 ${leadName(lead)}`,
        fields: [
          ...(lead.email ? [{ label: "邮箱", value: lead.email }] : []),
          ...(lead.inquiry
            ? [{ label: "询盘", value: clipText(lead.inquiry) }]
            : []),
        ],
        params: { leadId: lead.id },
        confirm: "删除线索",
        danger: true,
      };
    }

    // ── 日程 ──
    case "complete_task":
    case "delete_task": {
      const task = await db.task.findFirst({
        where: { id: str(p.taskId) },
        include: { customer: { select: { name: true } } },
      });
      if (!task || !(await inScope(user, task.ownerId)))
        return "taskId 无效（用 list_tasks 查）";
      const del = kind === "delete_task";
      return {
        kind,
        title: `${del ? "删除" : "完成"}日程：${task.title}`,
        fields: task.customer
          ? [{ label: "客户", value: task.customer.name }]
          : [],
        params: { taskId: task.id },
        confirm: del ? "删除" : "标记完成",
        danger: del,
      };
    }

    // ── 报价单 / 订单 ──
    case "set_quotation_status":
    case "delete_quotation": {
      if (kind === "delete_quotation" && !can(user, "quotation.delete")) return "用户没有删除报价单的权限";
      if (kind === "set_quotation_status" && !can(user, "quotation.edit")) return "用户没有修改报价单的权限";
      const q = await db.quotation.findFirst({
        where: { id: str(p.quotationId) },
        include: { customer: { select: { name: true } } },
      });
      if (!q || !(await inScope(user, q.ownerId)))
        return "quotationId 无效（用 list_quotations 查）";
      const fields = [
        { label: "客户", value: q.customer.name },
        { label: "金额", value: formatAmount(q.total.toString(), q.currency) },
      ];
      if (kind === "delete_quotation")
        return {
          kind,
          title: `删除报价单 ${q.no}`,
          fields,
          params: { quotationId: q.id },
          confirm: "删除报价单",
          danger: true,
        };
      const st = QUOTATION_STATUSES.find(
        (s) =>
          s.value === str(p.status).toUpperCase() || s.label === str(p.status),
      );
      if (!st || st.value === "CONVERTED")
        return `status 取 ${QUOTATION_STATUSES.filter(
          (s) => s.value !== "CONVERTED",
        )
          .map((s) => `${s.value}=${s.label}`)
          .join("，")}`;
      return {
        kind,
        title: `报价单 ${q.no} 改为「${st.label}」`,
        fields,
        params: { quotationId: q.id, status: st.value },
        confirm: "确认",
      };
    }
    case "set_order_status":
    case "delete_order": {
      if (kind === "delete_order" && !can(user, "order.delete")) return "用户没有删除订单的权限";
      if (kind === "set_order_status" && !can(user, "order.edit")) return "用户没有修改订单的权限";
      const o = await db.order.findFirst({
        where: { id: str(p.orderId) },
        include: { customer: { select: { name: true } } },
      });
      if (!o || !(await inScope(user, o.ownerId)))
        return "orderId 无效（用 list_orders 查）";
      const fields = [
        { label: "客户", value: o.customer.name },
        { label: "金额", value: formatAmount(o.total.toString(), o.currency) },
      ];
      if (kind === "delete_order")
        return {
          kind,
          title: `删除订单 ${o.no}`,
          fields,
          params: { orderId: o.id },
          confirm: "删除订单",
          danger: true,
        };
      const st = ORDER_STATUSES.find(
        (s) =>
          s.value === str(p.status).toUpperCase() || s.label === str(p.status),
      );
      if (!st)
        return `status 取 ${ORDER_STATUSES.map((s) => `${s.value}=${s.label}`).join("，")}`;
      return {
        kind,
        title: `订单 ${o.no} 改为「${st.label}」`,
        fields,
        params: { orderId: o.id, status: st.value },
        confirm: "确认",
      };
    }

    // ── 商机 ──
    case "move_opportunity":
    case "delete_opportunity": {
      if (kind === "move_opportunity" && !can(user, "opportunity.edit")) return "用户没有编辑商机的权限";
      if (kind === "delete_opportunity" && !can(user, "opportunity.delete")) return "用户没有删除商机的权限";
      const o = await db.opportunity.findFirst({
        where: { id: str(p.opportunityId) },
        include: {
          customer: { select: { name: true } },
          stage: { select: { name: true } },
        },
      });
      if (!o || !(await inScope(user, o.ownerId)))
        return "opportunityId 无效（用 list_opportunities 查）";
      const fields = [
        { label: "客户", value: o.customer.name },
        { label: "金额", value: formatAmount(o.amount.toString(), o.currency) },
      ];
      if (kind === "delete_opportunity") {
        if (!can(user, "opportunity.delete")) return "用户没有删除商机的权限";
        return {
          kind,
          title: `删除商机 ${o.name}`,
          fields,
          params: { opportunityId: o.id },
          confirm: "删除商机",
          danger: true,
        };
      }
      const stages = await db.stage.findMany({
        select: { id: true, name: true },
        orderBy: { sort: "asc" },
      });
      const want = str(p.stage, 60);
      const st = stages.find((s) => s.id === want || s.name === want);
      if (!st) return `stage 取：${stages.map((s) => s.name).join("、")}`;
      return {
        kind,
        title: `商机 ${o.name}：${o.stage.name} → ${st.name}`,
        fields,
        params: { opportunityId: o.id, stageId: st.id },
        confirm: "移动阶段",
      };
    }

    // ── 产品 ──
    case "create_product":
    case "update_product": {
      if (!can(user, "product.manage")) return "用户没有管理产品的权限";
      const old = kind === "update_product" ? await db.product.findFirst({ where: { id: str(p.productId) } }) : null;
      if (kind === "update_product" && !old) return "productId 无效（先用 search_products）";
      const sku = has(p, "sku") ? str(p.sku, 64) : (old?.sku ?? "");
      const name = has(p, "name") ? str(p.name, 200) : (old?.name ?? "");
      const unit = has(p, "unit") ? str(p.unit, 20) : (old?.unit ?? "pcs");
      const price = has(p, "price") ? String(Math.max(0, Number(p.price) || 0)) : String(old ? Number(old.price) : 0);
      const currency = (CURRENCIES as readonly string[]).includes(str(p.currency).toUpperCase())
        ? str(p.currency).toUpperCase()
        : (old?.currency ?? "USD");
      if (!sku || !name) return "创建/编辑产品需要 sku（货号）和 name（品名）";
      const params: Record<string, string> = {
        ...(old ? { id: old.id } : {}),
        sku,
        name,
        nameEn: has(p, "nameEn") ? str(p.nameEn, 200) : (old?.nameEn ?? ""),
        categoryId: has(p, "categoryId") ? str(p.categoryId, 60) : (old?.categoryId ?? ""),
        model: has(p, "model") ? str(p.model, 100) : (old?.model ?? ""),
        spec: has(p, "spec") ? str(p.spec, 2000) : (old?.spec ?? ""),
        unit,
        price,
        currency,
        costPrice: has(p, "costPrice") ? str(p.costPrice, 30) : old?.costPrice != null ? String(Number(old.costPrice)) : "",
        moq: has(p, "moq") ? str(p.moq, 20) : old?.moq != null ? String(old.moq) : "",
        hsCode: has(p, "hsCode") ? str(p.hsCode, 20) : (old?.hsCode ?? ""),
        cartonQty: has(p, "cartonQty") ? str(p.cartonQty, 20) : old?.cartonQty != null ? String(old.cartonQty) : "",
        cartonSize: has(p, "cartonSize") ? str(p.cartonSize, 100) : (old?.cartonSize ?? ""),
        grossWeight: has(p, "grossWeight") ? str(p.grossWeight, 20) : old?.grossWeight != null ? String(Number(old.grossWeight)) : "",
        netWeight: has(p, "netWeight") ? str(p.netWeight, 20) : old?.netWeight != null ? String(Number(old.netWeight)) : "",
        imageUrl: has(p, "imageUrl") ? str(p.imageUrl, 500) : (old?.imageUrl ?? ""),
        images: has(p, "images")
          ? (Array.isArray(p.images) ? JSON.stringify(p.images) : str(p.images, 4000))
          : JSON.stringify(old?.images ?? []),
        videoUrl: has(p, "videoUrl") ? str(p.videoUrl, 500) : (old?.videoUrl ?? ""),
        status: has(p, "status") ? (str(p.status).toUpperCase() === "INACTIVE" ? "INACTIVE" : "ACTIVE") : (old?.status ?? "ACTIVE"),
        remark: has(p, "remark") ? str(p.remark, 2000) : (old?.remark ?? ""),
      };
      return {
        kind,
        title: old ? `修改产品 ${old.name}（${old.sku}）` : `新建产品 ${name}（${sku}）`,
        fields: [
          { label: "SKU", value: sku },
          { label: "单价", value: `${formatAmount(price, currency)} / ${unit}` },
          ...(params.moq ? [{ label: "起订量", value: `${params.moq} ${unit}` }] : []),
          ...(params.spec ? [{ label: "规格", value: clipText(params.spec) }] : []),
        ],
        edit: [
          { key: "name", label: "产品名称" },
          { key: "price", label: `单价（${currency}）`, type: "number" },
          { key: "spec", label: "规格说明", multiline: true },
        ],
        params,
        confirm: old ? "保存产品" : "创建产品",
        alt: { label: "产品库", href: "/products" },
      };
    }
    case "delete_product": {
      if (!can(user, "product.manage")) return "用户没有管理产品的权限";
      const prod = await db.product.findFirst({
        where: { id: str(p.productId) },
      });
      if (!prod) return "productId 无效（先用 search_products）";
      return {
        kind,
        title: `删除产品 ${prod.nameEn || prod.name}`,
        fields: [
          { label: "SKU", value: prod.sku },
          { label: "说明", value: "已开出的报价单、订单里的明细不受影响" },
        ],
        params: { productId: prod.id },
        confirm: "删除产品",
        danger: true,
      };
    }

    // ── 客户等级 / 头像 / 公海领取 ──
    case "set_customer_grade": {
      const found = await getCustomerForUser(user, str(p.customerId));
      if (!found?.access.edit) return "customerId 无效或没有编辑该客户的权限";
      const g = str(p.grade, 10) ? normalizeGrade(str(p.grade, 10)) : null;
      if (str(p.grade, 10) && !g) return "grade 取 S / A / B / C / D（清空传空字符串）";
      const star = has(p, "star") ? String(Math.max(0, Math.min(5, Math.round(Number(p.star) || 0)))) : "";
      return {
        kind,
        title: `评定客户「${found.customer.name}」等级`,
        fields: [
          { label: "当前等级", value: found.customer.grade ? `${found.customer.grade} 级` : "未定级" },
          ...(star ? [{ label: "星级", value: "★".repeat(Number(star)) || "无星" }] : []),
        ],
        edit: [
          {
            key: "grade",
            label: "选择等级（S/A/B/C/D）",
            type: "pills",
            options: [...CUSTOMER_GRADES.map((x) => ({ value: x, label: `${x} 级` })), { value: "", label: "清除" }],
          },
        ],
        params: { customerId: found.customer.id, grade: g ?? "", ...(star ? { star } : {}) },
        confirm: "确认评级",
      };
    }
    case "set_customer_avatar": {
      const found = await getCustomerForUser(user, str(p.customerId));
      if (!found?.access.edit) return "customerId 无效或没有编辑该客户的权限";
      const av = str(p.avatarUrl, 500) ? normalizeAvatarUrl(str(p.avatarUrl, 500)) : null;
      if (str(p.avatarUrl, 500) && !av) return "avatarUrl 无效（请传上传后的 /api/files/... 或 preset:sky 等预设）";
      return {
        kind,
        title: av ? `更换客户「${found.customer.name}」的头像` : `恢复客户「${found.customer.name}」默认头像`,
        fields: [{ label: "新头像", value: av ? (av.startsWith("preset:") ? `预设风格（${av.slice(7)}）` : av) : "默认首字母头像" }],
        params: { customerId: found.customer.id, avatarUrl: av ?? "" },
        confirm: "保存头像",
      };
    }
    case "claim_customers": {
      if (!can(user, "pool.claim")) return "用户没有领取公海客户的权限";
      const list = idList(p.customerIds);
      const rows = list.length
        ? await db.customer.findMany({ where: { id: { in: list }, ownerId: null }, select: { id: true, name: true } })
        : [];
      if (!rows.length) return "customerIds 里没有在公海中的可领取客户";
      return {
        kind,
        title: `从公海领取 ${rows.length} 个客户`,
        fields: [{ label: "客户", value: nameList(rows) }],
        params: { customerIds: rows.map((r) => r.id).join(",") },
        confirm: "领取客户",
      };
    }

    // ── 线索批量管理 & 入池规则 ──
    case "claim_leads": {
      if (!can(user, "lead.edit")) return "用户没有领取线索的权限";
      const rows = await db.lead.findMany({
        where: { id: { in: idList(p.leadIds) }, ownerId: null, status: { in: ["NEW", "QUALIFYING", "CONTACTED"] } },
        select: { id: true, companyName: true, contactName: true, email: true },
      });
      if (!rows.length) return "没有可领取的待分配线索";
      return {
        kind,
        title: `批量领取 ${rows.length} 条线索`,
        fields: [{ label: "线索", value: rows.slice(0, 6).map(leadName).join("、") + (rows.length > 6 ? ` 等 ${rows.length} 条` : "") }],
        params: { leadIds: rows.map((r) => r.id).join(",") },
        confirm: "确认领取",
      };
    }
    case "assign_leads": {
      if (!can(user, "lead.assign")) return "用户没有分配线索的权限";
      const members = await allMembers(user.tenantId);
      const to = str(p.toUserId, 40) || str(p.toUser, 60);
      const target = members.find((m) => m.id === to) ?? members.find((m) => m.name === to);
      if (!target) return `找不到成员「${to}」，可选：${members.map((m) => m.name).join("、")}`;
      const rows = await db.lead.findMany({
        where: { id: { in: idList(p.leadIds) }, status: { not: "CONVERTED" } },
        select: { id: true, companyName: true, contactName: true, email: true },
      });
      if (!rows.length) return "leadIds 里没有可分配的未转化线索";
      return {
        kind,
        title: `把 ${rows.length} 条线索分配给 ${target.name}`,
        fields: [{ label: "线索", value: rows.slice(0, 6).map(leadName).join("、") + (rows.length > 6 ? ` 等 ${rows.length} 条` : "") }],
        params: { leadIds: rows.map((r) => r.id).join(","), toUserId: target.id },
        confirm: "确认分配",
      };
    }
    case "unassign_leads": {
      if (!can(user, "lead.assign")) return "用户没有分配线索的权限";
      const rows = await db.lead.findMany({
        where: { id: { in: idList(p.leadIds) }, status: { not: "CONVERTED" } },
        select: { id: true, companyName: true, contactName: true, email: true },
      });
      if (!rows.length) return "没有可退回待分配的线索";
      return {
        kind,
        title: `把 ${rows.length} 条线索退回「待分配」池`,
        fields: [{ label: "线索", value: rows.slice(0, 6).map(leadName).join("、") }],
        params: { leadIds: rows.map((r) => r.id).join(",") },
        confirm: "退回待分配",
      };
    }
    case "batch_set_lead_status": {
      if (!can(user, "lead.edit")) return "用户没有编辑线索的权限";
      const status = str(p.status).toUpperCase();
      if (!["NEW", "QUALIFYING", "CONTACTED", "INVALID"].includes(status)) return "status 取 NEW / QUALIFYING / CONTACTED / INVALID";
      const reason = str(p.reason, 50);
      if (status === "INVALID" && !(LEAD_INVALID_REASONS as readonly string[]).includes(reason)) {
        return `批量标记无效需要 reason：${LEAD_INVALID_REASONS.join("、")}`;
      }
      const list = idList(p.leadIds);
      if (!list.length) return "leadIds 不能为空";
      const label = LEAD_STATUSES.find((s) => s.value === status)!.label;
      return {
        kind,
        title: `批量将 ${list.length} 条线索改为「${label}」`,
        fields: status === "INVALID" ? [{ label: "无效原因", value: reason }] : [],
        params: { leadIds: list.join(","), status, reason, note: str(p.note, 500) },
        confirm: "确认批量修改",
      };
    }
    case "batch_convert_leads": {
      if (!can(user, "lead.edit")) return "用户没有编辑线索的权限";
      const list = idList(p.leadIds);
      if (!list.length) return "leadIds 不能为空";
      const withOpp = yes(p.withOpportunity);
      return {
        kind,
        title: `批量将 ${list.length} 条线索转为客户`,
        fields: [
          { label: "去重机制", value: "自动按公司名和邮箱查重，已有老客户直接并入" },
          { label: "同时建商机", value: withOpp ? "是" : "否" },
        ],
        params: { leadIds: list.join(","), withOpportunity: String(withOpp) },
        confirm: "确认批量转客户",
      };
    }
    case "batch_update_leads_meta": {
      if (!can(user, "lead.edit")) return "用户没有编辑线索的权限";
      const list = idList(p.leadIds);
      if (!list.length) return "leadIds 不能为空";
      const source = str(p.source, 100);
      const country = str(p.country, 10) ? countryCode(str(p.country, 10)) : "";
      if (country === null) return "country 用两位国家代码，如 US、DE";
      if (!source && !country) return "至少提供 source 或 country";
      return {
        kind,
        title: `批量更新 ${list.length} 条线索的来源/国家`,
        fields: [
          ...(source ? [{ label: "来源", value: source }] : []),
          ...(country ? [{ label: "国家", value: countryName(country) }] : []),
        ],
        params: { leadIds: list.join(","), ...(source ? { source } : {}), ...(country ? { country } : {}) },
        confirm: "保存修改",
      };
    }
    case "batch_delete_leads": {
      if (!can(user, "lead.delete")) return "用户没有删除线索的权限";
      const list = idList(p.leadIds);
      if (!list.length) return "leadIds 不能为空";
      return {
        kind,
        title: `批量删除 ${list.length} 条线索`,
        fields: [{ label: "说明", value: "删除后不可恢复（已转出的客户档案不受影响）" }],
        params: { leadIds: list.join(",") },
        confirm: "删除线索",
        danger: true,
      };
    }
    case "update_lead_intake_rules": {
      if (!can(user, "lead.assign") && !can(user, "settings.business")) return "需要「分配线索」或「业务设置」权限才能修改线索入池条件";
      const tenant = await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { leadIntakeRules: true } });
      const current = normalizeLeadIntakeRules(tenant?.leadIntakeRules);
      const merged = normalizeLeadIntakeRules({ ...current, ...(p.rules && typeof p.rules === "object" ? (p.rules as Record<string, unknown>) : p) });
      const summary = summarizeLeadIntakeRules(merged);
      return {
        kind,
        title: "更新线索入池范围与条件",
        fields: summary.map((line, idx) => {
          const [l, ...rest] = line.split("：");
          return { label: rest.length ? l : `条件 ${idx + 1}`, value: rest.length ? rest.join("：") : l };
        }),
        params: { rules: JSON.stringify(merged) },
        confirm: "保存入池规则",
        alt: { label: "在线索页设置", href: "/leads" },
      };
    }
    case "rescan_mail_leads": {
      const days = Math.max(1, Math.min(90, Math.round(Number(p.days) || 14)));
      return {
        kind,
        title: `按当前规则补扫最近 ${days} 天邮件`,
        fields: [{ label: "说明", value: "扫描未归档且未建线索的收件箱邮件，符合当前入池条件的自动进入线索" }],
        params: { days: String(days) },
        confirm: "开始补扫",
      };
    }

    // ── 新建/修改商机 ──
    case "create_opportunity":
    case "update_opportunity": {
      const isNew = kind === "create_opportunity";
      if (isNew && !can(user, "opportunity.create")) return "用户没有新建商机的权限";
      if (!isNew && !can(user, "opportunity.edit")) return "用户没有编辑商机的权限";
      const old = !isNew ? await db.opportunity.findFirst({ where: { id: str(p.opportunityId) }, include: { customer: { select: { name: true } }, stage: true } }) : null;
      if (!isNew && (!old || !(await inScope(user, old.ownerId)))) return "opportunityId 无效";
      const customerId = old?.customerId ?? str(p.customerId);
      const found = await getCustomerForUser(user, customerId);
      if (!found?.access.edit) return "customerId 无效或无权操作该客户";
      const stages = await db.stage.findMany({ orderBy: { sort: "asc" } });
      const wantStage = str(p.stage, 60);
      const st = wantStage
        ? stages.find((s) => s.id === wantStage || s.name === wantStage)
        : (old?.stage ?? stages.find((s) => s.kind === "OPEN") ?? stages[0]);
      if (!st) return `找不到商机阶段，可选：${stages.map((s) => s.name).join("、")}`;
      const name = has(p, "name") ? str(p.name, 200) : (old?.name ?? "");
      if (!name) return "name（商机名称）不能为空";
      const amount = has(p, "amount") ? String(Math.max(0, Number(p.amount) || 0)) : String(old ? Number(old.amount) : 0);
      const currency = (CURRENCIES as readonly string[]).includes(str(p.currency).toUpperCase())
        ? str(p.currency).toUpperCase()
        : (old?.currency ?? "USD");
      const expectedCloseAt = has(p, "expectedCloseAt")
        ? str(p.expectedCloseAt, 20)
        : old?.expectedCloseAt
          ? dateInput(user.timezone, 0, old.expectedCloseAt)
          : "";
      return {
        kind,
        title: isNew ? `给 ${found.customer.name} 新建商机` : `修改商机 ${old!.name}`,
        fields: [
          { label: "客户", value: found.customer.name },
          { label: "阶段", value: st.name },
          { label: "预计金额", value: formatAmount(amount, currency) },
        ],
        edit: [
          { key: "name", label: "商机名称" },
          { key: "amount", label: `金额（${currency}）`, type: "number" },
          { key: "remark", label: "备注", multiline: true },
        ],
        params: {
          ...(old ? { id: old.id } : {}),
          customerId: found.customer.id,
          name,
          amount,
          currency,
          stageId: st.id,
          ...(expectedCloseAt ? { expectedCloseAt } : {}),
          remark: has(p, "remark") ? str(p.remark, 2000) : (old?.remark ?? ""),
        },
        confirm: isNew ? "创建商机" : "保存商机",
      };
    }

    // ── 回款 & 发货 ──
    case "record_payment": {
      if (!can(user, "order.edit")) return "用户没有登记回款的权限";
      const o = await db.order.findFirst({ where: { id: str(p.orderId) }, include: { customer: { select: { name: true } } } });
      if (!o || !(await inScope(user, o.ownerId))) return "orderId 无效（先用 list_orders）";
      const amount = Number(p.amount);
      if (!Number.isFinite(amount) || amount <= 0) return "amount（回款金额）必须大于 0";
      const receivedAt = /^\d{4}-\d{2}-\d{2}$/.test(str(p.receivedAt)) ? str(p.receivedAt) : dateInput(user.timezone);
      return {
        kind,
        title: `为订单 ${o.no} 登记回款`,
        fields: [
          { label: "客户", value: o.customer.name },
          { label: "金额", value: formatAmount(amount, o.currency) },
          { label: "收款日期", value: receivedAt },
          ...(str(p.method) ? [{ label: "收款方式", value: str(p.method, 50) }] : []),
        ],
        edit: [{ key: "remark", label: "备注" }],
        params: {
          orderId: o.id,
          amount: String(amount),
          fee: str(p.fee, 30),
          receivedAt,
          method: str(p.method, 50),
          payer: str(p.payer, 200),
          remark: str(p.remark, 500),
        },
        confirm: "登记回款",
      };
    }
    case "save_shipment": {
      if (!can(user, "order.edit")) return "用户没有管理发货的权限";
      const o = await db.order.findFirst({ where: { id: str(p.orderId) }, include: { customer: { select: { name: true } } } });
      if (!o || !(await inScope(user, o.ownerId))) return "orderId 无效（先用 list_orders）";
      const shipId = str(p.id, 60);
      const old = shipId ? await db.shipment.findFirst({ where: { id: shipId, orderId: o.id } }) : null;
      if (shipId && !old) return "发货批次 id 无效或不属于该订单";
      const fmtDate = (d: Date | null | undefined) => (d ? dateInput(user.timezone, 0, d) : "");
      const mode = has(p, "mode") && ["sea", "air", "express", "rail", "truck"].includes(str(p.mode)) ? str(p.mode) : (old?.mode ?? "sea");
      const blNo = has(p, "blNo") ? str(p.blNo, 100) : (old?.blNo ?? "");
      const trackingNo = has(p, "trackingNo") ? str(p.trackingNo, 100) : (old?.trackingNo ?? "");
      const etd = has(p, "etd") ? str(p.etd, 20) : fmtDate(old?.etd);
      const eta = has(p, "eta") ? str(p.eta, 20) : fmtDate(old?.eta);
      const cutoffAt = has(p, "cutoffAt") ? str(p.cutoffAt, 20) : fmtDate(old?.cutoffAt);
      return {
        kind,
        title: `${old ? "更新" : "新建"}订单 ${o.no} 的出运批次`,
        fields: [
          { label: "客户", value: o.customer.name },
          { label: "运输方式", value: mode },
          ...(blNo ? [{ label: "提单号", value: blNo }] : []),
          ...(trackingNo ? [{ label: "运单号", value: trackingNo }] : []),
          ...(etd ? [{ label: "ETD", value: etd }] : []),
          ...(eta ? [{ label: "ETA", value: eta }] : []),
        ],
        edit: [{ key: "remark", label: "出运备注", multiline: true }],
        params: {
          ...(old ? { id: old.id } : {}),
          orderId: o.id,
          mode,
          forwarder: has(p, "forwarder") ? str(p.forwarder, 100) : (old?.forwarder ?? ""),
          carrier: has(p, "carrier") ? str(p.carrier, 100) : (old?.carrier ?? ""),
          bookingNo: has(p, "bookingNo") ? str(p.bookingNo, 100) : (old?.bookingNo ?? ""),
          blNo,
          containerNo: has(p, "containerNo") ? str(p.containerNo, 300) : (old?.containerNo ?? ""),
          containerType: has(p, "containerType") ? str(p.containerType, 40) : (old?.containerType ?? ""),
          sealNo: has(p, "sealNo") ? str(p.sealNo, 100) : (old?.sealNo ?? ""),
          vessel: has(p, "vessel") ? str(p.vessel, 120) : (old?.vessel ?? ""),
          trackingNo,
          trackingUrl: has(p, "trackingUrl") ? str(p.trackingUrl, 500) : (old?.trackingUrl ?? ""),
          portLoading: has(p, "portLoading") ? str(p.portLoading, 100) : (old?.portLoading ?? ""),
          portDischarge: has(p, "portDischarge") ? str(p.portDischarge, 100) : (old?.portDischarge ?? ""),
          packages: has(p, "packages") ? str(p.packages, 20) : old?.packages != null ? String(old.packages) : "",
          grossWeight: has(p, "grossWeight") ? str(p.grossWeight, 20) : old?.grossWeight != null ? String(Number(old.grossWeight)) : "",
          volume: has(p, "volume") ? str(p.volume, 20) : old?.volume != null ? String(Number(old.volume)) : "",
          freight: has(p, "freight") ? str(p.freight, 20) : old?.freight != null ? String(Number(old.freight)) : "",
          freightCcy: has(p, "freightCcy") ? str(p.freightCcy, 10) : (old?.freightCcy ?? ""),
          cutoffAt,
          etd,
          eta,
          remark: has(p, "remark") ? str(p.remark, 2000) : (old?.remark ?? ""),
        },
        confirm: "保存出运",
      };
    }
    case "set_shipment_status": {
      if (!can(user, "order.edit")) return "用户没有更新物流状态的权限";
      const s = await db.shipment.findFirst({ where: { id: str(p.shipmentId) }, include: { order: { select: { no: true, ownerId: true } } } });
      if (!s || !(await inScope(user, s.order.ownerId))) return "shipmentId 无效（先用 list_shipments）";
      const st = SHIPMENT_STATUSES.find((x) => x.value === str(p.status) || x.label === str(p.status));
      if (!st) return `status 取：${SHIPMENT_STATUSES.map((x) => `${x.value}=${x.label}`).join("、")}`;
      return {
        kind,
        title: `出运 ${s.no} 改为「${st.label}」`,
        fields: [
          { label: "订单", value: s.order.no },
          { label: "原状态", value: shipmentStatus(s.status).label },
        ],
        edit: [{ key: "note", label: "物流节点说明" }],
        params: { shipmentId: s.id, status: st.value, at: str(p.at, 30) || dateInput(user.timezone), note: str(p.note, 500) },
        confirm: "更新状态",
      };
    }

    // ── 邮件标已处理 / 日程推迟 / 社媒回复 / 审批 / 个人资料 ──
    case "mark_mail_done": {
      if (!can(user, "mail.use")) return "用户没有邮件权限";
      const m = await db.mailMessage.findFirst({ where: { id: str(p.mailId), account: { userId: user.id } }, select: { id: true, subject: true } });
      if (!m) return "mailId 无效";
      const done = p.done !== false && p.done !== "false";
      return {
        kind,
        title: `${done ? "标记邮件已处理" : "恢复邮件为未处理"}`,
        fields: [{ label: "主题", value: clipText(m.subject || "(无主题)") }],
        params: { mailId: m.id, done: String(done) },
        confirm: done ? "标为已处理" : "恢复未处理",
      };
    }
    case "snooze_task": {
      const task = await db.task.findFirst({ where: { id: str(p.taskId) } });
      if (!task || !(await inScope(user, task.ownerId))) return "taskId 无效";
      const preset = TIME_PRESETS.find((t) => t.key === str(p.preset)) ?? TIME_PRESETS[0];
      return {
        kind,
        title: `推迟日程：${task.title}`,
        fields: [{ label: "推迟到", value: preset.label }],
        params: { taskId: task.id, preset: preset.key },
        confirm: "确认推迟",
      };
    }
    case "reply_social_thread": {
      if (!canUseInbox(user)) return "用户没有社媒收件箱权限";
      const thread = await db.socialThread.findFirst({ where: { id: str(p.threadId), ...threadScope(user) } });
      if (!thread) return "threadId 无效或无权访问（先用 list_social_threads）";
      const text = str(p.text, 4000);
      if (!text) return "text 不能为空";
      return {
        kind,
        title: `回复社媒私信：${thread.peerName}`,
        fields: [{ label: "平台", value: thread.platform }],
        edit: [{ key: "text", label: "回复内容", multiline: true }],
        params: { threadId: thread.id, text, translate: String(yes(p.translate)) },
        confirm: "发送回复",
        outward: true,
      };
    }
    case "review_approval": {
      if (!can(user, "approval.review")) return "用户没有审批权限";
      const req = await db.approvalRequest.findFirst({ where: { id: str(p.approvalId), status: "PENDING" } });
      if (!req) return "approvalId 无效或该审批已处理";
      const approve = yes(p.approve);
      return {
        kind,
        title: `${approve ? "同意" : "驳回"}审批：${req.title}`,
        fields: [{ label: "类型", value: req.kind }, ...(req.reason ? [{ label: "申请理由", value: clipText(req.reason) }] : [])],
        edit: [{ key: "note", label: "审批意见" }],
        params: { approvalId: req.id, approve: String(approve), note: str(p.note, 500) },
        confirm: approve ? "同意" : "驳回",
        danger: approve && req.kind === "customer_delete",
      };
    }
    case "update_profile": {
      const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { name: true, phone: true, avatarUrl: true } });
      const name = has(p, "name") ? str(p.name, 50) : row.name;
      const phone = has(p, "phone") ? str(p.phone, 30) : (row.phone ?? "");
      const hasAvatar = has(p, "avatarUrl");
      const avatarUrl = hasAvatar ? normalizeAvatarUrl(str(p.avatarUrl, 500)) ?? "" : (row.avatarUrl ?? "");
      const onlyAvatar = hasAvatar && !has(p, "name") && !has(p, "phone");
      return {
        kind,
        title: onlyAvatar ? "更新我的个人头像" : "修改我的个人资料",
        fields: [
          ...(!onlyAvatar ? [{ label: "姓名", value: name }, ...(phone ? [{ label: "手机", value: phone }] : [])] : []),
          ...(hasAvatar ? [{ label: "头像", value: avatarUrl ? (avatarUrl.startsWith("preset:") ? `预设 ${avatarUrl.slice(7)}` : "新图片") : "恢复默认" }] : []),
        ],
        params: { name, phone, ...(hasAvatar ? { avatarUrl } : {}), ...(onlyAvatar ? { onlyAvatar: "true" } : {}) },
        confirm: "保存资料",
      };
    }
    default:
      return "未知操作";
  }
}

const clipText = (s: string, n = 80) =>
  s.length > n ? `${s.slice(0, n)}…` : s;
