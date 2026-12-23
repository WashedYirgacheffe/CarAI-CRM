import { z } from "zod";
import { COUNTRIES } from "@/lib/crm";

/** 常见免费个人邮箱域名，用于可选的「过滤个人免费邮箱」规则 */
export const FREE_MAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.co.jp",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "qq.com",
  "163.com",
  "126.com",
  "sina.com",
  "sohu.com",
  "foxmail.com",
  "yeah.net",
  "139.com",
  "aliyun.com",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "gmx.com",
  "gmx.de",
  "web.de",
]);

export const LEAD_INTENT_OPTIONS = [
  { value: "inquiry", label: "询盘" },
  { value: "quotation", label: "询价议价" },
  { value: "order", label: "下单" },
  { value: "sample", label: "样品" },
  { value: "complaint", label: "投诉售后" },
  { value: "logistics", label: "物流" },
  { value: "payment", label: "付款" },
] as const;

const VALID_COUNTRY_CODES = new Set<string>(COUNTRIES.map((c) => c.code));
const VALID_INTENTS = new Set<string>(LEAD_INTENT_OPTIONS.map((i) => i.value));

export const leadIntakeRulesSchema = z.object({
  /** 陌生来信自动建线索 */
  mailEnabled: z.boolean().default(true),
  /** 公开询价表单（如 WhatsApp 询价表单）自动建线索 */
  formEnabled: z.boolean().default(true),
  /** 限定参与自动建线索的邮箱 ID；空数组 = 所有开启了「陌生来信建线索」的邮箱 */
  allowedMailboxIds: z.array(z.string().trim().min(1).max(60)).max(50).default([]),
  /** 限定 AI 识别的邮件意图（空数组 = 不限意图，收到即建线索；非空 = 等 AI 识别到指定意图才建线索） */
  mailIntents: z.array(z.string()).max(10).default([]),
  /** 主题或正文必须包含以下任意一个关键词（空数组 = 不限） */
  includeKeywords: z.array(z.string().trim().min(1).max(60)).max(40).default([]),
  /** 主题或正文包含以下任意一个关键词则跳过不建线索 */
  excludeKeywords: z.array(z.string().trim().min(1).max(60)).max(40).default([]),
  /** 排除发件人域名（如 alibaba-ads.com） */
  excludeDomains: z.array(z.string().trim().min(1).max(120)).max(60).default([]),
  /** 是否排除常见免费个人邮箱（gmail/qq/163/yahoo 等） */
  excludeFreeMail: z.boolean().default(false),
  /** 邮件/询盘正文最少字符数（0 = 不限） */
  minBodyLength: z.number().int().min(0).max(5000).default(0),
  /** 限定国家/地区两位代码（空数组 = 全部国家/地区） */
  allowedCountries: z.array(z.string()).max(100).default([]),
  /** 新进入线索的默认归属方式 */
  defaultOwnerMode: z.enum(["source_user", "unassigned", "fixed"]).default("source_user"),
  /** defaultOwnerMode = fixed 时指定的负责人 ID */
  defaultOwnerId: z.string().trim().max(60).nullable().default(null),
  /** 同一邮箱在多少天内已有未转客户线索时去重不再新建（0 = 只要有未处理线索就去重） */
  dedupeDays: z.number().int().min(0).max(365).default(30),
});

export type LeadIntakeRules = z.infer<typeof leadIntakeRulesSchema>;

export const DEFAULT_LEAD_INTAKE_RULES: LeadIntakeRules = {
  mailEnabled: true,
  formEnabled: true,
  allowedMailboxIds: [],
  mailIntents: [],
  includeKeywords: [],
  excludeKeywords: [],
  excludeDomains: [],
  excludeFreeMail: false,
  minBodyLength: 0,
  allowedCountries: [],
  defaultOwnerMode: "source_user",
  defaultOwnerId: null,
  dedupeDays: 30,
};

