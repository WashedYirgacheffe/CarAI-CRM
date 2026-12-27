"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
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

const VALID_TABS = new Set(["ai", "scope", "tone", "flow", "history", "digests"]);
const GRADES = ["S", "A", "B", "C", "D"];
const CHAT_PAGE_SIZE = 12;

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
  const setTab = (nextTab: string, extra?: Record<string, string>) => {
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

  const [busy, setBusy] = useState<string | null>(null);

  // ── AI 设置与实验室 ──
  const [replyDelaySec, setReplyDelaySec] = useState(cfg.replyDelaySec);
  const [humanTakeoverPauseMin, setHumanTakeoverPauseMin] = useState(cfg.humanTakeoverPauseMin);
  const [maxDailyRepliesPerChat, setMaxDailyRepliesPerChat] = useState(cfg.maxDailyRepliesPerChat);
  const [activeHoursEnabled, setActiveHoursEnabled] = useState(cfg.activeHoursEnabled);
  const [activeHoursStart, setActiveHoursStart] = useState(cfg.activeHoursStart);
  const [activeHoursEnd, setActiveHoursEnd] = useState(cfg.activeHoursEnd);
  const [autoCreateTodo, setAutoCreateTodo] = useState(cfg.autoCreateTodo);
  const [autoWriteFollowUp, setAutoWriteFollowUp] = useState(cfg.autoWriteFollowUp);
  const [followUpQuietMin, setFollowUpQuietMin] = useState(cfg.followUpQuietMin);
  const [dailyDigestEnabled, setDailyDigestEnabled] = useState(cfg.dailyDigestEnabled);
  const [dailyDigestTime, setDailyDigestTime] = useState(cfg.dailyDigestTime);
  const [customSystemPrompt, setCustomSystemPrompt] = useState(cfg.customSystemPrompt);
  const [labRiskAccepted, setLabRiskAccepted] = useState(Boolean(cfg.labRiskAcceptedAt));
  const [labAutoPushEnabled, setLabAutoPushEnabled] = useState(cfg.labAutoPushEnabled);
  const [labPushProducts, setLabPushProducts] = useState(cfg.labPushProducts);
  const [labPushProductPrice, setLabPushProductPrice] = useState(cfg.labPushProductPrice);
  const [labPushQuotations, setLabPushQuotations] = useState(cfg.labPushQuotations);
  const [labPushForms, setLabPushForms] = useState(cfg.labPushForms);
  const [labPushFiles, setLabPushFiles] = useState(cfg.labPushFiles);
  const [labAllowedFileCategories, setLabAllowedFileCategories] = useState<string[]>(cfg.labAllowedFileCategories);

  // ── 托管范围 ──
  const [scopeMode, setScopeMode] = useState(cfg.scopeMode);
  const [includeUnlinked, setIncludeUnlinked] = useState(cfg.includeUnlinked);
  const [scopeGrades, setScopeGrades] = useState<string[]>(cfg.scopeGrades);
  const [scopeStatusIds, setScopeStatusIds] = useState<string[]>(cfg.scopeStatusIds);
  const [scopeTags, setScopeTags] = useState<string[]>(cfg.scopeTags);
  const [allowChatIds, setAllowChatIds] = useState<string[]>(cfg.allowChatIds);
  const [blockChatIds, setBlockChatIds] = useState<string[]>(cfg.blockChatIds);
  const [blockPhones, setBlockPhones] = useState<string[]>(cfg.blockPhones);
  const [phoneInput, setPhoneInput] = useState("");
  const [chatQuery, setChatQuery] = useState("");
  const [chatLimit, setChatLimit] = useState(CHAT_PAGE_SIZE);

  // ── 口吻设置 ──
  const [toneMode, setToneMode] = useState(cfg.toneMode);
  const [tonePreset, setTonePreset] = useState(cfg.tonePreset);
  const [toneCustomRules, setToneCustomRules] = useState(cfg.toneCustomRules);
  const [toneForbiddenWords, setToneForbiddenWords] = useState<string[]>(cfg.toneForbiddenWords);
  const [forbiddenInput, setForbiddenInput] = useState("");
  const [learnIncludeCrmManual, setLearnIncludeCrmManual] = useState(cfg.learnIncludeCrmManual);
  const [learnAutoRefresh, setLearnAutoRefresh] = useState(cfg.learnAutoRefresh);
  const [showAllExamples, setShowAllExamples] = useState(false);

  // ── 接待流程 ──
  const [receptionFlow, setReceptionFlow] = useState<ReceptionStage[]>(cfg.receptionFlow);
  const [escalationKeywords, setEscalationKeywords] = useState<string[]>(cfg.escalationKeywords);
  const [kwInput, setKwInput] = useState("");
  const [unknownInfoPolicy, setUnknownInfoPolicy] = useState(cfg.unknownInfoPolicy);

  // ── 底部责任声明 ──
  const [disclaimerChecked, setDisclaimerChecked] = useState(signed);
  const [disclaimerOpen, setDisclaimerOpen] = useState(!signed);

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

  async function exec(key: string, fn: () => Promise<ActionState>) {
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

  const scrollToDisclaimer = () => {
    setDisclaimerOpen(true);
    disclaimerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const learned = cfg.learnedStyle;
  const visibleExamples = learned ? (showAllExamples ? learned.fewShotExamples : learned.fewShotExamples.slice(0, 4)) : [];
  const isFormTab = tab === "ai" || tab === "scope" || tab === "tone" || tab === "flow";

  return (
    <div className="max-w-4xl space-y-6">
      {/* ── 紧凑单行状态与主开关栏（保留首屏核心内容） ── */}
      <section className="flex flex-wrap items-center justify-between gap-4 surface px-5 py-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-sm font-medium text-foreground">
              {cfg.enabled ? "AI 全自动托管运行中" : signed ? "AI 全自动托管已暂停" : "需先签署责任声明书"}
            </span>
            {cfg.enabled && (
              <Badge variant="outline" className="border-transparent bg-ok-soft text-ok">
                已开启
              </Badge>
            )}
            {cfg.labAutoPushEnabled && (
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

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {data.account.phone && <span className="font-mono tabular-nums">+{data.account.phone}</span>}
            {!data.aiReady && <span className="text-destructive">服务器尚未配置 AI 服务</span>}
            {data.escalated24h > 0 && (
              <button
                type="button"
                onClick={() => setTab("history", { status: "escalated" })}
                className="font-medium text-destructive hover:underline"
              >
                近 24 小时有 {data.escalated24h} 条转人工预警待查看
              </button>
            )}
          </div>
        </div>

        <div className="shrink-0">
          {!signed ? (
            <Button size="sm" variant="outline" onClick={scrollToDisclaimer}>
              前往签署责任声明
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={busy !== null || (!cfg.enabled && !data.aiReady)}
              variant={cfg.enabled || isFormTab ? "outline" : "default"}
              onClick={() => exec("toggle", () => toggleAutopilotEnabledAction(!cfg.enabled))}
            >
              {busy === "toggle" && <LoaderCircle className="size-4" />}
              {cfg.enabled ? "暂停托管" : "开启全自动托管"}
            </Button>
          )}
        </div>
      </section>

      {/* ── 原生 TabsList（URL 同步，刷新可保留） ── */}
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

        {/* ═══════════════ Tab 1: AI 设置 ═══════════════ */}
        <TabsContent value="ai" className="mt-4 space-y-6">
          <section className="surface p-6">
            <h2 className="mb-5 text-sm font-medium">回复节奏与自动化</h2>
            <FieldGroup>
              <div className="grid gap-5 sm:grid-cols-3">
                <Field>
                  <FieldLabel htmlFor="ap-delay" className="flex items-center gap-1.5">
                    回复聚合延迟（秒）
                    <FieldHelp text="收到客户消息后等待这些秒再统一回复，避免客户连续发多条短消息时反复抢答，建议 20 到 45 秒。" />
                  </FieldLabel>
                  <Input
                    id="ap-delay"
                    type="number"
                    min={5}
                    max={300}
                    value={replyDelaySec}
                    onChange={(e) => setReplyDelaySec(Number(e.target.value))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="ap-pause" className="flex items-center gap-1.5">
                    人工介入暂停（分钟）
                    <FieldHelp text="你在手机或 CRM 亲自回复客户后，AI 自动暂停接管该会话的时长，防止与人工抢话；填 0 表示不暂停。" />
                  </FieldLabel>
                  <Input
                    id="ap-pause"
                    type="number"
                    min={0}
                    max={1440}
                    value={humanTakeoverPauseMin}
                    onChange={(e) => setHumanTakeoverPauseMin(Number(e.target.value))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="ap-cap" className="flex items-center gap-1.5">
                    单客户每日上限（次）
                    <FieldHelp text="同一客户 24 小时内 AI 最多自动回复的次数，达到后自动暂停并通知人工介入。" />
                  </FieldLabel>
                  <Input
                    id="ap-cap"
                    type="number"
                    min={1}
                    max={100}
                    value={maxDailyRepliesPerChat}
                    onChange={(e) => setMaxDailyRepliesPerChat(Number(e.target.value))}
                  />
                </Field>
              </div>

              <div className="space-y-3 border-t border-border/60 pt-5">
                <div className="flex items-center gap-1.5">
                  <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                    <Checkbox checked={activeHoursEnabled} onCheckedChange={(v) => setActiveHoursEnabled(v === true)} />
                    <span>仅在指定时段内自动回复</span>
                  </label>
                  <FieldHelp text={`关闭时全天候值守；支持跨午夜时段（如 22:00 至 08:00），按企业时区 ${data.tz} 计算。`} />
                </div>
                {activeHoursEnabled && (
                  <div className="flex flex-wrap items-center gap-2 pl-6">
                    <Input type="time" aria-label="开始时间" value={activeHoursStart} onChange={(e) => setActiveHoursStart(e.target.value)} className="w-32" />
                    <span className="text-xs text-muted-foreground">至</span>
                    <Input type="time" aria-label="结束时间" value={activeHoursEnd} onChange={(e) => setActiveHoursEnd(e.target.value)} className="w-32" />
                  </div>
                )}

                <div className="flex items-center gap-1.5">
                  <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                    <Checkbox checked={autoCreateTodo} onCheckedChange={(v) => setAutoCreateTodo(v === true)} />
                    <span>识别到任务事项时自动创建待办和提醒</span>
                  </label>
                  <FieldHelp text="对话中涉及查价、问工厂交期、确认水单、寄样或投诉时，自动写入待办并按时间提醒，自动去重。" />
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center gap-1.5">
                    <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                      <Checkbox checked={autoWriteFollowUp} onCheckedChange={(v) => setAutoWriteFollowUp(v === true)} />
                      <span>自动撰写客户跟进记录并补充跟进待办</span>
                    </label>
                    <FieldHelp text="有实质进展时写入客户动态；对话进入静默后自动复盘整段聊天，补全阶段总结和下一步待办。" />
                  </div>
                  {autoWriteFollowUp && (
                    <div className="flex items-center gap-2 pl-6 text-xs text-muted-foreground">
                      <span>对话静默满</span>
                      <Input
                        type="number"
                        aria-label="静默分钟数"
                        min={10}
                        max={240}
                        value={followUpQuietMin}
                        onChange={(e) => setFollowUpQuietMin(Number(e.target.value))}
                        className="h-8 w-20"
                      />
                      <span>分钟后复盘总结</span>
                    </div>
                  )}
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center gap-1.5">
                    <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                      <Checkbox checked={dailyDigestEnabled} onCheckedChange={(v) => setDailyDigestEnabled(v === true)} />
                      <span>每日定时主动推送托管聊天总结</span>
                    </label>
                    <FieldHelp text="到达设定时间后汇总该时段所有托管客户的沟通进展，通过站内通知和浏览器通知主动发送给你。" />
                  </div>
                  {dailyDigestEnabled && (
                    <div className="flex flex-wrap items-center gap-3 pl-6">
                      <Input
                        type="time"
                        aria-label="每日推送时间"
                        value={dailyDigestTime}
                        onChange={(e) => setDailyDigestTime(e.target.value)}
                        className="h-8 w-32"
                      />
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busy !== null}
                        onClick={() => exec("digest", () => generateAutopilotDigestNowAction())}
                      >
                        {busy === "digest" && <LoaderCircle className="size-3.5" />}
                        立即生成并推送
                      </Button>
                    </div>
                  )}
                </div>
              </div>

              <Field className="border-t border-border/60 pt-5">
                <FieldLabel htmlFor="ap-sys" className="flex items-center gap-1.5">
                  额外业务红线（选填）
                  <FieldHelp text="给 AI 的固定约束，例如禁止承诺的最低交期、默认贸易术语或折扣底线。" />
                </FieldLabel>
                <Textarea
                  id="ap-sys"
                  rows={3}
                  value={customSystemPrompt}
                  onChange={(e) => setCustomSystemPrompt(e.target.value)}
                  placeholder="例如：绝不承诺 15 天以内交货；默认报 FOB 宁波；不主动给超过 3% 的折扣"
                />
              </Field>
            </FieldGroup>
          </section>

          {/* ── 实验室进阶功能（明确风险披露，零嵌套边框） ── */}
          <section className="surface p-6">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-medium">实验室进阶：免确认主动推送资料</h2>
              <Badge variant="outline" className="border-transparent bg-warn-soft text-warn">
                高风险
              </Badge>
            </div>

            <ul className="mt-3 list-disc space-y-1 rounded-xl bg-warn-soft/55 py-3 pr-4 pl-8 text-xs leading-relaxed text-warn">
              {LAB_RISK_WARNINGS.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>

            <div className="mt-4 space-y-3">
              <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                <Checkbox
                  checked={labRiskAccepted}
                  onCheckedChange={(v) => {
                    const checked = v === true;
                    setLabRiskAccepted(checked);
                    if (!checked) setLabAutoPushEnabled(false);
                  }}
                  className="mt-0.5"
                />
                <span>我已了解上述风险，清楚免人工确认外发可能导致的错报价格或误发单据后果并自行承担责任</span>
              </label>

              {labRiskAccepted && (
                <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium">
                  <Checkbox checked={labAutoPushEnabled} onCheckedChange={(v) => setLabAutoPushEnabled(v === true)} />
                  <span>开启免确认主动推送</span>
                </label>
              )}

              {labRiskAccepted && labAutoPushEnabled && (
                <div className="space-y-3 border-t border-border/60 pt-4 pl-6">
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5">
                      <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                        <Checkbox checked={labPushProducts} onCheckedChange={(v) => setLabPushProducts(v === true)} />
                        <span>主动推送产品图与产品卡链接</span>
                      </label>
                      <FieldHelp text="查到客户询问的在售产品后，直接发出主图、规格、起订量与可追踪产品卡链接。" />
                    </div>
                    {labPushProducts && (
                      <label className="ml-6 flex cursor-pointer items-center gap-2 text-xs text-warn">
                        <Checkbox checked={labPushProductPrice} onCheckedChange={(v) => setLabPushProductPrice(v === true)} />
                        <span>附带数据库参考单价（不同客户阶梯价不同时建议关闭）</span>
                      </label>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                      <Checkbox checked={labPushQuotations} onCheckedChange={(v) => setLabPushQuotations(v === true)} />
                      <span>主动推送该客户已审批通过的报价单</span>
                    </label>
                    <FieldHelp text="系统自动拦截草稿、审批中、被驳回、已过期或归属其他客户的报价单。" />
                  </div>

                  <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                    <Checkbox checked={labPushForms} onCheckedChange={(v) => setLabPushForms(v === true)} />
                    <span>主动推送询价表单与收货信息表单</span>
                  </label>

                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5">
                      <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                        <Checkbox checked={labPushFiles} onCheckedChange={(v) => setLabPushFiles(v === true)} />
                        <span>主动推送客户资料库中的白名单文件</span>
                      </label>
                      <FieldHelp text="仅发送该客户归档文件且属于下方勾选分类的文件。" />
                    </div>
                    {labPushFiles && (
                      <div className="flex flex-wrap gap-1.5 pl-6">
                        {LAB_FILE_CATEGORIES.map((cat) => {
                          const on = labAllowedFileCategories.includes(cat.key);
                          return (
                            <button
                              key={cat.key}
                              type="button"
                              onClick={() => setLabAllowedFileCategories(toggleIn(labAllowedFileCategories, cat.key))}
                              className={cn(
                                "rounded-full px-3 py-1 text-xs transition-colors",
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

          <div>
            <Button
              disabled={busy !== null}
              onClick={() =>
                exec("save-ai", () =>
                  saveAutopilotAiSettingsAction({
                    replyDelaySec,
                    humanTakeoverPauseMin,
                    maxDailyRepliesPerChat,
                    activeHoursEnabled,
                    activeHoursStart,
                    activeHoursEnd,
                    autoCreateTodo,
                    autoWriteFollowUp,
                    followUpQuietMin,
                    dailyDigestEnabled,
                    dailyDigestTime,
                    customSystemPrompt,
                    labAutoPushEnabled,
                    labRiskAccepted,
                    labPushProducts,
                    labPushProductPrice,
                    labPushQuotations,
                    labPushForms,
                    labPushFiles,
                    labAllowedFileCategories,
                  }),
                )
              }
            >
              {busy === "save-ai" && <LoaderCircle className="size-4" />}
              保存 AI 设置
            </Button>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 2: 托管范围 ═══════════════ */}
        <TabsContent value="scope" className="mt-4 space-y-6">
          <section className="surface p-6">
            <div className="mb-4 flex items-center gap-1.5">
              <h2 className="text-sm font-medium">托管范围</h2>
              <FieldHelp text="黑名单优先级高于一切规则，群聊永不托管。" />
            </div>

            <div className="divide-y divide-border/60 rounded-xl bg-muted/40">
              {SCOPE_MODE_OPTIONS.map((opt) => {
                const active = scopeMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setScopeMode(opt.value)}
                    className={cn(
                      "flex w-full items-start gap-3 px-4 py-3 text-left transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/70",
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

            {(scopeMode === "linked_customers" || scopeMode === "customer_filter") && (
              <div className="mt-4 flex items-center gap-1.5">
                <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                  <Checkbox checked={includeUnlinked} onCheckedChange={(v) => setIncludeUnlinked(v === true)} />
                  <span>同时接管未关联客户的陌生新询盘</span>
                </label>
                <FieldHelp text="业务专用号可开启；若号码混用私人聊天，请勿开启或将私人号码加入黑名单。" />
              </div>
            )}

            {scopeMode === "customer_filter" && (
              <div className="mt-5 space-y-4 border-t border-border/60 pt-5">
                <Field>
                  <FieldLabel>客户等级</FieldLabel>
                  <div className="flex flex-wrap gap-1.5">
                    {GRADES.map((g) => (
                      <button
                        key={g}
                        type="button"
                        onClick={() => setScopeGrades(toggleIn(scopeGrades, g))}
                        className={cn(
                          "rounded-full px-3.5 py-1 text-xs transition-colors",
                          scopeGrades.includes(g) ? "bg-brand-soft text-brand-ink" : "bg-muted text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {g} 级
                      </button>
                    ))}
                  </div>
                </Field>

                {data.statuses.length > 0 && (
                  <Field>
                    <FieldLabel>客户状态</FieldLabel>
                    <div className="flex flex-wrap gap-1.5">
                      {data.statuses.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setScopeStatusIds(toggleIn(scopeStatusIds, s.id))}
                          className={cn(
                            "rounded-full px-3 py-1 text-xs transition-colors",
                            scopeStatusIds.includes(s.id) ? "bg-brand-soft text-brand-ink" : "bg-muted text-muted-foreground hover:text-foreground",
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
                    <FieldLabel>客户标签</FieldLabel>
                    <div className="flex flex-wrap gap-1.5">
                      {data.availableTags.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setScopeTags(toggleIn(scopeTags, t))}
                          className={cn(
                            "rounded-full px-3 py-1 text-xs transition-colors",
                            scopeTags.includes(t) ? "bg-brand-soft text-brand-ink" : "bg-muted text-muted-foreground hover:text-foreground",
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

          <section className="surface p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <h2 className="text-sm font-medium">白名单与黑名单</h2>
                <FieldHelp text="将家人、老板、工厂或货代加入黑名单后，AI 永远不会自动回复。" />
              </div>
              <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
                <span>白名单 {allowChatIds.length}</span>
                <span>黑名单 {blockChatIds.length + blockPhones.length}</span>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex flex-wrap gap-2">
                <Input
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="输入黑名单手机号或号段，如 8613800138000"
                  className="max-w-xs"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      const d = phoneInput.replace(/\D/g, "");
                      if (d.length >= 4 && !blockPhones.includes(d)) setBlockPhones([...blockPhones, d]);
                      setPhoneInput("");
                    }
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const d = phoneInput.replace(/\D/g, "");
                    if (d.length >= 4 && !blockPhones.includes(d)) setBlockPhones([...blockPhones, d]);
                    setPhoneInput("");
                  }}
                >
                  <Plus className="size-3.5" />
                  加入黑名单
                </Button>
              </div>

              {blockPhones.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {blockPhones.map((p) => (
                    <Badge key={p} variant="outline" className="gap-1 border-transparent bg-danger-soft font-mono text-destructive">
                      +{p}
                      <button type="button" onClick={() => setBlockPhones(blockPhones.filter((x) => x !== p))} aria-label="移除号码">
                        <X className="size-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              )}

              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={chatQuery}
                  onChange={(e) => {
                    setChatQuery(e.target.value);
                    setChatLimit(CHAT_PAGE_SIZE);
                  }}
                  placeholder="搜索 WhatsApp 会话设置白名单或黑名单"
                  className="pl-9"
                />
              </div>

              <div className="divide-y divide-border/60 rounded-xl bg-muted/35">
                {visibleChats.length === 0 ? (
                  <p className="px-4 py-6 text-center text-xs text-muted-foreground">没有匹配的会话</p>
                ) : (
                  visibleChats.map((c) => {
                    const isAllow = allowChatIds.includes(c.id);
                    const isBlock = blockChatIds.includes(c.id);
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
                              if (isAllow) setAllowChatIds(allowChatIds.filter((x) => x !== c.id));
                              else {
                                setAllowChatIds([...allowChatIds, c.id]);
                                setBlockChatIds(blockChatIds.filter((x) => x !== c.id));
                              }
                            }}
                            className={cn(
                              "rounded-md px-2.5 py-1 text-xs transition-colors",
                              isAllow ? "bg-brand-soft text-brand-ink" : "bg-card text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {isAllow ? "白名单" : "加白"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isBlock) setBlockChatIds(blockChatIds.filter((x) => x !== c.id));
                              else {
                                setBlockChatIds([...blockChatIds, c.id]);
                                setAllowChatIds(allowChatIds.filter((x) => x !== c.id));
                              }
                            }}
                            className={cn(
                              "rounded-md px-2.5 py-1 text-xs transition-colors",
                              isBlock ? "bg-danger-soft text-destructive" : "bg-card text-muted-foreground hover:text-foreground",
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
                  <div className="px-4 py-2.5 text-center">
                    <Button type="button" size="xs" variant="ghost" onClick={() => setChatLimit((n) => n + CHAT_PAGE_SIZE)}>
                      显示更多（还有 {remainingChats} 个会话）
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </section>

          <div>
            <Button
              disabled={busy !== null}
              onClick={() =>
                exec("save-scope", () =>
                  saveAutopilotScopeAction({
                    scopeMode,
                    includeUnlinked,
                    scopeGrades,
                    scopeStatusIds,
                    scopeTags,
                    allowChatIds,
                    blockChatIds,
                    blockPhones,
                  }),
                )
              }
            >
              {busy === "save-scope" && <LoaderCircle className="size-4" />}
              保存托管范围
            </Button>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 3: 口吻设置 ═══════════════ */}
        <TabsContent value="tone" className="mt-4 space-y-6">
          <section className="surface p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                <h2 className="text-sm font-medium">真实口吻自主学习</h2>
                <FieldHelp text="自动剔除系统模板、AI 助手、AI 托管发出的消息与群发复制文本，仅学习你亲手发给客户的真实聊天记录。" />
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null || !data.aiReady}
                onClick={() => exec("learn", () => learnAutopilotVoiceAction())}
              >
                {busy === "learn" ? <LoaderCircle className="size-4" /> : <RefreshCw className="size-4" />}
                {learned ? "重新学习口吻" : "学习我的真实口吻"}
              </Button>
            </div>

            <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2.5">
              <div className="flex items-center gap-1.5">
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox checked={learnIncludeCrmManual} onCheckedChange={(v) => setLearnIncludeCrmManual(v === true)} />
                  <span>包含我在 CRM 内手打发送的消息</span>
                </label>
                <FieldHelp text="关闭时仅学习手机端 WhatsApp 发出的消息；系统模板与 AI 消息始终强制过滤。" />
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox checked={learnAutoRefresh} onCheckedChange={(v) => setLearnAutoRefresh(v === true)} />
                <span>每日自动增量更新口吻</span>
              </label>
            </div>

            {learned ? (
              <div className="mt-5 space-y-4 border-t border-border/60 pt-5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span>扫描 {learned.stats.totalScanned} 条</span>
                    <span>
                      已过滤系统与 AI{" "}
                      {learned.stats.excludedAutopilot +
                        learned.stats.excludedAi +
                        learned.stats.excludedSystem +
                        learned.stats.excludedTemplate}{" "}
                      条
                    </span>
                    <span>已过滤群发与噪音 {learned.stats.excludedBroadcast + learned.stats.excludedNoise + learned.stats.excludedCrm} 条</span>
                    <span className="font-medium text-ok">
                      保留真实样本 {learned.stats.usedCount} 条（{learned.stats.chatSpread} 位客户）
                    </span>
                  </div>
                  <span>更新于 {formatDateTime(learned.learnedAt, data.tz)}</span>
                </div>

                <div className="space-y-2.5 rounded-xl bg-muted/40 p-4 text-xs leading-relaxed">
                  <p className="text-foreground">{learned.summary}</p>
                  <dl className="grid gap-x-6 gap-y-1.5 text-muted-foreground sm:grid-cols-2">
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
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-foreground">
                        用于模仿的真实对话样本（{learned.fewShotExamples.length} 条）
                      </span>
                      {learned.fewShotExamples.length > 4 && (
                        <button
                          type="button"
                          onClick={() => setShowAllExamples((v) => !v)}
                          className="text-xs text-brand-ink hover:underline"
                        >
                          {showAllExamples ? "收起样本" : `查看全部 ${learned.fewShotExamples.length} 条`}
                        </button>
                      )}
                    </div>
                    <div className="divide-y divide-border/60 rounded-xl bg-muted/35">
                      {visibleExamples.map((ex) => (
                        <div key={ex.id} className="flex items-start justify-between gap-3 px-4 py-3 text-xs">
                          <div className="min-w-0 space-y-1">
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
              <p className="mt-4 rounded-xl bg-muted/40 px-4 py-4 text-xs text-muted-foreground">
                尚未生成口吻画像。点击「学习我的真实口吻」，系统会自动过滤系统模板和 AI 内容，仅从你的真实聊天中提炼说话风格。
              </p>
            )}
          </section>

          <section className="surface p-6">
            <h2 className="mb-4 text-sm font-medium">口吻模式与补充规则</h2>
            <FieldGroup>
              <div className="grid gap-2 sm:grid-cols-3">
                {[
                  { value: "learned", label: "模仿真实口吻" },
                  { value: "hybrid", label: "真实口吻叠加微调" },
                  { value: "preset", label: "仅使用预设风格" },
                ].map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() => setToneMode(m.value)}
                    className={cn(
                      "rounded-xl px-4 py-2.5 text-left text-sm transition-colors",
                      toneMode === m.value ? "bg-brand-soft text-brand-ink" : "bg-muted/50 text-foreground hover:bg-muted",
                    )}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {(toneMode === "preset" || !learned) && (
                <Field>
                  <FieldLabel>{toneMode === "preset" ? "预设风格" : "未学习前的默认风格"}</FieldLabel>
                  <div className="divide-y divide-border/60 rounded-xl bg-muted/40">
                    {TONE_PRESET_OPTIONS.map((p) => {
                      const active = tonePreset === p.value;
                      return (
                        <button
                          key={p.value}
                          type="button"
                          onClick={() => setTonePreset(p.value)}
                          className={cn(
                            "flex w-full items-start gap-3 px-4 py-3 text-left transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/70",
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
                            <span className="block text-sm font-medium text-foreground">{p.label}</span>
                            <span className="mt-0.5 block text-xs text-muted-foreground">{p.desc}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </Field>
              )}

              <Field>
                <FieldLabel htmlFor="ap-tone-rules" className="flex items-center gap-1.5">
                  补充口吻偏好（选填）
                  <FieldHelp text="例如称呼习惯、句子长短或需要避免的语气。" />
                </FieldLabel>
                <Textarea
                  id="ap-tone-rules"
                  rows={3}
                  value={toneCustomRules}
                  onChange={(e) => setToneCustomRules(e.target.value)}
                  placeholder="例如：称呼老客户直接叫名字；每次回复不超过两句；少用感叹号"
                />
              </Field>

              <Field>
                <FieldLabel className="flex items-center gap-1.5">
                  回复禁用词
                  <FieldHelp text="自动回复发出前会过滤掉这里设置的词汇。" />
                </FieldLabel>
                <div className="flex flex-wrap gap-2">
                  <Input
                    value={forbiddenInput}
                    onChange={(e) => setForbiddenInput(e.target.value)}
                    placeholder="添加禁用词，如：保证最低价"
                    className="max-w-xs"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const w = forbiddenInput.trim();
                        if (w && !toneForbiddenWords.includes(w)) setToneForbiddenWords([...toneForbiddenWords, w]);
                        setForbiddenInput("");
                      }
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const w = forbiddenInput.trim();
                      if (w && !toneForbiddenWords.includes(w)) setToneForbiddenWords([...toneForbiddenWords, w]);
                      setForbiddenInput("");
                    }}
                  >
                    <Plus className="size-3.5" />
                    添加
                  </Button>
                </div>
                {toneForbiddenWords.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {toneForbiddenWords.map((w) => (
                      <Badge key={w} variant="secondary" className="gap-1 font-normal">
                        {w}
                        <button type="button" onClick={() => setToneForbiddenWords(toneForbiddenWords.filter((x) => x !== w))} aria-label="移除禁用词">
                          <X className="size-3" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
              </Field>
            </FieldGroup>
          </section>

          <div>
            <Button
              disabled={busy !== null}
              onClick={() =>
                exec("save-tone", () =>
                  saveAutopilotToneAction({
                    toneMode,
                    tonePreset,
                    toneCustomRules,
                    toneForbiddenWords,
                    learnIncludeCrmManual,
                    learnAutoRefresh,
                  }),
                )
              }
            >
              {busy === "save-tone" && <LoaderCircle className="size-4" />}
              保存口吻设置
            </Button>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 4: 接待流程 ═══════════════ */}
        <TabsContent value="flow" className="mt-4 space-y-6">
          <section className="surface overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-4">
              <div className="flex items-center gap-1.5">
                <h2 className="text-sm font-medium">客户接待流程</h2>
                <FieldHelp text="按阶段指导 AI 如何判断客户意向、查库回复及推进转化，可随时启停或调整顺序。" />
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setReceptionFlow(DEFAULT_RECEPTION_FLOW.map((s) => ({ ...s })))}
                >
                  恢复默认
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    setReceptionFlow([
                      ...receptionFlow,
                      {
                        id: `custom_${Date.now().toString(36)}`,
                        name: "新阶段",
                        enabled: true,
                        trigger: "",
                        guidance: "",
                      },
                    ])
                  }
                >
                  <Plus className="size-3.5" />
                  新增阶段
                </Button>
              </div>
            </div>

            <div className="divide-y divide-border/60 border-t border-border/60">
              {receptionFlow.map((stage, idx) => (
                <div key={stage.id} className={cn("space-y-3 px-6 py-4 transition-opacity", !stage.enabled && "opacity-55")}>
                  <div className="flex items-center gap-2.5">
                    <Checkbox
                      checked={stage.enabled}
                      onCheckedChange={(v) =>
                        setReceptionFlow(receptionFlow.map((s, i) => (i === idx ? { ...s, enabled: v === true } : s)))
                      }
                    />
                    <Input
                      value={stage.name}
                      aria-label="阶段名称"
                      onChange={(e) =>
                        setReceptionFlow(receptionFlow.map((s, i) => (i === idx ? { ...s, name: e.target.value } : s)))
                      }
                      className="h-8 max-w-xs font-medium"
                      placeholder="阶段名称"
                    />
                    <div className="ml-auto flex items-center gap-1">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={idx === 0}
                        onClick={() => {
                          const next = [...receptionFlow];
                          [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                          setReceptionFlow(next);
                        }}
                        aria-label="上移"
                      >
                        <ArrowUp className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={idx === receptionFlow.length - 1}
                        onClick={() => {
                          const next = [...receptionFlow];
                          [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                          setReceptionFlow(next);
                        }}
                        aria-label="下移"
                      >
                        <ArrowDown className="size-3.5" />
                      </Button>
                      {receptionFlow.length > 1 && (
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          onClick={() => setReceptionFlow(receptionFlow.filter((_, i) => i !== idx))}
                          aria-label="删除阶段"
                        >
                          <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="grid gap-3 pl-6 sm:grid-cols-2">
                    <Field>
                      <FieldLabel className="text-xs text-muted-foreground">触发场景</FieldLabel>
                      <Input
                        value={stage.trigger}
                        onChange={(e) =>
                          setReceptionFlow(receptionFlow.map((s, i) => (i === idx ? { ...s, trigger: e.target.value } : s)))
                        }
                        placeholder="客户说什么时进入此阶段"
                      />
                    </Field>
                    <Field>
                      <FieldLabel className="text-xs text-muted-foreground">接待指引</FieldLabel>
                      <Textarea
                        rows={2}
                        value={stage.guidance}
                        onChange={(e) =>
                          setReceptionFlow(receptionFlow.map((s, i) => (i === idx ? { ...s, guidance: e.target.value } : s)))
                        }
                        placeholder="AI 该查什么数据、怎么回复"
                      />
                    </Field>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="surface p-6">
            <h2 className="mb-4 text-sm font-medium">未知信息与转人工规则</h2>
            <FieldGroup>
              <Field>
                <FieldLabel>数据库查不到答案时</FieldLabel>
                <div className="divide-y divide-border/60 rounded-xl bg-muted/40">
                  {UNKNOWN_INFO_POLICIES.map((p) => {
                    const active = unknownInfoPolicy === p.value;
                    return (
                      <button
                        key={p.value}
                        type="button"
                        onClick={() => setUnknownInfoPolicy(p.value)}
                        className={cn(
                          "flex w-full items-start gap-3 px-4 py-3 text-left transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/70",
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
                          <span className="block text-sm font-medium text-foreground">{p.label}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">{p.desc}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </Field>

              <Field>
                <div className="flex items-center justify-between">
                  <FieldLabel className="flex items-center gap-1.5">
                    转人工触发词
                    <FieldHelp text="客户消息包含以下任意词时，立即标记转人工并推送提醒通知。" />
                  </FieldLabel>
                  <button
                    type="button"
                    onClick={() => setEscalationKeywords([...DEFAULT_ESCALATION_KEYWORDS])}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    恢复默认
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Input
                    value={kwInput}
                    onChange={(e) => setKwInput(e.target.value)}
                    placeholder="添加关键词，如：投诉、refund"
                    className="max-w-xs"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const w = kwInput.trim();
                        if (w && !escalationKeywords.includes(w)) setEscalationKeywords([...escalationKeywords, w]);
                        setKwInput("");
                      }
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const w = kwInput.trim();
                      if (w && !escalationKeywords.includes(w)) setEscalationKeywords([...escalationKeywords, w]);
                      setKwInput("");
                    }}
                  >
                    <Plus className="size-3.5" />
                    添加
                  </Button>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {escalationKeywords.map((kw) => (
                    <Badge key={kw} variant="outline" className="gap-1 border-transparent bg-danger-soft font-normal text-destructive">
                      {kw}
                      <button type="button" onClick={() => setEscalationKeywords(escalationKeywords.filter((x) => x !== kw))} aria-label="移除关键词">
                        <X className="size-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              </Field>
            </FieldGroup>
          </section>

          <div>
            <Button
              disabled={busy !== null}
              onClick={() =>
                exec("save-flow", () =>
                  saveAutopilotFlowAction({
                    receptionFlow,
                    escalationKeywords,
                    unknownInfoPolicy,
                  }),
                )
              }
            >
              {busy === "save-flow" && <LoaderCircle className="size-4" />}
              保存接待流程
            </Button>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 5: 客户接待历史 ═══════════════ */}
        <TabsContent value="history" className="mt-4">
          <ReceptionHistoryPanel runs={data.runs} tz={data.tz} initialRunId={initialRunId} />
        </TabsContent>

        {/* ═══════════════ Tab 6: 每日总结 ═══════════════ */}
        <TabsContent value="digests" className="mt-4">
          <DailyDigestPanel
            digests={data.digests}
            tz={data.tz}
            dailyDigestEnabled={cfg.dailyDigestEnabled}
            dailyDigestTime={cfg.dailyDigestTime}
            initialDigestId={initialDigestId}
            busy={busy === "digest"}
            onGenerateNow={() => void exec("digest", () => generateAutopilotDigestNowAction())}
          />
        </TabsContent>
      </Tabs>

      {/* ════════════════════════════════════════════════════════════════════════
          页面底部：大字醒目责任提醒 + 《AI 全自动托管责任声明书》勾选确认区
         ════════════════════════════════════════════════════════════════════════ */}
      <section ref={disclaimerRef} id="autopilot-disclaimer" className="surface p-6">
        <div className="flex items-start gap-3">
          <TriangleAlert className={cn("mt-1 size-6 shrink-0", signed ? "text-warn" : "text-destructive")} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <h2 className={cn("text-xl leading-snug font-semibold tracking-tight md:text-2xl", signed ? "text-foreground" : "text-destructive")}>
              全自动托管的一切沟通内容与业务后果均由用户自行承担全部责任
            </h2>
            <p className="text-sm text-muted-foreground">
              {signed
                ? `已于 ${formatDateTime(cfg.disclaimerAcceptedAt!, data.tz)} 阅读并确认《WhatsApp AI 全自动托管责任声明书》（${WA_AUTOPILOT_DISCLAIMER_VERSION}）。`
                : "请完整阅读下方责任声明书并勾选确认，签署后方可开启 AI 全自动托管。"}
            </p>
          </div>
        </div>

        {signed && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
            <button
              type="button"
              onClick={() => setDisclaimerOpen((v) => !v)}
              className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {disclaimerOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              {disclaimerOpen ? "收起责任声明书正文" : "查看责任声明书正文"}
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
              撤回确认并关闭托管
            </Button>
          </div>
        )}

        {disclaimerOpen && (
          <div className="mt-4 max-h-64 space-y-3 overflow-y-auto rounded-xl bg-muted/40 p-4 text-xs leading-relaxed">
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
        )}

        {!signed && (
          <div className="mt-4 flex flex-col gap-4 border-t border-border/60 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <label className="flex cursor-pointer items-start gap-2.5 text-sm font-medium text-foreground">
              <Checkbox
                checked={disclaimerChecked}
                onCheckedChange={(v) => setDisclaimerChecked(v === true)}
                className="mt-0.5"
              />
              <span>我已阅读并同意《WhatsApp AI 全自动托管责任声明书》，自愿承担开启托管产生的全部责任</span>
            </label>
            <Button
              className="shrink-0"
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
        )}
      </section>
    </div>
  );
}
