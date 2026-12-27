/**
 * WhatsApp AI 全自动托管 — 前后端共享的类型定义、默认值、责任声明书与纯判定逻辑。
 * 不引入服务端模块，可直接用于前端设置页、服务端引擎和单元测试。
 */

export const WA_AUTOPILOT_DISCLAIMER_VERSION = "v1.0";

export type WaSendSource = "manual" | "crm_manual" | "system" | "ai_assistant" | "autopilot";
export type AutopilotChatMode = "inherit" | "on" | "off";
export type AutopilotScopeMode = "linked_customers" | "customer_filter" | "selected_chats" | "all";
export type AutopilotToneMode = "learned" | "hybrid" | "preset";
export type AutopilotTonePreset = "friendly_pro" | "concise_direct" | "warm_casual" | "formal_business";
export type UnknownInfoPolicy = "acknowledge_and_todo" | "ask_clarification" | "silent_notify";

export type ReceptionStage = {
  id: string;
  name: string;
  enabled: boolean;
  trigger: string;
  guidance: string;
};

export type VoiceExample = {
  id: string;
  customerSaid: string;
  humanReplied: string;
  note?: string;
};

export type VoiceFilterStats = {
  totalScanned: number;
  excludedAutopilot: number;
  excludedAi: number;
  excludedSystem: number;
  excludedCrm: number;
  excludedTemplate: number;
  excludedNoise: number;
  excludedBroadcast: number;
  usedCount: number;
  chatSpread: number;
};

export type LearnedVoiceProfile = {
  summary: string;
  toneTraits: string[];
  greetingStyle: string;
  closingStyle: string;
  sentenceStyle: string;
  punctuationEmoji: string;
  phrasingHabits: string[];
  avoidPatterns: string[];
  languageNotes: string;
  styleInstructions: string;
  fewShotExamples: VoiceExample[];
  stats: VoiceFilterStats;
  learnedAt: string;
};

export type DataReadRecord = {
  source:
    | "company"
    | "customer"
    | "contacts"
    | "memories"
    | "products"
    | "quotations"
    | "orders"
    | "shipments"
    | "activities"
    | "tasks"
    | "files"
    | "mails"
    | "messages";
  label: string;
  count: number;
  summary: string;
  ids?: string[];
};

export type ActionTakenRecord = {
  type:
    | "send_wa_reply"
    | "create_task"
    | "create_followup"
    | "notify_human"
    | "lab_push_product"
    | "lab_push_quotation"
    | "lab_push_form"
    | "lab_push_file"
    | "learn_voice"
    | "send_digest";
  label: string;
  detail?: string;
  link?: string;
  targetId?: string;
  lab?: boolean;
};

export type DigestChatSummary = {
  chatId: string;
  chatName: string;
  phone: string | null;
  customerId: string | null;
  customerName: string | null;
  messageCount: number;
  aiReplyCount: number;
  intent: string;
  highlight: string;
  nextStep: string;
  escalated: boolean;
  labPushes: number;
};

export const TONE_PRESET_OPTIONS: { value: AutopilotTonePreset; label: string; desc: string; instruction: string }[] = [
  {
    value: "friendly_pro",
    label: "专业亲切（推荐）",
    desc: "自然礼貌、有温度，像经验丰富的外贸客户经理",
    instruction: "语气专业、自然、亲切，像资深外贸业务员日常在 WhatsApp 和老客户/新客户一对一聊天，简明扼要，不机械。",
  },
  {
    value: "concise_direct",
    label: "干练简洁",
    desc: "直奔重点、短句为主，减少寒暄与客套",
    instruction: "回复高度简洁直接，用简短自然的句子快速回答核心问题，少寒暄，不写长段落。",
  },
  {
    value: "warm_casual",
    label: "热情口语",
    desc: "轻松热情、贴近真人日常聊天节奏",
    instruction: "语气温和热情、口语化，像熟人朋友般顺畅沟通，可适度使用轻度自然表情，避免僵硬官方腔。",
  },
  {
    value: "formal_business",
    label: "严谨商务",
    desc: "措辞克制规范，适合大客户或正式谈判",
    instruction: "语气严谨、礼貌、商务化，不使用随意缩写或过多表情，重事实与条理。",
  },
];

