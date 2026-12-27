import "server-only";
import { randomBytes } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { aiConfigured, aiJson, clip } from "@/server/ai";
import { touchCustomer } from "@/server/pool";
import { createNotification } from "@/server/notifications";
import { formShareUrl, productShareUrl, quotationShareUrl } from "@/server/share";
import { productPayload } from "@/server/share-track";
import { getObject, putObject } from "@/server/storage";
import { MIME_OF } from "@/server/uploads";
import { formatDate, formatDateTime, formatMoney } from "@/lib/crm";
import { REMINDER_KINDS, TIME_PRESETS, presetDate, type TimePreset } from "@/lib/reminders";
import {
  TONE_PRESET_OPTIONS,
  evaluateAutopilotScope,
  findEscalationHit,
  isDisclaimerAccepted,
  isWithinActiveHours,
  normalizeReceptionFlow,
  sanitizeAutopilotReply,
  wallClockInTz,
  type ActionTakenRecord,
  type DataReadRecord,
  type DigestChatSummary,
  type LearnedVoiceProfile,
} from "@/lib/wa-autopilot";
import { gatherAutopilotContext, loadWorkerUserScope, scopeHasPerm } from "./autopilot-context";
import { learnAutopilotVoice } from "./autopilot-learn";

const PRESET_KEYS = new Set<string>(TIME_PRESETS.map((p) => p.key));
const inProgressChats = new Set<string>();
const MAX_CHAT_AGE_MS = 6 * 3600_000;

function waTypeOf(mime: string) {
  if (["image/jpeg", "image/png", "image/webp"].includes(mime)) return "image";
  if (mime === "video/mp4") return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "document";
}

/** 内部排队发送一条由 AI 全自动托管生成的 WhatsApp 消息（带 sendSource='autopilot' 与审计 runId） */
async function queueAutopilotWaMessage(params: {
  tenantId: string;
  accountId: string;
  chatId: string;
  userId: string;
  runId: string;
  body: string;
  type?: string;
  mediaKey?: string | null;
  mediaMime?: string | null;
  mediaName?: string | null;
  mediaSize?: number | null;
}): Promise<string> {
  const now = new Date();
  const type = params.type ?? "text";
  const preview =
    type === "text"
      ? params.body
      : `${{ image: "[图片]", video: "[视频]", audio: "[语音]" }[type] ?? `[文件] ${params.mediaName ?? ""}`} ${params.body}`.trim();

  const [created] = await prisma.$transaction([
    prisma.waMessage.create({
      data: {
        tenantId: params.tenantId,
        accountId: params.accountId,
        chatId: params.chatId,
        fromMe: true,
        type,
        body: params.body,
        mediaKey: params.mediaKey ?? null,
        mediaMime: params.mediaMime ?? null,
        mediaName: params.mediaName ?? null,
        mediaSize: params.mediaSize ?? null,
        status: "QUEUED",
        sentById: params.userId,
        sendSource: "autopilot",
        autopilotRunId: params.runId,
        timestamp: now,
      },
      select: { id: true },
    }),
    prisma.waChat.update({
      where: { id: params.chatId },
      data: {
        lastMessageAt: now,
        lastText: preview.slice(0, 200),
        lastFromMe: true,
        archived: false,
        autopilotLastReplyAt: now,
      },
    }),
  ]);
  return created.id;
}

/** 构造口吻模仿指令块 */
function buildToneInstruction(config: {
  toneMode: string;
  tonePreset: string;
  toneCustomRules: string | null;
  toneForbiddenWords: string[];
  learnedStyle: unknown;
}): string {
  const preset = TONE_PRESET_OPTIONS.find((x) => x.value === config.tonePreset) ?? TONE_PRESET_OPTIONS[0];
  const learned = (config.learnedStyle && typeof config.learnedStyle === "object" ? config.learnedStyle : null) as LearnedVoiceProfile | null;
  const parts: string[] = [];

  if ((config.toneMode === "learned" || config.toneMode === "hybrid") && learned?.styleInstructions) {
    parts.push(`【必须高度模仿我本人的真实口吻】\n${learned.styleInstructions}`);
    if (learned.greetingStyle) parts.push(`- 称呼开头习惯：${learned.greetingStyle}`);
    if (learned.closingStyle) parts.push(`- 结尾习惯：${learned.closingStyle}`);
    if (learned.sentenceStyle) parts.push(`- 句式节奏：${learned.sentenceStyle}`);
    if (learned.punctuationEmoji) parts.push(`- 标点与表情：${learned.punctuationEmoji}`);
    if (learned.phrasingHabits?.length) parts.push(`- 我的高频常用表达：${learned.phrasingHabits.join(" / ")}`);
    if (learned.avoidPatterns?.length) parts.push(`- 绝对避免的机器腔表达：${learned.avoidPatterns.join(" / ")}`);
    if (learned.fewShotExamples?.length) {
      const examples = learned.fewShotExamples
        .slice(0, 8)
        .map((ex, i) => `${i + 1}. ${ex.customerSaid ? `客户说：「${ex.customerSaid}」→ ` : ""}我真实回：「${ex.humanReplied}」`)
        .join("\n");
      parts.push(`【我真实手打的历史示范（模仿这种语感，不要照抄内容）】\n${examples}`);
    }
  } else {
    parts.push(`【回复口吻风格：${preset.label}】\n${preset.instruction}`);
  }

  if (config.toneCustomRules?.trim()) {
    parts.push(`【用户额外口吻要求】\n${config.toneCustomRules.trim().slice(0, 800)}`);
  }
  if (config.toneForbiddenWords.length > 0) {
    parts.push(`【严禁出现的词汇】${config.toneForbiddenWords.join("、")}`);
  }
  parts.push("【通用真实感铁律】严禁暴露自己是 AI、机器人或自动回复系统；回复语言自动跟随客户使用的语言；保持 WhatsApp 自然短句节奏，必要时拆成 1～2 条短消息，不要写邮件格式的长信。");
  return parts.join("\n");
}

/** 构造客户接待流程指引块 */
function buildReceptionFlowBlock(rawFlow: unknown, escalationKeywords: string[], unknownInfoPolicy: string): string {
  const stages = normalizeReceptionFlow(rawFlow).filter((s) => s.enabled);
  const stageText = stages
    .map((s, i) => `${i + 1}. [${s.id}] ${s.name}\n   触发场景：${s.trigger}\n   执行指引：${s.guidance}`)
    .join("\n");
  const policyText =
    unknownInfoPolicy === "silent_notify"
      ? "遇到数据库没有的信息时：不要自动回复（shouldReply=false），设置 escalate=true，立即建待办并静默通知业务员人工处理。"
      : unknownInfoPolicy === "ask_clarification"
        ? "遇到数据库没有的信息时：先礼貌追问客户补充关键规格/数量/交期细节，同时建待办通知业务员核实。"
        : "遇到数据库没有的信息时：坦诚自然地回复“我马上跟工厂/同事确认一下尽快回复你”，绝不编造数字，同时自动创建待办提醒业务员核实。";

  return `【客户接待流程 SOP】\n${stageText}\n\n【未知信息处理策略】\n${policyText}\n\n【转人工升级触发词】\n${escalationKeywords.join("、")}`;
}

type AiReplyDecision = {
  shouldReply?: boolean;
  skipReason?: string;
  customerIntent?: string;
  receptionStage?: string;
  confidence?: number;
  reasoning?: string;
  replyMessages?: string[];
  escalate?: boolean;
  escalationReason?: string;
  todos?: { title?: string; kind?: string; when?: string; note?: string }[];
  followUpNote?: string;
  labActions?: {
    type?: "push_product" | "push_quotation" | "push_form" | "push_file";
    productId?: string;
    withPrice?: boolean;
    quotationId?: string;
    formKind?: "inquiry" | "shipping";
    fileId?: string;
    caption?: string;
    reason?: string;
  }[];
};

