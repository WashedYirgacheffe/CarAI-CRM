"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Bell,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  History,
  ListChecks,
  LoaderCircle,
  Lock,
  MessageCircle,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
  Users,
  X,
} from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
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
  account: {
    id: string;
    status: "DISCONNECTED" | "CONNECTING" | "CONNECTED";
    phone: string | null;
    name: string | null;
  };
  stats24h: {
    replies: number;
    todos: number;
    followups: number;
    escalated: number;
    labPushes: number;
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
    dailyDigestLastDate: string | null;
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
    autopilotMode: string;
    pausedUntil: string | null;
    customer: { id: string; name: string; grade: string | null } | null;
  }[];
  runs: RunRecord[];
  digests: DigestRecord[];
};

const VALID_TABS = new Set(["ai", "scope", "tone", "flow", "history", "digests"]);
const GRADES = ["S", "A", "B", "C", "D"];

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
  const disclaimerRef = useRef<HTMLDivElement>(null);
  const cfg = data.config;
  const signed = isDisclaimerAccepted(cfg);

  const [tab, setTab] = useState(VALID_TABS.has(initialTab) ? initialTab : "ai");
  const [busy, setBusy] = useState<string | null>(null);

  // ── Tab 1: AI 设置 + 实验室进阶 ──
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

  // ── Tab 2: 托管范围 ──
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

  // ── Tab 3: 口吻设置 ──
  const [toneMode, setToneMode] = useState(cfg.toneMode);
  const [tonePreset, setTonePreset] = useState(cfg.tonePreset);
  const [toneCustomRules, setToneCustomRules] = useState(cfg.toneCustomRules);
  const [toneForbiddenWords, setToneForbiddenWords] = useState<string[]>(cfg.toneForbiddenWords);
  const [forbiddenInput, setForbiddenInput] = useState("");
  const [learnIncludeCrmManual, setLearnIncludeCrmManual] = useState(cfg.learnIncludeCrmManual);
  const [learnAutoRefresh, setLearnAutoRefresh] = useState(cfg.learnAutoRefresh);

  // ── Tab 4: 客户接待流程 ──
  const [receptionFlow, setReceptionFlow] = useState<ReceptionStage[]>(cfg.receptionFlow);
  const [escalationKeywords, setEscalationKeywords] = useState<string[]>(cfg.escalationKeywords);
  const [kwInput, setKwInput] = useState("");
  const [unknownInfoPolicy, setUnknownInfoPolicy] = useState(cfg.unknownInfoPolicy);

  // ── 底部责任声明书勾选 ──
  const [disclaimerChecked, setDisclaimerChecked] = useState(signed);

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
    disclaimerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const learned = cfg.learnedStyle;

  return (
    <div className="max-w-5xl space-y-6">
      {/* ── 顶部全局状态与总控面板 ── */}
      <Card
        className={cn(
          "overflow-hidden",
          cfg.enabled ? "border-emerald-200 bg-emerald-50/35" : !signed ? "border-amber-200 bg-amber-50/30" : "",
        )}
      >
        <CardContent className="space-y-4 pt-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <span
                className={cn(
                  "flex size-11 shrink-0 items-center justify-center rounded-xl",
                  cfg.enabled ? "bg-emerald-100 text-emerald-700" : "bg-muted text-muted-foreground",
                )}
              >
                <Bot className="size-6" />
              </span>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold">
                    {cfg.enabled ? "AI 全自动托管运行中" : signed ? "AI 全自动托管已暂停" : "待签署责任声明书"}
                  </h2>
                  <Badge
                    variant="outline"
                    className={
                      data.account.status === "CONNECTED"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                        : "border-amber-200 bg-amber-50 text-amber-800"
                    }
                  >
                    {data.account.status === "CONNECTED" ? `WhatsApp 已连接 (+${data.account.phone})` : "WhatsApp 未连接"}
                  </Badge>
                  {cfg.labAutoPushEnabled && (
                    <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">
                      实验室免确认推送已开启
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {learned
                    ? `已学习 ${cfg.learnedSampleCount} 条真实手发样本（自动过滤 ${cfg.filteredOutCount} 条系统/AI/模板内容），上次学习于 ${formatDateTime(learned.learnedAt, data.tz)}`
                    : "尚未学习你的真实口吻：建议先到「口吻设置」一键学习历史真实手发消息，让 AI 回复更像你本人。"}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {!signed ? (
                <Button variant="outline" className="border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100" onClick={scrollToDisclaimer}>
                  <Lock className="size-4" />
                  阅读并签署责任声明后开启
                </Button>
              ) : (
                <Button
                  disabled={busy !== null || (!cfg.enabled && !data.aiReady)}
                  variant={cfg.enabled ? "outline" : "default"}
                  onClick={() => exec("toggle", () => toggleAutopilotEnabledAction(!cfg.enabled))}
                >
                  {busy === "toggle" ? <LoaderCircle className="size-4" /> : cfg.enabled ? <Pause className="size-4" /> : <Play className="size-4" />}
                  {cfg.enabled ? "暂停全自动托管" : "开启 AI 全自动托管"}
                </Button>
              )}
            </div>
          </div>

          {!data.aiReady && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              <TriangleAlert className="size-4 shrink-0" />
              服务器未配置 AI 服务（AI_API_KEY），暂时无法执行口吻学习与自动回复。
            </div>
          )}

          {data.account.status !== "CONNECTED" && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <span className="flex items-center gap-2">
                <MessageCircle className="size-4 shrink-0" />
                你现在可以先完成各项配置与责任声明签署；连接 WhatsApp 后托管会自动生效。
              </span>
              <Button asChild size="xs" variant="outline">
                <Link href="/settings/whatsapp">去连接</Link>
              </Button>
            </div>
          )}

          {/* 24 小时运行数据条 */}
          <div className="grid grid-cols-2 gap-2.5 pt-1 sm:grid-cols-5">
            {[
              { label: "近 24h 自动回复", value: data.stats24h.replies, accent: "text-emerald-700" },
              { label: "自动创建待办", value: data.stats24h.todos, accent: "text-violet-700" },
              { label: "自动撰写跟进", value: data.stats24h.followups, accent: "text-sky-700" },
              { label: "转人工预警", value: data.stats24h.escalated, accent: data.stats24h.escalated > 0 ? "text-rose-600" : "text-foreground" },
              { label: "每日主动总结", value: cfg.dailyDigestEnabled ? cfg.dailyDigestTime : "已关", accent: "text-foreground" },
            ].map((item) => (
              <div key={item.label} className="rounded-xl bg-card/90 px-3 py-2.5 ring-1 ring-border/70">
                <p className="text-[11px] text-muted-foreground">{item.label}</p>
                <p className={cn("mt-0.5 text-lg font-semibold tabular-nums", item.accent)}>{item.value}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* ── 六大配置与审计标签页 ── */}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex h-auto flex-wrap justify-start gap-1 bg-muted/60 p-1">
          <TabsTrigger value="ai" className="gap-1.5">
            <Settings2 className="size-3.5" />
            AI 设置
          </TabsTrigger>
          <TabsTrigger value="scope" className="gap-1.5">
            <Users className="size-3.5" />
            托管范围
          </TabsTrigger>
          <TabsTrigger value="tone" className="gap-1.5">
            <SlidersHorizontal className="size-3.5" />
            口吻设置
          </TabsTrigger>
          <TabsTrigger value="flow" className="gap-1.5">
            <ListChecks className="size-3.5" />
            接待流程
          </TabsTrigger>
          <TabsTrigger value="history" className="gap-1.5">
            <History className="size-3.5" />
            客户接待历史
            {data.runs.length > 0 && <span className="ml-0.5 text-[11px] text-muted-foreground tabular-nums">{data.runs.length}</span>}
          </TabsTrigger>
          <TabsTrigger value="digests" className="gap-1.5">
            <FileText className="size-3.5" />
            每日总结
            {data.digests.length > 0 && <span className="ml-0.5 text-[11px] text-muted-foreground tabular-nums">{data.digests.length}</span>}
          </TabsTrigger>
        </TabsList>

        {/* ═══════════════ Tab 1: AI 设置 + 实验室进阶功能 ═══════════════ */}
        <TabsContent value="ai" className="mt-4 space-y-5">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">自动回复节奏与人工防撞车</CardTitle>
              <CardDescription>模拟真人回复节奏；当你在手机或 CRM 内亲自回复客户时，AI 会自动退让暂停。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ap-delay">收到消息聚合延迟（秒）</Label>
                  <Input
                    id="ap-delay"
                    type="number"
                    min={5}
                    max={300}
                    value={replyDelaySec}
                    onChange={(e) => setReplyDelaySec(Number(e.target.value))}
                  />
                  <p className="text-xs text-muted-foreground">等客户连发完几条短消息再统一回复（建议 20～45 秒）。</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ap-pause">人工介入后暂停托管（分钟）</Label>
                  <Input
                    id="ap-pause"
                    type="number"
                    min={0}
                    max={1440}
                    value={humanTakeoverPauseMin}
                    onChange={(e) => setHumanTakeoverPauseMin(Number(e.target.value))}
                  />
                  <p className="text-xs text-muted-foreground">你手动回复某客户后，AI 暂停接管该会话的时长（0=不暂停）。</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ap-cap">单客户每日回复上限（次）</Label>
                  <Input
                    id="ap-cap"
                    type="number"
                    min={1}
                    max={100}
                    value={maxDailyRepliesPerChat}
                    onChange={(e) => setMaxDailyRepliesPerChat(Number(e.target.value))}
                  />
                  <p className="text-xs text-muted-foreground">达到上限后自动暂停并提醒人工介入，防刷屏或对聊死循环。</p>
                </div>
              </div>

              <div className="rounded-xl bg-muted/40 p-3.5">
                <label className="flex cursor-pointer items-start gap-2.5">
                  <Checkbox checked={activeHoursEnabled} onCheckedChange={(v) => setActiveHoursEnabled(v === true)} className="mt-0.5" />
                  <div className="space-y-1">
                    <span className="text-sm font-medium">仅在指定时段自动回复（关闭则 7×24 小时全天候值守）</span>
                    <p className="text-xs text-muted-foreground">支持跨午夜时段（例如设置 22:00 至 08:00 仅在夜间和时差窗口值守）。</p>
                  </div>
                </label>
                {activeHoursEnabled && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 pl-6">
                    <Input type="time" value={activeHoursStart} onChange={(e) => setActiveHoursStart(e.target.value)} className="w-36" />
                    <span className="text-xs text-muted-foreground">至</span>
                    <Input type="time" value={activeHoursEnd} onChange={(e) => setActiveHoursEnd(e.target.value)} className="w-36" />
                    <span className="text-xs text-muted-foreground">（按企业时区 {data.tz}）</span>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ap-sys">额外红线与业务规则（可选）</Label>
                <Textarea
                  id="ap-sys"
                  rows={3}
                  value={customSystemPrompt}
                  onChange={(e) => setCustomSystemPrompt(e.target.value)}
                  placeholder="例如：绝不承诺 15 天以内交货；默认只报 FOB Ningbo；样品费一律需由客户承担运费；不要主动给超过 3% 的折扣。"
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">自动待办、智能跟进与每日主动推送总结</CardTitle>
              <CardDescription>开启后，AI 会自动从托管聊天中提取任务待办、撰写客户跟进，并在每日设定时间汇总推送。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-muted/40 p-3.5">
                <Checkbox checked={autoCreateTodo} onCheckedChange={(v) => setAutoCreateTodo(v === true)} className="mt-0.5" />
                <div>
                  <p className="text-sm font-medium">自动识别任务事项并创建待办与提醒</p>
                  <p className="text-xs text-muted-foreground">
                    当对话中出现核价、问工厂交期、确认水单、安排打样、寄单据等任务信息时，自动写入「待办」并在到点时触发站内/浏览器提醒（自动去重）。
                  </p>
                </div>
              </label>

              <div className="space-y-3 rounded-xl bg-muted/40 p-3.5">
                <label className="flex cursor-pointer items-start gap-2.5">
                  <Checkbox checked={autoWriteFollowUp} onCheckedChange={(v) => setAutoWriteFollowUp(v === true)} className="mt-0.5" />
                  <div>
                    <p className="text-sm font-medium">自动判断并撰写客户跟进记录 + 补充跟进待办</p>
                    <p className="text-xs text-muted-foreground">
                      有实质业务进展时自动写入客户动态；对话进入静默后还会整段复盘，自动补全阶段性跟进总结与下一步跟进待办。
                    </p>
                  </div>
                </label>
                {autoWriteFollowUp && (
                  <div className="flex flex-wrap items-center gap-2 pl-6 text-xs text-muted-foreground">
                    <span>对话静默满</span>
                    <Input
                      type="number"
                      min={10}
                      max={240}
                      value={followUpQuietMin}
                      onChange={(e) => setFollowUpQuietMin(Number(e.target.value))}
                      className="h-8 w-24"
                    />
                    <span>分钟后自动复盘并撰写阶段跟进</span>
                  </div>
                )}
              </div>

              <div className="space-y-3 rounded-xl bg-muted/40 p-3.5">
                <label className="flex cursor-pointer items-start gap-2.5">
                  <Checkbox checked={dailyDigestEnabled} onCheckedChange={(v) => setDailyDigestEnabled(v === true)} className="mt-0.5" />
                  <div>
                    <p className="text-sm font-medium">每日定时主动推送托管客户聊天总结</p>
                    <p className="text-xs text-muted-foreground">
                      到达设定时间后，自动总结该时段内所有全托管客户的聊天进展、AI 回复与待人工介入项，并主动通过站内通知 + 浏览器通知推送给你。
                    </p>
                  </div>
                </label>
                {dailyDigestEnabled && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pl-6">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Clock className="size-3.5" />
                      <span>每日推送时间：</span>
                      <Input type="time" value={dailyDigestTime} onChange={(e) => setDailyDigestTime(e.target.value)} className="h-8 w-32" />
                      <span>（时区 {data.tz}）</span>
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => exec("digest", () => generateAutopilotDigestNowAction())}
                    >
                      {busy === "digest" ? <LoaderCircle className="size-3.5" /> : <Bell className="size-3.5" />}
                      立即生成并测试推送
                    </Button>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* ── 实验室进阶功能（高风险醒目区块） ── */}
          <Card className="border-amber-300 bg-amber-50/40">
            <CardHeader>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="border-amber-400 bg-amber-100 text-amber-900">
                  实验室进阶功能 · 高风险
                </Badge>
                <CardTitle className="text-base text-amber-950">免人工确认：由 AI 主动向客户推送单据、产品信息与资料</CardTitle>
              </div>
              <CardDescription className="text-amber-900/80">
                开启后，AI 在判断客户索要产品资料、报价单或收货表单时，将<strong>不再等待你二次确认</strong>，直接通过 WhatsApp 外发。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-xl border border-rose-200 bg-rose-50/90 p-3.5 text-xs leading-relaxed text-rose-900">
                <p className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold text-rose-800">
                  <TriangleAlert className="size-4 shrink-0" />
                  启用前请务必知晓以下高风险：
                </p>
                <ul className="list-disc space-y-1 pl-5">
                  {LAB_RISK_WARNINGS.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-amber-300 bg-card p-3">
                <Checkbox
                  checked={labRiskAccepted}
                  onCheckedChange={(v) => {
                    const checked = v === true;
                    setLabRiskAccepted(checked);
                    if (!checked) setLabAutoPushEnabled(false);
                  }}
                  className="mt-0.5"
                />
                <span className="text-xs leading-relaxed font-medium text-amber-950">
                  我已充分了解上述实验室进阶功能风险，清楚 AI 免确认外发可能导致的错报价格、误发单据或商业机密泄露后果，并自愿承担全部责任。
                </span>
              </label>

              <label className={cn("flex cursor-pointer items-center gap-2.5", !labRiskAccepted && "cursor-not-allowed opacity-55")}>
                <Checkbox
                  disabled={!labRiskAccepted}
                  checked={labAutoPushEnabled}
                  onCheckedChange={(v) => setLabAutoPushEnabled(v === true)}
                />
                <span className="text-sm font-semibold text-amber-950">启用实验室进阶功能（允许 AI 自主推送以下勾选内容）</span>
              </label>

              {labAutoPushEnabled && (
                <div className="space-y-3 rounded-xl bg-card p-4 ring-1 ring-amber-200">
                  <div className="space-y-2">
                    <label className="flex cursor-pointer items-start gap-2.5">
                      <Checkbox checked={labPushProducts} onCheckedChange={(v) => setLabPushProducts(v === true)} className="mt-0.5" />
                      <div>
                        <p className="text-sm font-medium">主动推送产品图与产品卡链接</p>
                        <p className="text-xs text-muted-foreground">AI 查到客户询问的在售产品后，可直接发出主图、规格、MOQ 与可追踪产品卡链接。</p>
                      </div>
                    </label>
                    {labPushProducts && (
                      <label className="ml-6 flex cursor-pointer items-start gap-2 rounded-lg bg-amber-50/70 px-3 py-2">
                        <Checkbox checked={labPushProductPrice} onCheckedChange={(v) => setLabPushProductPrice(v === true)} className="mt-0.5" />
                        <span className="text-xs text-amber-950">
                          允许在产品卡中附带数据库参考单价（<strong>谨慎</strong>：不同客户阶梯价不同时建议关闭）
                        </span>
                      </label>
                    )}
                  </div>

                  <label className="flex cursor-pointer items-start gap-2.5">
                    <Checkbox checked={labPushQuotations} onCheckedChange={(v) => setLabPushQuotations(v === true)} className="mt-0.5" />
                    <div>
                      <p className="text-sm font-medium">主动推送该客户已审批的报价单链接</p>
                      <p className="text-xs text-muted-foreground">
                        仅允许发送该会话对应客户名下已通过审批且未过期的报价单；系统硬拦截草稿、审批中、被驳回或他人客户的报价单。
                      </p>
                    </div>
                  </label>

                  <label className="flex cursor-pointer items-start gap-2.5">
                    <Checkbox checked={labPushForms} onCheckedChange={(v) => setLabPushForms(v === true)} className="mt-0.5" />
                    <div>
                      <p className="text-sm font-medium">主动推送询价表单 / 收货信息表单</p>
                      <p className="text-xs text-muted-foreground">客户需求不完整或准备做单证时，AI 自动发送在线采集表单链接。</p>
                    </div>
                  </label>

                  <div className="space-y-2">
                    <label className="flex cursor-pointer items-start gap-2.5">
                      <Checkbox checked={labPushFiles} onCheckedChange={(v) => setLabPushFiles(v === true)} className="mt-0.5" />
                      <div>
                        <p className="text-sm font-medium">主动推送该客户资料库中的文件（受分类白名单约束）</p>
                        <p className="text-xs text-muted-foreground">仅允许 AI 读取并发送下方勾选分类内的客户归档文件，绝不发送未勾选分类或内部文件。</p>
                      </div>
                    </label>
                    {labPushFiles && (
                      <div className="ml-6 flex flex-wrap gap-2 pt-1">
                        {LAB_FILE_CATEGORIES.map((cat) => {
                          const on = labAllowedFileCategories.includes(cat.key);
                          return (
                            <button
                              key={cat.key}
                              type="button"
                              onClick={() => setLabAllowedFileCategories(toggleIn(labAllowedFileCategories, cat.key))}
                              className={cn(
                                "rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors",
                                on ? "bg-amber-600 text-white ring-amber-600" : "bg-muted/60 text-muted-foreground ring-border hover:text-foreground",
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
            </CardContent>
          </Card>

          <div className="flex justify-end">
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
              {busy === "save-ai" ? <LoaderCircle className="size-4" /> : <Check className="size-4" />}
              保存 AI 设置
            </Button>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 2: 托管范围设置 ═══════════════ */}
        <TabsContent value="scope" className="mt-4 space-y-5">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">托管范围模式</CardTitle>
              <CardDescription>严格限定哪些客户会话交由 AI 全自动托管。黑名单优先级始终高于一切规则，群聊永不托管。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-2.5 sm:grid-cols-2">
                {SCOPE_MODE_OPTIONS.map((opt) => {
                  const active = scopeMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setScopeMode(opt.value)}
                      className={cn(
                        "rounded-xl border p-3.5 text-left transition-colors",
                        active ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border/80 hover:bg-muted/40",
                      )}
                    >
                      <p className="text-sm font-medium">{opt.label}</p>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>

              {(scopeMode === "linked_customers" || scopeMode === "customer_filter") && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-muted/40 p-3.5">
                  <Checkbox checked={includeUnlinked} onCheckedChange={(v) => setIncludeUnlinked(v === true)} className="mt-0.5" />
                  <div>
                    <p className="text-sm font-medium">同时接管未关联 CRM 客户的陌生新询盘</p>
                    <p className="text-xs text-muted-foreground">
                      适合专用业务号接待官网/社媒引流来的新号码；如该号码同时混用私人聊天，请勿勾选或把私人号码加入黑名单。
                    </p>
                  </div>
                </label>
              )}

              {scopeMode === "customer_filter" && (
                <div className="space-y-4 rounded-xl bg-muted/35 p-4">
                  <div className="space-y-1.5">
                    <Label>按客户等级筛选（不选则不限等级）</Label>
                    <div className="flex flex-wrap gap-2">
                      {GRADES.map((g) => (
                        <button
                          key={g}
                          type="button"
                          onClick={() => setScopeGrades(toggleIn(scopeGrades, g))}
                          className={cn(
                            "rounded-full px-3.5 py-1 text-xs font-medium ring-1 transition-colors",
                            scopeGrades.includes(g) ? "bg-primary text-primary-foreground ring-primary" : "bg-card text-muted-foreground ring-border",
                          )}
                        >
                          {g} 级客户
                        </button>
                      ))}
                    </div>
                  </div>

                  {data.statuses.length > 0 && (
                    <div className="space-y-1.5">
                      <Label>按客户状态筛选（不选则不限状态）</Label>
                      <div className="flex flex-wrap gap-2">
                        {data.statuses.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => setScopeStatusIds(toggleIn(scopeStatusIds, s.id))}
                            className={cn(
                              "rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors",
                              scopeStatusIds.includes(s.id)
                                ? "bg-primary text-primary-foreground ring-primary"
                                : "bg-card text-muted-foreground ring-border",
                            )}
                          >
                            {s.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {data.availableTags.length > 0 && (
                    <div className="space-y-1.5">
                      <Label>按客户标签筛选（命中任一标签即可）</Label>
                      <div className="flex flex-wrap gap-2">
                        {data.availableTags.map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setScopeTags(toggleIn(scopeTags, t))}
                            className={cn(
                              "rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors",
                              scopeTags.includes(t) ? "bg-primary text-primary-foreground ring-primary" : "bg-card text-muted-foreground ring-border",
                            )}
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">会话白名单 / 黑名单（排除私人、老板、工厂与货代）</CardTitle>
              <CardDescription>
                当前已设白名单 <b className="text-foreground">{allowChatIds.length}</b> 个、黑名单{" "}
                <b className="text-foreground">{blockChatIds.length}</b> 个、黑名单号码 <b className="text-foreground">{blockPhones.length}</b> 个。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* 手动黑名单手机号 */}
              <div className="space-y-2">
                <Label>黑名单手机号或号段前缀（永不自动回复）</Label>
                <div className="flex gap-2">
                  <Input
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="输入手机号或后缀数字，如 8613800138000"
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
                    添加黑名单号码
                  </Button>
                </div>
                {blockPhones.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {blockPhones.map((p) => (
                      <Badge key={p} variant="outline" className="gap-1 border-rose-200 bg-rose-50 text-rose-700">
                        +{p}
                        <button type="button" onClick={() => setBlockPhones(blockPhones.filter((x) => x !== p))} aria-label="移除">
                          <X className="size-3" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>

              {/* 可视化会话挑选 */}
              <div className="space-y-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input value={chatQuery} onChange={(e) => setChatQuery(e.target.value)} placeholder="搜索已有 WhatsApp 会话设置白名单/黑名单…" className="pl-9" />
                </div>
                <div className="max-h-72 divide-y divide-border/60 overflow-y-auto rounded-xl border border-border/80">
                  {filteredChats.length === 0 ? (
                    <p className="p-4 text-center text-xs text-muted-foreground">暂无匹配的 WhatsApp 会话</p>
                  ) : (
                    filteredChats.map((c) => {
                      const isAllow = allowChatIds.includes(c.id);
                      const isBlock = blockChatIds.includes(c.id);
                      return (
                        <div key={c.id} className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-sm">
                          <div className="min-w-0">
                            <p className="truncate font-medium">
                              {c.customer?.name || c.name}
                              {c.customer && c.name !== c.customer.name && (
                                <span className="ml-1 text-xs font-normal text-muted-foreground">({c.name})</span>
                              )}
                            </p>
                            <p className="text-xs text-muted-foreground tabular-nums">
                              {c.phone ? `+${c.phone}` : "无号码"}
                              {c.customer?.grade && ` · ${c.customer.grade}级`}
                              {!c.customer && " · 未关联客户"}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              type="button"
                              size="xs"
                              variant={isAllow ? "default" : "outline"}
                              onClick={() => {
                                if (isAllow) setAllowChatIds(allowChatIds.filter((x) => x !== c.id));
                                else {
                                  setAllowChatIds([...allowChatIds, c.id]);
                                  setBlockChatIds(blockChatIds.filter((x) => x !== c.id));
                                }
                              }}
                            >
                              {isAllow ? "已白名单" : "加白名单"}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant={isBlock ? "destructive" : "outline"}
                              onClick={() => {
                                if (isBlock) setBlockChatIds(blockChatIds.filter((x) => x !== c.id));
                                else {
                                  setBlockChatIds([...blockChatIds, c.id]);
                                  setAllowChatIds(allowChatIds.filter((x) => x !== c.id));
                                }
                              }}
                            >
                              {isBlock ? "已拉黑" : "永不托管"}
                            </Button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="flex justify-end">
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
              {busy === "save-scope" ? <LoaderCircle className="size-4" /> : <Check className="size-4" />}
              保存托管范围
            </Button>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 3: 口吻设置与真实口吻自主学习 ═══════════════ */}
        <TabsContent value="tone" className="mt-4 space-y-5">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle className="text-base">真实人工口吻自主学习（自动过滤系统与 AI 消息）</CardTitle>
                  <CardDescription>
                    自动扫描你过去发给客户的真实聊天，剔除通过系统模板、AI 助手、AI 全托管以及群发复制发出的内容，只学你本人真实说话的口吻。
                  </CardDescription>
                </div>
                <Button
                  disabled={busy !== null || !data.aiReady}
                  onClick={() => exec("learn", () => learnAutopilotVoiceAction())}
                >
                  {busy === "learn" ? <LoaderCircle className="size-4" /> : <RefreshCw className="size-4" />}
                  {learned ? "重新学习我的真实口吻" : "立即学习我的真实口吻"}
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-muted/40 p-3">
                  <Checkbox checked={learnIncludeCrmManual} onCheckedChange={(v) => setLearnIncludeCrmManual(v === true)} className="mt-0.5" />
                  <div>
                    <p className="text-sm font-medium">包含我在 CRM 内亲手打字发送的消息</p>
                    <p className="text-xs text-muted-foreground">关闭则仅学习你在手机 WhatsApp 端发出的消息；系统模板与 AI 发送始终强制过滤。</p>
                  </div>
                </label>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-muted/40 p-3">
                  <Checkbox checked={learnAutoRefresh} onCheckedChange={(v) => setLearnAutoRefresh(v === true)} className="mt-0.5" />
                  <div>
                    <p className="text-sm font-medium">每日自动增量学习我的最新真实口吻</p>
                    <p className="text-xs text-muted-foreground">开启托管后，若你当天有新的手动回复，后台每 24 小时自动微调一次口吻画像。</p>
                  </div>
                </label>
              </div>

              {learned ? (
                <div className="space-y-4 rounded-2xl border border-emerald-200/80 bg-emerald-50/30 p-4">
                  {/* 过滤透明度统计 */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-xl bg-card p-2.5 ring-1 ring-border/70">
                      <p className="text-[11px] text-muted-foreground">扫描历史发出消息</p>
                      <p className="text-base font-semibold tabular-nums">{learned.stats.totalScanned} 条</p>
                    </div>
                    <div className="rounded-xl bg-card p-2.5 ring-1 ring-border/70">
                      <p className="text-[11px] text-muted-foreground">过滤系统/AI/模板</p>
                      <p className="text-base font-semibold text-amber-700 tabular-nums">
                        {learned.stats.excludedAutopilot +
                          learned.stats.excludedAi +
                          learned.stats.excludedSystem +
                          learned.stats.excludedTemplate}{" "}
                        条
                      </p>
                    </div>
                    <div className="rounded-xl bg-card p-2.5 ring-1 ring-border/70">
                      <p className="text-[11px] text-muted-foreground">过滤群发与短噪音</p>
                      <p className="text-base font-semibold text-muted-foreground tabular-nums">
                        {learned.stats.excludedBroadcast + learned.stats.excludedNoise + learned.stats.excludedCrm} 条
                      </p>
                    </div>
                    <div className="rounded-xl bg-card p-2.5 ring-1 ring-emerald-200">
                      <p className="text-[11px] text-emerald-700">保留真实人工样本</p>
                      <p className="text-base font-semibold text-emerald-700 tabular-nums">
                        {learned.stats.usedCount} 条（{learned.stats.chatSpread} 客户）
                      </p>
                    </div>
                  </div>

                  {/* 画像摘要 */}
                  <div className="space-y-2 rounded-xl bg-card p-3.5 ring-1 ring-border/70">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold">AI 提炼的你的真实口吻画像</span>
                      {learned.toneTraits.map((t) => (
                        <Badge key={t} variant="secondary" className="text-[11px]">
                          {t}
                        </Badge>
                      ))}
                    </div>
                    <p className="text-xs leading-relaxed text-foreground/90">{learned.summary}</p>
                    <div className="grid gap-2 pt-1 text-xs text-muted-foreground sm:grid-cols-2">
                      {learned.greetingStyle && (
                        <p>
                          <b className="text-foreground">开头称呼：</b>
                          {learned.greetingStyle}
                        </p>
                      )}
                      {learned.closingStyle && (
                        <p>
                          <b className="text-foreground">收尾习惯：</b>
                          {learned.closingStyle}
                        </p>
                      )}
                      {learned.sentenceStyle && (
                        <p>
                          <b className="text-foreground">句式节奏：</b>
                          {learned.sentenceStyle}
                        </p>
                      )}
                      {learned.punctuationEmoji && (
                        <p>
                          <b className="text-foreground">标点与表情：</b>
                          {learned.punctuationEmoji}
                        </p>
                      )}
                    </div>
                    {learned.phrasingHabits.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-xs font-medium text-foreground">你的惯用表达：</span>
                        {learned.phrasingHabits.map((p) => (
                          <Badge key={p} variant="outline" className="font-mono text-[11px]">
                            {p}
                          </Badge>
                        ))}
                      </div>
                    )}
                    {learned.avoidPatterns.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        <b className="text-foreground">自动规避的机器腔：</b>
                        {learned.avoidPatterns.join("、")}
                      </p>
                    )}
                  </div>

                  {/* 精选脱敏真实模仿样例（支持删掉不满意的样例） */}
                  {learned.fewShotExamples.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-foreground">
                        精选真实人工模仿样本（{learned.fewShotExamples.length} 条，已自动脱敏；如某条不具代表性可点击移除）
                      </p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {learned.fewShotExamples.map((ex) => (
                          <div key={ex.id} className="group relative rounded-xl bg-card p-3 text-xs ring-1 ring-border/70">
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => exec(`rm-ex-${ex.id}`, () => removeVoiceExampleAction(ex.id))}
                              className="absolute top-2 right-2 rounded-md p-1 text-muted-foreground opacity-70 hover:bg-muted hover:text-rose-600 hover:opacity-100"
                              title="移除这条模仿样本"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                            {ex.customerSaid && <p className="pr-6 text-muted-foreground">客户：{ex.customerSaid}</p>}
                            <p className="mt-1 pr-6 font-medium text-emerald-900">你的真实回复：{ex.humanReplied}</p>
                            {ex.note && <p className="mt-1 text-[11px] text-muted-foreground">特点：{ex.note}</p>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
                  点击右上角「立即学习我的真实口吻」，AI 将自动扫描你的历史人工发出记录、剔除系统与 AI 生成的消息，并生成你的专属口吻画像。
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">口吻应用模式与手动微调</CardTitle>
              <CardDescription>你可以完全模仿学到的真实口吻、叠加手动偏好，或使用内置外贸商务预设。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-2.5 sm:grid-cols-3">
                {[
                  { value: "learned", label: "模仿我的真实口吻（推荐）", desc: "优先按自主学习出的真实风格与样本回复。" },
                  { value: "hybrid", label: "真实口吻 + 手动微调", desc: "在真实口吻基础上叠加下方手动规则。" },
                  { value: "preset", label: "仅使用预设风格", desc: "不套用学习画像，直接使用下方所选风格。" },
                ].map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() => setToneMode(m.value)}
                    className={cn(
                      "rounded-xl border p-3 text-left transition-colors",
                      toneMode === m.value ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border/80 hover:bg-muted/40",
                    )}
                  >
                    <p className="text-sm font-medium">{m.label}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{m.desc}</p>
                  </button>
                ))}
              </div>

              <div className="space-y-2">
                <Label>兜底 / 预设风格</Label>
                <div className="grid gap-2 sm:grid-cols-2">
                  {TONE_PRESET_OPTIONS.map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      onClick={() => setTonePreset(p.value)}
                      className={cn(
                        "rounded-xl border p-3 text-left transition-colors",
                        tonePreset === p.value ? "border-primary bg-primary/5" : "border-border/80 hover:bg-muted/40",
                      )}
                    >
                      <p className="text-sm font-medium">{p.label}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{p.desc}</p>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ap-tone-rules">手动补充口吻规则（可选）</Label>
                <Textarea
                  id="ap-tone-rules"
                  rows={3}
                  value={toneCustomRules}
                  onChange={(e) => setToneCustomRules(e.target.value)}
                  placeholder="例如：称呼老客户用名字不用 Dear Sir；每次回复控制在 2 句以内；不要用感叹号和官方客套语。"
                />
              </div>

              <div className="space-y-2">
                <Label>禁用词 / 敏感表达（回复发出前自动过滤）</Label>
                <div className="flex gap-2">
                  <Input
                    value={forbiddenInput}
                    onChange={(e) => setForbiddenInput(e.target.value)}
                    placeholder="如：AI助手、保证最低价、100%免费"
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
                  <div className="flex flex-wrap gap-1.5">
                    {toneForbiddenWords.map((w) => (
                      <Badge key={w} variant="secondary" className="gap-1">
                        {w}
                        <button type="button" onClick={() => setToneForbiddenWords(toneForbiddenWords.filter((x) => x !== w))}>
                          <X className="size-3" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          <div className="flex justify-end">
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
              {busy === "save-tone" ? <LoaderCircle className="size-4" /> : <Check className="size-4" />}
              保存口吻设置
            </Button>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 4: 客户接待流程设置 ═══════════════ */}
        <TabsContent value="flow" className="mt-4 space-y-5">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">客户接待流程 SOP</CardTitle>
                  <CardDescription>定义不同沟通阶段 AI 应该怎么判断、优先查哪些信息、什么时候稳住客户并转人工。</CardDescription>
                </div>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setReceptionFlow(DEFAULT_RECEPTION_FLOW.map((s) => ({ ...s })))}
                  >
                    恢复默认流程
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setReceptionFlow([
                        ...receptionFlow,
                        {
                          id: `custom_${Date.now().toString(36)}`,
                          name: "自定义接待阶段",
                          enabled: true,
                          trigger: "描述什么情况进入此阶段",
                          guidance: "写明 AI 应该如何答复与推进",
                        },
                      ])
                    }
                  >
                    <Plus className="size-3.5" />
                    新增阶段
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {receptionFlow.map((stage, idx) => (
                <div
                  key={stage.id}
                  className={cn(
                    "space-y-2.5 rounded-xl border p-3.5 transition-opacity",
                    stage.enabled ? "border-border/80 bg-card" : "border-border/50 bg-muted/30 opacity-65",
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Checkbox
                      checked={stage.enabled}
                      onCheckedChange={(v) =>
                        setReceptionFlow(receptionFlow.map((s, i) => (i === idx ? { ...s, enabled: v === true } : s)))
                      }
                    />
                    <span className="text-xs font-semibold text-muted-foreground tabular-nums">#{idx + 1}</span>
                    <Input
                      value={stage.name}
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
                          <Trash2 className="size-3.5 text-muted-foreground hover:text-rose-600" />
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">触发场景</Label>
                      <Input
                        value={stage.trigger}
                        onChange={(e) =>
                          setReceptionFlow(receptionFlow.map((s, i) => (i === idx ? { ...s, trigger: e.target.value } : s)))
                        }
                        placeholder="客户说什么或处于什么状态时触发"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">AI 接待与推进指引</Label>
                      <Textarea
                        rows={2}
                        value={stage.guidance}
                        onChange={(e) =>
                          setReceptionFlow(receptionFlow.map((s, i) => (i === idx ? { ...s, guidance: e.target.value } : s)))
                        }
                        placeholder="AI 该怎么回复、该查什么库、什么时候建待办"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">未知信息兜底与转人工升级规则</CardTitle>
              <CardDescription>当数据库查不到准确信息或客户消息命中敏感关键词时，严格按以下规则兜底。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-2.5 sm:grid-cols-3">
                {UNKNOWN_INFO_POLICIES.map((p) => (
                  <button
                    key={p.value}
                    type="button"
                    onClick={() => setUnknownInfoPolicy(p.value)}
                    className={cn(
                      "rounded-xl border p-3 text-left transition-colors",
                      unknownInfoPolicy === p.value ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border/80 hover:bg-muted/40",
                    )}
                  >
                    <p className="text-sm font-medium">{p.label}</p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{p.desc}</p>
                  </button>
                ))}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>转人工升级触发词（命中即标记高优预警 + 实时推送提醒）</Label>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setEscalationKeywords([...DEFAULT_ESCALATION_KEYWORDS])}
                  >
                    恢复默认词库
                  </Button>
                </div>
                <div className="flex gap-2">
                  <Input
                    value={kwInput}
                    onChange={(e) => setKwInput(e.target.value)}
                    placeholder="添加关键词，如 claim、discount、投诉"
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
                    添加关键词
                  </Button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {escalationKeywords.map((kw) => (
                    <Badge key={kw} variant="outline" className="gap-1 border-rose-200 bg-rose-50/70 text-rose-700">
                      {kw}
                      <button type="button" onClick={() => setEscalationKeywords(escalationKeywords.filter((x) => x !== kw))}>
                        <X className="size-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="flex justify-end">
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
              {busy === "save-flow" ? <LoaderCircle className="size-4" /> : <Check className="size-4" />}
              保存接待流程
            </Button>
          </div>
        </TabsContent>

        {/* ═══════════════ Tab 5: 客户接待历史 ═══════════════ */}
        <TabsContent value="history" className="mt-4">
          <ReceptionHistoryPanel runs={data.runs} tz={data.tz} initialRunId={initialRunId} />
        </TabsContent>

        {/* ═══════════════ Tab 6: 每日主动推送总结 ═══════════════ */}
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
          页面底部：超大字醒目责任提醒 + 《AI 全自动托管责任声明书》强制勾选签署区
         ════════════════════════════════════════════════════════════════════════ */}
      <div
        ref={disclaimerRef}
        id="autopilot-disclaimer"
        className={cn(
          "rounded-2xl border-2 p-5 shadow-xs sm:p-6",
          signed ? "border-emerald-300 bg-emerald-50/35" : "border-rose-400 bg-rose-50/60",
        )}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          <span
            className={cn(
              "flex size-12 shrink-0 items-center justify-center rounded-2xl",
              signed ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700",
            )}
          >
            {signed ? <ShieldCheck className="size-7" /> : <TriangleAlert className="size-7" />}
          </span>
          <div className="min-w-0 flex-1 space-y-2">
            <p className={cn("text-xl leading-snug font-bold tracking-tight sm:text-2xl", signed ? "text-emerald-950" : "text-rose-900")}>
              重要提醒：开启 AI 全自动托管的全部行为与后果均由用户自行承担全部责任！
            </p>
            <p className={cn("text-sm leading-relaxed font-medium", signed ? "text-emerald-900/85" : "text-rose-800")}>
              AI 全自动托管将以您的 WhatsApp 账号直接向客户回复消息、触发待办甚至发送产品与单据。
              在开启使用前，您必须完整阅读下方《WhatsApp AI 全自动托管责任声明书》并勾选确认。
            </p>
          </div>
        </div>

        {/* 责任声明书正文 */}
        <div className="mt-4 max-h-72 space-y-3 overflow-y-auto rounded-xl border border-border bg-card p-4 text-xs leading-relaxed text-foreground/90 sm:p-5">
          <div className="flex items-center justify-between border-b border-border/70 pb-2.5">
            <h3 className="text-sm font-bold text-foreground">《WhatsApp AI 全自动托管责任声明书》</h3>
            <Badge variant="outline" className="font-mono text-[11px]">
              版本 {WA_AUTOPILOT_DISCLAIMER_VERSION}
            </Badge>
          </div>
          {WA_AUTOPILOT_DISCLAIMER_SECTIONS.map((sec) => (
            <div key={sec.title} className="space-y-1">
              <p className="font-semibold text-foreground">{sec.title}</p>
              <p className="text-muted-foreground">{sec.body}</p>
            </div>
          ))}
        </div>

        {/* 勾选确认与签署按钮 */}
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <label className="flex cursor-pointer items-start gap-3">
            <Checkbox
              checked={disclaimerChecked}
              onCheckedChange={(v) => setDisclaimerChecked(v === true)}
              className="mt-0.5 size-5"
            />
            <span className="text-sm leading-snug font-semibold text-foreground">
              我已完整阅读、充分理解并同意《WhatsApp AI 全自动托管责任声明书》（{WA_AUTOPILOT_DISCLAIMER_VERSION}
              ），确认开启 AI 全自动托管产生的一切沟通、商业、账号风控及法律责任均由我本人自行承担。
            </span>
          </label>

          <div className="flex shrink-0 items-center gap-2">
            {signed ? (
              <>
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-800">
                  <CheckCircle2 className="size-4" />
                  已于 {formatDateTime(cfg.disclaimerAcceptedAt!, data.tz)} 签署
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() =>
                    exec("revoke-disclaimer", async () => {
                      const r = await acceptAutopilotDisclaimerAction(false);
                      if (r.ok) setDisclaimerChecked(false);
                      return r;
                    })
                  }
                >
                  <ShieldOff className="size-3.5" />
                  撤回签署并关闭托管
                </Button>
              </>
            ) : (
              <Button
                size="lg"
                disabled={!disclaimerChecked || busy !== null}
                onClick={() => exec("accept-disclaimer", () => acceptAutopilotDisclaimerAction(true))}
              >
                {busy === "accept-disclaimer" ? <LoaderCircle className="size-4" /> : <ShieldCheck className="size-4" />}
                确认签署责任声明书
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
