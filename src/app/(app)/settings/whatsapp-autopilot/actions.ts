"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@/generated/prisma/client";
import type { ActionState } from "@/lib/action";
import { can, requireUser, type CurrentUser } from "@/server/auth";
import { audit } from "@/server/audit";
import { prisma } from "@/server/db";
import { aiConfigured } from "@/server/ai";
import { learnAutopilotVoice } from "@/server/whatsapp/autopilot-learn";
import { generateAutopilotDigest } from "@/server/whatsapp/autopilot";
import {
  DEFAULT_ESCALATION_KEYWORDS,
  DEFAULT_RECEPTION_FLOW,
  LAB_FILE_CATEGORIES,
  WA_AUTOPILOT_DISCLAIMER_VERSION,
  isDisclaimerAccepted,
  normalizeHHMM,
  normalizeReceptionFlow,
  type LearnedVoiceProfile,
  type ReceptionStage,
} from "@/lib/wa-autopilot";

const denied = (message = "没有操作权限"): ActionState => ({ ok: false, message });

async function requireAutopilotUser(): Promise<{ user: CurrentUser; configId: string; accountId: string } | { error: string }> {
  const user = await requireUser();
  if (!can(user, "whatsapp.use")) return { error: "没有使用 WhatsApp 的权限" };
  if (!can(user, "ai.use")) return { error: "没有使用 AI 助手的权限" };
  const account = await prisma.waAccount.findUnique({ where: { userId: user.id }, select: { id: true } });
  if (!account) return { error: "请先前往「WhatsApp 绑定」关联你的 WhatsApp 账号" };

  const config = await prisma.waAutopilotConfig.upsert({
    where: { userId: user.id },
    create: {
      tenantId: user.tenantId,
      userId: user.id,
      accountId: account.id,
      receptionFlow: DEFAULT_RECEPTION_FLOW as unknown as Prisma.InputJsonValue,
      escalationKeywords: DEFAULT_ESCALATION_KEYWORDS,
    },
    update: {},
    select: { id: true, accountId: true },
  });
  return { user, configId: config.id, accountId: config.accountId };
}

function revalidateAll() {
  revalidatePath("/settings/whatsapp-autopilot");
  revalidatePath("/settings/whatsapp");
  revalidatePath("/whatsapp", "layout");
}