export const SCOPE_MODE_OPTIONS: { value: AutopilotScopeMode; label: string; desc: string }[] = [
  { value: "linked_customers", label: "仅已关联 CRM 客户（推荐）", desc: "只托管已匹配到 CRM 客户档案的会话，避免误回家人、朋友、工厂或货代。" },
  { value: "customer_filter", label: "按客户条件筛选", desc: "仅托管满足指定客户等级、状态或标签的客户会话，精准分层托管。" },
  { value: "selected_chats", label: "仅白名单指定会话", desc: "只托管你在下方白名单中明确勾选的 WhatsApp 会话，最保守可控。" },
  { value: "all", label: "全部单聊会话（排除黑名单）", desc: "托管所有非黑名单单聊（群聊始终不会托管），请务必把私人与内部联系人加入黑名单。" },
];

export const UNKNOWN_INFO_POLICIES: { value: UnknownInfoPolicy; label: string; desc: string }[] = [
  { value: "acknowledge_and_todo", label: "先礼貌稳住客户 + 自动建待办提醒（推荐）", desc: "数据库没有答案时，如实回复“马上找工厂/同事核实后回复”，并立刻为你创建待办。" },
  { value: "ask_clarification", label: "先追问细节 + 自动建待办提醒", desc: "先礼貌引导客户补充规格/数量/交期等需求细节，同时为你建待办跟进。" },
  { value: "silent_notify", label: "不自动回复，静默通知我人工处理", desc: "遇到库里没有把握的问题直接保持沉默，仅发站内通知与浏览器推送提醒你亲自回复。" },
];

export const LAB_FILE_CATEGORIES: { key: string; label: string }[] = [
  { key: "QUOTE", label: "报价资料" },
  { key: "CERT", label: "资质证书" },
  { key: "PHOTO", label: "产品实拍/图册" },
  { key: "PI", label: "形式发票 (PI)" },
  { key: "PL", label: "装箱单 (PL)" },
  { key: "CI", label: "商业发票 (CI)" },
  { key: "CO", label: "产地证 (CO)" },
  { key: "CONTRACT", label: "合同" },
  { key: "OTHER", label: "其他文件" },
];

export const DEFAULT_ESCALATION_KEYWORDS = [
  "complaint",
  "refund",
  "cancel",
  "urgent",
  "manager",
  "bank account",
  "dispute",
  "lawsuit",
  "投诉",
  "退款",
  "换账号",
  "质量问题",
];

export const DEFAULT_RECEPTION_FLOW: ReceptionStage[] = [
  {
    id: "first_contact",
    name: "首次问候与破冰",
    enabled: true,
    trigger: "新客户打招呼、首次发来简短问候或刚通过展会/官网添加 WhatsApp",
    guidance: "热情简短回应，顺带自我介绍并询问客户当前关注的产品品类或采购计划，不要一次发大段公司介绍。",
  },
  {
    id: "requirement_discovery",
    name: "需求挖掘",
    enabled: true,
    trigger: "客户表达采购意向但信息不完整（缺型号、数量、目的港、定制要求等）",
    guidance: "每次最多问 1～2 个最关键的问题（例如目标型号/规格、预计采购数量、目的国或贸易术语），像真人对话一样推进，不要像填表拷问。",
  },
  {
    id: "product_and_quote",
    name: "产品介绍与报价衔接",
    enabled: true,
    trigger: "客户询问具体产品参数、起订量、包装或报价",
    guidance: "严格以 CRM 产品库和该客户已有报价单为准回答；绝不编造价格或随意承诺折扣。如库里没有对应报价或客户砍价，说明核实后回复并自动创建待办。",
  },
  {
    id: "sample_and_order",
    name: "样品、打样与订单进度",
    enabled: true,
    trigger: "客户询问寄样、打样进度、下单确认或生产交期",
    guidance: "先核对 CRM 销售订单与客户记忆中的交期/状态再答复；若订单未记录最新排产进度，先稳住客户并创建“向工厂确认进度”待办。",
  },
  {
    id: "logistics_and_payment",
    name: "物流跟踪与回款沟通",
    enabled: true,
    trigger: "客户催船期、提单、快递单号，或告知已付款/发来水单",
    guidance: "依据 CRM 发货批次（ETD/ETA/提单号/单号）和收款记录如实同步；若客户发水单或称已付款，礼貌感谢并立刻建“查账核对水单”待办。严禁主动更改收款银行账户！",
  },
  {
    id: "escalation_handoff",
    name: "敏感事项转人工升级",
    enabled: true,
    trigger: "出现质量投诉、索赔退款、要求大额降价/改合同条款、更换付款账户或客户要求找真人负责人",
    guidance: "保持冷静礼貌安抚情绪，绝不擅自承诺赔付、退款或改价；立即标记升级转人工，创建高优待办并实时推送通知给业务员亲自接管。",
  },
];

