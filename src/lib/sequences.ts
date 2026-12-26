/** 群发 / 跟进序列：前后端共用的常量、双节奏调度纯函数和模板渲染 */

export const MAX_SEQUENCE_STEPS = 24;
const DAY_MS = 86_400_000;

export const SEQUENCE_VARS = [
  { key: "first_name", label: "名", sample: "John" },
  { key: "name", label: "联系人", sample: "John Smith" },
  { key: "company", label: "公司", sample: "Acme Medical" },
  { key: "country", label: "国家", sample: "Germany" },
  { key: "sender", label: "发件人", sample: "Lily" },
] as const;

export type SequenceVars = Partial<Record<(typeof SEQUENCE_VARS)[number]["key"], string | null>>;

/** 没有值时的默认写法（英文开发信里最常见的兜底） */
const FALLBACK: Record<string, string> = { first_name: "there", name: "there", company: "your company", country: "your market" };

/** {{name}} 或 {{name|默认值}} */
export function renderTemplate(tpl: string, vars: SequenceVars) {
  return tpl.replace(/\{\{\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/gi, (_m, key: string, def?: string) => {
    const v = vars[key.toLowerCase() as keyof SequenceVars]?.trim();
    return v || (def ?? FALLBACK[key.toLowerCase()] ?? "");
  });
}

export function firstName(name?: string | null) {
  const n = name?.trim();
  if (!n) return null;
  // 中文名不拆；英文名取第一个词
  return /[一-龥]/.test(n) ? n : n.split(/\s+/)[0];
}

export const ENROLLMENT_STATUS: Record<string, { label: string; tone: "primary" | "success" | "muted" | "warning" | "danger" }> = {
  ACTIVE: { label: "进行中", tone: "primary" },
  COMPLETED: { label: "已发完", tone: "muted" },
  REPLIED: { label: "已回复（激活）", tone: "success" },
  BOUNCED: { label: "退信", tone: "danger" },
  UNSUBSCRIBED: { label: "已退订", tone: "warning" },
  ABANDONED: { label: "已放弃", tone: "muted" },
  STOPPED: { label: "已停止", tone: "muted" },
  FAILED: { label: "发送失败", tone: "danger" },
};

/**
 * 发送完当前这封邮件后，计算收件人的下一步状态、步数索引和下次发送时间。
 * - 已打开（或未开启未打开降频）：按序列步骤正常递增，发完所有步骤即 COMPLETED。
 * - 始终未打开 且 开启未打开降频：按 unopenedDelayDays 降频循环轮推各主题；累计发出达 unopenedMaxSends 次后自动 ABANDONED。
 */
export function computeNextSchedule(params: {
  currentStep: number;
  prevSentCount: number;
  openedAt: Date | null;
  steps: { delayDays: number }[];
  unopenedFallback: boolean;
  unopenedDelayDays: number;
  unopenedMaxSends: number;
  now: Date;
}): {
  status: "ACTIVE" | "COMPLETED" | "ABANDONED";
  step: number;
  sentCount: number;
  nextAt: Date | null;
} {
  const sentCount = params.prevSentCount + 1;
  const totalSteps = params.steps.length;
  if (totalSteps === 0) {
    return { status: "COMPLETED", step: params.currentStep + 1, sentCount, nextAt: null };
  }

  // 始终未打开且开启「未打开自动降频」
  if (params.unopenedFallback && !params.openedAt) {
    const maxSends = Math.max(1, params.unopenedMaxSends);
    if (sentCount >= maxSends) {
      return { status: "ABANDONED", step: params.currentStep + 1, sentCount, nextAt: null };
    }
    const nextStep = (params.currentStep + 1) % totalSteps;
    const delayDays = Math.max(1, params.unopenedDelayDays);
    return {
      status: "ACTIVE",
      step: nextStep,
      sentCount,
      nextAt: new Date(params.now.getTime() + delayDays * DAY_MS),
    };
  }

  // 正常高频节奏（已打开，或未开启降频）
  const nextStep = params.currentStep + 1;
  const next = params.steps[nextStep];
  if (!next) {
    return { status: "COMPLETED", step: nextStep, sentCount, nextAt: null };
  }
  return {
    status: "ACTIVE",
    step: nextStep,
    sentCount,
    nextAt: new Date(params.now.getTime() + Math.max(0, next.delayDays) * DAY_MS),
  };
}

/**
 * 处于「未打开月度降频」的收件人突然打开了邮件时，把原本排在 30 天后的 nextAt 自动拉回正常高频间隔（如 7 天）。
 * 若循环回到第 0 步（其 delayDays 通常为 0），使用 fallbackDelayDays 防止客户刚打开就立刻重发第 1 封。
 * 返回需要更新的新 nextAt；若无需拉前则返回 null。
 */
export function computeAcceleratedNextAt(params: {
  lastSentAt: Date | null;
  currentNextAt: Date | null;
  nextStepDelayDays: number;
  fallbackDelayDays?: number;
  now: Date;
}): Date | null {
  if (!params.lastSentAt || !params.currentNextAt) return null;
  const effectiveDelay =
    params.nextStepDelayDays > 0
      ? params.nextStepDelayDays
      : params.fallbackDelayDays && params.fallbackDelayDays > 0
        ? params.fallbackDelayDays
        : Math.max(0, params.nextStepDelayDays);
  const targetMs = params.lastSentAt.getTime() + effectiveDelay * DAY_MS;
  const acceleratedMs = Math.max(params.now.getTime(), targetMs);
  if (acceleratedMs + 60_000 < params.currentNextAt.getTime()) {
    return new Date(acceleratedMs);
  }
  return null;
}

export type SequencePreset = {
  key: string;
  name: string;
  unopenedFallback?: boolean;
  unopenedDelayDays?: number;
  unopenedMaxSends?: number;
  steps: { delayDays: number; subject: string; body: string }[];
};

/** 新建序列时可一键套用的模板 */
export const SEQUENCE_PRESETS: SequencePreset[] = [
  {
    key: "nurture",
    name: "外贸多主题养客（每周换主题 + 未打开月度唤醒）",
    unopenedFallback: true,
    unopenedDelayDays: 30,
    unopenedMaxSends: 12,
    steps: [
      {
        delayDays: 0,
        subject: "{{company}} x reliable medical device manufacturer (CE / FDA)",
        body: "Hi {{first_name}},\n\nThis is {{sender}}. We specialize in manufacturing medical devices with CE & FDA certificates and OEM/ODM support for distributors in {{country}}.\n\nWould you like me to share our latest product catalog and factory price list?\n\nBest regards,\n{{sender}}",
      },
      {
        delayDays: 7,
        subject: "New models & bestseller lineup for {{country}} distributors",
        body: "Hi {{first_name}},\n\nSharing our top-selling product series this quarter — several partners in {{country}} are restocking these models for upcoming tenders and retail channels.\n\nLet me know which series fits {{company}} best, and I'll send detailed specs and MOQ.\n\nBest regards,\n{{sender}}",
      },
      {
        delayDays: 7,
        subject: "Free evaluation sample for {{company}}?",
        body: "Hi {{first_name}},\n\nIf you'd like to inspect build quality and packaging firsthand before comparing suppliers, we can arrange a sample unit for {{company}} this week.\n\nJust reply with your preferred model and I'll take care of the rest.\n\nBest regards,\n{{sender}}",
      },
    ],
  },
  {
    key: "cold",
    name: "开发信 · 3 封跟进",
    steps: [
      {
        delayDays: 0,
        subject: "{{company}} x reliable medical device supplier",
        body: "Hi {{first_name}},\n\nThis is {{sender}}. We manufacture air compression therapy systems, nebulizers and anti-decubitus mattresses with CE / FDA certificates, OEM welcome.\n\nWould it be helpful if I send you our latest catalog and price list for {{country}}?\n\nBest regards,\n{{sender}}",
      },
      {
        delayDays: 3,
        subject: "Re: {{company}} x reliable medical device supplier",
        body: "Hi {{first_name}},\n\nJust following up on my last email. Many distributors in {{country}} are restocking for next season — happy to share best-selling models and MOQ.\n\nAny feedback is appreciated.\n\n{{sender}}",
      },
      {
        delayDays: 7,
        subject: "Free sample for {{company}}?",
        body: "Hi {{first_name}},\n\nI don't want to fill your inbox, so this is my last note. If you'd like to test quality first, we can arrange a sample this week.\n\nJust reply \"sample\" and I'll take care of the rest.\n\n{{sender}}",
      },
    ],
  },
  {
    key: "quote",
    name: "报价后跟进",
    steps: [
      {
        delayDays: 2,
        subject: "Any questions about our quotation?",
        body: "Hi {{first_name}},\n\nHope you've had a chance to review our quotation. Let me know if you need any adjustment on quantity, packaging or delivery terms.\n\n{{sender}}",
      },
      {
        delayDays: 5,
        subject: "Re: quotation for {{company}}",
        body: "Hi {{first_name}},\n\nOur factory schedule for next month is filling up. If you confirm this week we can still secure the current price and lead time.\n\n{{sender}}",
      },
    ],
  },
  {
    key: "promo",
    name: "新品 / 节日群发（单封）",
    steps: [
      {
        delayDays: 0,
        subject: "New arrivals for {{company}}",
        body: "Hi {{first_name}},\n\nWe've just launched new models this season. Reply to this email and I'll send the catalog with special pricing for existing partners.\n\n{{sender}}",
      },
    ],
  },
];
