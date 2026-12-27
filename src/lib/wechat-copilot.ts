import { z } from "zod";
import { looksForeign } from "@/lib/lang";

export const CopilotMessageSchema = z.object({
  sender: z.enum(["customer", "me", "system"]),
  senderName: z.string().trim().max(80).optional(),
  text: z.string().trim().min(1).max(2000),
});

export const CopilotSuggestRequestSchema = z.object({
  peerName: z.string().trim().max(160).optional(),
  wechatNo: z.string().trim().max(120).optional(),
  isGroup: z.boolean().optional(),
  messages: z.array(CopilotMessageSchema).max(60).default([]),
  /** 客户端本地沉淀的更早期长期记忆摘要（支持跨天/长群聊上下文延续） */
  conversationSummary: z.string().trim().max(2000).optional(),
  instruction: z.string().trim().max(800).optional(),
  tone: z.enum(["balanced", "professional", "friendly", "concise"]).optional(),
  replyLanguage: z.string().trim().max(32).optional(),
  includeCrmContext: z.boolean().optional(),
});

export type CopilotSuggestRequest = z.infer<typeof CopilotSuggestRequestSchema>;

export type CopilotCustomerCard = {
  matched: boolean;
  id?: string;
  name?: string;
  country?: string;
  grade?: string;
  status?: string;
  summary?: string;
  crmPath?: string;
};

export type CopilotSuggestionItem = {
  id: string;
  label: string;
  tag: string;
  text: string;
  translationZh?: string;
  strategy: string;
};

export type CopilotSuggestResponse = {
  ok: true;
  customer: CopilotCustomerCard;
  analysis: {
    intent: string;
    stage: string;
    summaryZh: string;
    customerLang: string;
    riskAlert: string | null;
    dataUsed: string[];
  };
  /** 滚动更新的长期记忆摘要，由客户端持久化保存用于后续长上下文衔接 */
  memorySummary?: string;
  suggestions: CopilotSuggestionItem[];
  generatedAt: string;
};

/** 清洗微信窗口标题中的人数后缀，例如 "德国项目群 (12)" -> "德国项目群" */
export function cleanWechatPeerTitle(raw?: string | null): { title: string; inferredGroup: boolean } {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return { title: "", inferredGroup: false };
  const m = /^(.*?)\s*[（(]\d+[）)]$/.exec(trimmed);
  if (m && m[1].trim()) {
    return { title: m[1].trim(), inferredGroup: true };
  }
  return { title: trimmed, inferredGroup: false };
}

/** 从最近聊天内容抽取产品关键词，用于在售产品库检索（优先保留含数字的 SKU/型号） */
export function extractCopilotSearchTerms(texts: string[]): string[] {
  const joined = texts.join(" ").slice(0, 1200);
  const stop = new Set([
    "hello", "hi", "thanks", "thank", "please", "price", "quote", "quotation", "order", "shipping", "delivery", "sample",
    "model", "product", "products", "need", "want", "check", "send", "about", "with", "from", "this", "that", "have",
    "your", "what", "when", "where", "could", "would", "good", "morning", "afternoon", "evening", "friend", "dear",
    "for", "and", "the", "are", "you", "can", "our", "how", "much", "many", "yes", "not", "but", "will", "just",
    "你好", "您好", "谢谢", "请问", "价格", "报价", "样品", "订单", "发货", "物流", "产品", "一下", "我们", "你们", "可以", "请问一下", "型号",
  ]);
  const tokens = joined.match(/[A-Za-z0-9][A-Za-z0-9._-]{2,24}|[\u4e00-\u9fa5]{2,8}/g) ?? [];
  const codeLike: string[] = [];
  const words: string[] = [];
  const seen = new Set<string>();
  for (const raw of tokens) {
    const t = raw.trim();
    const low = t.toLowerCase();
    if (stop.has(low) || /^\d{1,3}$/.test(t) || seen.has(low)) continue;
    seen.add(low);
    if (/[A-Za-z]/.test(t) && /\d/.test(t)) codeLike.push(t);
    else words.push(t);
  }
  return [...codeLike, ...words].slice(0, 6);
}

export type RawCopilotSuggestion = {
  label?: string;
  tag?: string;
  text?: string;
  translationZh?: string | null;
  strategy?: string;
};

/** 清理并规范化 AI 返回的 3 条候选回复 */
export function normalizeCopilotSuggestions(
  raw: RawCopilotSuggestion[] | undefined,
  forbiddenWords: string[] = [],
): CopilotSuggestionItem[] {
  const defaults = [
    { label: "专业推进", tag: "推荐" },
    { label: "友好亲切", tag: "自然" },
    { label: "简短高效", tag: "快回" },
  ];
  const arr = Array.isArray(raw) ? raw : [];
  const out: CopilotSuggestionItem[] = [];
  for (let i = 0; i < arr.length && out.length < 3; i++) {
    const item = arr[i];
    let text = String(item?.text ?? "").trim();
    if (!text) continue;
    for (const w of forbiddenWords) {
      if (w.trim()) text = text.replaceAll(w.trim(), "");
    }
    text = text.trim();
    if (!text) continue;
    const def = defaults[out.length] ?? { label: `建议 ${out.length + 1}`, tag: "备选" };
    const rawTrans = String(item?.translationZh ?? "").trim();
    const translationZh = rawTrans && rawTrans !== text && looksForeign(text, 2) ? rawTrans : undefined;
    out.push({
      id: `sug_${out.length + 1}`,
      label: String(item?.label ?? "").trim().slice(0, 16) || def.label,
      tag: String(item?.tag ?? "").trim().slice(0, 10) || def.tag,
      text: text.slice(0, 2000),
      translationZh: translationZh?.slice(0, 800),
      strategy: String(item?.strategy ?? "").trim().slice(0, 80) || "结合上下文自然推进沟通",
    });
  }
  return out;
}
