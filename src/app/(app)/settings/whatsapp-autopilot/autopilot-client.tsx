"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  TriangleAlert,
  X,
} from "@/components/icons";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { FieldHelp } from "@/components/form-bits";
import type { ActionState } from "@/lib/action";
import { runAction } from "@/hooks/use-action-form";
import { formatDateTime } from "@/lib/crm";
import {
  DEFAULT_ESCALATION_KEYWORDS,
  DEFAULT_RECEPTION_FLOW,
  LAB_FILE_CATEGORIES,
  LAB_RISK_WARNINGS,
  SCOPE_MODE_OPTIONS,
  TONE_PRESET_OPTIONS,
  UNKNOWN_INFO_POLICIES,
  WA_AUTOPILOT_DISCLAIMER_SECTIONS,
  WA_AUTOPILOT_DISCLAIMER_VERSION,
  isDisclaimerAccepted,
  type LearnedVoiceProfile,
  type ReceptionStage,
} from "@/lib/wa-autopilot";
import { cn } from "@/lib/utils";
import {
  acceptAutopilotDisclaimerAction,
  generateAutopilotDigestNowAction,
  learnAutopilotVoiceAction,
  removeVoiceExampleAction,
  saveAutopilotAiSettingsAction,
  saveAutopilotFlowAction,
  saveAutopilotScopeAction,
  saveAutopilotToneAction,
  toggleAutopilotEnabledAction,
  type SaveAiSettingsInput,
  type SaveFlowInput,
  type SaveScopeInput,
  type SaveToneInput,
} from "./actions";
import { DailyDigestPanel, ReceptionHistoryPanel, type DigestRecord, type RunRecord } from "./autopilot-history";

export type AutopilotPageData = {
  aiReady: boolean;
  tz: string;
  escalated24h: number;
  account: {
    id: string;
    status: "DISCONNECTED" | "CONNECTING" | "CONNECTED";
    phone: string | null;
    name: string | null;
  };
  config: {
    id: string;
    enabled: boolean;
    disclaimerAcceptedAt: string | null;
    disclaimerVersion: string | null;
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
    labRiskAcceptedAt: string | null;
    labPushProducts: boolean;
    labPushProductPrice: boolean;
    labPushQuotations: boolean;
    labPushForms: boolean;
    labPushFiles: boolean;
    labAllowedFileCategories: string[];
    scopeMode: string;
    includeUnlinked: boolean;
    scopeGrades: string[];
    scopeStatusIds: string[];
    scopeTags: string[];
    allowChatIds: string[];
    blockChatIds: string[];
    blockPhones: string[];
    toneMode: string;
    tonePreset: string;
    toneCustomRules: string;
    toneForbiddenWords: string[];
    learnIncludeCrmManual: boolean;
    learnAutoRefresh: boolean;
    learnedStyle: LearnedVoiceProfile | null;
    learnedAt: string | null;
    learnedSampleCount: number;
    filteredOutCount: number;
    receptionFlow: ReceptionStage[];
    escalationKeywords: string[];
    unknownInfoPolicy: string;
  };
  statuses: { id: string; name: string }[];
  availableTags: string[];
  chats: {
    id: string;
    name: string;
    phone: string | null;
    customer: { id: string; name: string; grade: string | null } | null;
  }[];
  runs: RunRecord[];
  digests: DigestRecord[];
};

type SaveSection = "ai" | "scope" | "tone" | "flow";
type SaveStatus = { state: "idle" | "saving" | "saved" | "error"; message?: string; at?: string };

const VALID_TABS = new Set(["ai", "scope", "tone", "flow", "history", "digests"]);
const GRADES = ["S", "A", "B", "C", "D"];
const CHAT_PAGE_SIZE = 20;

