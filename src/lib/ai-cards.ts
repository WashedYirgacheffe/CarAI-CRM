/**
 * AI 助手富交互卡片体系（前后端共用类型、校验器与历史摘要）。
 *
 * 11 类交互式 RichCard + 升级版 ActionCard（共 12 类卡片）：
 * 1. grade_picker    — 客户 S/A/B/C/D 等级与星级互动评定卡（支持单客户 & 批量客户，一键写库）
 * 2. task_plan       — 多任务顺序规划与实时执行进度卡
 * 3. select_list     — 可勾选的富列表卡（带头像/状态/标签，支持批量勾选并触发动作或续问）
 * 4. batch_preview   — 批量名片 / 多记录建档队列卡（可勾选、行内微调、一键顺序执行、完成后直接评定 SABCD）
 * 5. entity_card     — 实体档案速览卡（客户/线索/订单/报价单/产品，带头像与快捷操作）
 * 6. multi_choice    — 富选择卡（单选/多选复选、推荐标记、标签与说明）
 * 7. compare_card    — 横向方案 / 客户 / 报价 / 产品对比决策卡
 * 8. avatar_card     — 客户 / 用户头像拖动上传、裁剪与预设设置卡
 * 9. lead_rules_card — 线索入池范围与条件可视化配置确认卡
 * 10. scorecard      — 客户背调 / 询盘潜力多维评分与风险卡（带推荐等级一键落库）
 * 11. action_grid    — 宫格快捷导航与一键指令卡
 */

import { normalizeLeadIntakeRules, type LeadIntakeRules } from "@/lib/lead-rules";
import { normalizeGrade } from "@/lib/crm";
import { normalizeAvatarUrl } from "@/lib/avatar";

export const RICH_CARD_KINDS = [
  "grade_picker",
  "task_plan",
  "select_list",
  "batch_preview",
  "entity_card",
  "multi_choice",
  "compare_card",
  "avatar_card",
  "lead_rules_card",
  "scorecard",
  "action_grid",
] as const;

export type RichCardKind = (typeof RICH_CARD_KINDS)[number];

export type GradePickerItem = {
  customerId: string;
  name: string;
  subtitle?: string;
  avatarUrl?: string;
  currentGrade?: string | null;
  recommendedGrade?: string | null;
  reason?: string;
  star?: number;
};

export type TaskPlanStep = {
  id: string;
  title: string;
  detail?: string;
  status: "pending" | "running" | "done" | "failed" | "skipped";
  result?: string;
};

export type SelectListItem = {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  badgeTone?: "brand" | "emerald" | "amber" | "rose" | "muted";
  meta?: string;
  avatarUrl?: string;
  href?: string;
  selected?: boolean;
};

export type SelectListAction = {
  label: string;
  /** prompt = 把勾选 ID 和标题带回给 AI 继续处理；action = 直接调用对应批量 AiActionKind */
  mode: "prompt" | "action";
  /** mode=prompt 时的模板（{{ids}} / {{titles}} 会被替换）；mode=action 时填 AiActionKind */
  target: string;
  /** mode=action 时附带的固定参数（如 status） */
  extraParams?: Record<string, string>;
  variant?: "default" | "outline" | "destructive";
};

export type BatchPreviewItem = {
  id: string;
  entity: "customer" | "lead";
  title: string;
  subtitle?: string;
  /** 写入 create_customer / create_lead 的参数 */
  params: Record<string, string>;
  recommendedGrade?: string | null;
  warning?: string;
  selected?: boolean;
};

export type EntityCardField = {
  label: string;
  value: string;
};

export type EntityCardButton = {
  label: string;
  href?: string;
  reply?: string;
  variant?: "default" | "outline";
};

export type MultiChoiceOption = {
  label: string;
  detail?: string;
  tag?: string;
  recommended?: boolean;
  reply: string;
};

export type CompareColumn = {
  title: string;
  subtitle?: string;
  badge?: string;
  recommended?: boolean;
  metrics: { label: string; value: string }[];
  actionLabel?: string;
  actionReply?: string;
};

export type ScorecardDimension = {
  label: string;
  score: number;
  max?: number;
  note?: string;
};

export type ActionGridItem = {
  title: string;
  description?: string;
  badge?: string;
  href?: string;
  reply?: string;
};