/** 避免短时间内创建标题高度重复的未完成待办 */
function isDuplicateTodo(title: string, existingTitles: string[]): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
  const a = norm(title);
  if (a.length < 3) return true;
  return existingTitles.some((e) => {
    const b = norm(e);
    return b === a || (a.length >= 6 && (b.includes(a) || a.includes(b)));
  });
}

/**
 * 实时 WhatsApp AI 全自动托管主循环（worker 每 5 秒触发一次）。
 * 1. 自动识别新来消息并按 replyDelaySec 聚合防抖；
 * 2. 校验责任声明书、连接状态、托管范围、黑名单、工作时段、人工介入暂停期与每日频控；
 * 3. 读取全库关联信息并记录 dataReads 审计清单；
 * 4. 模仿真实口吻回复 + 按实验室配置决定是否免确认主动推单据/产品 + 自动建待办与升级提醒。
 */
export async function runWaAutopilot(log: (...a: unknown[]) => void = () => {}) {
  if (!aiConfigured()) return;

  const configs = await prisma.waAutopilotConfig.findMany({
    where: {
      enabled: true,
      disclaimerAcceptedAt: { not: null },
      account: { status: "CONNECTED" },
      user: { status: "ACTIVE" },
    },
    include: {
      tenant: { select: { timezone: true } },
    },
  });
  if (!configs.length) return;

  const now = new Date();

  for (const config of configs) {
    if (!isDisclaimerAccepted(config)) continue;

    const tz = config.tenant.timezone || "Asia/Shanghai";
    const clock = wallClockInTz(now, tz);
    if (config.activeHoursEnabled && !isWithinActiveHours(clock.hhmm, config.activeHoursStart, config.activeHoursEnd)) {
      continue;
    }

    const delayCutoff = new Date(now.getTime() - Math.max(5, config.replyDelaySec) * 1000);
    const oldestCutoff = new Date(now.getTime() - MAX_CHAT_AGE_MS);

    const candidateChats = await prisma.waChat.findMany({
      where: {
        tenantId: config.tenantId,
        accountId: config.accountId,
        lastFromMe: false,
        archived: false,
        autopilotMode: { not: "off" },
        lastMessageAt: { lte: delayCutoff, gte: oldestCutoff },
        OR: [{ autopilotPausedUntil: null }, { autopilotPausedUntil: { lte: now } }],
      },
      orderBy: { lastMessageAt: "asc" },
      take: 6,
      include: {
        customer: { select: { id: true, name: true, grade: true, statusId: true, tags: true } },
      },
    });
    if (!candidateChats.length) continue;

    const scope = await loadWorkerUserScope(config.userId);
    if (!scope || !scopeHasPerm(scope, "whatsapp.use") || !scopeHasPerm(scope, "ai.use")) continue;

    for (const chat of candidateChats) {
      if (inProgressChats.has(chat.id)) continue;

      const scopeCheck = evaluateAutopilotScope(config, {
        id: chat.id,
        phone: chat.phone,
        autopilotMode: chat.autopilotMode,
        customer: chat.customer,
      });
      if (!scopeCheck.allowed) continue;

      // 找出该会话最新未处理的一批连续客户消息
      const recentMsgs = await prisma.waMessage.findMany({
        where: { tenantId: config.tenantId, chatId: chat.id, hiddenAt: null },
        orderBy: { timestamp: "desc" },
        take: 12,
        select: { id: true, fromMe: true, body: true, type: true, timestamp: true },
      });
      const latestBurst: typeof recentMsgs = [];
      for (const m of recentMsgs) {
        if (m.fromMe) break;
        latestBurst.push(m);
      }
      if (!latestBurst.length) continue;
      latestBurst.reverse();
      const newestIncomingId = latestBurst[latestBurst.length - 1].id;

      // 是否已经处理过这条最新消息（避免重复触发）
      const alreadyHandled = await prisma.waAutopilotRun.findFirst({
        where: {
          configId: config.id,
          chatId: chat.id,
          kind: "reply",
          triggerMsgIds: { has: newestIncomingId },
        },
        select: { id: true },
      });
      if (alreadyHandled) continue;

      // 校验单客户每日自动回复上限
      const dayStart = new Date(now.getTime() - 24 * 3600_000);
      const dailyCount = await prisma.waAutopilotRun.count({
        where: {
          configId: config.id,
          chatId: chat.id,
          kind: "reply",
          status: { in: ["replied", "escalated"] },
          createdAt: { gte: dayStart },
        },
      });
      if (dailyCount >= Math.max(1, config.maxDailyRepliesPerChat)) {
        await prisma.waAutopilotRun.create({
          data: {
            tenantId: config.tenantId,
            configId: config.id,
            accountId: config.accountId,
            userId: config.userId,
            chatId: chat.id,
            customerId: chat.customerId,
            kind: "reply",
            status: "blocked",
            triggerMsgIds: latestBurst.map((m) => m.id),
            triggerSnippet: latestBurst.map((m) => m.body).join(" / ").slice(0, 300),
            reasoning: `该会话近 24 小时已自动回复 ${dailyCount} 次，达到单客户每日上限（${config.maxDailyRepliesPerChat} 次），已自动暂停并提醒人工介入。`,
            escalated: true,
            escalationReason: "达到单客户每日自动回复上限",
          },
        });
        await createNotification({
          tenantId: config.tenantId,
          userId: config.userId,
          type: "autopilot_escalation",
          title: `AI 托管已达单日回复上限：${chat.customer?.name || chat.name || `+${chat.phone}`}`,
          body: `该客户近 24 小时已自动回复 ${dailyCount} 次，请人工查看并接管会话。`,
          link: `/whatsapp?chat=${chat.id}`,
          dedupeKey: `ap_cap:${chat.id}:${clock.dateKey}`,
        }).catch(() => {});
        continue;
      }

      inProgressChats.add(chat.id);
      try {
        await handleChatAutopilotReply(config, scope, chat, latestBurst, log);
      } catch (e) {
        log("[wa-autopilot]", chat.id, "error:", e instanceof Error ? e.message : String(e));
      } finally {
        inProgressChats.delete(chat.id);
      }
    }
  }
}