export function AutopilotClient({
  data,
  initialTab,
  initialDigestId,
  initialRunId,
}: {
  data: AutopilotPageData;
  initialTab: string;
  initialDigestId: string | null;
  initialRunId: string | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const disclaimerRef = useRef<HTMLElement>(null);
  const cfg = data.config;
  const signed = isDisclaimerAccepted(cfg);

  const rawTab = searchParams.get("tab") ?? initialTab;
  const tab = VALID_TABS.has(rawTab) ? rawTab : "ai";

  // ── 统一自动保存状态（防竞态、跨标签不丢失、支持手动重试） ──
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ state: "idle" });
  const timersRef = useRef<Partial<Record<SaveSection, ReturnType<typeof setTimeout>>>>({});
  const pendingPayloadRef = useRef<{
    ai?: SaveAiSettingsInput;
    scope?: SaveScopeInput;
    tone?: SaveToneInput;
    flow?: SaveFlowInput;
  }>({});
  const lastFailedRef = useRef<(() => Promise<void>) | null>(null);
  const sectionQueueRef = useRef<Partial<Record<SaveSection, Promise<void>>>>({});
  const inFlightRef = useRef(0);
  const seqRef = useRef(0);

  const [busy, setBusy] = useState<string | null>(null);

  // ── Tab 1: AI 设置 + 实验室 ──
  const [aiState, setAiState] = useState<SaveAiSettingsInput>(() => ({
    replyDelaySec: cfg.replyDelaySec,
    humanTakeoverPauseMin: cfg.humanTakeoverPauseMin,
    maxDailyRepliesPerChat: cfg.maxDailyRepliesPerChat,
    activeHoursEnabled: cfg.activeHoursEnabled,
    activeHoursStart: cfg.activeHoursStart,
    activeHoursEnd: cfg.activeHoursEnd,
    autoCreateTodo: cfg.autoCreateTodo,
    autoWriteFollowUp: cfg.autoWriteFollowUp,
    followUpQuietMin: cfg.followUpQuietMin,
    dailyDigestEnabled: cfg.dailyDigestEnabled,
    dailyDigestTime: cfg.dailyDigestTime,
    customSystemPrompt: cfg.customSystemPrompt,
    labAutoPushEnabled: cfg.labAutoPushEnabled,
    labRiskAccepted: Boolean(cfg.labRiskAcceptedAt),
    labPushProducts: cfg.labPushProducts,
    labPushProductPrice: cfg.labPushProductPrice,
    labPushQuotations: cfg.labPushQuotations,
    labPushForms: cfg.labPushForms,
    labPushFiles: cfg.labPushFiles,
    labAllowedFileCategories: cfg.labAllowedFileCategories,
  }));

  // ── Tab 2: 托管范围 ──
  const [scopeState, setScopeState] = useState<SaveScopeInput>(() => ({
    scopeMode: cfg.scopeMode,
    includeUnlinked: cfg.includeUnlinked,
    scopeGrades: cfg.scopeGrades,
    scopeStatusIds: cfg.scopeStatusIds,
    scopeTags: cfg.scopeTags,
    allowChatIds: cfg.allowChatIds,
    blockChatIds: cfg.blockChatIds,
    blockPhones: cfg.blockPhones,
  }));
  const [phoneInput, setPhoneInput] = useState("");
  const [chatQuery, setChatQuery] = useState("");
  const [chatLimit, setChatLimit] = useState(CHAT_PAGE_SIZE);

  // ── Tab 3: 口吻设置 ──
  const [toneState, setToneState] = useState<SaveToneInput>(() => ({
    toneMode: cfg.toneMode,
    tonePreset: cfg.tonePreset,
    toneCustomRules: cfg.toneCustomRules,
    toneForbiddenWords: cfg.toneForbiddenWords,
    learnIncludeCrmManual: cfg.learnIncludeCrmManual,
    learnAutoRefresh: cfg.learnAutoRefresh,
  }));
  const [forbiddenInput, setForbiddenInput] = useState("");

  // ── Tab 4: 客户接待流程（主从分栏） ──
  const [flowState, setFlowState] = useState<SaveFlowInput>(() => ({
    receptionFlow: cfg.receptionFlow,
    escalationKeywords: cfg.escalationKeywords,
    unknownInfoPolicy: cfg.unknownInfoPolicy,
  }));
  const [selectedStageId, setSelectedStageId] = useState<string>(cfg.receptionFlow[0]?.id ?? "");
  const [kwInput, setKwInput] = useState("");

  // ── 底部责任声明书 ──
  const [disclaimerChecked, setDisclaimerChecked] = useState(signed);
  const [disclaimerOpen, setDisclaimerOpen] = useState(!signed);

  // ── 执行单分区自动保存（按分区分组串行化，保证快速连续点击时写库顺序严格一致） ──
  const commitSection = useCallback((section: SaveSection) => {
    const payload = pendingPayloadRef.current[section];
    if (!payload) return;
    delete pendingPayloadRef.current[section];

    const run = async () => {
      const seq = ++seqRef.current;
      inFlightRef.current++;
      setSaveStatus({ state: "saving" });
      try {
        let res: ActionState;
        if (section === "ai") res = await saveAutopilotAiSettingsAction(payload as SaveAiSettingsInput);
        else if (section === "scope") res = await saveAutopilotScopeAction(payload as SaveScopeInput);
        else if (section === "tone") res = await saveAutopilotToneAction(payload as SaveToneInput);
        else res = await saveAutopilotFlowAction(payload as SaveFlowInput);

        if (!res.ok) {
          const msg = res.message || "自动保存失败";
          lastFailedRef.current = run;
          setSaveStatus({ state: "error", message: msg });
          toast.error(msg);
          return;
        }
        lastFailedRef.current = null;
        if (seq === seqRef.current && inFlightRef.current <= 1) {
          const now = new Date();
          const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
          setSaveStatus({ state: "saved", at: hhmm });
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : "网络异常，自动保存失败";
        lastFailedRef.current = run;
        setSaveStatus({ state: "error", message: msg });
        toast.error(msg);
      } finally {
        inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      }
    };

    const prev = sectionQueueRef.current[section] ?? Promise.resolve();
    sectionQueueRef.current[section] = prev.then(run, run);
  }, []);

  const scheduleAutoSave = useCallback(
    <K extends SaveSection>(section: K, payload: NonNullable<(typeof pendingPayloadRef.current)[K]>, delayMs = 200) => {
      pendingPayloadRef.current[section] = payload;
      const prev = timersRef.current[section];
      if (prev) clearTimeout(prev);
      setSaveStatus((s) => (s.state === "error" ? s : { state: "saving" }));
      timersRef.current[section] = setTimeout(() => {
        delete timersRef.current[section];
        void commitSection(section);
      }, delayMs);
    },
    [commitSection],
  );

  const flushAllPending = useCallback(() => {
    (["ai", "scope", "tone", "flow"] as SaveSection[]).forEach((sec) => {
      const t = timersRef.current[sec];
      if (t) {
        clearTimeout(t);
        delete timersRef.current[sec];
      }
      if (pendingPayloadRef.current[sec]) {
        void commitSection(sec);
      }
    });
  }, [commitSection]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (inFlightRef.current > 0 || Object.keys(pendingPayloadRef.current).length > 0) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, []);

  // ── 便捷更新函数（修改即自动保存） ──
  const patchAi = (patch: Partial<SaveAiSettingsInput>, delayMs = 200) => {
    setAiState((prev) => {
      const next = { ...prev, ...patch };
      scheduleAutoSave("ai", next, delayMs);
      return next;
    });
  };

  const patchScope = (patch: Partial<SaveScopeInput>, delayMs = 150) => {
    setScopeState((prev) => {
      const next = { ...prev, ...patch };
      scheduleAutoSave("scope", next, delayMs);
      return next;
    });
  };

  const patchTone = (patch: Partial<SaveToneInput>, delayMs = 200) => {
    setToneState((prev) => {
      const next = { ...prev, ...patch };
      scheduleAutoSave("tone", next, delayMs);
      return next;
    });
  };

  const patchFlow = (patch: Partial<SaveFlowInput>, delayMs = 200) => {
    setFlowState((prev) => {
      const next = { ...prev, ...patch };
      scheduleAutoSave("flow", next, delayMs);
      return next;
    });
  };

  const setTab = (nextTab: string, extra?: Record<string, string>) => {
    flushAllPending();
    const next = new URLSearchParams();
    if (nextTab !== "ai") next.set("tab", nextTab);
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        if (v) next.set(k, v);
      }
    }
    const qs = next.toString();
    router.replace(qs ? `/settings/whatsapp-autopilot?${qs}` : "/settings/whatsapp-autopilot", { scroll: false });
  };

  async function exec(key: string, fn: () => Promise<ActionState>) {
    flushAllPending();
    setBusy(key);
    try {
      const r = await runAction(fn());
      if (r.ok) router.refresh();
      return r;
    } finally {
      setBusy(null);
    }
  }

  const toggleIn = (list: string[], value: string) => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);

  const filteredChats = useMemo(() => {
    const term = chatQuery.trim().toLowerCase();
    if (!term) return data.chats;
    return data.chats.filter(
      (c) =>
        c.name.toLowerCase().includes(term) ||
        (c.phone && c.phone.includes(term.replace(/\D/g, "") || term)) ||
        (c.customer?.name.toLowerCase().includes(term) ?? false),
    );
  }, [data.chats, chatQuery]);

  const visibleChats = filteredChats.slice(0, chatLimit);
  const remainingChats = filteredChats.length - visibleChats.length;

  const activeStage =
    flowState.receptionFlow.find((s) => s.id === selectedStageId) ?? flowState.receptionFlow[0] ?? null;
  const activeStageIdx = activeStage ? flowState.receptionFlow.findIndex((s) => s.id === activeStage.id) : -1;

  const updateStage = (idx: number, patch: Partial<ReceptionStage>, delayMs = 600) => {
    const next = flowState.receptionFlow.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    patchFlow({ receptionFlow: next }, delayMs);
  };

  const scrollToDisclaimer = () => {
    setDisclaimerOpen(true);
    disclaimerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const learned = cfg.learnedStyle;

  return (
    <div className="space-y-4">
      {/* ── 顶部统一控制栏：运行状态 + 实时自动保存反馈 + 托管总开关 ── */}
      <section className="flex flex-wrap items-center justify-between gap-3 surface px-5 py-3.5">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-sm font-medium text-foreground">
              {cfg.enabled ? "AI 全自动托管运行中" : signed ? "AI 全自动托管已暂停" : "需先签署责任声明书"}
            </span>
            {cfg.enabled && (
              <Badge variant="outline" className="border-transparent bg-ok-soft text-ok">
                已开启
              </Badge>
            )}
            {aiState.labAutoPushEnabled && (
              <Badge variant="outline" className="border-transparent bg-warn-soft text-warn">
                已启用免确认推送
              </Badge>
            )}
            {data.account.status !== "CONNECTED" && (
              <Link href="/settings/whatsapp" className="text-xs font-medium text-warn hover:underline">
                WhatsApp 未连接，前往连接
              </Link>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
            {data.account.phone && <span className="font-mono tabular-nums">+{data.account.phone}</span>}
            {!data.aiReady && <span className="text-destructive">服务器尚未配置 AI 服务</span>}
            {data.escalated24h > 0 && (
              <button
                type="button"
                onClick={() => setTab("history", { status: "escalated" })}
                className="font-medium text-destructive hover:underline"
              >
                近 24 小时有 {data.escalated24h} 条转人工待处理
              </button>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-3">
          {/* 实时自动保存状态 */}
          <div aria-live="polite" className="flex items-center gap-1.5 text-xs">
            {saveStatus.state === "saving" && (
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                <LoaderCircle className="size-3.5" />
                正在自动保存…
              </span>
            )}
            {saveStatus.state === "saved" && (
              <span className="inline-flex items-center gap-1 text-ok tabular-nums">
                <Check className="size-3.5" />
                已自动保存 {saveStatus.at}
              </span>
            )}
            {saveStatus.state === "idle" && (
              <span className="text-muted-foreground">修改即自动保存</span>
            )}
            {saveStatus.state === "error" && (
              <button
                type="button"
                onClick={() => void lastFailedRef.current?.()}
                className="inline-flex items-center gap-1 rounded-md bg-danger-soft px-2 py-1 font-medium text-destructive hover:opacity-90"
              >
                <AlertCircle className="size-3.5" />
                保存失败，点击重试
              </button>
            )}
          </div>

          {!signed ? (
            <Button size="sm" variant="outline" onClick={scrollToDisclaimer}>
              前往签署责任声明
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={busy !== null || (!cfg.enabled && !data.aiReady)}
              variant={cfg.enabled ? "outline" : "default"}
              onClick={() => exec("toggle", () => toggleAutopilotEnabledAction(!cfg.enabled))}
            >
              {busy === "toggle" && <LoaderCircle className="size-4" />}
              {cfg.enabled ? "暂停托管" : "开启全自动托管"}
            </Button>
          )}
        </div>
      </section>

      {/* ── 原生 TabsList（URL 同步） ── */}
      <Tabs value={tab} onValueChange={(v) => setTab(v)}>
        <div className="overflow-x-auto pb-0.5 [scrollbar-width:none]">
          <TabsList>
            <TabsTrigger value="ai">AI 设置</TabsTrigger>
            <TabsTrigger value="scope">托管范围</TabsTrigger>
            <TabsTrigger value="tone">口吻设置</TabsTrigger>
            <TabsTrigger value="flow">接待流程</TabsTrigger>
            <TabsTrigger value="history">
              客户接待历史
              {data.runs.length > 0 && <span className="text-xs opacity-70 tabular-nums">{data.runs.length}</span>}
            </TabsTrigger>
            <TabsTrigger value="digests">
              每日总结
              {data.digests.length > 0 && <span className="text-xs opacity-70 tabular-nums">{data.digests.length}</span>}
            </TabsTrigger>
          </TabsList>
        </div>

        {/* ═══════════════ Tab 1: AI 设置（左 7 列核心策略 + 右 5 列实验室进阶） ═══════════════ */}
        <TabsContent value="ai" className="mt-3">
          <div className="grid items-start gap-4 lg:grid-cols-12">
            {/* 左：核心回复节奏、自动化与红线 */}
            <section className="space-y-5 surface p-5 lg:col-span-7">
              <div>
                <h2 className="mb-3.5 text-sm font-medium">回复节奏与频控</h2>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field>
                    <FieldLabel htmlFor="ap-delay" className="flex items-center gap-1.5">
                      聚合延迟（秒）
                      <FieldHelp text="收到客户消息后等待这些秒再统一回复，避免客户连续发多条短消息时反复抢答，建议 20 到 45 秒。" />
                    </FieldLabel>
                    <Input
                      id="ap-delay"
                      type="number"
                      min={5}
                      max={300}
                      value={aiState.replyDelaySec}
                      onChange={(e) => patchAi({ replyDelaySec: Number(e.target.value) }, 650)}
                      onBlur={flushAllPending}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="ap-pause" className="flex items-center gap-1.5">
                      人工暂停（分钟）
                      <FieldHelp text="你在手机或 CRM 亲自回复客户后，AI 自动暂停接管该会话的时长，防止与人工抢话；填 0 表示不暂停。" />
                    </FieldLabel>
                    <Input
                      id="ap-pause"
                      type="number"
                      min={0}
                      max={1440}
                      value={aiState.humanTakeoverPauseMin}
                      onChange={(e) => patchAi({ humanTakeoverPauseMin: Number(e.target.value) }, 650)}
                      onBlur={flushAllPending}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="ap-cap" className="flex items-center gap-1.5">
                      单客日上限（次）
                      <FieldHelp text="同一客户 24 小时内 AI 最多自动回复的次数，达到后自动暂停并通知人工介入。" />
                    </FieldLabel>
                    <Input
                      id="ap-cap"
                      type="number"
                      min={1}
                      max={100}
                      value={aiState.maxDailyRepliesPerChat}
                      onChange={(e) => patchAi({ maxDailyRepliesPerChat: Number(e.target.value) }, 650)}
                      onBlur={flushAllPending}
                    />
                  </Field>
                </div>
              </div>

              <div className="border-t border-border/60 pt-4">
                <h2 className="mb-3.5 text-sm font-medium">自动化任务与定时推送</h2>
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div className="space-y-2 rounded-xl bg-muted/35 p-3.5">
                    <div className="flex items-center gap-1.5">
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={aiState.activeHoursEnabled}
                          onCheckedChange={(v) => patchAi({ activeHoursEnabled: v === true }, 150)}
                        />
                        <span>限定值守时段</span>
                      </label>
                      <FieldHelp text={`关闭时全天候值守；支持跨午夜时段（如 22:00 至 08:00），按时区 ${data.tz} 计算。`} />
                    </div>
                    {aiState.activeHoursEnabled && (
                      <div className="flex items-center gap-1.5 pl-6">
                        <Input
                          type="time"
                          aria-label="开始时间"
                          value={aiState.activeHoursStart}
                          onChange={(e) => patchAi({ activeHoursStart: e.target.value }, 500)}
                          className="h-8 w-28"
                        />
                        <span className="text-xs text-muted-foreground">至</span>
                        <Input
                          type="time"
                          aria-label="结束时间"
                          value={aiState.activeHoursEnd}
                          onChange={(e) => patchAi({ activeHoursEnd: e.target.value }, 500)}
                          className="h-8 w-28"
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex items-start rounded-xl bg-muted/35 p-3.5">
                    <div className="flex items-center gap-1.5">
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={aiState.autoCreateTodo}
                          onCheckedChange={(v) => patchAi({ autoCreateTodo: v === true }, 150)}
                        />
                        <span>自动创建待办提醒</span>
                      </label>
                      <FieldHelp text="识别到查价、问工厂交期、确认水单、寄样或投诉时，自动写入待办并提醒（自动去重）。" />
                    </div>
                  </div>

                  <div className="space-y-2 rounded-xl bg-muted/35 p-3.5">
                    <div className="flex items-center gap-1.5">
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={aiState.autoWriteFollowUp}
                          onCheckedChange={(v) => patchAi({ autoWriteFollowUp: v === true }, 150)}
                        />
                        <span>自动撰写客户跟进</span>
                      </label>
                      <FieldHelp text="有实质业务进展时写入动态；对话进入静默后自动复盘整段聊天并补充跟进待办。" />
                    </div>
                    {aiState.autoWriteFollowUp && (
                      <div className="flex items-center gap-1.5 pl-6 text-xs text-muted-foreground">
                        <span>静默满</span>
                        <Input
                          type="number"
                          aria-label="静默分钟数"
                          min={10}
                          max={240}
                          value={aiState.followUpQuietMin}
                          onChange={(e) => patchAi({ followUpQuietMin: Number(e.target.value) }, 650)}
                          onBlur={flushAllPending}
                          className="h-8 w-20"
                        />
                        <span>分钟后复盘</span>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2 rounded-xl bg-muted/35 p-3.5">
                    <div className="flex items-center gap-1.5">
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={aiState.dailyDigestEnabled}
                          onCheckedChange={(v) => patchAi({ dailyDigestEnabled: v === true }, 150)}
                        />
                        <span>每日定时推送总结</span>
                      </label>
                      <FieldHelp text="到点自动汇总本时段全托管客户聊天记录，通过站内通知与浏览器通知主动推送。" />
                    </div>
                    {aiState.dailyDigestEnabled && (
                      <div className="flex flex-wrap items-center gap-2 pl-6">
                        <Input
                          type="time"
                          aria-label="每日推送时间"
                          value={aiState.dailyDigestTime}
                          onChange={(e) => patchAi({ dailyDigestTime: e.target.value }, 500)}
                          className="h-8 w-28"
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy !== null}
                          onClick={() => exec("digest", () => generateAutopilotDigestNowAction())}
                        >
                          {busy === "digest" && <LoaderCircle className="size-3.5" />}
                          立即推送
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="border-t border-border/60 pt-4">
                <Field>
                  <FieldLabel htmlFor="ap-sys" className="flex items-center gap-1.5">
                    额外业务红线（选填）
                    <FieldHelp text="给 AI 的固定底线约束，例如最低交期、默认贸易术语或折扣上限。" />
                  </FieldLabel>
                  <Textarea
                    id="ap-sys"
                    rows={2}
                    value={aiState.customSystemPrompt}
                    onChange={(e) => patchAi({ customSystemPrompt: e.target.value }, 650)}
                    onBlur={flushAllPending}
                    placeholder="例如：绝不承诺 15 天以内交货；默认报 FOB 宁波；不主动给超过 3% 的折扣"
                  />
                </Field>
              </div>
            </section>

            {/* 右：实验室进阶功能（独立并排，不用滚动到底部才看到） */}
            <section className="space-y-4 surface p-5 lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium">实验室进阶：免确认主动推送</h2>
                <Badge variant="outline" className="border-transparent bg-warn-soft text-warn">
                  高风险
                </Badge>
              </div>

              <ul className="list-disc space-y-1.5 rounded-xl bg-warn-soft/55 py-3 pr-3.5 pl-7 text-xs leading-relaxed text-warn">
                {LAB_RISK_WARNINGS.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>

              <div className="space-y-3">
                <label className="flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed text-foreground">
                  <Checkbox
                    checked={aiState.labRiskAccepted}
                    onCheckedChange={(v) => {
                      const checked = v === true;
                      patchAi(
                        checked ? { labRiskAccepted: true } : { labRiskAccepted: false, labAutoPushEnabled: false },
                        150,
                      );
                    }}
                    className="mt-0.5"
                  />
                  <span>我已充分了解上述风险，清楚免人工确认外发可能导致的错报价格或误发单据后果并自行承担责任</span>
                </label>

                {aiState.labRiskAccepted && (
                  <label className="flex cursor-pointer items-center gap-2.5 border-t border-border/60 pt-3 text-sm font-medium">
                    <Checkbox
                      checked={aiState.labAutoPushEnabled}
                      onCheckedChange={(v) => patchAi({ labAutoPushEnabled: v === true }, 150)}
                    />
                    <span>开启免确认主动推送</span>
                  </label>
                )}

                {aiState.labRiskAccepted && aiState.labAutoPushEnabled && (
                  <div className="space-y-2.5 pl-6">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <label className="flex cursor-pointer items-center gap-2 text-sm">
                          <Checkbox
                            checked={aiState.labPushProducts}
                            onCheckedChange={(v) => patchAi({ labPushProducts: v === true }, 150)}
                          />
                          <span>主动推送产品图与产品卡</span>
                        </label>
                        <FieldHelp text="查到客户询问的在售产品后，直接发出主图、规格、起订量与可追踪产品卡链接。" />
                      </div>
                      {aiState.labPushProducts && (
                        <label className="ml-6 flex cursor-pointer items-center gap-2 text-xs text-warn">
                          <Checkbox
                            checked={aiState.labPushProductPrice}
                            onCheckedChange={(v) => patchAi({ labPushProductPrice: v === true }, 150)}
                          />
                          <span>附带数据库参考单价</span>
                        </label>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={aiState.labPushQuotations}
                          onCheckedChange={(v) => patchAi({ labPushQuotations: v === true }, 150)}
                        />
                        <span>主动推送该客户已审批报价单</span>
                      </label>
                      <FieldHelp text="系统硬拦截草稿、审批中、被驳回、已过期或归属其他客户的报价单。" />
                    </div>

                    <label className="flex cursor-pointer items-center gap-2 text-sm">
                      <Checkbox
                        checked={aiState.labPushForms}
                        onCheckedChange={(v) => patchAi({ labPushForms: v === true }, 150)}
                      />
                      <span>主动推送询价与收货信息表单</span>
                    </label>

                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5">
                        <label className="flex cursor-pointer items-center gap-2 text-sm">
                          <Checkbox
                            checked={aiState.labPushFiles}
                            onCheckedChange={(v) => patchAi({ labPushFiles: v === true }, 150)}
                          />
                          <span>主动推送白名单分类客户文件</span>
                        </label>
                        <FieldHelp text="仅允许发送该客户归档且属于下方勾选分类的文件。" />
                      </div>
                      {aiState.labPushFiles && (
                        <div className="flex flex-wrap gap-1.5 pl-6">
                          {LAB_FILE_CATEGORIES.map((cat) => {
                            const on = aiState.labAllowedFileCategories.includes(cat.key);
                            return (
                              <button
                                key={cat.key}
                                type="button"
                                onClick={() =>
                                  patchAi({ labAllowedFileCategories: toggleIn(aiState.labAllowedFileCategories, cat.key) }, 150)
                                }
                                className={cn(
                                  "rounded-full px-2.5 py-0.5 text-xs transition-colors",
                                  on ? "bg-brand-soft text-brand-ink" : "bg-muted text-muted-foreground hover:text-foreground",
                                )}
                              >
                                {cat.label}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 2: 托管范围（左 5 列范围模式 + 右 7 列白黑名单实时目录） ═══════════════ */}
        <TabsContent value="scope" className="mt-3">
          <div className="grid items-start gap-4 lg:grid-cols-12">
            {/* 左：托管模式与客户条件 */}
            <section className="space-y-4 surface p-5 lg:col-span-5">
              <div className="flex items-center gap-1.5">
                <h2 className="text-sm font-medium">托管范围模式</h2>
                <FieldHelp text="黑名单优先级始终高于一切规则，群聊永不托管。" />
              </div>

              <div className="divide-y divide-border/60 rounded-xl bg-muted/40">
                {SCOPE_MODE_OPTIONS.map((opt) => {
                  const active = scopeState.scopeMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => patchScope({ scopeMode: opt.value }, 150)}
                      className={cn(
                        "flex w-full items-start gap-3 px-3.5 py-3 text-left transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/70",
                        active && "bg-brand-soft/45",
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                          active ? "border-brand-ink" : "border-muted-foreground/40",
                        )}
                      >
                        {active && <span className="size-2 rounded-full bg-brand-ink" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium text-foreground">{opt.label}</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">{opt.desc}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              {(scopeState.scopeMode === "linked_customers" || scopeState.scopeMode === "customer_filter") && (
                <div className="flex items-center gap-1.5">
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox
                      checked={scopeState.includeUnlinked}
                      onCheckedChange={(v) => patchScope({ includeUnlinked: v === true }, 150)}
                    />
                    <span>接管未关联客户的陌生新询盘</span>
                  </label>
                  <FieldHelp text="业务专用号可开启；混用私人聊天时请关闭或将私人号码拉黑。" />
                </div>
              )}

              {scopeState.scopeMode === "customer_filter" && (
                <div className="space-y-3.5 border-t border-border/60 pt-4">
                  <Field>
                    <FieldLabel className="text-xs text-muted-foreground">客户等级</FieldLabel>
                    <div className="flex flex-wrap gap-1.5">
                      {GRADES.map((g) => (
                        <button
                          key={g}
                          type="button"
                          onClick={() => patchScope({ scopeGrades: toggleIn(scopeState.scopeGrades, g) }, 150)}
                          className={cn(
                            "rounded-full px-3 py-1 text-xs transition-colors",
                            scopeState.scopeGrades.includes(g) ? "bg-brand-soft text-brand-ink" : "bg-muted text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {g} 级
                        </button>
                      ))}
                    </div>
                  </Field>

                  {data.statuses.length > 0 && (
                    <Field>
                      <FieldLabel className="text-xs text-muted-foreground">客户状态</FieldLabel>
                      <div className="flex flex-wrap gap-1.5">
                        {data.statuses.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => patchScope({ scopeStatusIds: toggleIn(scopeState.scopeStatusIds, s.id) }, 150)}
                            className={cn(
                              "rounded-full px-3 py-1 text-xs transition-colors",
                              scopeState.scopeStatusIds.includes(s.id)
                                ? "bg-brand-soft text-brand-ink"
                                : "bg-muted text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {s.name}
                          </button>
                        ))}
                      </div>
                    </Field>
                  )}

                  {data.availableTags.length > 0 && (
                    <Field>
                      <FieldLabel className="text-xs text-muted-foreground">客户标签</FieldLabel>
                      <div className="flex flex-wrap gap-1.5">
                        {data.availableTags.map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => patchScope({ scopeTags: toggleIn(scopeState.scopeTags, t) }, 150)}
                            className={cn(
                              "rounded-full px-3 py-1 text-xs transition-colors",
                              scopeState.scopeTags.includes(t)
                                ? "bg-brand-soft text-brand-ink"
                                : "bg-muted text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                    </Field>
                  )}
                </div>
              )}
            </section>

            {/* 右：白名单与黑名单可滚动目录 */}
            <section className="flex flex-col overflow-hidden surface lg:col-span-7 lg:h-[520px]">
              <div className="space-y-3 border-b border-border/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <h2 className="text-sm font-medium">白名单与黑名单</h2>
                    <FieldHelp text="将家人、老板、工厂或货代拉黑后，AI 永不自动回复。" />
                  </div>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
                    <span>白名单 {scopeState.allowChatIds.length}</span>
                    <span>黑名单 {scopeState.blockChatIds.length + scopeState.blockPhones.length}</span>
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={chatQuery}
                      onChange={(e) => {
                        setChatQuery(e.target.value);
                        setChatLimit(CHAT_PAGE_SIZE);
                      }}
                      placeholder="搜索会话设置白黑名单"
                      className="h-9 pl-9"
                    />
                  </div>
                  <div className="flex gap-1.5">
                    <Input
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      placeholder="添加黑名单号码，如 86138..."
                      className="h-9"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const d = phoneInput.replace(/\D/g, "");
                          if (d.length >= 4 && !scopeState.blockPhones.includes(d)) {
                            patchScope({ blockPhones: [...scopeState.blockPhones, d] }, 150);
                          }
                          setPhoneInput("");
                        }
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-9 shrink-0"
                      onClick={() => {
                        const d = phoneInput.replace(/\D/g, "");
                        if (d.length >= 4 && !scopeState.blockPhones.includes(d)) {
                          patchScope({ blockPhones: [...scopeState.blockPhones, d] }, 150);
                        }
                        setPhoneInput("");
                      }}
                    >
                      <Plus className="size-3.5" />
                      拉黑
                    </Button>
                  </div>
                </div>

                {scopeState.blockPhones.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {scopeState.blockPhones.map((p) => (
                      <Badge key={p} variant="outline" className="gap-1 border-transparent bg-danger-soft font-mono text-destructive">
                        +{p}
                        <button
                          type="button"
                          onClick={() => patchScope({ blockPhones: scopeState.blockPhones.filter((x) => x !== p) }, 150)}
                          aria-label="移除号码"
                        >
                          <X className="size-3" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>

              <div className="min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto">
                {visibleChats.length === 0 ? (
                  <p className="px-4 py-10 text-center text-xs text-muted-foreground">没有匹配的会话</p>
                ) : (
                  visibleChats.map((c) => {
                    const isAllow = scopeState.allowChatIds.includes(c.id);
                    const isBlock = scopeState.blockChatIds.includes(c.id);
                    return (
                      <div key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium">{c.customer?.name || c.name}</span>
                            {c.customer?.grade && <span className="text-xs text-muted-foreground">{c.customer.grade}级</span>}
                          </div>
                          <div className="flex items-center gap-3 text-xs text-muted-foreground">
                            {c.phone && <span className="font-mono tabular-nums">+{c.phone}</span>}
                            {!c.customer && <span>未关联客户</span>}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (isAllow) patchScope({ allowChatIds: scopeState.allowChatIds.filter((x) => x !== c.id) }, 150);
                              else {
                                patchScope(
                                  {
                                    allowChatIds: [...scopeState.allowChatIds, c.id],
                                    blockChatIds: scopeState.blockChatIds.filter((x) => x !== c.id),
                                  },
                                  150,
                                );
                              }
                            }}
                            className={cn(
                              "rounded-md px-2.5 py-1 text-xs transition-colors",
                              isAllow ? "bg-brand-soft text-brand-ink" : "bg-muted/60 text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {isAllow ? "白名单" : "加白"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isBlock) patchScope({ blockChatIds: scopeState.blockChatIds.filter((x) => x !== c.id) }, 150);
                              else {
                                patchScope(
                                  {
                                    blockChatIds: [...scopeState.blockChatIds, c.id],
                                    allowChatIds: scopeState.allowChatIds.filter((x) => x !== c.id),
                                  },
                                  150,
                                );
                              }
                            }}
                            className={cn(
                              "rounded-md px-2.5 py-1 text-xs transition-colors",
                              isBlock ? "bg-danger-soft text-destructive" : "bg-muted/60 text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {isBlock ? "黑名单" : "拉黑"}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
                {remainingChats > 0 && (
                  <div className="p-2.5 text-center">
                    <Button type="button" size="xs" variant="ghost" onClick={() => setChatLimit((n) => n + CHAT_PAGE_SIZE)}>
                      显示更多（还有 {remainingChats} 个会话）
                    </Button>
                  </div>
                )}
              </div>
            </section>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 3: 口吻设置（左 5 列规则与学习选项 + 右 7 列学习画像与样本） ═══════════════ */}
        <TabsContent value="tone" className="mt-3">
          <div className="grid items-start gap-4 lg:grid-cols-12">
            {/* 左：口吻模式、学习选项、补充偏好与禁用词 */}
            <section className="space-y-4 surface p-5 lg:col-span-5">
              <div>
                <h2 className="mb-3 text-sm font-medium">口吻模式</h2>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { value: "learned", label: "模仿真实" },
                    { value: "hybrid", label: "真实+微调" },
                    { value: "preset", label: "预设风格" },
                  ].map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => patchTone({ toneMode: m.value }, 150)}
                      className={cn(
                        "rounded-lg px-3 py-2 text-center text-xs font-medium transition-colors",
                        toneState.toneMode === m.value ? "bg-brand-soft text-brand-ink" : "bg-muted/55 text-foreground hover:bg-muted",
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {(toneState.toneMode === "preset" || !learned) && (
                <div className="space-y-2 border-t border-border/60 pt-4">
                  <FieldLabel className="text-xs text-muted-foreground">
                    {toneState.toneMode === "preset" ? "预设风格" : "学习前的默认风格"}
                  </FieldLabel>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {TONE_PRESET_OPTIONS.map((p) => {
                      const active = toneState.tonePreset === p.value;
                      return (
                        <button
                          key={p.value}
                          type="button"
                          onClick={() => patchTone({ tonePreset: p.value }, 150)}
                          className={cn(
                            "rounded-lg px-3 py-2 text-left transition-colors",
                            active ? "bg-brand-soft/60 text-brand-ink" : "bg-muted/45 text-foreground hover:bg-muted/75",
                          )}
                        >
                          <span className="block text-xs font-medium">{p.label}</span>
                          <span className="mt-0.5 block text-[11px] opacity-75">{p.desc}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-2.5 border-t border-border/60 pt-4">
                <div className="flex items-center gap-1.5">
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox
                      checked={toneState.learnIncludeCrmManual}
                      onCheckedChange={(v) => patchTone({ learnIncludeCrmManual: v === true }, 150)}
                    />
                    <span>学习样本包含 CRM 手打消息</span>
                  </label>
                  <FieldHelp text="关闭时仅学习手机端 WhatsApp 发出的消息；系统模板与 AI 发送始终强制过滤。" />
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox
                    checked={toneState.learnAutoRefresh}
                    onCheckedChange={(v) => patchTone({ learnAutoRefresh: v === true }, 150)}
                  />
                  <span>每日自动增量学习最新口吻</span>
                </label>
              </div>

              <div className="space-y-3 border-t border-border/60 pt-4">
                <Field>
                  <FieldLabel htmlFor="ap-tone-rules" className="flex items-center gap-1.5">
                    补充口吻偏好（选填）
                    <FieldHelp text="例如称呼习惯、句子长短或需要避免的语气。" />
                  </FieldLabel>
                  <Textarea
                    id="ap-tone-rules"
                    rows={2}
                    value={toneState.toneCustomRules}
                    onChange={(e) => patchTone({ toneCustomRules: e.target.value }, 650)}
                    onBlur={flushAllPending}
                    placeholder="例如：称呼老客户直接叫名字；每次回复不超过两句；少用感叹号"
                  />
                </Field>

                <Field>
                  <FieldLabel className="flex items-center gap-1.5">
                    回复禁用词
                    <FieldHelp text="自动回复发出前会过滤掉这里设置的词汇。" />
                  </FieldLabel>
                  <div className="flex gap-1.5">
                    <Input
                      value={forbiddenInput}
                      onChange={(e) => setForbiddenInput(e.target.value)}
                      placeholder="添加禁用词，如：保证最低价"
                      className="h-9"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const w = forbiddenInput.trim();
                          if (w && !toneState.toneForbiddenWords.includes(w)) {
                            patchTone({ toneForbiddenWords: [...toneState.toneForbiddenWords, w] }, 150);
                          }
                          setForbiddenInput("");
                        }
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-9 shrink-0"
                      onClick={() => {
                        const w = forbiddenInput.trim();
                        if (w && !toneState.toneForbiddenWords.includes(w)) {
                          patchTone({ toneForbiddenWords: [...toneState.toneForbiddenWords, w] }, 150);
                        }
                        setForbiddenInput("");
                      }}
                    >
                      <Plus className="size-3.5" />
                      添加
                    </Button>
                  </div>
                  {toneState.toneForbiddenWords.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {toneState.toneForbiddenWords.map((w) => (
                        <Badge key={w} variant="secondary" className="gap-1 font-normal">
                          {w}
                          <button
                            type="button"
                            onClick={() => patchTone({ toneForbiddenWords: toneState.toneForbiddenWords.filter((x) => x !== w) }, 150)}
                            aria-label="移除禁用词"
                          >
                            <X className="size-3" />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  )}
                </Field>
              </div>
            </section>

            {/* 右：真实口吻学习结果与脱敏示范样本（固定高度内部滚动） */}
            <section className="flex flex-col overflow-hidden surface lg:col-span-7 lg:h-[540px]">
              <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-5 py-3.5">
                <div className="flex items-center gap-1.5">
                  <h2 className="text-sm font-medium">真实口吻画像与模仿样本</h2>
                  <FieldHelp text="自动过滤系统模板、AI 助手、AI 托管发出的消息及群发复制文本，仅从你的真实手发消息中学习。" />
                </div>
                <Button
                  size="sm"
                  variant={learned || (signed && !cfg.enabled) ? "outline" : "default"}
                  disabled={busy !== null || !data.aiReady}
                  onClick={() => exec("learn", () => learnAutopilotVoiceAction())}
                >
                  {busy === "learn" ? <LoaderCircle className="size-4" /> : <RefreshCw className="size-4" />}
                  {learned ? "重新学习口吻" : "立即学习真实口吻"}
                </Button>
              </header>

              {learned ? (
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                    <div className="flex flex-wrap gap-x-3.5 gap-y-1">
                      <span>扫描 {learned.stats.totalScanned} 条</span>
                      <span>
                        过滤系统/AI{" "}
                        {learned.stats.excludedAutopilot +
                          learned.stats.excludedAi +
                          learned.stats.excludedSystem +
                          learned.stats.excludedTemplate}{" "}
                        条
                      </span>
                      <span>
                        过滤噪音/群发 {learned.stats.excludedBroadcast + learned.stats.excludedNoise + learned.stats.excludedCrm} 条
                      </span>
                      <span className="font-medium text-ok">
                        保留 {learned.stats.usedCount} 条（{learned.stats.chatSpread} 位客户）
                      </span>
                    </div>
                    <span>{formatDateTime(learned.learnedAt, data.tz)}</span>
                  </div>

                  <div className="space-y-2.5 rounded-xl bg-muted/40 p-4 text-xs leading-relaxed">
                    <p className="text-foreground">{learned.summary}</p>
                    <dl className="grid gap-x-5 gap-y-1 text-muted-foreground sm:grid-cols-2">
                      {learned.greetingStyle && (
                        <div>
                          <dt className="inline font-medium text-foreground">开头称呼：</dt>
                          <dd className="inline">{learned.greetingStyle}</dd>
                        </div>
                      )}
                      {learned.closingStyle && (
                        <div>
                          <dt className="inline font-medium text-foreground">收尾习惯：</dt>
                          <dd className="inline">{learned.closingStyle}</dd>
                        </div>
                      )}
                      {learned.sentenceStyle && (
                        <div>
                          <dt className="inline font-medium text-foreground">句式节奏：</dt>
                          <dd className="inline">{learned.sentenceStyle}</dd>
                        </div>
                      )}
                      {learned.punctuationEmoji && (
                        <div>
                          <dt className="inline font-medium text-foreground">标点与表情：</dt>
                          <dd className="inline">{learned.punctuationEmoji}</dd>
                        </div>
                      )}
                    </dl>
                    {learned.phrasingHabits.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="font-medium text-foreground">高频表达：</span>
                        {learned.phrasingHabits.map((p) => (
                          <Badge key={p} variant="secondary" className="text-[11px] font-normal">
                            {p}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>

                  {learned.fewShotExamples.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-medium text-foreground">
                        用于模仿的真实对话样本（{learned.fewShotExamples.length} 条）
                      </h3>
                      <div className="divide-y divide-border/60 rounded-xl bg-muted/35">
                        {learned.fewShotExamples.map((ex) => (
                          <div key={ex.id} className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs">
                            <div className="min-w-0 space-y-0.5">
                              {ex.customerSaid && <p className="text-muted-foreground">客户：{ex.customerSaid}</p>}
                              <p className="text-foreground">你：{ex.humanReplied}</p>
                            </div>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={busy !== null}
                              onClick={() => exec(`rm-ex-${ex.id}`, () => removeVoiceExampleAction(ex.id))}
                              aria-label="移除该样本"
                            >
                              <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="m-auto max-w-sm p-8 text-center text-xs leading-relaxed text-muted-foreground">
                  点击右上角「立即学习真实口吻」，系统会自动扫描你的历史发出记录，过滤掉系统模板和 AI 生成内容，只提炼你本人手打的说话风格与示范样本。
                </div>
              )}
            </section>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 4: 接待流程（左 280px 阶段列表 + 右当前阶段编辑器与转人工规则） ═══════════════ */}
        <TabsContent value="flow" className="mt-3">
          <div className="grid items-start gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
            {/* 左：所有接待阶段一览 */}
            <section className="overflow-hidden surface">
              <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3.5 py-3">
                <h2 className="text-sm font-medium">接待阶段</h2>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      const fresh = DEFAULT_RECEPTION_FLOW.map((s) => ({ ...s }));
                      patchFlow({ receptionFlow: fresh }, 150);
                      setSelectedStageId(fresh[0].id);
                    }}
                  >
                    重置
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const newStage: ReceptionStage = {
                        id: `custom_${Date.now().toString(36)}`,
                        name: "新阶段",
                        enabled: true,
                        trigger: "",
                        guidance: "",
                      };
                      patchFlow({ receptionFlow: [...flowState.receptionFlow, newStage] }, 150);
                      setSelectedStageId(newStage.id);
                    }}
                  >
                    <Plus className="size-3.5" />
                    新增
                  </Button>
                </div>
              </div>

              <div className="divide-y divide-border/60">
                {flowState.receptionFlow.map((stage, idx) => {
                  const selected = activeStage?.id === stage.id;
                  return (
                    <div
                      key={stage.id}
                      className={cn(
                        "flex items-center gap-2 px-3 py-2.5 transition-colors hover:bg-muted/50",
                        selected && "bg-brand-soft/55",
                        !stage.enabled && "opacity-60",
                      )}
                    >
                      <Checkbox
                        checked={stage.enabled}
                        onCheckedChange={(v) => updateStage(idx, { enabled: v === true }, 150)}
                        aria-label={`启用 ${stage.name}`}
                      />
                      <button
                        type="button"
                        onClick={() => setSelectedStageId(stage.id)}
                        className="min-w-0 flex-1 truncate text-left text-sm font-medium text-foreground"
                      >
                        {stage.name || "未命名阶段"}
                      </button>
                      <div className="flex shrink-0 items-center">
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          disabled={idx === 0}
                          onClick={() => {
                            const next = [...flowState.receptionFlow];
                            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                            patchFlow({ receptionFlow: next }, 150);
                          }}
                          aria-label="上移"
                        >
                          <ArrowUp className="size-3" />
                        </Button>
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          disabled={idx === flowState.receptionFlow.length - 1}
                          onClick={() => {
                            const next = [...flowState.receptionFlow];
                            [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                            patchFlow({ receptionFlow: next }, 150);
                          }}
                          aria-label="下移"
                        >
                          <ArrowDown className="size-3" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 右：当前阶段详细编辑 + 未知信息策略 & 转人工触发词 */}
            <div className="space-y-4">
              {activeStage && activeStageIdx >= 0 && (
                <section className="space-y-4 surface p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-1 items-center gap-2.5">
                      <Input
                        value={activeStage.name}
                        aria-label="阶段名称"
                        onChange={(e) => updateStage(activeStageIdx, { name: e.target.value }, 600)}
                        onBlur={flushAllPending}
                        className="max-w-xs font-medium"
                        placeholder="阶段名称"
                      />
                      {!activeStage.enabled && (
                        <Badge variant="secondary" className="text-[11px] font-normal">
                          已停用
                        </Badge>
                      )}
                    </div>
                    {flowState.receptionFlow.length > 1 && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          const next = flowState.receptionFlow.filter((_, i) => i !== activeStageIdx);
                          patchFlow({ receptionFlow: next }, 150);
                          setSelectedStageId(next[Math.max(0, activeStageIdx - 1)]?.id ?? "");
                        }}
                      >
                        <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                        删除阶段
                      </Button>
                    )}
                  </div>

                  <div className="grid gap-4 md:grid-cols-2">
                    <Field>
                      <FieldLabel>触发场景</FieldLabel>
                      <Textarea
                        rows={3}
                        value={activeStage.trigger}
                        onChange={(e) => updateStage(activeStageIdx, { trigger: e.target.value }, 650)}
                        onBlur={flushAllPending}
                        placeholder="客户说什么或处于什么阶段时触发"
                      />
                    </Field>
                    <Field>
                      <FieldLabel>AI 接待指引</FieldLabel>
                      <Textarea
                        rows={3}
                        value={activeStage.guidance}
                        onChange={(e) => updateStage(activeStageIdx, { guidance: e.target.value }, 650)}
                        onBlur={flushAllPending}
                        placeholder="AI 该核对哪些数据库信息、如何回复与推进"
                      />
                    </Field>
                  </div>
                </section>
              )}

              <section className="grid gap-5 surface p-5 md:grid-cols-2">
                <div className="space-y-2.5">
                  <h3 className="text-sm font-medium">数据库查不到答案时</h3>
                  <div className="divide-y divide-border/60 rounded-xl bg-muted/40">
                    {UNKNOWN_INFO_POLICIES.map((p) => {
                      const active = flowState.unknownInfoPolicy === p.value;
                      return (
                        <button
                          key={p.value}
                          type="button"
                          onClick={() => patchFlow({ unknownInfoPolicy: p.value }, 150)}
                          className={cn(
                            "flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/70",
                            active && "bg-brand-soft/45",
                          )}
                        >
                          <span
                            className={cn(
                              "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                              active ? "border-brand-ink" : "border-muted-foreground/40",
                            )}
                          >
                            {active && <span className="size-2 rounded-full bg-brand-ink" />}
                          </span>
                          <span>
                            <span className="block text-xs font-medium text-foreground">{p.label}</span>
                            <span className="mt-0.5 block text-[11px] text-muted-foreground">{p.desc}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <h3 className="text-sm font-medium">转人工触发词</h3>
                      <FieldHelp text="客户消息包含以下任意词时，立即标记转人工并推送提醒通知。" />
                    </div>
                    <button
                      type="button"
                      onClick={() => patchFlow({ escalationKeywords: [...DEFAULT_ESCALATION_KEYWORDS] }, 150)}
                      className="text-xs text-muted-foreground hover:text-foreground"
                    >
                      恢复默认
                    </button>
                  </div>
                  <div className="flex gap-1.5">
                    <Input
                      value={kwInput}
                      onChange={(e) => setKwInput(e.target.value)}
                      placeholder="添加关键词，如：投诉、refund"
                      className="h-9"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const w = kwInput.trim();
                          if (w && !flowState.escalationKeywords.includes(w)) {
                            patchFlow({ escalationKeywords: [...flowState.escalationKeywords, w] }, 150);
                          }
                          setKwInput("");
                        }
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-9 shrink-0"
                      onClick={() => {
                        const w = kwInput.trim();
                        if (w && !flowState.escalationKeywords.includes(w)) {
                          patchFlow({ escalationKeywords: [...flowState.escalationKeywords, w] }, 150);
                        }
                        setKwInput("");
                      }}
                    >
                      <Plus className="size-3.5" />
                      添加
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {flowState.escalationKeywords.map((kw) => (
                      <Badge key={kw} variant="outline" className="gap-1 border-transparent bg-danger-soft font-normal text-destructive">
                        {kw}
                        <button
                          type="button"
                          onClick={() => patchFlow({ escalationKeywords: flowState.escalationKeywords.filter((x) => x !== kw) }, 150)}
                          aria-label="移除关键词"
                        >
                          <X className="size-3" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                </div>
              </section>
            </div>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 5: 客户接待历史（主从分栏审计检查器） ═══════════════ */}
        <TabsContent value="history" className="mt-3">
          <ReceptionHistoryPanel runs={data.runs} tz={data.tz} initialRunId={initialRunId} />
        </TabsContent>

        {/* ═══════════════ Tab 6: 每日总结（主从分栏日报视图） ═══════════════ */}
        <TabsContent value="digests" className="mt-3">
          <DailyDigestPanel
            digests={data.digests}
            tz={data.tz}
            dailyDigestEnabled={aiState.dailyDigestEnabled}
            dailyDigestTime={aiState.dailyDigestTime}
            initialDigestId={initialDigestId}
            busy={busy === "digest"}
            onGenerateNow={() => void exec("digest", () => generateAutopilotDigestNowAction())}
          />
        </TabsContent>
      </Tabs>

      {/* ════════════════════════════════════════════════════════════════════════
          页面底部：紧贴工作台的大字责任提醒 + 横向紧凑责任声明书确认区
         ════════════════════════════════════════════════════════════════════════ */}
      <section ref={disclaimerRef} id="autopilot-disclaimer" className="surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <TriangleAlert className={cn("mt-0.5 size-6 shrink-0", signed ? "text-warn" : "text-destructive")} />
            <div className="space-y-0.5">
              <h2 className={cn("text-lg leading-snug font-semibold tracking-tight md:text-2xl", signed ? "text-foreground" : "text-destructive")}>
                全自动托管的一切沟通内容与业务后果均由用户自行承担全部责任
              </h2>
              {signed && (
                <p className="text-xs text-muted-foreground">
                  已于 {formatDateTime(cfg.disclaimerAcceptedAt!, data.tz)} 签署《WhatsApp AI 全自动托管责任声明书》（{WA_AUTOPILOT_DISCLAIMER_VERSION}）
                </p>
              )}
            </div>
          </div>

          {signed && (
            <div className="flex shrink-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setDisclaimerOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                {disclaimerOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                {disclaimerOpen ? "收起声明正文" : "查看声明正文"}
              </button>
              <Button
                size="xs"
                variant="outline"
                disabled={busy !== null}
                onClick={() =>
                  exec("revoke-disclaimer", async () => {
                    const r = await acceptAutopilotDisclaimerAction(false);
                    if (r.ok) {
                      setDisclaimerChecked(false);
                      setDisclaimerOpen(true);
                    }
                    return r;
                  })
                }
              >
                撤回确认
              </Button>
            </div>
          )}
        </div>

        {!signed ? (
          <div className="mt-4 grid gap-4 border-t border-border/60 pt-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="max-h-48 space-y-2.5 overflow-y-auto rounded-xl bg-muted/40 p-4 text-xs leading-relaxed">
              <p className="text-sm font-medium text-foreground">
                《WhatsApp AI 全自动托管责任声明书》（{WA_AUTOPILOT_DISCLAIMER_VERSION}）
              </p>
              {WA_AUTOPILOT_DISCLAIMER_SECTIONS.map((sec) => (
                <div key={sec.title} className="space-y-0.5">
                  <p className="font-medium text-foreground">{sec.title}</p>
                  <p className="text-muted-foreground">{sec.body}</p>
                </div>
              ))}
            </div>

            <div className="flex flex-col justify-between gap-4 rounded-xl bg-muted/35 p-4">
              <label className="flex cursor-pointer items-start gap-2.5 text-sm leading-relaxed font-medium text-foreground">
                <Checkbox
                  checked={disclaimerChecked}
                  onCheckedChange={(v) => setDisclaimerChecked(v === true)}
                  className="mt-0.5"
                />
                <span>我已完整阅读并同意《WhatsApp AI 全自动托管责任声明书》，确认自愿承担开启托管产生的全部责任</span>
              </label>
              <Button
                className="w-full"
                disabled={!disclaimerChecked || busy !== null}
                onClick={() =>
                  exec("accept-disclaimer", async () => {
                    const r = await acceptAutopilotDisclaimerAction(true);
                    if (r.ok) setDisclaimerOpen(false);
                    return r;
                  })
                }
              >
                {busy === "accept-disclaimer" && <LoaderCircle className="size-4" />}
                确认签署责任声明书
              </Button>
            </div>
          </div>
        ) : (
          disclaimerOpen && (
            <div className="mt-4 max-h-56 space-y-2.5 overflow-y-auto rounded-xl bg-muted/40 p-4 text-xs leading-relaxed">
              {WA_AUTOPILOT_DISCLAIMER_SECTIONS.map((sec) => (
                <div key={sec.title} className="space-y-0.5">
                  <p className="font-medium text-foreground">{sec.title}</p>
                  <p className="text-muted-foreground">{sec.body}</p>
                </div>
              ))}
            </div>
          )
        )}
      </section>
    </div>
  );
}