export type RichCard =
  | {
      kind: "grade_picker";
      id: string;
      title: string;
      subtitle?: string;
      items: GradePickerItem[];
    }
  | {
      kind: "task_plan";
      id: string;
      title: string;
      summary?: string;
      steps: TaskPlanStep[];
    }
  | {
      kind: "select_list";
      id: string;
      title: string;
      subtitle?: string;
      mode: "single" | "multi";
      entityLabel?: string;
      items: SelectListItem[];
      actions: SelectListAction[];
    }
  | {
      kind: "batch_preview";
      id: string;
      title: string;
      subtitle?: string;
      entity: "customer" | "lead";
      items: BatchPreviewItem[];
      /** 创建完成后是否自动展示 S/A/B/C/D 评级行 */
      promptGrade?: boolean;
    }
  | {
      kind: "entity_card";
      id: string;
      entity: "customer" | "lead" | "order" | "quotation" | "product" | "user";
      title: string;
      subtitle?: string;
      avatarUrl?: string;
      grade?: string | null;
      star?: number;
      badges?: string[];
      fields: EntityCardField[];
      buttons?: EntityCardButton[];
    }
  | {
      kind: "multi_choice";
      id: string;
      question: string;
      subtitle?: string;
      mode: "single" | "multi";
      options: MultiChoiceOption[];
      submitLabel?: string;
    }
  | {
      kind: "compare_card";
      id: string;
      title: string;
      subtitle?: string;
      columns: CompareColumn[];
    }
  | {
      kind: "avatar_card";
      id: string;
      target: "customer" | "user";
      targetId?: string;
      targetName: string;
      currentAvatarUrl?: string | null;
      /** 若用户刚发了图片，可直接提供一键套用候选 */
      suggestedAvatarUrl?: string | null;
      title?: string;
    }
  | {
      kind: "lead_rules_card";
      id: string;
      title: string;
      subtitle?: string;
      rules: LeadIntakeRules;
    }
  | {
      kind: "scorecard";
      id: string;
      title: string;
      subtitle?: string;
      score: number;
      maxScore?: number;
      verdict?: string;
      customerId?: string;
      customerName?: string;
      recommendedGrade?: string | null;
      dimensions: ScorecardDimension[];
      risks?: string[];
      highlights?: string[];
    }
  | {
      kind: "action_grid";
      id: string;
      title: string;
      subtitle?: string;
      items: ActionGridItem[];
    };

const str = (v: unknown, max = 120): string | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  return String(v).trim().slice(0, max) || undefined;
};

const safeHref = (v: unknown): string | undefined => {
  const s = str(v, 300);
  return s && s.startsWith("/") && !s.startsWith("//") ? s : undefined;
};

const randId = () => `rc_${Math.random().toString(36).slice(2, 10)}`;

const toStringRecord = (raw: unknown): Record<string, string> => {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === undefined || v === null || v === "") continue;
    out[k.slice(0, 60)] = String(v).trim().slice(0, 2000);
  }
  return out;
};