function clampInt(n: unknown, min: number, max: number, fallback: number) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function cleanStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const s = String(item ?? "").trim().slice(0, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** 签署或撤回《WhatsApp AI 全自动托管责任声明书》 */
export async function acceptAutopilotDisclaimerAction(accepted: boolean): Promise<ActionState> {
  const ctx = await requireAutopilotUser();
  if ("error" in ctx) return denied(ctx.error);
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || null;

  if (accepted) {
    await prisma.waAutopilotConfig.update({
      where: { id: ctx.configId },
      data: {
        disclaimerAcceptedAt: new Date(),
        disclaimerVersion: WA_AUTOPILOT_DISCLAIMER_VERSION,
        disclaimerIp: ip,
      },
    });
    await audit(ctx.user, {
      action: "update",
      entity: "settings",
      entityId: ctx.configId,
      entityName: "WhatsApp AI 全自动托管",
      summary: `阅读并签署了《WhatsApp AI 全自动托管责任声明书》（${WA_AUTOPILOT_DISCLAIMER_VERSION}）`,
    });
    revalidateAll();
    return { ok: true, message: "已确认并签署 AI 全托管责任声明书，现在可以开启全自动托管" };
  }

  await prisma.waAutopilotConfig.update({
    where: { id: ctx.configId },
    data: {
      enabled: false,
      disclaimerAcceptedAt: null,
      disclaimerVersion: null,
      disclaimerIp: null,
    },
  });
  await audit(ctx.user, {
    action: "update",
    entity: "settings",
    entityId: ctx.configId,
    entityName: "WhatsApp AI 全自动托管",
    summary: "撤回了 AI 全自动托管责任声明书确认，并自动关闭了托管总开关",
  });
  revalidateAll();
  return { ok: true, message: "已撤回确认并自动关闭 AI 全自动托管" };
}

/** 开启 / 关闭 AI 全自动托管总开关（服务端强制校验责任声明书已签署） */
export async function toggleAutopilotEnabledAction(enabled: boolean): Promise<ActionState> {
  const ctx = await requireAutopilotUser();
  if ("error" in ctx) return denied(ctx.error);
  const cfg = await prisma.waAutopilotConfig.findUnique({ where: { id: ctx.configId } });
  if (!cfg) return denied("配置不存在");

  if (enabled) {
    if (!isDisclaimerAccepted(cfg)) {
      return denied("请先在页面底部完整阅读并勾选确认《AI 全自动托管责任声明书》，方可开启全自动托管");
    }
    if (!aiConfigured()) {
      return denied("服务器尚未配置 AI 服务，暂时无法开启全自动托管");
    }
  }

  await prisma.waAutopilotConfig.update({
    where: { id: ctx.configId },
    data: { enabled },
  });
  await audit(ctx.user, {
    action: "status",
    entity: "settings",
    entityId: ctx.configId,
    entityName: "WhatsApp AI 全自动托管",
    summary: enabled ? "开启了 WhatsApp AI 全自动托管" : "暂停了 WhatsApp AI 全自动托管",
  });
  revalidateAll();
  return { ok: true, message: enabled ? "WhatsApp AI 全自动托管已开启" : "WhatsApp AI 全自动托管已暂停" };
}

export type SaveAiSettingsInput = {
  replyDelaySec: number;
  humanTakeoverPauseMin: number;
  maxDailyRepliesPerChat: number;
  activeHoursEnabled: boolean;
  activeHoursStart: string;
  activeHoursEnd: string;
  autoCreateTodo: boolean;
  autoWriteFollowUp: boolean;
  followUpQuietMin: number;
  dailyDigestEnabled: boolean;
  dailyDigestTime: string;
  customSystemPrompt: string;
  labAutoPushEnabled: boolean;
  labRiskAccepted: boolean;
  labPushProducts: boolean;
  labPushProductPrice: boolean;
  labPushQuotations: boolean;
  labPushForms: boolean;
  labPushFiles: boolean;
  labAllowedFileCategories: string[];
};

const VALID_FILE_CATS = new Set(LAB_FILE_CATEGORIES.map((c) => c.key));

/** 保存 Tab 1：AI 基础设置、待办与跟进、每日总结推送及实验室进阶功能 */
export async function saveAutopilotAiSettingsAction(input: SaveAiSettingsInput): Promise<ActionState> {
  const ctx = await requireAutopilotUser();
  if ("error" in ctx) return denied(ctx.error);
  const existing = await prisma.waAutopilotConfig.findUnique({
    where: { id: ctx.configId },
    select: { labRiskAcceptedAt: true, labAutoPushEnabled: true },
  });

  if (input.labAutoPushEnabled && !input.labRiskAccepted && !existing?.labRiskAcceptedAt) {
    return denied("开启实验室进阶功能前，必须先勾选确认实验室风险提示");
  }

  const labAllowedFileCategories = cleanStringList(input.labAllowedFileCategories, 12, 20).filter((c) => VALID_FILE_CATS.has(c));
  const labEnabled = Boolean(input.labAutoPushEnabled && (input.labRiskAccepted || existing?.labRiskAcceptedAt));

  await prisma.waAutopilotConfig.update({
    where: { id: ctx.configId },
    data: {
      replyDelaySec: clampInt(input.replyDelaySec, 5, 300, 25),
      humanTakeoverPauseMin: clampInt(input.humanTakeoverPauseMin, 0, 1440, 60),
      maxDailyRepliesPerChat: clampInt(input.maxDailyRepliesPerChat, 1, 100, 20),
      activeHoursEnabled: Boolean(input.activeHoursEnabled),
      activeHoursStart: normalizeHHMM(input.activeHoursStart, "09:00"),
      activeHoursEnd: normalizeHHMM(input.activeHoursEnd, "22:00"),
      autoCreateTodo: Boolean(input.autoCreateTodo),
      autoWriteFollowUp: Boolean(input.autoWriteFollowUp),
      followUpQuietMin: clampInt(input.followUpQuietMin, 10, 240, 30),
      dailyDigestEnabled: Boolean(input.dailyDigestEnabled),
      dailyDigestTime: normalizeHHMM(input.dailyDigestTime, "18:30"),
      customSystemPrompt: String(input.customSystemPrompt ?? "").trim().slice(0, 1500) || null,
      labAutoPushEnabled: labEnabled,
      labRiskAcceptedAt: input.labRiskAccepted ? existing?.labRiskAcceptedAt ?? new Date() : labEnabled ? existing?.labRiskAcceptedAt : null,
      labPushProducts: labEnabled && Boolean(input.labPushProducts),
      labPushProductPrice: labEnabled && Boolean(input.labPushProducts) && Boolean(input.labPushProductPrice),
      labPushQuotations: labEnabled && Boolean(input.labPushQuotations),
      labPushForms: labEnabled && Boolean(input.labPushForms),
      labPushFiles: labEnabled && Boolean(input.labPushFiles),
      labAllowedFileCategories,
    },
  });

  // 仅在实验室高风险总开关发生状态切换时写入操作日志，避免自动保存刷屏审计日志
  if (Boolean(existing?.labAutoPushEnabled) !== labEnabled) {
    await audit(ctx.user, {
      action: "update",
      entity: "settings",
      entityId: ctx.configId,
      entityName: "WhatsApp AI 全自动托管",
      summary: labEnabled ? "开启了实验室免确认主动推送功能" : "关闭了实验室免确认主动推送功能",
    });
  }
  revalidateAll();
  return { ok: true, message: "AI 托管设置已保存" };
}

export type SaveScopeInput = {
  scopeMode: string;
  includeUnlinked: boolean;
  scopeGrades: string[];
  scopeStatusIds: string[];
  scopeTags: string[];
  allowChatIds: string[];
  blockChatIds: string[];
  blockPhones: string[];
};

/** 保存 Tab 2：托管范围设置（客户筛选 + 白名单 / 黑名单） */
export async function saveAutopilotScopeAction(input: SaveScopeInput): Promise<ActionState> {
  const ctx = await requireAutopilotUser();
  if ("error" in ctx) return denied(ctx.error);
  const scopeMode = ["linked_customers", "customer_filter", "selected_chats", "all"].includes(input.scopeMode)
    ? input.scopeMode
    : "linked_customers";

  // 校验传入的 chatId 均归属当前用户的 WaAccount，防止跨账号篡改
  const allowRaw = cleanStringList(input.allowChatIds, 200, 60);
  const blockRaw = cleanStringList(input.blockChatIds, 200, 60);
  const allIds = [...new Set([...allowRaw, ...blockRaw])];
  const ownedChats = allIds.length
    ? await prisma.waChat.findMany({
        where: { id: { in: allIds }, tenantId: ctx.user.tenantId, accountId: ctx.accountId },
        select: { id: true },
      })
    : [];
  const ownedSet = new Set(ownedChats.map((c) => c.id));
  const blockChatIds = blockRaw.filter((id) => ownedSet.has(id));
  const blockSet = new Set(blockChatIds);
  // 黑名单优先级高于白名单
  const allowChatIds = allowRaw.filter((id) => ownedSet.has(id) && !blockSet.has(id));

  const validGrades = new Set(["S", "A", "B", "C", "D"]);
  const scopeGrades = cleanStringList(input.scopeGrades, 10, 4).filter((g) => validGrades.has(g));
  const scopeStatusIds = cleanStringList(input.scopeStatusIds, 50, 60);
  const scopeTags = cleanStringList(input.scopeTags, 50, 40);
  const blockPhones = cleanStringList(input.blockPhones, 100, 30)
    .map((p) => p.replace(/\D/g, ""))
    .filter((p) => p.length >= 4);

  await prisma.waAutopilotConfig.update({
    where: { id: ctx.configId },
    data: {
      scopeMode,
      includeUnlinked: Boolean(input.includeUnlinked),
      scopeGrades,
      scopeStatusIds,
      scopeTags,
      allowChatIds,
      blockChatIds,
      blockPhones,
    },
  });

  revalidateAll();
  return { ok: true, message: "托管范围设置已保存" };
}

export type SaveToneInput = {
  toneMode: string;
  tonePreset: string;
  toneCustomRules: string;
  toneForbiddenWords: string[];
  learnIncludeCrmManual: boolean;
  learnAutoRefresh: boolean;
};

/** 保存 Tab 3：口吻设置 */
export async function saveAutopilotToneAction(input: SaveToneInput): Promise<ActionState> {
  const ctx = await requireAutopilotUser();
  if ("error" in ctx) return denied(ctx.error);
  const toneMode = ["learned", "hybrid", "preset"].includes(input.toneMode) ? input.toneMode : "learned";
  const tonePreset = ["friendly_pro", "concise_direct", "warm_casual", "formal_business"].includes(input.tonePreset)
    ? input.tonePreset
    : "friendly_pro";

  await prisma.waAutopilotConfig.update({
    where: { id: ctx.configId },
    data: {
      toneMode,
      tonePreset,
      toneCustomRules: String(input.toneCustomRules ?? "").trim().slice(0, 1000) || null,
      toneForbiddenWords: cleanStringList(input.toneForbiddenWords, 50, 40),
      learnIncludeCrmManual: Boolean(input.learnIncludeCrmManual),
      learnAutoRefresh: Boolean(input.learnAutoRefresh),
    },
  });

  revalidateAll();
  return { ok: true, message: "口吻设置已保存" };
}

/** 立即触发一次真实口吻自主学习（自动过滤系统/AI消息） */
export async function learnAutopilotVoiceAction(): Promise<ActionState & { profile?: LearnedVoiceProfile }> {
  const ctx = await requireAutopilotUser();
  if ("error" in ctx) return denied(ctx.error);
  const res = await learnAutopilotVoice(ctx.configId, { recordRun: true });
  revalidateAll();
  if (!res.ok) return { ok: false, message: res.error };
  const s = res.profile.stats;
  const excluded = s.totalScanned - s.usedCount;
  return {
    ok: true,
    message: `口吻学习完成：从 ${s.totalScanned} 条发出消息中自动过滤掉 ${excluded} 条系统/AI/模板/噪音，提炼 ${s.usedCount} 条真实人工样本`,
    profile: res.profile,
  };
}

/** 从已学习的真实口吻示范样本中移除某一条不希望被模仿的记录 */
export async function removeVoiceExampleAction(exampleId: string): Promise<ActionState> {
  const ctx = await requireAutopilotUser();
  if ("error" in ctx) return denied(ctx.error);
  const cfg = await prisma.waAutopilotConfig.findUnique({ where: { id: ctx.configId }, select: { learnedStyle: true } });
  const profile = (cfg?.learnedStyle && typeof cfg.learnedStyle === "object" ? cfg.learnedStyle : null) as LearnedVoiceProfile | null;
  if (!profile || !Array.isArray(profile.fewShotExamples)) return denied("当前没有已学习的样本");
  const next: LearnedVoiceProfile = {
    ...profile,
    fewShotExamples: profile.fewShotExamples.filter((e) => e.id !== exampleId),
  };
  await prisma.waAutopilotConfig.update({
    where: { id: ctx.configId },
    data: { learnedStyle: next as unknown as Prisma.InputJsonValue },
  });
  revalidateAll();
  return { ok: true, message: "已移除该模仿样本" };
}

export type SaveFlowInput = {
  receptionFlow: ReceptionStage[];
  escalationKeywords: string[];
  unknownInfoPolicy: string;
};

/** 保存 Tab 4：客户接待流程与转人工规则 */
export async function saveAutopilotFlowAction(input: SaveFlowInput): Promise<ActionState> {
  const ctx = await requireAutopilotUser();
  if ("error" in ctx) return denied(ctx.error);
  const flow = normalizeReceptionFlow(input.receptionFlow);
  const unknownInfoPolicy = ["acknowledge_and_todo", "ask_clarification", "silent_notify"].includes(input.unknownInfoPolicy)
    ? input.unknownInfoPolicy
    : "acknowledge_and_todo";
  const escalationKeywords = cleanStringList(input.escalationKeywords, 60, 40);

  await prisma.waAutopilotConfig.update({
    where: { id: ctx.configId },
    data: {
      receptionFlow: flow as unknown as Prisma.InputJsonValue,
      escalationKeywords,
      unknownInfoPolicy,
    },
  });

  revalidateAll();
  return { ok: true, message: "客户接待流程设置已保存" };
}

/** 手动立即生成并推送今日托管总结 */
export async function generateAutopilotDigestNowAction(): Promise<ActionState & { digestId?: string }> {
  const ctx = await requireAutopilotUser();
  if ("error" in ctx) return denied(ctx.error);
  const res = await generateAutopilotDigest(ctx.configId, { manual: true, pushNotification: true });
  revalidateAll();
  if (!res.ok) return { ok: false, message: res.error };
  return {
    ok: true,
    message: `今日总结已生成并推送通知（覆盖 ${res.chatCount} 位托管客户）`,
    digestId: res.digestId,
  };
}