export const WA_AUTOPILOT_DISCLAIMER_SECTIONS = [
  {
    title: "一、用户主体责任与风险自担",
    body: "开启 WhatsApp AI 全自动托管后，系统将以您绑定的 WhatsApp 个人/业务账号名义自动向客户发送消息。所有经由 AI 生成并外发的文字、图片、链接、产品信息及单据文件，均视为您本人或其授权主体的真实意思表示，由此产生的一切商务沟通后果、交易纠纷、客户流失、经济损失及法律责任均由用户自行承担。",
  },
  {
    title: "二、AI 输出局限与信息核验义务",
    body: "尽管系统已接入您的 CRM 数据库、客户档案与历史真实口吻学习机制，大语言模型仍可能出现语义误判、上下文偏差、参数理解错误或语气不合时宜等情况。您应当定期审阅“客户接待历史”、及时处理 AI 创建的待办与“转人工升级”提醒，并在必要时立即人工接管对话。",
  },
  {
    title: "三、第三方平台（WhatsApp）合规与封号风险",
    body: "自动化高频回复或非人工节奏外发消息可能触发 WhatsApp 官方风控机制，导致账号受限、临时冻结或永久封禁。建议您合理设置托管范围、黑名单、回复延迟与每日回复上限，并优先在业务专用号上使用；因使用自动化功能导致的账号风控或封禁损失由用户自行承担。",
  },
  {
    title: "四、实验室进阶功能（免确认主动推单据/产品/文件）特别声明",
    body: "实验室进阶功能允许 AI 在未经您二次人工确认的情况下，自主向外发送产品图/产品卡、公开单价、已审批报价单链接、询价/收货表单及客户资料库文件。该功能具有较高的误发、错报价格、商业敏感信息外泄及合同邀约风险，默认关闭；若您手动开启，即表示您已充分知晓并自愿承担由此引发的一切后果。",
  },
  {
    title: "五、隐私保护与停用控制",
    body: "您有权随时关闭 AI 全自动托管总开关、将特定联系人加入黑名单或在单会话中一键暂停托管。人工在手机或 CRM 内回复客户时，系统将按您的配置自动进入人工介入暂停保护期，但您仍应对托管期间已发出的消息承担全部监督责任。",
  },
] as const;

export const LAB_RISK_WARNINGS = [
  "免人工确认直接外发：AI 判断合适后将直接通过你的 WhatsApp 把产品卡片、单价、报价单链接、表单或客户资料文件发给对方，不再弹窗等你确认。",
  "报价与商业邀约风险：若数据库中的产品标价过时、客户享有专属阶梯价或存在地区独家代理限制，AI 直接外发可能导致价格穿底、渠道冲突或产生不利的书面邀约。",
  "文件误发与机密泄露风险：若客户资料库中归类错误（例如把内部成本表误标为报价资料），开启自动发文件后可能导致内部敏感文件被发送给客户。",
  "请仅在确保产品库价格准确、文件分类严谨且已明确配置托管范围白名单/黑名单的前提下谨慎开启！",
] as const;