async function handleChatAutopilotReply(
  config: Awaited<ReturnType<typeof prisma.waAutopilotConfig.findMany>>[number] & { tenant: { timezone: string } },
  scope: NonNullable<Awaited<ReturnType<typeof loadWorkerUserScope>>>,
  chat: { id: string; name: string | null; phone: string | null; customerId: string | null; customer: { id: string; name: string } | null },
  latestBurst: { id: string; body: string; type: string; timestamp: Date }[],
  log: (...a: unknown[]) => void,
) {
  const started = Date.now();
  const tz = scope.timezone;
  const triggerMsgIds = latestBurst.map((m) => m.id);
  const triggerText = latestBurst.map((m) => m.body).join("\n").trim();
  const triggerSnippet = triggerText.slice(0, 320);

  const labActive = Boolean(config.labAutoPushEnabled && config.labRiskAcceptedAt);
  const ctx = await gatherAutopilotContext({
    scope,
    chatId: chat.id,
    accountId: config.accountId,
    labAllowedFileCategories: config.labAllowedFileCategories,
    includeFiles: labActive && config.labPushFiles,
    incomingTexts: latestBurst.map((m) => m.body),
  });
  if (!ctx) return;

  const hardEscalationKeyword = findEscalationHit(triggerText, config.escalationKeywords);

  const transcriptText = ctx.transcript
    .map((m) => {
      const role = !m.fromMe ? "客户" : m.sendSource === "autopilot" ? "我(AI托管)" : "我(人工)";
      return `[${formatDateTime(m.timestamp, tz)}] ${role}: ${m.body}`;
    })
    .join("\n");

  const labCaps: string[] = [];
  if (labActive) {
    if (config.labPushProducts && ctx.eligibleProductIds.size > 0) {
      labCaps.push(
        `- push_product：直接发送在售产品图与产品卡链接（productId 必须来自上方【CRM 在售产品库】；${config.labPushProductPrice ? "允许附带数据库参考单价 withPrice=true" : "禁止附带单价，withPrice 必须为 false"}）`,
      );
    }
    if (config.labPushQuotations && ctx.eligibleQuotationIds.size > 0) {
      labCaps.push(`- push_quotation：直接发送该客户已审批可推送的报价单链接（quotationId 必须来自上方“可自动推送:是”的报价单）`);
    }
    if (config.labPushForms) {
      labCaps.push(`- push_form：直接发送询价表单（formKind="inquiry"）或收货信息表单（formKind="shipping"）`);
    }
    if (config.labPushFiles && ctx.eligibleFileIds.size > 0) {
      labCaps.push(`- push_file：直接发送客户资料库白名单文件（fileId 必须来自上方【客户资料库中允许自动发送的文件】）`);
    }
  }

  const labPrompt = labCaps.length
    ? `【实验室进阶能力已开启（谨慎使用，仅在客户明确索要或确实有助成交时最多触发 1～2 项）】\n${labCaps.join("\n")}`
    : "【实验室进阶能力未开启】labActions 必须返回空数组 []，不要试图发送单据链接或产品卡片，只需用自然文字回复。";

  const kindsStr = Object.values(REMINDER_KINDS)
    .filter((k) => !["sequence_activated", "payment_overdue", "approval"].includes(k.key))
    .map((k) => `${k.key}=${k.label}`)
    .join("，");

  const systemPrompt = [
    `你是外贸业务员「${scope.name}」的 WhatsApp 全自动托管分身。你要基于 CRM 数据库真实数据、接待 SOP 与业务员的真实口吻，判断是否回复、怎么回复，并自动提取待办与跟进。`,
    buildToneInstruction(config),
    buildReceptionFlowBlock(config.receptionFlow, config.escalationKeywords, config.unknownInfoPolicy),
    config.customSystemPrompt?.trim() ? `【业务员特别红线与业务规则】\n${config.customSystemPrompt.trim().slice(0, 1200)}` : "",
    labPrompt,
    "【绝对安全底线】1) 严禁编造数据库里没有的价格、库存、交期、提单号、收款账号；2) 严禁擅自同意大额降价、退款赔付或修改银行收款账号；3) 若对方发的是明显广告推销/群发垃圾/单纯结束语无需再回，设 shouldReply=false；4) 只输出一个合法 JSON 对象，不要输出任何额外文字。",
  ]
    .filter(Boolean)
    .join("\n\n");

  const userPrompt = `当前时间（${tz}）：${formatDateTime(new Date(), tz)}
客户对象：${ctx.customerName || chat.name || `+${chat.phone ?? "未知"}`}
${hardEscalationKeyword ? `⚠️ 系统已检测到客户最新消息命中敏感升级关键词「${hardEscalationKeyword}」，请务必将 escalate 设为 true，谨慎安抚且绝不擅自承诺！` : ""}

===== 数据库已读取信息 =====
${clip(ctx.promptBlock, 12_000)}

===== 最近 WhatsApp 聊天记录 =====
${clip(transcriptText, 7000)}

===== 客户最新发来（待处理） =====
${clip(triggerText, 2500)}

请综合分析并输出 JSON：
{
  "shouldReply": true 或 false,
  "skipReason": "若不回复，用中文写明原因",
  "customerIntent": "询盘 | 询价议价 | 下单确认 | 样品打样 | 交期催单 | 物流查询 | 付款水单 | 投诉售后 | 日常沟通 | 广告推广 | 其他",
  "receptionStage": "命中的接待流程 stage id（如 product_and_quote）",
  "confidence": 0 到 100 整数,
  "reasoning": "用简体中文详细说明你的判断依据：读取并核对了数据库里哪些信息、为什么决定这样回复/跳过、为什么创建待办或转人工（80～260字）",
  "replyMessages": ["发给客户的第 1 条自然回复（跟随客户语言）", "可选第 2 条短句，最多 2 条"],
  "escalate": true 或 false,
  "escalationReason": "若需转人工，写明原因",
  "todos": [
    {
      "title": "具体要做的待办标题（不超过 35 字，不要与已有未完成待办重复）",
      "kind": "从这些 key 中选：${kindsStr}",
      "when": "${[...PRESET_KEYS].join(" | ")} 之一",
      "note": "补充细节：客户问了什么/要核实什么"
    }
  ],
  "followUpNote": "如果本轮对话包含实质业务进展（询价/确认需求/付款/物流/投诉等），写 1～2 句中文跟进记录；普通寒暄留空字符串",
  "labActions": [
    {"type": "push_product|push_quotation|push_form|push_file", "productId": "...", "withPrice": false, "quotationId": "...", "formKind": "inquiry|shipping", "fileId": "...", "caption": "可选附言", "reason": "为什么要主动发这项"}
  ]
}`;

  let decision: AiReplyDecision;
  try {
    decision = await aiJson<AiReplyDecision>({
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
      maxTokens: 2200,
      temperature: 0.35,
      timeoutMs: 65_000,
    });
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    await prisma.waAutopilotRun.create({
      data: {
        tenantId: config.tenantId,
        configId: config.id,
        accountId: config.accountId,
        userId: config.userId,
        chatId: chat.id,
        customerId: ctx.customerId,
        kind: "reply",
        status: "failed",
        triggerMsgIds,
        triggerSnippet,
        dataReads: ctx.dataReads as unknown as Prisma.InputJsonValue,
        error: err.slice(0, 400),
        durationMs: Date.now() - started,
      },
    });
    return;
  }

  // 发送前再次复核：AI 思考期间业务员是否已在手机/CRM 手动介入或关闭了托管
  const [freshConfig, freshChat] = await Promise.all([
    prisma.waAutopilotConfig.findUnique({ where: { id: config.id }, select: { enabled: true } }),
    prisma.waChat.findUnique({
      where: { id: chat.id },
      select: { lastFromMe: true, autopilotMode: true, autopilotPausedUntil: true },
    }),
  ]);
  const nowCheck = new Date();
  if (
    !freshConfig?.enabled ||
    !freshChat ||
    freshChat.lastFromMe ||
    freshChat.autopilotMode === "off" ||
    (freshChat.autopilotPausedUntil && freshChat.autopilotPausedUntil > nowCheck)
  ) {
    await prisma.waAutopilotRun.create({
      data: {
        tenantId: config.tenantId,
        configId: config.id,
        accountId: config.accountId,
        userId: config.userId,
        chatId: chat.id,
        customerId: ctx.customerId,
        kind: "reply",
        status: "blocked",
        triggerMsgIds,
        triggerSnippet,
        customerIntent: String(decision.customerIntent ?? "").slice(0, 40) || null,
        receptionStage: String(decision.receptionStage ?? "").slice(0, 40) || null,
        confidence: clampConfidence(decision.confidence),
        reasoning: `AI 已完成分析，但在发送前检测到人工已介入或托管已关闭，已自动取消外发。原判断：${String(decision.reasoning ?? "").slice(0, 400)}`,
        dataReads: ctx.dataReads as unknown as Prisma.InputJsonValue,
        durationMs: Date.now() - started,
      },
    });
    return;
  }

  const escalated = Boolean(decision.escalate || hardEscalationKeyword);
  const escalationReason =
    String(decision.escalationReason ?? "").trim().slice(0, 200) ||
    (hardEscalationKeyword ? `客户消息命中敏感升级词「${hardEscalationKeyword}」` : null);

  let shouldReply = decision.shouldReply !== false;
  if (escalated && config.unknownInfoPolicy === "silent_notify") {
    shouldReply = false;
  }

  const cleanReplies = shouldReply
    ? (Array.isArray(decision.replyMessages) ? decision.replyMessages : [])
        .map((x) => sanitizeAutopilotReply(String(x ?? ""), config.toneForbiddenWords))
        .filter((x) => x.length > 0)
        .slice(0, 2)
    : [];

  // 先落库一条 run 记录拿到 runId，便于消息反向关联
  const run = await prisma.waAutopilotRun.create({
    data: {
      tenantId: config.tenantId,
      configId: config.id,
      accountId: config.accountId,
      userId: config.userId,
      chatId: chat.id,
      customerId: ctx.customerId,
      kind: "reply",
      status: cleanReplies.length > 0 ? (escalated ? "escalated" : "replied") : escalated ? "escalated" : "skipped",
      triggerMsgIds,
      triggerSnippet,
      customerIntent: String(decision.customerIntent ?? "").slice(0, 40) || null,
      receptionStage: String(decision.receptionStage ?? "").slice(0, 40) || null,
      confidence: clampConfidence(decision.confidence),
      reasoning:
        String(decision.reasoning ?? decision.skipReason ?? "").trim().slice(0, 1200) ||
        (cleanReplies.length ? "已结合数据库信息自动回复客户。" : "判定当前消息无需回复。"),
      escalated,
      escalationReason,
      replyText: cleanReplies.join("\n\n") || null,
      dataReads: ctx.dataReads as unknown as Prisma.InputJsonValue,
    },
    select: { id: true },
  });

  const actionsTaken: ActionTakenRecord[] = [];
  const replyMessageIds: string[] = [];

  // 1. 排队发送自然文本回复
  for (const text of cleanReplies) {
    const msgId = await queueAutopilotWaMessage({
      tenantId: config.tenantId,
      accountId: config.accountId,
      chatId: chat.id,
      userId: config.userId,
      runId: run.id,
      body: text,
    });
    replyMessageIds.push(msgId);
    actionsTaken.push({
      type: "send_wa_reply",
      label: "自动回复 WhatsApp",
      detail: text.slice(0, 180),
      link: `/whatsapp?chat=${chat.id}`,
      targetId: msgId,
    });
  }

  // 2. 实验室进阶动作：免确认主动推送产品/报价单/表单/客户文件（严格服务端白名单校验）
  if (labActive && Array.isArray(decision.labActions) && decision.labActions.length > 0) {
    let labCount = 0;
    for (const act of decision.labActions) {
      if (labCount >= 2 || !act || typeof act !== "object") break;
      try {
        const res = await executeLabAction({
          config,
          scope,
          chat,
          ctx,
          runId: run.id,
          act,
        });
        if (res) {
          labCount++;
          replyMessageIds.push(res.messageId);
          actionsTaken.push(res.record);
        }
      } catch (e) {
        log("[wa-autopilot]", "lab action failed:", e instanceof Error ? e.message : String(e));
      }
    }
  }

  // 3. 自动创建待办与提醒（Requirement #2）
  if (config.autoCreateTodo) {
    const rawTodos = Array.isArray(decision.todos) ? decision.todos.slice(0, 3) : [];
    const seenTitles = [...ctx.openTaskTitles];
    // 若升级转人工但 AI 未主动给出待办，强制兜底创建一条高优转人工待办
    if (escalated && rawTodos.length === 0) {
      rawTodos.push({
        title: `【转人工】处理 ${ctx.customerName || chat.name || `+${chat.phone}`} 的 WhatsApp 事项`,
        kind: "autopilot_escalation",
        when: "h1",
        note: escalationReason || triggerSnippet.slice(0, 180),
      });
    }
    for (const t of rawTodos) {
      const title = String(t?.title ?? "").trim().slice(0, 180);
      if (!title || isDuplicateTodo(title, seenTitles)) continue;
      seenTitles.push(title);
      const kind = t?.kind && t.kind in REMINDER_KINDS ? t.kind : escalated ? "autopilot_escalation" : "autopilot_todo";
      const when: TimePreset = PRESET_KEYS.has(String(t?.when)) ? (t?.when as TimePreset) : escalated ? "h1" : "h2";
      const dueAt = presetDate(when, tz);
      const createdTask = await prisma.task.create({
        data: {
          tenantId: config.tenantId,
          title,
          kind,
          note: String(t?.note ?? "").trim().slice(0, 500) || `由 WhatsApp AI 全托管自动创建：${triggerSnippet.slice(0, 120)}`,
          dueAt,
          customerId: ctx.customerId,
          ownerId: config.userId,
          createdById: config.userId,
          link: `/whatsapp?chat=${chat.id}`,
        },
        select: { id: true },
      });
      actionsTaken.push({
        type: "create_task",
        label: "自动创建待办提醒",
        detail: `${title}（截止 ${formatDateTime(dueAt, tz)}）`,
        link: `/todo?view=list`,
        targetId: createdTask.id,
      });
    }
  }

  // 4. 自动记录即时跟进（若有实质进展且该客户可编辑，防频刷）
  const followUpNote = String(decision.followUpNote ?? "").trim();
  if (config.autoWriteFollowUp && followUpNote && ctx.customerId && ctx.customerCanEdit) {
    const recentFollow = await prisma.activity.findFirst({
      where: {
        tenantId: config.tenantId,
        customerId: ctx.customerId,
        event: "wa_autopilot_followup",
        createdAt: { gt: new Date(Date.now() - Math.max(15, config.followUpQuietMin) * 60_000) },
      },
      select: { id: true },
    });
    if (!recentFollow) {
      const act = await prisma.activity.create({
        data: {
          tenantId: config.tenantId,
          customerId: ctx.customerId,
          type: "FOLLOW_UP",
          method: "WHATSAPP",
          event: "wa_autopilot_followup",
          content: `【AI 全托管跟进】${followUpNote.slice(0, 1500)}`,
          userId: config.userId,
        },
        select: { id: true },
      });
      await touchCustomer(config.tenantId, ctx.customerId, new Date(), ["lastWaAt"]);
      actionsTaken.push({
        type: "create_followup",
        label: "自动撰写客户跟进",
        detail: followUpNote.slice(0, 180),
        link: `/customers/${ctx.customerId}`,
        targetId: act.id,
      });
    }
  }

  // 5. 若触发升级转人工，立即发站内通知 + 浏览器后台推送
  if (escalated) {
    const notif = await createNotification({
      tenantId: config.tenantId,
      userId: config.userId,
      type: "autopilot_escalation",
      title: `WhatsApp AI 托管请求人工介入：${ctx.customerName || chat.name || `+${chat.phone}`}`,
      body: escalationReason || `客户发来消息需要你亲自确认：${triggerSnippet.slice(0, 120)}`,
      link: `/whatsapp?chat=${chat.id}`,
      dedupeKey: `ap_esc:${run.id}`,
    }).catch(() => null);
    if (notif) {
      actionsTaken.push({
        type: "notify_human",
        label: "已推送人工介入提醒",
        detail: escalationReason || "已发送站内通知与浏览器推送",
        link: `/whatsapp?chat=${chat.id}`,
        targetId: notif.id,
      });
    }
  }

  const finalStatus =
    escalated
      ? "escalated"
      : replyMessageIds.length > 0
        ? "replied"
        : "skipped";

  await prisma.waAutopilotRun.update({
    where: { id: run.id },
    data: {
      status: finalStatus,
      replyMessageIds,
      actionsTaken: actionsTaken as unknown as Prisma.InputJsonValue,
      durationMs: Date.now() - started,
    },
  });

  log(
    "[wa-autopilot]",
    `chat=${chat.id}`,
    `status=${finalStatus}`,
    `replies=${replyMessageIds.length}`,
    `actions=${actionsTaken.length}`,
  );
}