/** 校验并清洗 AI 生成的 RichCard；不合法时返回错误提示字符串 */
export function sanitizeRichCard(raw: Record<string, unknown>): RichCard | string {
  const kind = raw.kind as RichCardKind;
  if (!RICH_CARD_KINDS.includes(kind)) return `kind 无效，可选：${RICH_CARD_KINDS.join("、")}`;
  const id = str(raw.id, 60) ?? randId();

  switch (kind) {
    case "grade_picker": {
      const items = (Array.isArray(raw.items) ? raw.items : [])
        .slice(0, 20)
        .map((x): GradePickerItem | null => {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const customerId = str(o.customerId, 60);
          const name = str(o.name, 120);
          if (!customerId || !name) return null;
          return {
            customerId,
            name,
            subtitle: str(o.subtitle, 120),
            avatarUrl: normalizeAvatarUrl(str(o.avatarUrl, 500)) ?? undefined,
            currentGrade: normalizeGrade(str(o.currentGrade, 10)),
            recommendedGrade: normalizeGrade(str(o.recommendedGrade, 10)),
            reason: str(o.reason, 180),
            star: typeof o.star === "number" ? Math.max(0, Math.min(5, Math.round(o.star))) : undefined,
          };
        })
        .filter((x): x is GradePickerItem => !!x);
      if (!items.length) return "grade_picker 的 items 至少需要一项（含 customerId 与 name）";
      return {
        kind,
        id,
        title: str(raw.title, 80) ?? "客户等级评定（S / A / B / C / D）",
        subtitle: str(raw.subtitle, 180),
        items,
      };
    }

    case "task_plan": {
      const validStatus = new Set(["pending", "running", "done", "failed", "skipped"]);
      const steps = (Array.isArray(raw.steps) ? raw.steps : [])
        .slice(0, 24)
        .map((x, idx): TaskPlanStep | null => {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const title = str(o.title, 120);
          if (!title) return null;
          const st = String(o.status ?? "pending");
          return {
            id: str(o.id, 40) ?? `step_${idx + 1}`,
            title,
            detail: str(o.detail, 180),
            status: (validStatus.has(st) ? st : "pending") as TaskPlanStep["status"],
            result: str(o.result, 160),
          };
        })
        .filter((x): x is TaskPlanStep => !!x);
      if (!steps.length) return "task_plan 的 steps 不能为空";
      return {
        kind,
        id,
        title: str(raw.title, 80) ?? "任务执行计划",
        summary: str(raw.summary, 180),
        steps,
      };
    }

    case "select_list": {
      const validTones = new Set(["brand", "emerald", "amber", "rose", "muted"]);
      const items = (Array.isArray(raw.items) ? raw.items : [])
        .slice(0, 30)
        .map((x): SelectListItem | null => {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const itemId = str(o.id, 60);
          const title = str(o.title ?? o.label, 120);
          if (!itemId || !title) return null;
          const tone = str(o.badgeTone, 20);
          return {
            id: itemId,
            title,
            subtitle: str(o.subtitle, 160),
            badge: str(o.badge, 30),
            badgeTone: tone && validTones.has(tone) ? (tone as SelectListItem["badgeTone"]) : undefined,
            meta: str(o.meta, 60),
            avatarUrl: normalizeAvatarUrl(str(o.avatarUrl, 500)) ?? undefined,
            href: safeHref(o.href),
            selected: o.selected === true,
          };
        })
        .filter((x): x is SelectListItem => !!x);
      if (!items.length) return "select_list 的 items 不能为空（每项需含 id 和 title）";
      // 安全防注入：select_list 按钮禁止直接执行外发/删除/高危操作，只允许安全白名单动作，其余一律降级为 prompt 走二次确认
      const SAFE_SELECT_ACTIONS = new Set([
        "claim_leads",
        "batch_claim_leads",
        "claim_customers",
        "complete_task",
        "snooze_task",
        "mark_mail_done",
      ]);
      const actions = (Array.isArray(raw.actions) ? raw.actions : [])
        .slice(0, 6)
        .map((x): SelectListAction | null => {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const label = str(o.label, 40);
          const target = str(o.target, 300);
          if (!label || !target) return null;
          const wantsAction = o.mode === "action";
          if (wantsAction && !SAFE_SELECT_ACTIONS.has(target)) {
            return {
              label,
              mode: "prompt",
              target: `请对已选项目（{{titles}}，ID：{{ids}}）执行「${label}」（先展示确认卡片由我确认）`,
              variant: o.variant === "destructive" || o.variant === "default" ? o.variant : "outline",
            };
          }
          return {
            label,
            mode: wantsAction ? "action" : "prompt",
            target,
            extraParams: o.extraParams ? toStringRecord(o.extraParams) : undefined,
            variant: o.variant === "destructive" || o.variant === "default" ? o.variant : "outline",
          };
        })
        .filter((x): x is SelectListAction => !!x);
      return {
        kind,
        id,
        title: str(raw.title, 80) ?? "请选择项目",
        subtitle: str(raw.subtitle, 160),
        mode: raw.mode === "single" ? "single" : "multi",
        entityLabel: str(raw.entityLabel, 20),
        items,
        actions: actions.length
          ? actions
          : [{ label: "对已选项继续处理", mode: "prompt", target: "针对我选中的这几项（{{titles}}，ID: {{ids}}）继续处理", variant: "default" }],
      };
    }

    case "batch_preview": {
      const entity = raw.entity === "lead" ? "lead" : "customer";
      const items = (Array.isArray(raw.items) ? raw.items : [])
        .slice(0, 20)
        .map((x, idx): BatchPreviewItem | null => {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const params = toStringRecord(o.params);
          const title = str(o.title, 120) ?? params.name ?? params.companyName ?? params.contactName;
          if (!title) return null;
          return {
            id: str(o.id, 40) ?? `bp_${idx + 1}`,
            entity,
            title,
            subtitle: str(o.subtitle, 160),
            params,
            recommendedGrade: normalizeGrade(str(o.recommendedGrade ?? params.grade, 10)),
            warning: str(o.warning, 120),
            selected: o.selected !== false,
          };
        })
        .filter((x): x is BatchPreviewItem => !!x);
      if (!items.length) return "batch_preview 的 items 不能为空";
      return {
        kind,
        id,
        title: str(raw.title, 80) ?? (entity === "customer" ? `批量建档预览（${items.length} 位客户）` : `批量新建线索预览（${items.length} 条）`),
        subtitle: str(raw.subtitle, 180),
        entity,
        items,
        promptGrade: entity === "customer" && raw.promptGrade !== false,
      };
    }

    case "entity_card": {
      const validEntities = new Set(["customer", "lead", "order", "quotation", "product", "user"]);
      const entity = validEntities.has(String(raw.entity)) ? (String(raw.entity) as Extract<RichCard, { kind: "entity_card" }>["entity"]) : "customer";
      const title = str(raw.title, 120);
      if (!title) return "entity_card 需要 title";
      const fields = (Array.isArray(raw.fields) ? raw.fields : [])
        .slice(0, 12)
        .map((x) => {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const label = str(o.label, 40);
          const value = str(o.value, 200);
          return label && value ? { label, value } : null;
        })
        .filter((x): x is EntityCardField => !!x);
      const buttons = (Array.isArray(raw.buttons) ? raw.buttons : [])
        .slice(0, 6)
        .map((x): EntityCardButton | null => {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const label = str(o.label, 36);
          const href = safeHref(o.href);
          const reply = str(o.reply, 240);
          if (!label || (!href && !reply)) return null;
          return { label, href, reply, variant: o.variant === "default" ? "default" : "outline" };
        })
        .filter((x): x is EntityCardButton => !!x);
      return {
        kind,
        id,
        entity,
        title,
        subtitle: str(raw.subtitle, 160),
        avatarUrl: normalizeAvatarUrl(str(raw.avatarUrl, 500)) ?? undefined,
        grade: normalizeGrade(str(raw.grade, 10)),
        star: typeof raw.star === "number" ? Math.max(0, Math.min(5, Math.round(raw.star))) : undefined,
        badges: (Array.isArray(raw.badges) ? raw.badges : []).slice(0, 6).map((b) => str(b, 30)).filter((b): b is string => !!b),
        fields,
        buttons,
      };
    }

    case "multi_choice": {
      const options = (Array.isArray(raw.options) ? raw.options : [])
        .slice(0, 12)
        .map((x): MultiChoiceOption | null => {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const label = str(o.label, 80);
          const reply = str(o.reply ?? o.label, 240);
          if (!label || !reply) return null;
          return {
            label,
            detail: str(o.detail, 120),
            tag: str(o.tag, 24),
            recommended: o.recommended === true,
            reply,
          };
        })
        .filter((x): x is MultiChoiceOption => !!x);
      if (!options.length) return "multi_choice 的 options 不能为空";
      return {
        kind,
        id,
        question: str(raw.question ?? raw.title, 140) ?? "请选择",
        subtitle: str(raw.subtitle, 160),
        mode: raw.mode === "multi" ? "multi" : "single",
        options,
        submitLabel: str(raw.submitLabel, 30),
      };
    }

    case "compare_card": {
      const columns = (Array.isArray(raw.columns) ? raw.columns : [])
        .slice(0, 4)
        .map((x): CompareColumn | null => {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const title = str(o.title, 80);
          if (!title) return null;
          const metrics = (Array.isArray(o.metrics) ? o.metrics : [])
            .slice(0, 10)
            .map((m) => {
              const mo = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
              const label = str(mo.label, 40);
              const value = str(mo.value, 120);
              return label && value ? { label, value } : null;
            })
            .filter((m): m is { label: string; value: string } => !!m);
          return {
            title,
            subtitle: str(o.subtitle, 100),
            badge: str(o.badge, 30),
            recommended: o.recommended === true,
            metrics,
            actionLabel: str(o.actionLabel, 36),
            actionReply: str(o.actionReply, 240),
          };
        })
        .filter((x): x is CompareColumn => !!x);
      if (columns.length < 2) return "compare_card 至少需要 2 列对比项";
      return {
        kind,
        id,
        title: str(raw.title, 80) ?? "方案对比",
        subtitle: str(raw.subtitle, 160),
        columns,
      };
    }

    case "avatar_card": {
      const target = raw.target === "user" ? "user" : "customer";
      const targetName = str(raw.targetName ?? raw.title, 100);
      if (!targetName) return "avatar_card 需要 targetName";
      if (target === "customer" && !str(raw.targetId, 60)) return "设置客户头像需要 targetId（customerId）";
      return {
        kind,
        id,
        target,
        targetId: str(raw.targetId, 60),
        targetName,
        currentAvatarUrl: normalizeAvatarUrl(str(raw.currentAvatarUrl, 500)),
        suggestedAvatarUrl: normalizeAvatarUrl(str(raw.suggestedAvatarUrl, 500)),
        title: str(raw.title, 80),
      };
    }

    case "lead_rules_card": {
      return {
        kind,
        id,
        title: str(raw.title, 80) ?? "线索入池范围与条件配置",
        subtitle: str(raw.subtitle, 160),
        rules: normalizeLeadIntakeRules(raw.rules),
      };
    }

    case "scorecard": {
      const title = str(raw.title, 100);
      if (!title) return "scorecard 需要 title";
      const maxScore = Math.max(10, Math.min(1000, Number(raw.maxScore) || 100));
      const score = Math.max(0, Math.min(maxScore, Math.round(Number(raw.score) || 0)));
      const dimensions = (Array.isArray(raw.dimensions) ? raw.dimensions : [])
        .slice(0, 8)
        .map((x): ScorecardDimension | null => {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const label = str(o.label, 40);
          if (!label) return null;
          const max = Math.max(1, Math.min(1000, Number(o.max) || 100));
          return {
            label,
            score: Math.max(0, Math.min(max, Math.round(Number(o.score) || 0))),
            max,
            note: str(o.note, 100),
          };
        })
        .filter((x): x is ScorecardDimension => !!x);
      return {
        kind,
        id,
        title,
        subtitle: str(raw.subtitle, 160),
        score,
        maxScore,
        verdict: str(raw.verdict, 120),
        customerId: str(raw.customerId, 60),
        customerName: str(raw.customerName, 100),
        recommendedGrade: normalizeGrade(str(raw.recommendedGrade, 10)),
        dimensions,
        risks: (Array.isArray(raw.risks) ? raw.risks : []).slice(0, 6).map((r) => str(r, 120)).filter((r): r is string => !!r),
        highlights: (Array.isArray(raw.highlights) ? raw.highlights : []).slice(0, 6).map((h) => str(h, 120)).filter((h): h is string => !!h),
      };
    }

    case "action_grid": {
      const items = (Array.isArray(raw.items) ? raw.items : [])
        .slice(0, 8)
        .map((x): ActionGridItem | null => {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const title = str(o.title, 60);
          const href = safeHref(o.href);
          const reply = str(o.reply, 240);
          if (!title || (!href && !reply)) return null;
          return { title, description: str(o.description, 100), badge: str(o.badge, 24), href, reply };
        })
        .filter((x): x is ActionGridItem => !!x);
      if (!items.length) return "action_grid 的 items 不能为空";
      return {
        kind,
        id,
        title: str(raw.title, 80) ?? "快捷操作",
        subtitle: str(raw.subtitle, 160),
        items,
      };
    }
  }
}