export function normalizeReceptionFlow(raw: unknown): ReceptionStage[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_RECEPTION_FLOW.map((s) => ({ ...s }));
  const out: ReceptionStage[] = [];
  for (let i = 0; i < raw.length && out.length < 12; i++) {
    const item = raw[i] as Record<string, unknown> | null;
    if (!item || typeof item !== "object") continue;
    const id = String(item.id ?? `stage_${i + 1}`).trim().slice(0, 40) || `stage_${i + 1}`;
    const name = String(item.name ?? "").trim().slice(0, 40);
    if (!name) continue;
    out.push({
      id,
      name,
      enabled: item.enabled !== false,
      trigger: String(item.trigger ?? "").trim().slice(0, 240),
      guidance: String(item.guidance ?? "").trim().slice(0, 500),
    });
  }
  return out.length ? out : DEFAULT_RECEPTION_FLOW.map((s) => ({ ...s }));
}

export function isDisclaimerAccepted(config: { disclaimerAcceptedAt?: Date | string | null; disclaimerVersion?: string | null } | null | undefined) {
  return Boolean(config?.disclaimerAcceptedAt && config?.disclaimerVersion === WA_AUTOPILOT_DISCLAIMER_VERSION);
}

// ── 真实口吻学习的严格过滤逻辑（纯函数，可直接单测） ──

const SYSTEM_TEMPLATE_PATTERNS: RegExp[] = [
  /\/s\/(q|p|i|ship)\/[A-Za-z0-9_.-]+/i,
  /^Please find our quotation\b/i,
  /^To quote you accurately,\s*could you fill in this short inquiry form/i,
  /^Please confirm the consignee \/ shipping details here/i,
  /\bDetails & photos:\s*https?:\/\//i,
];

const MEDIA_PLACEHOLDER_ONLY = /^\[(图片|视频|语音|文件|表情|位置|名片)\]\s*$/;

export type OutboundCandidate = {
  id: string;
  chatId: string;
  body: string;
  type: string;
  sendSource?: string | null;
  timestamp: Date | string;
};

export type OutboundFilterReason =
  | "keep"
  | "autopilot"
  | "ai"
  | "system"
  | "crm"
  | "template"
  | "noise"
  | "broadcast";

export function classifyOutboundMessageForLearning(
  msg: OutboundCandidate,
  opts: { includeCrmManual: boolean; broadcastBodies?: Set<string> },
): OutboundFilterReason {
  const src = (msg.sendSource || "manual").toLowerCase();
  if (src === "autopilot") return "autopilot";
  if (src === "ai_assistant" || src === "ai") return "ai";
  if (src === "system") return "system";
  if (src === "crm_manual" && !opts.includeCrmManual) return "crm";

  if (msg.type !== "text") return "noise";
  const body = msg.body.trim();
  if (!body || MEDIA_PLACEHOLDER_ONLY.test(body)) return "noise";
  if (SYSTEM_TEMPLATE_PATTERNS.some((re) => re.test(body))) return "template";

  // 去掉标点、表情和空白后不足 4 个有效字符（例如 "ok", "1", "👍"）无助于口吻建模
  const meaningful = body.replace(/[\s\p{P}\p{S}]+/gu, "");
  if (meaningful.length < 4) return "noise";

  const norm = normalizeForBroadcast(body);
  if (opts.broadcastBodies?.has(norm)) return "broadcast";
  return "keep";
}