/** 执行经过白名单强校验的实验室进阶主动推送 */
async function executeLabAction(params: {
  config: Awaited<ReturnType<typeof prisma.waAutopilotConfig.findMany>>[number];
  scope: NonNullable<Awaited<ReturnType<typeof loadWorkerUserScope>>>;
  chat: { id: string; name: string | null; customerId: string | null };
  ctx: NonNullable<Awaited<ReturnType<typeof gatherAutopilotContext>>>;
  runId: string;
  act: NonNullable<AiReplyDecision["labActions"]>[number];
}): Promise<{ messageId: string; record: ActionTakenRecord } | null> {
  const { config, scope, chat, ctx, runId, act } = params;
  const tz = scope.timezone;

  if (act.type === "push_product" && config.labPushProducts && act.productId && ctx.eligibleProductIds.has(act.productId)) {
    const p = await prisma.product.findFirst({ where: { id: act.productId, tenantId: config.tenantId, status: "ACTIVE" } });
    if (!p) return null;
    const withPrice = Boolean(act.withPrice && config.labPushProductPrice);
    const lines = [
      `*${p.nameEn || p.name}*`,
      p.model && `Model: ${p.model}`,
      p.spec && `Spec: ${p.spec}`,
      withPrice && Number(p.price) > 0 && `Price: ${formatMoney(p.price.toString(), p.currency)} / ${p.unit}`,
      p.moq && `MOQ: ${p.moq} ${p.unit}`,
      p.cartonQty && `Packing: ${p.cartonQty} ${p.unit}/carton${p.cartonSize ? `, ${p.cartonSize}` : ""}`,
      `Details & photos: ${productShareUrl(productPayload(p.id, { chatId: chat.id, price: withPrice }))}`,
    ].filter(Boolean);
    const body = lines.join("\n");
    const key = /^\/api\/files\/(.+)$/.exec(p.imageUrl ?? "")?.[1];
    const ext = key?.split(".").pop() ?? "";
    const hasImg = Boolean(key && key.startsWith(`${config.tenantId}/`) && ["jpg", "png", "webp"].includes(ext));
    const messageId = await queueAutopilotWaMessage({
      tenantId: config.tenantId,
      accountId: config.accountId,
      chatId: chat.id,
      userId: config.userId,
      runId,
      body,
      ...(hasImg ? { type: "image", mediaKey: key!, mediaMime: MIME_OF[ext], mediaName: `${p.sku}.${ext}` } : {}),
    });
    return {
      messageId,
      record: {
        type: "lab_push_product",
        label: "【实验室】主动推送产品信息",
        detail: `${p.sku} ${p.nameEn || p.name}${withPrice ? "（含参考单价）" : "（不含单价）"}${act.reason ? ` · ${act.reason}` : ""}`,
        link: `/products/${p.id}`,
        targetId: p.id,
        lab: true,
      },
    };
  }

  if (act.type === "push_quotation" && config.labPushQuotations && act.quotationId && ctx.eligibleQuotationIds.has(act.quotationId)) {
    const q = await prisma.quotation.findFirst({ where: { id: act.quotationId, tenantId: config.tenantId } });
    if (!q || q.approval === "PENDING" || q.approval === "REJECTED" || q.status === "DRAFT" || q.status === "EXPIRED" || q.status === "REJECTED") {
      return null;
    }
    if (chat.customerId && q.customerId !== chat.customerId) return null;
    const body = [
      `Here is our quotation *${q.no}*${q.validUntil ? ` (valid until ${formatDate(q.validUntil, tz)})` : ""}:`,
      quotationShareUrl(q.id),
      `Total: ${formatMoney(q.total.toString(), q.currency)}${q.tradeTerm ? ` ${q.tradeTerm}${q.port ? ` ${q.port}` : ""}` : ""}`,
    ].join("\n");
    const messageId = await queueAutopilotWaMessage({
      tenantId: config.tenantId,
      accountId: config.accountId,
      chatId: chat.id,
      userId: config.userId,
      runId,
      body,
    });
    if (q.status === "APPROVED") {
      await prisma.quotation.update({ where: { id: q.id }, data: { status: "SENT" } });
    }
    return {
      messageId,
      record: {
        type: "lab_push_quotation",
        label: "【实验室】主动推送报价单",
        detail: `报价单 ${q.no}（${formatMoney(q.total.toString(), q.currency)}）${act.reason ? ` · ${act.reason}` : ""}`,
        link: `/quotations/${q.id}`,
        targetId: q.id,
        lab: true,
      },
    };
  }

  if (act.type === "push_form" && config.labPushForms && (act.formKind === "inquiry" || act.formKind === "shipping")) {
    const body =
      act.formKind === "inquiry"
        ? `To quote you accurately, could you fill in this short inquiry form? It only takes a minute:\n${formShareUrl("inquiry", chat.id)}`
        : `Please confirm the consignee / shipping details here so we can prepare the documents:\n${formShareUrl("shipping", chat.id)}`;
    const messageId = await queueAutopilotWaMessage({
      tenantId: config.tenantId,
      accountId: config.accountId,
      chatId: chat.id,
      userId: config.userId,
      runId,
      body,
    });
    return {
      messageId,
      record: {
        type: "lab_push_form",
        label: act.formKind === "inquiry" ? "【实验室】主动推送询价表单" : "【实验室】主动推送收货表单",
        detail: act.reason || (act.formKind === "inquiry" ? "引导客户补充询盘规格" : "收集收货人及单证信息"),
        link: `/whatsapp?chat=${chat.id}`,
        targetId: messageId,
        lab: true,
      },
    };
  }

  if (act.type === "push_file" && config.labPushFiles && act.fileId && ctx.eligibleFileIds.has(act.fileId)) {
    const file = await prisma.crmFile.findFirst({ where: { id: act.fileId, tenantId: config.tenantId } });
    if (!file || !config.labAllowedFileCategories.includes(file.category)) return null;
    if (chat.customerId && file.customerId !== chat.customerId) return null;
    const ext = /\.([a-z0-9]{1,8})$/i.exec(file.name)?.[1]?.toLowerCase() || "bin";
    const key = `${config.tenantId}/wa/out-${Date.now().toString(36)}${randomBytes(6).toString("hex")}.${ext}`;
    const buf = await getObject(file.key);
    await putObject(key, buf, { contentType: file.mime });
    const messageId = await queueAutopilotWaMessage({
      tenantId: config.tenantId,
      accountId: config.accountId,
      chatId: chat.id,
      userId: config.userId,
      runId,
      body: String(act.caption ?? "").trim().slice(0, 400),
      type: waTypeOf(file.mime),
      mediaKey: key,
      mediaMime: file.mime,
      mediaName: file.name.slice(0, 200),
      mediaSize: file.size,
    });
    return {
      messageId,
      record: {
        type: "lab_push_file",
        label: "【实验室】主动推送客户文件",
        detail: `${file.name}${act.reason ? ` · ${act.reason}` : ""}`,
        link: chat.customerId ? `/customers/${chat.customerId}` : `/whatsapp?chat=${chat.id}`,
        targetId: file.id,
        lab: true,
      },
    };
  }

  return null;
}

