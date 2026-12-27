import type { Metadata } from "next";
import Link from "next/link";
import type { Prisma } from "@/generated/prisma/client";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { SkyGlow } from "@/components/agentes/sky";
import { requirePermission } from "@/server/auth";
import { prisma, tenantDb } from "@/server/db";
import { aiConfigured } from "@/server/ai";
import {
  DEFAULT_ESCALATION_KEYWORDS,
  DEFAULT_RECEPTION_FLOW,
  normalizeReceptionFlow,
  type ActionTakenRecord,
  type DataReadRecord,
  type DigestChatSummary,
  type LearnedVoiceProfile,
} from "@/lib/wa-autopilot";
import { AutopilotClient, type AutopilotPageData } from "./autopilot-client";

export const metadata: Metadata = { title: "WhatsApp AI 全自动托管" };

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000);

export default async function WhatsappAutopilotPage({ searchParams }: PageProps<"/settings/whatsapp-autopilot">) {
  const user = await requirePermission("whatsapp.use");
  const sp = await searchParams;
  const initialTab = typeof sp.tab === "string" ? sp.tab : "ai";
  const initialDigestId = typeof sp.digest === "string" ? sp.digest : null;
  const initialRunId = typeof sp.run === "string" ? sp.run : null;

  const account = await prisma.waAccount.findUnique({
    where: { userId: user.id },
    select: { id: true, status: true, phone: true, name: true },
  });

  if (!account) {
    return (
      <>
        <PageHeader title="WhatsApp AI 全自动托管" description="自主学习你的真实沟通口吻，自动接待客户、查库答复、建待办写跟进并定时推送总结" />
        <div className="mx-auto mt-8 max-w-md surface px-8 pt-6 pb-9 text-center">
          <SkyGlow surface="--raised" className="mx-auto h-28 w-52" />
          <p className="font-brand text-lg font-medium">还没有绑定 WhatsApp 账号</p>
          <p className="mt-1.5 text-sm text-muted-foreground">请先绑定你的 WhatsApp，再开启 AI 真实口吻学习与全自动托管。</p>
          <Button asChild className="mt-5">
            <Link href="/settings/whatsapp">前往绑定 WhatsApp</Link>
          </Button>
        </div>
      </>
    );
  }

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
  });

  const db = tenantDb(user.tenantId);
  const since24h = hoursAgo(24);

  const [statuses, tagCustomers, chats, runs, digests, recentRuns24h] = await Promise.all([
    db.customerStatus.findMany({ orderBy: { sort: "asc" }, select: { id: true, name: true } }),
    db.customer.findMany({
      where: { tags: { isEmpty: false } },
      select: { tags: true },
      take: 300,
    }),
    db.waChat.findMany({
      where: { accountId: account.id, lastMessageAt: { not: null } },
      orderBy: { lastMessageAt: "desc" },
      take: 120,
      select: {
        id: true,
        name: true,
        phone: true,
        autopilotMode: true,
        autopilotPausedUntil: true,
        customer: { select: { id: true, name: true, grade: true } },
      },
    }),
    prisma.waAutopilotRun.findMany({
      where: { configId: config.id },
      orderBy: { createdAt: "desc" },
      take: 80,
      include: {
        chat: { select: { id: true, name: true, phone: true } },
        customer: { select: { id: true, name: true } },
      },
    }),
    prisma.waAutopilotDigest.findMany({
      where: { configId: config.id },
      orderBy: { dateKey: "desc" },
      take: 30,
    }),
    prisma.waAutopilotRun.findMany({
      where: { configId: config.id, createdAt: { gte: since24h }, kind: { in: ["reply", "followup"] } },
      select: { status: true, escalated: true, actionsTaken: true },
    }),
  ]);

  const tagSet = new Set<string>();
  for (const c of tagCustomers) {
    for (const t of c.tags) tagSet.add(t);
  }

  let todayReplies = 0;
  let todayTodos = 0;
  let todayFollowups = 0;
  let todayEscalated = 0;
  let todayLabPushes = 0;
  for (const r of recentRuns24h) {
    if (r.escalated) todayEscalated++;
    const acts = (Array.isArray(r.actionsTaken) ? r.actionsTaken : []) as ActionTakenRecord[];
    for (const a of acts) {
      if (a.type === "send_wa_reply") todayReplies++;
      if (a.type === "create_task") todayTodos++;
      if (a.type === "create_followup") todayFollowups++;
      if (a.lab) todayLabPushes++;
    }
  }

  const data: AutopilotPageData = {
    aiReady: aiConfigured(),
    tz: user.timezone,
    account: {
      id: account.id,
      status: account.status,
      phone: account.phone,
      name: account.name,
    },
    stats24h: {
      replies: todayReplies,
      todos: todayTodos,
      followups: todayFollowups,
      escalated: todayEscalated,
      labPushes: todayLabPushes,
    },
    config: {
      id: config.id,
      enabled: config.enabled,
      disclaimerAcceptedAt: config.disclaimerAcceptedAt?.toISOString() ?? null,
      disclaimerVersion: config.disclaimerVersion,
      replyDelaySec: config.replyDelaySec,
      humanTakeoverPauseMin: config.humanTakeoverPauseMin,
      maxDailyRepliesPerChat: config.maxDailyRepliesPerChat,
      activeHoursEnabled: config.activeHoursEnabled,
      activeHoursStart: config.activeHoursStart,
      activeHoursEnd: config.activeHoursEnd,
      autoCreateTodo: config.autoCreateTodo,
      autoWriteFollowUp: config.autoWriteFollowUp,
      followUpQuietMin: config.followUpQuietMin,
      dailyDigestEnabled: config.dailyDigestEnabled,
      dailyDigestTime: config.dailyDigestTime,
      dailyDigestLastDate: config.dailyDigestLastDate,
      customSystemPrompt: config.customSystemPrompt ?? "",
      labAutoPushEnabled: config.labAutoPushEnabled,
      labRiskAcceptedAt: config.labRiskAcceptedAt?.toISOString() ?? null,
      labPushProducts: config.labPushProducts,
      labPushProductPrice: config.labPushProductPrice,
      labPushQuotations: config.labPushQuotations,
      labPushForms: config.labPushForms,
      labPushFiles: config.labPushFiles,
      labAllowedFileCategories: config.labAllowedFileCategories,
      scopeMode: config.scopeMode,
      includeUnlinked: config.includeUnlinked,
      scopeGrades: config.scopeGrades,
      scopeStatusIds: config.scopeStatusIds,
      scopeTags: config.scopeTags,
      allowChatIds: config.allowChatIds,
      blockChatIds: config.blockChatIds,
      blockPhones: config.blockPhones,
      toneMode: config.toneMode,
      tonePreset: config.tonePreset,
      toneCustomRules: config.toneCustomRules ?? "",
      toneForbiddenWords: config.toneForbiddenWords,
      learnIncludeCrmManual: config.learnIncludeCrmManual,
      learnAutoRefresh: config.learnAutoRefresh,
      learnedStyle: (config.learnedStyle && typeof config.learnedStyle === "object"
        ? config.learnedStyle
        : null) as LearnedVoiceProfile | null,
      learnedAt: config.learnedAt?.toISOString() ?? null,
      learnedSampleCount: config.learnedSampleCount,
      filteredOutCount: config.filteredOutCount,
      receptionFlow: normalizeReceptionFlow(config.receptionFlow),
      escalationKeywords: config.escalationKeywords,
      unknownInfoPolicy: config.unknownInfoPolicy,
    },
    statuses,
    availableTags: [...tagSet].sort().slice(0, 60),
    chats: chats.map((c) => ({
      id: c.id,
      name: c.name || (c.phone ? `+${c.phone}` : "未知号码"),
      phone: c.phone,
      autopilotMode: c.autopilotMode,
      pausedUntil: c.autopilotPausedUntil?.toISOString() ?? null,
      customer: c.customer ? { id: c.customer.id, name: c.customer.name, grade: c.customer.grade } : null,
    })),
    runs: runs.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      chatId: r.chatId,
      chatName: r.chat?.name || (r.chat?.phone ? `+${r.chat.phone}` : null),
      phone: r.chat?.phone ?? null,
      customerId: r.customer?.id ?? null,
      customerName: r.customer?.name ?? null,
      triggerSnippet: r.triggerSnippet,
      customerIntent: r.customerIntent,
      receptionStage: r.receptionStage,
      confidence: r.confidence,
      reasoning: r.reasoning,
      escalated: r.escalated,
      escalationReason: r.escalationReason,
      replyText: r.replyText,
      dataReads: (Array.isArray(r.dataReads) ? r.dataReads : []) as DataReadRecord[],
      actionsTaken: (Array.isArray(r.actionsTaken) ? r.actionsTaken : []) as ActionTakenRecord[],
      durationMs: r.durationMs,
      error: r.error,
      createdAt: r.createdAt.toISOString(),
    })),
    digests: digests.map((d) => ({
      id: d.id,
      dateKey: d.dateKey,
      periodStart: d.periodStart.toISOString(),
      periodEnd: d.periodEnd.toISOString(),
      chatCount: d.chatCount,
      replyCount: d.replyCount,
      todoCount: d.todoCount,
      followupCount: d.followupCount,
      escalatedCount: d.escalatedCount,
      labPushCount: d.labPushCount,
      summary: d.summary,
      chatSummaries: (Array.isArray(d.chatSummaries) ? d.chatSummaries : []) as DigestChatSummary[],
      createdAt: d.createdAt.toISOString(),
    })),
  };

  return (
    <>
      <PageHeader
        title="WhatsApp AI 全自动托管"
        description="自主学习你手动发送的真实口吻（自动过滤系统与 AI 内容），按接待流程查库答复、自动建待办写跟进并定时推送总结"
        actions={
          <Button asChild size="sm" variant="outline">
            <Link href="/whatsapp">返回 WhatsApp 会话</Link>
          </Button>
        }
      />
      <AutopilotClient
        data={data}
        initialTab={initialTab}
        initialDigestId={initialDigestId}
        initialRunId={initialRunId}
      />
    </>
  );
}