function normalizeForBroadcast(body: string) {
  return body.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * 从历史发出消息中严格过滤系统、AI、模板、噪音与群发复制消息，只保留用户真实手打的沟通样本，
 * 并按会话均匀抽样，避免单一会话主导风格。
 */
export function filterHumanVoiceSamples(
  messages: OutboundCandidate[],
  opts: { includeCrmManual: boolean; maxSamples?: number; maxPerChat?: number },
): { kept: OutboundCandidate[]; stats: VoiceFilterStats } {
  const maxSamples = opts.maxSamples ?? 80;
  const maxPerChat = opts.maxPerChat ?? 6;

  // 先识别向 >= 3 个不同会话发送过一模一样长文本的群发/模板复制内容
  const bodyChats = new Map<string, Set<string>>();
  for (const m of messages) {
    if (m.type !== "text") continue;
    const norm = normalizeForBroadcast(m.body);
    if (norm.length < 15) continue;
    let set = bodyChats.get(norm);
    if (!set) {
      set = new Set();
      bodyChats.set(norm, set);
    }
    set.add(m.chatId);
  }
  const broadcastBodies = new Set<string>();
  for (const [norm, chats] of bodyChats) {
    if (chats.size >= 3) broadcastBodies.add(norm);
  }

  const stats: VoiceFilterStats = {
    totalScanned: messages.length,
    excludedAutopilot: 0,
    excludedAi: 0,
    excludedSystem: 0,
    excludedCrm: 0,
    excludedTemplate: 0,
    excludedNoise: 0,
    excludedBroadcast: 0,
    usedCount: 0,
    chatSpread: 0,
  };

  const candidates: OutboundCandidate[] = [];
  for (const m of messages) {
    const reason = classifyOutboundMessageForLearning(m, { includeCrmManual: opts.includeCrmManual, broadcastBodies });
    switch (reason) {
      case "autopilot":
        stats.excludedAutopilot++;
        break;
      case "ai":
        stats.excludedAi++;
        break;
      case "system":
        stats.excludedSystem++;
        break;
      case "crm":
        stats.excludedCrm++;
        break;
      case "template":
        stats.excludedTemplate++;
        break;
      case "noise":
        stats.excludedNoise++;
        break;
      case "broadcast":
        stats.excludedBroadcast++;
        break;
      case "keep":
        candidates.push(m);
        break;
    }
  }

  // 按会话分层抽样，保证覆盖尽量多的不同客户对话
  const perChat = new Map<string, number>();
  const kept: OutboundCandidate[] = [];
  for (const m of candidates) {
    const n = perChat.get(m.chatId) ?? 0;
    if (n >= maxPerChat) continue;
    perChat.set(m.chatId, n + 1);
    kept.push(m);
    if (kept.length >= maxSamples) break;
  }

  stats.usedCount = kept.length;
  stats.chatSpread = new Set(kept.map((m) => m.chatId)).size;
  return { kept, stats };
}

/** 脱敏用于展示和保存的示例文本，避免把邮箱/长数字账号/银行卡暴露在样本里 */
export function redactSampleText(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b\d{10,20}\b/g, "[number]")
    .trim()
    .slice(0, 320);
}

// ── 托管范围判定（纯函数） ──

export type ScopeConfigInput = {
  scopeMode: string;
  includeUnlinked: boolean;
  scopeGrades: string[];
  scopeStatusIds: string[];
  scopeTags: string[];
  allowChatIds: string[];
  blockChatIds: string[];
  blockPhones: string[];
};

export type ScopeChatInput = {
  id: string;
  phone: string | null;
  autopilotMode: string;
  customer: {
    id: string;
    grade: string | null;
    statusId: string | null;
    tags: string[];
  } | null;
};