function clampConfidence(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * 静默期自动跟进撰写与待办查漏补缺（Requirement #4）：
 * 当被托管会话有一轮完整沟通并静默超过 followUpQuietMin 分钟后，
 * 由 AI 汇总整段沟通记录，自动撰写正式客户跟进记录并补充遗漏的后续跟进待办。
 */
export async function runWaAutopilotFollowups(log: (...a: unknown[]) => void = () => {}) {
  if (!aiConfigured()) return;
  const configs = await prisma.waAutopilotConfig.findMany({
    where: {
      enabled: true,
      autoWriteFollowUp: true,
      disclaimerAcceptedAt: { not: null },
      user: { status: "ACTIVE" },
    },
    include: { tenant: { select: { timezone: true } } },
  });
  if (!configs.length) return;

  const now = new Date();
  for (const config of configs) {
    if (!isDisclaimerAccepted(config)) continue;
    const quietMs = Math.max(10, config.followUpQuietMin) * 60_000;
    const quietCutoff = new Date(now.getTime() - quietMs);
    const lookback = new Date(now.getTime() - 24 * 3600_000);

    // 找出近 24 小时有 AI 托管回复、且目前已静默超过 quietMs 的会话
    const chats = await prisma.waChat.findMany({
      where: {
        tenantId: config.tenantId,
        accountId: config.accountId,
        customerId: { not: null },
        autopilotLastReplyAt: { gte: lookback, lte: quietCutoff },
        lastMessageAt: { lte: quietCutoff },
      },
      orderBy: { autopilotLastReplyAt: "desc" },
      take: 6,
      include: { customer: { select: { id: true, name: true, ownerId: true } } },
    });
    if (!chats.length) continue;

    const scope = await loadWorkerUserScope(config.userId);
    if (!scope || !scopeHasPerm(scope, "ai.use")) continue;

    for (const chat of chats) {
      if (!chat.customerId || !chat.customer || !chat.autopilotLastReplyAt) continue;
      // 如果自上次托管回复之后已经做过静默期跟进总结，就跳过
      const lastFollowRun = await prisma.waAutopilotRun.findFirst({
        where: {
          configId: config.id,
          chatId: chat.id,
          kind: "followup",
          createdAt: { gte: chat.autopilotLastReplyAt },
        },
        select: { id: true },
      });
      if (lastFollowRun) continue;

      const started = Date.now();
      const tz = scope.timezone;
      const since = new Date(chat.autopilotLastReplyAt.getTime() - 6 * 3600_000);
      const [msgs, openTasks] = await Promise.all([
        prisma.waMessage.findMany({
          where: { tenantId: config.tenantId, chatId: chat.id, hiddenAt: null, timestamp: { gte: since } },
          orderBy: { timestamp: "asc" },
          take: 40,
          select: { id: true, fromMe: true, sendSource: true, body: true, timestamp: true },
        }),
        prisma.task.findMany({
          where: { tenantId: config.tenantId, ownerId: config.userId, done: false, OR: [{ customerId: chat.customerId }, { link: `/whatsapp?chat=${chat.id}` }] },
          select: { title: true },
          take: 15,
        }),
      ]);
      if (msgs.length < 2) continue;

      const transcript = msgs
        .map((m) => `[${formatDateTime(m.timestamp, tz)}] ${!m.fromMe ? "客户" : m.sendSource === "autopilot" ? "我(AI托管)" : "我(人工)"}: ${m.body}`)
        .join("\n");
      const kinds = Object.values(REMINDER_KINDS)
        .filter((k) => !["sequence_activated", "payment_overdue", "approval"].includes(k.key))
        .map((k) => `${k.key}=${k.label}`)
        .join("，");

      try {
        const ai = await aiJson<{
          worthLogging?: boolean;
          reasoning?: string;
          summary?: string;
          intent?: string;
          todos?: { title?: string; kind?: string; when?: string; note?: string }[];
        }>({
          system: "你是外贸 CRM 业务助理。分析一段已经结束（进入静默）的 WhatsApp AI 托管沟通，判断是否值得写一条正式的阶段性客户跟进记录，并检查是否需要设置下一步跟进待办。只输出合法 JSON。",
          messages: [
            {
              role: "user",
              content: `客户：${chat.customer.name}
今天：${formatDate(now, tz)}
已有未完成待办（不要重复创建）：${openTasks.map((t) => t.title).join("；") || "无"}

对话记录：
${clip(transcript, 8000)}

输出 JSON：
{
  "worthLogging": true 或 false（纯寒暄/无业务实质则 false）,
  "reasoning": "简短说明为什么决定写入跟进或跳过，以及待办设置逻辑",
  "intent": "一句话概括客户当前意向（20字内）",
  "summary": "简体中文阶段性跟进记录（2～4句）：客户需求、已同步信息、当前卡点与下一步，绝不编造数字",
  "todos": [{"title": "待办标题（35字内）", "kind": "场景 key", "when": "${[...PRESET_KEYS].join(" | ")} 之一", "note": "备注"}]
}
todos 最多 2 条，场景 key：${kinds}`,
            },
          ],
          maxTokens: 1400,
          temperature: 0.2,
          timeoutMs: 45_000,
        });

        const actionsTaken: ActionTakenRecord[] = [];
        const dataReads: DataReadRecord[] = [
          { source: "messages", label: "本轮托管对话记录", count: msgs.length, summary: `复盘近段 ${msgs.length} 条消息` },
          { source: "tasks", label: "已有未完成待办", count: openTasks.length, summary: `核对 ${openTasks.length} 条未完成待办防重复` },
        ];

        const summary = String(ai.summary ?? "").trim();
        if (ai.worthLogging && summary) {
          const act = await prisma.activity.create({
            data: {
              tenantId: config.tenantId,
              customerId: chat.customerId,
              type: "FOLLOW_UP",
              method: "WHATSAPP",
              event: "wa_autopilot_followup",
              content: `【AI 托管阶段跟进】${summary.slice(0, 2000)}`,
              userId: config.userId,
            },
            select: { id: true },
          });
          await touchCustomer(config.tenantId, chat.customerId, now, ["lastWaAt"]);
          actionsTaken.push({
            type: "create_followup",
            label: "自动撰写阶段跟进",
            detail: summary.slice(0, 180),
            link: `/customers/${chat.customerId}`,
            targetId: act.id,
          });
        }

        if (config.autoCreateTodo && Array.isArray(ai.todos)) {
          const seen = openTasks.map((t) => t.title);
          for (const t of ai.todos.slice(0, 2)) {
            const title = String(t?.title ?? "").trim().slice(0, 180);
            if (!title || isDuplicateTodo(title, seen)) continue;
            seen.push(title);
            const kind = t?.kind && t.kind in REMINDER_KINDS ? t.kind : "autopilot_todo";
            const when: TimePreset = PRESET_KEYS.has(String(t?.when)) ? (t?.when as TimePreset) : "tomorrow";
            const dueAt = presetDate(when, tz);
            const task = await prisma.task.create({
              data: {
                tenantId: config.tenantId,
                title,
                kind,
                note: String(t?.note ?? "").trim().slice(0, 400) || null,
                dueAt,
                customerId: chat.customerId,
                ownerId: config.userId,
                createdById: config.userId,
                link: `/whatsapp?chat=${chat.id}`,
              },
              select: { id: true },
            });
            actionsTaken.push({
              type: "create_task",
              label: "自动设置跟进待办",
              detail: `${title}（截止 ${formatDateTime(dueAt, tz)}）`,
              link: `/todo?view=list`,
              targetId: task.id,
            });
          }
        }

        await prisma.waAutopilotRun.create({
          data: {
            tenantId: config.tenantId,
            configId: config.id,
            accountId: config.accountId,
            userId: config.userId,
            chatId: chat.id,
            customerId: chat.customerId,
            kind: "followup",
            status: actionsTaken.length ? "done" : "skipped",
            customerIntent: String(ai.intent ?? "").slice(0, 40) || null,
            reasoning: String(ai.reasoning ?? "").slice(0, 800) || (actionsTaken.length ? "已自动汇总本轮托管沟通并生成跟进/待办。" : "无新增业务进展，跳过跟进记录。"),
            dataReads: dataReads as unknown as Prisma.InputJsonValue,
            actionsTaken: actionsTaken as unknown as Prisma.InputJsonValue,
            durationMs: Date.now() - started,
          },
        });
        if (actionsTaken.length) log("[wa-autopilot-followup]", chat.customer.name, `actions=${actionsTaken.length}`);
      } catch (e) {
        log("[wa-autopilot-followup]", chat.id, "error:", e instanceof Error ? e.message : String(e));
      }
    }
  }
}

/**
 * 生成并主动推送一份「每日全托管客户聊天总结」（支持定时任务与手动立即生成）。
 */
export async function generateAutopilotDigest(
  configId: string,
  opts: { manual?: boolean; pushNotification?: boolean } = {},
): Promise<{ ok: true; digestId: string; summary: string; chatCount: number } | { ok: false; error: string }> {
  const started = Date.now();
  const config = await prisma.waAutopilotConfig.findUnique({
    where: { id: configId },
    include: { tenant: { select: { timezone: true } } },
  });
  if (!config) return { ok: false, error: "未找到托管配置" };

  const now = new Date();
  const tz = config.tenant.timezone || "Asia/Shanghai";
  const { dateKey } = wallClockInTz(now, tz);

  const prevDigest = await prisma.waAutopilotDigest.findFirst({
    where: { configId: config.id, dateKey: { not: dateKey } },
    orderBy: { periodEnd: "desc" },
    select: { periodEnd: true },
  });
  const periodStart =
    prevDigest && now.getTime() - prevDigest.periodEnd.getTime() <= 36 * 3600_000
      ? prevDigest.periodEnd
      : new Date(now.getTime() - 24 * 3600_000);

  const runs = await prisma.waAutopilotRun.findMany({
    where: {
      configId: config.id,
      kind: { in: ["reply", "followup"] },
      createdAt: { gte: periodStart, lte: now },
      chatId: { not: null },
    },
    orderBy: { createdAt: "asc" },
    include: {
      chat: { select: { id: true, name: true, phone: true } },
      customer: { select: { id: true, name: true } },
    },
  });

  const chatMap = new Map<
    string,
    {
      chatId: string;
      chatName: string;
      phone: string | null;
      customerId: string | null;
      customerName: string | null;
      aiReplyCount: number;
      escalated: boolean;
      labPushes: number;
      intents: string[];
      notes: string[];
    }
  >();

  let replyCount = 0;
  let todoCount = 0;
  let followupCount = 0;
  let escalatedCount = 0;
  let labPushCount = 0;

  for (const r of runs) {
    if (!r.chatId) continue;
    const actions = (Array.isArray(r.actionsTaken) ? r.actionsTaken : []) as ActionTakenRecord[];
    const rReplies = actions.filter((a) => a.type === "send_wa_reply").length;
    const rTodos = actions.filter((a) => a.type === "create_task").length;
    const rFollows = actions.filter((a) => a.type === "create_followup").length;
    const rLabs = actions.filter((a) => a.lab).length;
    replyCount += rReplies;
    todoCount += rTodos;
    followupCount += rFollows;
    labPushCount += rLabs;
    if (r.escalated) escalatedCount++;

    let entry = chatMap.get(r.chatId);
    if (!entry) {
      entry = {
        chatId: r.chatId,
        chatName: r.chat?.name || (r.chat?.phone ? `+${r.chat.phone}` : "未知会话"),
        phone: r.chat?.phone ?? null,
        customerId: r.customer?.id ?? null,
        customerName: r.customer?.name ?? null,
        aiReplyCount: 0,
        escalated: false,
        labPushes: 0,
        intents: [],
        notes: [],
      };
      chatMap.set(r.chatId, entry);
    }
    entry.aiReplyCount += rReplies;
    entry.labPushes += rLabs;
    if (r.escalated) entry.escalated = true;
    if (r.customerIntent && !entry.intents.includes(r.customerIntent)) entry.intents.push(r.customerIntent);
    if (r.reasoning) entry.notes.push(r.reasoning.slice(0, 160));
  }

  const chatIds = [...chatMap.keys()];
  let summary = "";
  let chatSummaries: DigestChatSummary[] = [];

  if (chatIds.length === 0) {
    summary = `本时段（${formatDateTime(periodStart, tz)} ～ ${formatDateTime(now, tz)}）内暂无 AI 全自动托管触发的新客户聊天。`;
  } else {
    const msgs = await prisma.waMessage.findMany({
      where: {
        tenantId: config.tenantId,
        chatId: { in: chatIds },
        hiddenAt: null,
        timestamp: { gte: periodStart, lte: now },
      },
      orderBy: { timestamp: "asc" },
      take: 300,
      select: { chatId: true, fromMe: true, sendSource: true, body: true, timestamp: true },
    });

    const msgsByChat = new Map<string, typeof msgs>();
    for (const m of msgs) {
      const arr = msgsByChat.get(m.chatId) ?? [];
      arr.push(m);
      msgsByChat.set(m.chatId, arr);
    }

    const digestInput = [...chatMap.values()].map((c) => {
      const cMsgs = msgsByChat.get(c.chatId) ?? [];
      const transcript = cMsgs
        .slice(-14)
        .map((m) => `${!m.fromMe ? "客户" : m.sendSource === "autopilot" ? "AI" : "我"}: ${m.body.slice(0, 160)}`)
        .join(" | ");
      return {
        chatId: c.chatId,
        label: c.customerName ? `${c.customerName} (${c.chatName})` : c.chatName,
        msgCount: cMsgs.length,
        aiReplyCount: c.aiReplyCount,
        escalated: c.escalated,
        labPushes: c.labPushes,
        intents: c.intents.join("/"),
        transcript,
      };
    });

    if (aiConfigured()) {
      try {
        const ai = await aiJson<{
          overallSummary?: string;
          chats?: { chatId?: string; intent?: string; highlight?: string; nextStep?: string }[];
        }>({
          system: "你是外贸业务总监助理，负责为业务员撰写「WhatsApp AI 全自动托管每日总结」，精炼、重点突出、优先标出需要人工跟进和有成交潜力的客户。只输出合法 JSON。",
          messages: [
            {
              role: "user",
              content: `日期：${dateKey}
统计：托管客户 ${chatIds.length} 位、AI 回复 ${replyCount} 条、自动建待办 ${todoCount} 条、自动写跟进 ${followupCount} 条、转人工预警 ${escalatedCount} 次、实验室主动推送 ${labPushCount} 次。

各客户托管聊天素材：
${clip(JSON.stringify(digestInput), 13_000)}

请输出 JSON：
{
  "overallSummary": "用简体中文 2～4 句做今日托管全局总结（重点点名需要业务员尽快介入或最接近成单的客户）",
  "chats": [
    {
      "chatId": "原样返回 chatId",
      "intent": "核心意向（12字内）",
      "highlight": "这段时间聊了什么、AI 回复了什么、关键进展（1～2句）",
      "nextStep": "建议业务员接下来的动作（1句）"
    }
  ]
}`,
            },
          ],
          maxTokens: 2400,
          temperature: 0.2,
          timeoutMs: 65_000,
        });

        summary = String(ai.overallSummary ?? "").trim().slice(0, 1000);
        const aiByChat = new Map((Array.isArray(ai.chats) ? ai.chats : []).map((x) => [String(x?.chatId ?? ""), x]));
        chatSummaries = [...chatMap.values()].map((c) => {
          const hit = aiByChat.get(c.chatId);
          return {
            chatId: c.chatId,
            chatName: c.chatName,
            phone: c.phone,
            customerId: c.customerId,
            customerName: c.customerName,
            messageCount: (msgsByChat.get(c.chatId) ?? []).length,
            aiReplyCount: c.aiReplyCount,
            intent: String(hit?.intent ?? c.intents[0] ?? "日常沟通").slice(0, 40),
            highlight: String(hit?.highlight ?? c.notes[0] ?? "已完成自动接待回复。").slice(0, 300),
            nextStep: String(hit?.nextStep ?? (c.escalated ? "请尽快人工查看并介入沟通。" : "保持跟进关注。")).slice(0, 200),
            escalated: c.escalated,
            labPushes: c.labPushes,
          };
        });
      } catch {
        // AI 临时异常时退回结构化摘要，绝不漏推日报
        summary = `今日 AI 共托管接待 ${chatIds.length} 位客户，发出 ${replyCount} 条自动回复，创建 ${todoCount} 条待办${escalatedCount ? `，其中 ${escalatedCount} 位需人工重点关注` : ""}。`;
        chatSummaries = [...chatMap.values()].map((c) => ({
          chatId: c.chatId,
          chatName: c.chatName,
          phone: c.phone,
          customerId: c.customerId,
          customerName: c.customerName,
          messageCount: (msgsByChat.get(c.chatId) ?? []).length,
          aiReplyCount: c.aiReplyCount,
          intent: c.intents[0] || "日常沟通",
          highlight: c.notes[0] || "已完成自动接待。",
          nextStep: c.escalated ? "请尽快人工介入。" : "可按需复核对话。",
          escalated: c.escalated,
          labPushes: c.labPushes,
        }));
      }
    }
  }

  if (!summary) {
    summary = `今日 AI 共托管接待 ${chatIds.length} 位客户，自动回复 ${replyCount} 条，自动建待办 ${todoCount} 条。`;
  }

  const digest = await prisma.waAutopilotDigest.upsert({
    where: { configId_dateKey: { configId: config.id, dateKey } },
    create: {
      tenantId: config.tenantId,
      configId: config.id,
      userId: config.userId,
      dateKey,
      periodStart,
      periodEnd: now,
      chatCount: chatIds.length,
      replyCount,
      todoCount,
      followupCount,
      escalatedCount,
      labPushCount,
      summary,
      chatSummaries: chatSummaries as unknown as Prisma.InputJsonValue,
    },
    update: {
      periodStart,
      periodEnd: now,
      chatCount: chatIds.length,
      replyCount,
      todoCount,
      followupCount,
      escalatedCount,
      labPushCount,
      summary,
      chatSummaries: chatSummaries as unknown as Prisma.InputJsonValue,
    },
    select: { id: true },
  });

  let notificationId: string | null = null;
  if (opts.pushNotification !== false) {
    const title =
      chatIds.length > 0
        ? `WhatsApp AI 托管日报（${dateKey}）：接待 ${chatIds.length} 位客户${escalatedCount ? `，${escalatedCount} 位需人工关注` : ""}`
        : `WhatsApp AI 托管日报（${dateKey}）：今日暂无托管会话`;
    const notif = await createNotification({
      tenantId: config.tenantId,
      userId: config.userId,
      type: "autopilot_digest",
      title,
      body: summary.slice(0, 400),
      link: `/settings/whatsapp-autopilot?tab=digests&digest=${digest.id}`,
      dedupeKey: opts.manual ? `ap_digest_manual:${digest.id}:${Date.now()}` : `ap_digest:${config.id}:${dateKey}`,
    }).catch(() => null);
    notificationId = notif?.id ?? null;
    if (notificationId) {
      await prisma.waAutopilotDigest.update({ where: { id: digest.id }, data: { notificationId } });
    }
  }

  await prisma.waAutopilotConfig.update({
    where: { id: config.id },
    data: { dailyDigestLastDate: dateKey },
  });

  await prisma.waAutopilotRun.create({
    data: {
      tenantId: config.tenantId,
      configId: config.id,
      accountId: config.accountId,
      userId: config.userId,
      kind: "digest",
      status: "done",
      reasoning: summary,
      dataReads: [
        {
          source: "messages",
          label: "本时段托管接待与聊天记录",
          count: runs.length,
          summary: `汇总 ${chatIds.length} 个托管客户会话、${runs.length} 条托管记录`,
        },
      ] as unknown as Prisma.InputJsonValue,
      actionsTaken: [
        {
          type: "send_digest",
          label: "生成并主动推送每日托管总结",
          detail: `覆盖 ${chatIds.length} 位客户，回复 ${replyCount} 条，待办 ${todoCount} 条`,
          link: `/settings/whatsapp-autopilot?tab=digests&digest=${digest.id}`,
          targetId: digest.id,
        },
      ] as unknown as Prisma.InputJsonValue,
      durationMs: Date.now() - started,
    },
  });

  return { ok: true, digestId: digest.id, summary, chatCount: chatIds.length };
}

/** Worker 每分钟轮询：到点自动生成并推送每日托管聊天总结 */
export async function runWaAutopilotDailyDigests(log: (...a: unknown[]) => void = () => {}) {
  const configs = await prisma.waAutopilotConfig.findMany({
    where: {
      enabled: true,
      dailyDigestEnabled: true,
      disclaimerAcceptedAt: { not: null },
      user: { status: "ACTIVE" },
    },
    include: { tenant: { select: { timezone: true } } },
  });
  if (!configs.length) return;

  const now = new Date();
  for (const config of configs) {
    if (!isDisclaimerAccepted(config)) continue;
    const tz = config.tenant.timezone || "Asia/Shanghai";
    const { dateKey, hhmm } = wallClockInTz(now, tz);
    if (config.dailyDigestLastDate === dateKey) continue;
    if (hhmm < config.dailyDigestTime) continue;
    const r = await generateAutopilotDigest(config.id, { manual: false, pushNotification: true });
    if (r.ok) {
      log("[wa-autopilot-digest]", `user=${config.userId}`, `date=${dateKey}`, `chats=${r.chatCount}`);
    } else {
      log("[wa-autopilot-digest]", `user=${config.userId}`, "failed:", r.error);
    }
  }
}

/** Worker 每 6 小时检查一次：若开启自动增量学习且距上次学习已满 24 小时并有新的真实手发消息，则刷新口吻画像 */
export async function runWaAutopilotAutoLearn(log: (...a: unknown[]) => void = () => {}) {
  if (!aiConfigured()) return;
  const stale = new Date(Date.now() - 24 * 3600_000);
  const configs = await prisma.waAutopilotConfig.findMany({
    where: {
      enabled: true,
      learnAutoRefresh: true,
      disclaimerAcceptedAt: { not: null },
      user: { status: "ACTIVE" },
      OR: [{ learnedAt: null }, { learnedAt: { lt: stale } }],
    },
    select: { id: true, accountId: true, tenantId: true, learnedAt: true, learnIncludeCrmManual: true },
  });
  for (const c of configs) {
    const newManual = await prisma.waMessage.count({
      where: {
        tenantId: c.tenantId,
        accountId: c.accountId,
        fromMe: true,
        status: "SENT",
        type: "text",
        sendSource: c.learnIncludeCrmManual ? { in: ["manual", "crm_manual"] } : "manual",
        ...(c.learnedAt ? { timestamp: { gt: c.learnedAt } } : {}),
      },
    });
    if (newManual < 3) continue;
    const r = await learnAutopilotVoice(c.id, { recordRun: true });
    if (r.ok) log("[wa-autopilot-learn]", `config=${c.id}`, `samples=${r.profile.stats.usedCount}`);
  }
}