/** 逗号/换行分隔字符串转去重数组 */
export function splitRuleTokens(raw: string | string[] | undefined | null, lower = false): string[] {
  const list = Array.isArray(raw)
    ? raw
    : String(raw ?? "")
        .split(/[,，;\n\r]+/)
        .map((x) => x.trim());
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const cleaned = (lower ? item.toLowerCase() : item).trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

/** 从数据库 JSON 安全归一化成完整规则对象 */
export function normalizeLeadIntakeRules(raw: unknown): LeadIntakeRules {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const parsed = leadIntakeRulesSchema.safeParse({
    mailEnabled: typeof obj.mailEnabled === "boolean" ? obj.mailEnabled : DEFAULT_LEAD_INTAKE_RULES.mailEnabled,
    formEnabled: typeof obj.formEnabled === "boolean" ? obj.formEnabled : DEFAULT_LEAD_INTAKE_RULES.formEnabled,
    allowedMailboxIds: Array.isArray(obj.allowedMailboxIds) ? splitRuleTokens(obj.allowedMailboxIds.map(String)) : [],
    mailIntents: Array.isArray(obj.mailIntents)
      ? splitRuleTokens(obj.mailIntents.map(String), true).filter((x) => VALID_INTENTS.has(x))
      : [],
    includeKeywords: splitRuleTokens(obj.includeKeywords as string[] | string | undefined),
    excludeKeywords: splitRuleTokens(obj.excludeKeywords as string[] | string | undefined),
    excludeDomains: splitRuleTokens(obj.excludeDomains as string[] | string | undefined, true).map((d) => d.replace(/^@/, "")),
    excludeFreeMail: Boolean(obj.excludeFreeMail),
    minBodyLength: Number.isFinite(Number(obj.minBodyLength)) ? Math.max(0, Math.min(5000, Math.round(Number(obj.minBodyLength)))) : 0,
    allowedCountries: Array.isArray(obj.allowedCountries)
      ? splitRuleTokens(obj.allowedCountries.map((x) => String(x).toUpperCase())).filter((c) => VALID_COUNTRY_CODES.has(c))
      : [],
    defaultOwnerMode:
      obj.defaultOwnerMode === "unassigned" || obj.defaultOwnerMode === "fixed" || obj.defaultOwnerMode === "source_user"
        ? obj.defaultOwnerMode
        : "source_user",
    defaultOwnerId: typeof obj.defaultOwnerId === "string" && obj.defaultOwnerId.trim() ? obj.defaultOwnerId.trim() : null,
    dedupeDays: Number.isFinite(Number(obj.dedupeDays)) ? Math.max(0, Math.min(365, Math.round(Number(obj.dedupeDays)))) : 30,
  });
  return parsed.success ? parsed.data : { ...DEFAULT_LEAD_INTAKE_RULES };
}

export type LeadCandidate = {
  channel: "mail" | "form";
  mailboxId?: string | null;
  email?: string | null;
  subject?: string | null;
  body?: string | null;
  country?: string | null;
  aiIntent?: string | null;
};

export type LeadEvalResult = {
  allowed: boolean;
  /** true 表示需要等待 AI 识别邮件意图后再决定是否建线索 */
  deferForIntent?: boolean;
  reason?: string;
};

/** 评估一条来信/询盘是否满足当前企业的线索入池范围和条件 */
export function evaluateLeadCandidate(rules: LeadIntakeRules, c: LeadCandidate): LeadEvalResult {
  if (c.channel === "mail" && !rules.mailEnabled) {
    return { allowed: false, reason: "已关闭邮件自动建线索" };
  }
  if (c.channel === "form" && !rules.formEnabled) {
    return { allowed: false, reason: "已关闭询价表单自动建线索" };
  }
  if (c.channel === "mail" && rules.allowedMailboxIds.length > 0 && (!c.mailboxId || !rules.allowedMailboxIds.includes(c.mailboxId))) {
    return { allowed: false, reason: "该邮箱不在允许自动建线索范围内" };
  }

  const email = (c.email ?? "").trim().toLowerCase();
  const domain = email.includes("@") ? email.split("@").pop() ?? "" : "";
  if (domain) {
    if (rules.excludeFreeMail && FREE_MAIL_DOMAINS.has(domain)) {
      return { allowed: false, reason: `已排除免费邮箱域名 ${domain}` };
    }
    if (rules.excludeDomains.some((d) => domain === d || domain.endsWith(`.${d}`))) {
      return { allowed: false, reason: `已排除发件域名 ${domain}` };
    }
  }

  const country = (c.country ?? "").trim().toUpperCase();
  if (rules.allowedCountries.length > 0 && country && !rules.allowedCountries.includes(country)) {
    return { allowed: false, reason: `国家 ${country} 不在入池范围内` };
  }

  const bodyText = (c.body ?? "").trim();
  const fullText = `${c.subject ?? ""}\n${bodyText}`.toLowerCase();

  if (rules.minBodyLength > 0 && bodyText.length < rules.minBodyLength) {
    return { allowed: false, reason: `正文长度不足 ${rules.minBodyLength} 字` };
  }

  if (rules.excludeKeywords.length > 0) {
    const hit = rules.excludeKeywords.find((kw) => fullText.includes(kw.toLowerCase()));
    if (hit) return { allowed: false, reason: `命中排除关键词「${hit}」` };
  }

  if (rules.includeKeywords.length > 0) {
    const hit = rules.includeKeywords.some((kw) => fullText.includes(kw.toLowerCase()));
    if (!hit) return { allowed: false, reason: "未命中必含关键词" };
  }

  if (c.channel === "mail" && rules.mailIntents.length > 0) {
    const intent = (c.aiIntent ?? "").trim().toLowerCase();
    if (!intent) {
      return { allowed: false, deferForIntent: true, reason: "等待 AI 识别邮件意图后再入池" };
    }
    if (!rules.mailIntents.includes(intent)) {
      return { allowed: false, reason: `邮件意图「${intent}」不在入池条件内` };
    }
  }

  return { allowed: true };
}

/** 计算新线索默认归属负责人 */
export function resolveLeadOwnerId(rules: LeadIntakeRules, sourceUserId: string | null): string | null {
  if (rules.defaultOwnerMode === "unassigned") return null;
  if (rules.defaultOwnerMode === "fixed" && rules.defaultOwnerId) return rules.defaultOwnerId;
  return sourceUserId;
}

/** 将规则转成面向业务员和 AI 的简明摘要行 */
export function summarizeLeadIntakeRules(rules: LeadIntakeRules): string[] {
  const lines: string[] = [];
  const channels = [rules.mailEnabled && "陌生来信", rules.formEnabled && "询价表单"].filter(Boolean);
  lines.push(`入池渠道：${channels.length ? channels.join("、") : "均已关闭（仅手动建线索）"}`);
  if (rules.allowedMailboxIds.length) lines.push(`限定邮箱：已指定 ${rules.allowedMailboxIds.length} 个邮箱`);
  if (rules.mailIntents.length) {
    const map = Object.fromEntries(LEAD_INTENT_OPTIONS.map((o) => [o.value, o.label]));
    lines.push(`限定邮件意图：${rules.mailIntents.map((i) => map[i] ?? i).join("、")}`);
  }
  if (rules.includeKeywords.length) lines.push(`必须包含关键词：${rules.includeKeywords.join("、")}`);
  if (rules.excludeKeywords.length) lines.push(`排除关键词：${rules.excludeKeywords.join("、")}`);
  if (rules.excludeDomains.length) lines.push(`排除域名：${rules.excludeDomains.join("、")}`);
  if (rules.excludeFreeMail) lines.push("已排除常见个人免费邮箱");
  if (rules.minBodyLength > 0) lines.push(`正文至少 ${rules.minBodyLength} 字`);
  if (rules.allowedCountries.length) lines.push(`限定国家：${rules.allowedCountries.join("、")}`);
  lines.push(
    `默认归属：${
      rules.defaultOwnerMode === "unassigned"
        ? "统一进「待分配」池"
        : rules.defaultOwnerMode === "fixed"
          ? "指定固定负责人"
          : "归属来源业务员"
    } · ${rules.dedupeDays > 0 ? `${rules.dedupeDays} 天内同邮箱去重` : "未处理同邮箱去重"}`,
  );
  return lines;
}