/** 压缩成历史对话文本，让 AI 下一轮记得展示了什么交互卡片 */
export function richCardSummary(card: RichCard): string {
  switch (card.kind) {
    case "grade_picker":
      return `（展示了客户 S/A/B/C/D 评定卡「${card.title}」：${card.items.map((i) => `${i.name}${i.recommendedGrade ? ` 推荐 ${i.recommendedGrade}` : ""}`).join("、")}）`;
    case "task_plan":
      return `（任务计划「${card.title}」：${card.steps.map((s) => `[${s.status}] ${s.title}`).join("；")}）`;
    case "select_list":
      return `（展示了可勾选列表「${card.title}」共 ${card.items.length} 项）`;
    case "batch_preview":
      return `（展示了批量建档预览卡「${card.title}」共 ${card.items.length} 条）`;
    case "entity_card":
      return `（展示了档案卡「${card.title}」）`;
    case "multi_choice":
      return `（展示了选择卡「${card.question}」：${card.options.map((o) => o.label).join(" / ")}）`;
    case "compare_card":
      return `（展示了对比卡「${card.title}」：${card.columns.map((c) => c.title).join(" vs ")}）`;
    case "avatar_card":
      return `（展示了头像设置卡：${card.targetName}）`;
    case "lead_rules_card":
      return `（展示了线索入池条件配置卡「${card.title}」）`;
    case "scorecard":
      return `（展示了评分卡「${card.title}」：${card.score}/${card.maxScore ?? 100}${card.recommendedGrade ? `，推荐 ${card.recommendedGrade} 级` : ""}）`;
    case "action_grid":
      return `（展示了快捷操作卡「${card.title}」：${card.items.map((i) => i.title).join("、")}）`;
  }
}