export function evaluateAutopilotScope(config: ScopeConfigInput, chat: ScopeChatInput): { allowed: boolean; reason: string } {
  const cleanPhone = (chat.phone ?? "").replace(/\D/g, "");
  if (chat.autopilotMode === "off") return { allowed: false, reason: "单会话已手动关闭托管" };
  if (config.blockChatIds.includes(chat.id)) return { allowed: false, reason: "该会话在托管黑名单中" };
  if (
    cleanPhone &&
    config.blockPhones.some((bp) => {
      const d = bp.replace(/\D/g, "");
      return d.length >= 4 && (cleanPhone === d || cleanPhone.endsWith(d) || cleanPhone.startsWith(d));
    })
  ) {
    return { allowed: false, reason: "该手机号命中托管黑名单" };
  }

  if (chat.autopilotMode === "on") return { allowed: true, reason: "单会话已手动开启强制托管" };
  if (config.allowChatIds.includes(chat.id)) return { allowed: true, reason: "该会话在托管白名单中" };

  switch (config.scopeMode) {
    case "all":
      return { allowed: true, reason: "全部单聊托管模式" };
    case "selected_chats":
      return { allowed: false, reason: "仅白名单模式，该会话不在白名单内" };
    case "linked_customers":
      if (chat.customer) return { allowed: true, reason: "已关联 CRM 客户" };
      if (config.includeUnlinked) return { allowed: true, reason: "允许接管未关联陌生询盘" };
      return { allowed: false, reason: "会话未关联 CRM 客户" };
    case "customer_filter": {
      if (!chat.customer) {
        return config.includeUnlinked
          ? { allowed: true, reason: "允许接管未关联陌生询盘" }
          : { allowed: false, reason: "会话未关联 CRM 客户" };
      }
      const hasGrade = config.scopeGrades.length > 0;
      const hasStatus = config.scopeStatusIds.length > 0;
      const hasTags = config.scopeTags.length > 0;
      if (!hasGrade && !hasStatus && !hasTags) {
        return { allowed: true, reason: "已关联 CRM 客户（未限定具体筛选条件）" };
      }
      if (hasGrade && (!chat.customer.grade || !config.scopeGrades.includes(chat.customer.grade))) {
        return { allowed: false, reason: "客户等级不在托管范围内" };
      }
      if (hasStatus && (!chat.customer.statusId || !config.scopeStatusIds.includes(chat.customer.statusId))) {
        return { allowed: false, reason: "客户状态不在托管范围内" };
      }
      if (hasTags && !chat.customer.tags.some((t) => config.scopeTags.includes(t))) {
        return { allowed: false, reason: "客户标签不在托管范围内" };
      }
      return { allowed: true, reason: "命中客户条件筛选规则" };
    }
    default:
      return { allowed: false, reason: "未知托管范围模式" };
  }
}

// ── 工作时段 & 敏感词护栏 ──

/** 返回企业时区下的 YYYY-MM-DD 和 HH:mm */
export function wallClockInTz(now: Date, tz: string): { dateKey: string; hhmm: string } {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz || "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
    const h = get("hour") === "24" ? "00" : get("hour");
    return {
      dateKey: `${get("year")}-${get("month")}-${get("day")}`,
      hhmm: `${h}:${get("minute")}`,
    };
  } catch {
    const iso = now.toISOString();
    return { dateKey: iso.slice(0, 10), hhmm: iso.slice(11, 16) };
  }
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function normalizeHHMM(val: string | null | undefined, fallback: string): string {
  const s = String(val ?? "").trim();
  return HHMM_RE.test(s) ? s : fallback;
}

/** 支持同日时段（09:00-22:00）和跨午夜时段（22:00-08:00） */
export function isWithinActiveHours(hhmm: string, start: string, end: string): boolean {
  if (!HHMM_RE.test(hhmm) || !HHMM_RE.test(start) || !HHMM_RE.test(end)) return true;
  if (start === end) return true;
  if (start < end) return hhmm >= start && hhmm <= end;
  // 跨午夜（例如夜间 22:00 到次日 08:00 自动托管）
  return hhmm >= start || hhmm <= end;
}

export function findEscalationHit(text: string, keywords: string[]): string | null {
  const lower = text.toLowerCase();
  for (const raw of keywords) {
    const k = raw.trim().toLowerCase();
    if (!k) continue;
    if (lower.includes(k)) return raw.trim();
  }
  return null;
}

/** 过滤禁用词并清理常见机器腔前缀 */
export function sanitizeAutopilotReply(text: string, forbiddenWords: string[]): string {
  let out = text.trim();
  for (const raw of forbiddenWords) {
    const w = raw.trim();
    if (!w) continue;
    const escaped = w.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    out = out.replace(new RegExp(escaped, "gi"), "").replace(/\s{2,}/g, " ");
  }
  return out.trim().slice(0, 2000);
}
