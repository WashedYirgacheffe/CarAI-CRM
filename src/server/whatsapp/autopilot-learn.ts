import "server-only";
import { randomBytes } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db";
import { aiConfigured, aiJson, clip } from "@/server/ai";
import {
  filterHumanVoiceSamples,
  redactSampleText,
  type ActionTakenRecord,
  type DataReadRecord,
  type LearnedVoiceProfile,
  type VoiceExample,
} from "@/lib/wa-autopilot";

/**
 * WhatsApp 真实口吻自主学习引擎（worker & Web Server Actions 共用）。
 * 核心原则：
 * 1. 严格剔除系统模板、AI 助手代发、AI 全自动托管发出以及群发复制内容；
 * 2. 仅基于用户真实手动发送给客户的消息，搭配客户前一条消息还原上下文语境；
 * 3. 输出结构化口吻画像 + 过滤统计 + 脱敏后的真实对照样本，便于用户透明审阅与删改。
 */
export async function learnAutopilotVoice(
  configId: string,
  opts: { recordRun?: boolean } = {},
): Promise<{ ok: true; profile: LearnedVoiceProfile } | { ok: false; error: string }> {
  const started = Date.now();
  if (!aiConfigured()) return { ok: false, error: "尚未配置 AI 服务（AI_API_KEY），无法执行口吻学习" };

  const config = await prisma.waAutopilotConfig.findUnique({
    where: { id: configId },
    include: {
      user: { select: { id: true, name: true } },
      account: { select: { id: true, phone: true, name: true } },
    },
  });
  if (!config) return { ok: false, error: "未找到托管配置" };

  // 读取该 WhatsApp 账号最近 600 条我方发出的消息，用于统计过滤比例并抽取纯人工消息
  const rawOutbound = await prisma.waMessage.findMany({
    where: {
      tenantId: config.tenantId,
      accountId: config.accountId,
      fromMe: true,
      hiddenAt: null,
      status: "SENT",
    },
    orderBy: { timestamp: "desc" },
    take: 600,
    select: {
      id: true,
      chatId: true,
      body: true,
      type: true,
      sendSource: true,
      timestamp: true,
    },
  });

  const { kept, stats } = filterHumanVoiceSamples(rawOutbound, {
    includeCrmManual: config.learnIncludeCrmManual,
    maxSamples: 80,
    maxPerChat: 6,
  });

  const excludedTotal =
    stats.excludedAutopilot +
    stats.excludedAi +
    stats.excludedSystem +
    stats.excludedCrm +
    stats.excludedTemplate +
    stats.excludedNoise +
    stats.excludedBroadcast;

  if (kept.length < 3) {
    return {
      ok: false,
      error: `过滤掉 ${excludedTotal} 条系统/AI/模板/无效消息后，仅找到 ${kept.length} 条真实人工消息（至少需要 3 条才能提炼口吻）。建议先正常手动回复几位客户后再学习。`,
    };
  }

  // 为每条保留的真实人工回复寻找同会话内紧邻的客户上一条消息，还原真实对话语境
  const chatIds = [...new Set(kept.map((m) => m.chatId))];
  const incomingRows = await prisma.waMessage.findMany({
    where: {
      tenantId: config.tenantId,
      accountId: config.accountId,
      chatId: { in: chatIds },
      fromMe: false,
      hiddenAt: null,
      type: "text",
    },
    orderBy: { timestamp: "desc" },
    take: 500,
    select: { chatId: true, body: true, timestamp: true },
  });

  const incomingByChat = new Map<string, { body: string; ts: number }[]>();
  for (const r of incomingRows) {
    const arr = incomingByChat.get(r.chatId) ?? [];
    arr.push({ body: r.body, ts: r.timestamp.getTime() });
    incomingByChat.set(r.chatId, arr);
  }

  const pairs = kept.map((m, idx) => {
    const myTs = new Date(m.timestamp).getTime();
    const prev = (incomingByChat.get(m.chatId) ?? []).find((x) => x.ts <= myTs && myTs - x.ts <= 24 * 3600_000);
    return {
      idx: idx + 1,
      customerSaid: prev ? redactSampleText(prev.body) : "",
      humanReplied: redactSampleText(m.body),
    };
  });

  const corpus = pairs
    .map((p) => (p.customerSaid ? `[#${p.idx}] 客户: ${p.customerSaid}\n      业务员真回复: ${p.humanReplied}` : `[#${p.idx}] 业务员主动手发: ${p.humanReplied}`))
    .join("\n\n");

  const dataReads: DataReadRecord[] = [
    {
      source: "messages",
      label: "历史发出 WhatsApp 消息",
      count: stats.totalScanned,
      summary: `扫描 ${stats.totalScanned} 条发出记录；过滤 AI托管 ${stats.excludedAutopilot} / AI助手 ${stats.excludedAi} / 系统模板 ${stats.excludedSystem + stats.excludedTemplate} / CRM手发排除 ${stats.excludedCrm} / 群发与噪音 ${stats.excludedBroadcast + stats.excludedNoise}；保留 ${stats.usedCount} 条真实人工样本（覆盖 ${stats.chatSpread} 个客户会话）`,
    },
  ];

  try {
    const ai = await aiJson<{
      summary?: string;
      toneTraits?: string[];
      greetingStyle?: string;
      closingStyle?: string;
      sentenceStyle?: string;
      punctuationEmoji?: string;
      phrasingHabits?: string[];
      avoidPatterns?: string[];
      languageNotes?: string;
      styleInstructions?: string;
      selectedExampleIndices?: { idx: number; note?: string }[];
    }>({
      system:
        "你是资深语言风格分析师与外贸沟通专家。你要从业务员真实手动发给客户的 WhatsApp 记录里，精准提炼这个人的真实沟通口吻、用词习惯、标点节奏和说话方式，让 AI 后续回复时高度贴近他本人，毫无机器人腔。只输出合法 JSON 对象，不要输出任何额外解释。",
      messages: [
        {
          role: "user",
          content: `以下是业务员「${config.user.name}」过滤掉系统模板和 AI 内容后，真实手打发出的 ${pairs.length} 条 WhatsApp 样本。请深度分析并输出 JSON：
{
  "summary": "用简体中文 2～3 句话总结这位业务员的真实聊天风格画像",
  "toneTraits": ["3 到 5 个简短特征标签，如：干练直接、亲切随和、少客套"],
  "greetingStyle": "打招呼与称呼习惯（如：直接 Hi + 名，或不打招呼直接回重点）",
  "closingStyle": "结尾收尾习惯（如：自然结束不写 Best regards / 偶尔加 thanks）",
  "sentenceStyle": "句长、分段、口语缩写与多条拆发习惯",
  "punctuationEmoji": "标点、大小写和表情符号使用习惯",
  "phrasingHabits": ["6～10 个业务员真实高频口头禅或惯用短语，保留原文语种"],
  "avoidPatterns": ["4～6 条业务员从不用、AI 必须禁止使用的机器人/书面套话"],
  "languageNotes": "外语/中英文切换风格与地道程度特征",
  "styleInstructions": "一段 150～260 字的高密度风格模仿指令（直接给后续自动回复 AI 作为行为准则，要求严格模仿此人真实表达方式）",
  "selectedExampleIndices": [{"idx": 样本编号(整数), "note": "这条样本体现了什么口吻特点（15字内）"}]
}
selectedExampleIndices 请挑选 6～10 条最具代表性、最自然真实的样本编号（优先挑有客户前文对照的）。

真实人工发送样本：
${clip(corpus, 14_000)}`,
        },
      ],
      maxTokens: 2500,
      temperature: 0.2,
      timeoutMs: 75_000,
    });

    // 按 AI 选出的编号还原真实的 few-shot 样本（绝不编造样例，全部来自真实脱敏记录）
    const chosen: VoiceExample[] = [];
    const seenIdx = new Set<number>();
    for (const item of Array.isArray(ai.selectedExampleIndices) ? ai.selectedExampleIndices : []) {
      const idx = Number(item?.idx);
      if (!Number.isInteger(idx) || idx < 1 || idx > pairs.length || seenIdx.has(idx)) continue;
      seenIdx.add(idx);
      const p = pairs[idx - 1];
      chosen.push({
        id: randomBytes(5).toString("hex"),
        customerSaid: p.customerSaid,
        humanReplied: p.humanReplied,
        note: String(item?.note ?? "").trim().slice(0, 60) || undefined,
      });
      if (chosen.length >= 10) break;
    }
    if (chosen.length < 4) {
      for (const p of pairs) {
        if (seenIdx.has(p.idx)) continue;
        seenIdx.add(p.idx);
        chosen.push({
          id: randomBytes(5).toString("hex"),
          customerSaid: p.customerSaid,
          humanReplied: p.humanReplied,
        });
        if (chosen.length >= 6) break;
      }
    }

    const now = new Date();
    const profile: LearnedVoiceProfile = {
      summary: String(ai.summary ?? "").trim().slice(0, 500) || "已提取真实人工沟通风格特征。",
      toneTraits: (Array.isArray(ai.toneTraits) ? ai.toneTraits : []).map((x) => String(x).trim().slice(0, 24)).filter(Boolean).slice(0, 6),
      greetingStyle: String(ai.greetingStyle ?? "").trim().slice(0, 200),
      closingStyle: String(ai.closingStyle ?? "").trim().slice(0, 200),
      sentenceStyle: String(ai.sentenceStyle ?? "").trim().slice(0, 240),
      punctuationEmoji: String(ai.punctuationEmoji ?? "").trim().slice(0, 200),
      phrasingHabits: (Array.isArray(ai.phrasingHabits) ? ai.phrasingHabits : []).map((x) => String(x).trim().slice(0, 80)).filter(Boolean).slice(0, 12),
      avoidPatterns: (Array.isArray(ai.avoidPatterns) ? ai.avoidPatterns : []).map((x) => String(x).trim().slice(0, 80)).filter(Boolean).slice(0, 8),
      languageNotes: String(ai.languageNotes ?? "").trim().slice(0, 240),
      styleInstructions: String(ai.styleInstructions ?? "").trim().slice(0, 800),
      fewShotExamples: chosen,
      stats,
      learnedAt: now.toISOString(),
    };

    await prisma.waAutopilotConfig.update({
      where: { id: config.id },
      data: {
        learnedStyle: profile as unknown as Prisma.InputJsonValue,
        learnedAt: now,
        learnedSampleCount: stats.usedCount,
        filteredOutCount: excludedTotal,
      },
    });

    if (opts.recordRun !== false) {
      const actionsTaken: ActionTakenRecord[] = [
        {
          type: "learn_voice",
          label: "更新真实口吻画像",
          detail: `保留 ${stats.usedCount} 条真实手发样本（已过滤 ${excludedTotal} 条系统/AI/模板/噪音），提炼 ${chosen.length} 组示范对话`,
        },
      ];
      await prisma.waAutopilotRun.create({
        data: {
          tenantId: config.tenantId,
          configId: config.id,
          accountId: config.accountId,
          userId: config.userId,
          kind: "learn",
          status: "done",
          reasoning: profile.summary,
          dataReads: dataReads as unknown as Prisma.InputJsonValue,
          actionsTaken: actionsTaken as unknown as Prisma.InputJsonValue,
          durationMs: Date.now() - started,
        },
      });
    }

    return { ok: true, profile };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (opts.recordRun !== false) {
      await prisma.waAutopilotRun
        .create({
          data: {
            tenantId: config.tenantId,
            configId: config.id,
            accountId: config.accountId,
            userId: config.userId,
            kind: "learn",
            status: "failed",
            dataReads: dataReads as unknown as Prisma.InputJsonValue,
            error: msg.slice(0, 400),
            durationMs: Date.now() - started,
          },
        })
        .catch(() => {});
    }
    return { ok: false, error: msg };
  }
}
