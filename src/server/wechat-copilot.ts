import "server-only";
import { prisma } from "@/server/db";
import { aiConfigured, aiJson, clip } from "@/server/ai";
import { can, getCurrentUser } from "@/server/auth";
import { checkApiRateLimit } from "@/server/api-tokens";
import { runnerAuth } from "@/server/matrix";
import { ensureWxAccount, matchWechatCustomer } from "@/server/wechat";
import { loadWorkerUserScope, scopeHasPerm, scopeOwns, type WorkerUserScope } from "@/server/whatsapp/autopilot-context";
import { countryName, formatDate, formatMoney } from "@/lib/crm";
import { orderStatus, quotationStatus } from "@/lib/docs";
import { shipmentStatus } from "@/lib/shipping";
import {
  cleanWechatPeerTitle,
  CopilotMessageSchema,
  CopilotSuggestRequestSchema,
  extractCopilotSearchTerms,
  normalizeCopilotSuggestions,
  type CopilotCustomerCard,
  type CopilotSuggestRequest,
  type CopilotSuggestResponse,
  type RawCopilotSuggestion,
} from "@/lib/wechat-copilot";
import type { LearnedVoiceProfile } from "@/lib/wa-autopilot";

export { cleanWechatPeerTitle, CopilotMessageSchema, CopilotSuggestRequestSchema };

export type CopilotAuthActor = {
  tenantId: string;
  userId: string;
  deviceId: string | null;
  canAi: boolean;
  canWechat: boolean;
};

/** 校验微信副驾请求：支持 cc_pat_ 个人令牌、md_ 桌面设备令牌、或网页 Cookie 会话 */
export async function authWechatCopilotRequest(
  req: Request,
  bucket: "read" | "write" = "read",
): Promise<{ actor: CopilotAuthActor } | { error: Response }> {
  const runner = await runnerAuth(req);
  if (runner?.device) {
    const u = await prisma.user.findUnique({
      where: { id: runner.device.userId },
      select: { isOwner: true, status: true, role: { select: { permissions: true } } },
    });
    if (!u || u.status !== "ACTIVE") {
      return { error: Response.json({ ok: false, error: "设备对应账号已失效" }, { status: 401 }) };
    }
    const perms = new Set(u.role.permissions);
    return {
      actor: {
        tenantId: runner.tenantId,
        userId: runner.device.userId,
        deviceId: runner.device.id,
        canAi: u.isOwner || perms.has("ai.use"),
        canWechat: u.isOwner || perms.has("wechat.use") || perms.has("whatsapp.use"),
      },
    };
  }

  const user = await getCurrentUser();
  if (!user) {
    return {
      error: Response.json(
        { ok: false, error: "未登录或访问令牌无效，请在 CRM「设置 → CLI 与 Agent 接入」生成 cc_pat_ 令牌" },
        { status: 401 },
      ),
    };
  }

  if (user.apiToken) {
    const rl = checkApiRateLimit(user.apiToken.id, bucket);
    if (!rl.ok) {
      return {
        error: Response.json(
          { ok: false, error: `请求过于频繁，请 ${rl.retryAfterSec} 秒后重试`, retryAfterSec: rl.retryAfterSec },
          { status: 429, headers: { "retry-after": String(rl.retryAfterSec) } },
        ),
      };
    }
  }

  return {
    actor: {
      tenantId: user.tenantId,
      userId: user.id,
      deviceId: null,
      canAi: can(user, "ai.use"),
      canWechat: can(user, "wechat.use") || can(user, "whatsapp.use"),
    },
  };
}

const clipLine = (s: string | null | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** 结合业务员权限与微信聊天对象，组装安全的 CRM 业务上下文（绝不暴露内部成本价） */
async function gatherWechatCopilotContext(params: {
  scope: WorkerUserScope;
  peerName: string;
  wechatNo?: string;
  chatTexts: string[];
}): Promise<{
  customerCard: CopilotCustomerCard;
  promptBlock: string;
  crmHistoryTranscript: string;
  dataUsed: string[];
  toneBlock: string;
  forbiddenWords: string[];
}> {
  const { scope, peerName, wechatNo, chatTexts } = params;
  const tz = scope.timezone;
  const dataUsed: string[] = [];
  const sections: string[] = [];
  let crmHistoryTranscript = "";

  const [tenant, wxAccount, autopilotCfg] = await Promise.all([
    prisma.tenant.findUnique({
      where: { id: scope.tenantId },
      select: {
        name: true,
        defaultCurrency: true,
        docCompanyName: true,
        docWebsite: true,
        docQuotationTerms: true,
        quotationValidDays: true,
      },
    }),
    ensureWxAccount(scope.tenantId, scope.id),
    prisma.waAutopilotConfig.findUnique({
      where: { userId: scope.id },
      select: { toneMode: true, toneCustomRules: true, toneForbiddenWords: true, learnedStyle: true },
    }),
  ]);

  if (tenant) {
    const companyLines = [
      `我方公司：${tenant.docCompanyName || tenant.name}`,
      `业务员：${scope.name}`,
      tenant.docWebsite && `官网：${tenant.docWebsite}`,
      `默认币种：${tenant.defaultCurrency}，报价默认有效期：${tenant.quotationValidDays} 天`,
      tenant.docQuotationTerms && `默认贸易条款：${clipLine(tenant.docQuotationTerms, 200)}`,
    ].filter(Boolean);
    sections.push(`【我方企业信息】\n${companyLines.join("\n")}`);
    dataUsed.push("企业资料");
  }

  // 匹配 CRM 客户：优先 WxChat 已关联 -> 精确 matchWechatCustomer -> 可见客户模糊匹配
  let customerId: string | null = null;
  if (peerName || wechatNo) {
    const orConds: Record<string, unknown>[] = [];
    if (wechatNo) orConds.push({ wechatNo: { equals: wechatNo, mode: "insensitive" } });
    if (peerName) {
      orConds.push({ remark: { equals: peerName, mode: "insensitive" } });
      orConds.push({ name: { equals: peerName, mode: "insensitive" } });
    }
    const existingWxChat = orConds.length
      ? await prisma.wxChat.findFirst({
          where: { accountId: wxAccount.id, tenantId: scope.tenantId, OR: orConds },
          orderBy: { lastMessageAt: "desc" },
          select: { id: true, customerId: true },
        })
      : null;

    // 若 CRM 库里已有该微信/群聊的历史归档消息，自动加载近 20 条作为长期历史补充
    if (existingWxChat) {
      const dbMsgs = await prisma.wxMessage.findMany({
        where: { tenantId: scope.tenantId, chatId: existingWxChat.id },
        orderBy: { timestamp: "desc" },
        take: 20,
        select: { fromMe: true, senderName: true, body: true },
      });
      if (dbMsgs.length > 0) {
        crmHistoryTranscript = [...dbMsgs]
          .reverse()
          .map((m) => `${m.fromMe ? "我方" : m.senderName || "对方"}: ${clipLine(m.body, 220)}`)
          .join("\n");
        dataUsed.push(`CRM 历史聊天 (${dbMsgs.length}条)`);
      }
    }

    if (existingWxChat?.customerId) {
      customerId = existingWxChat.customerId;
    } else {
      const exact = await matchWechatCustomer(
        scope.tenantId,
        { wechatNo, remark: peerName, name: peerName },
        wxAccount.remarkPrefix,
      );
      if (exact?.customerId) {
        customerId = exact.customerId;
      } else if (peerName.length >= 2 && scopeHasPerm(scope, "customer.view")) {
        const cleanPeer = peerName.replace(/^(?:客户[-_：:\s]*|\[客户\]\s*)/i, "").trim();
        const ownerFilter = scope.ownerIds ? { ownerId: { in: scope.ownerIds } } : {};
        if (cleanPeer.length >= 2) {
          const fuzzyContact = await prisma.contact.findFirst({
            where: {
              tenantId: scope.tenantId,
              customer: ownerFilter,
              OR: [
                { name: { contains: cleanPeer, mode: "insensitive" } },
                { nickname: { contains: cleanPeer, mode: "insensitive" } },
                { wechat: { contains: cleanPeer, mode: "insensitive" } },
              ],
            },
            select: { customerId: true },
          });
          if (fuzzyContact) {
            customerId = fuzzyContact.customerId;
          } else {
            const fuzzyCustomer = await prisma.customer.findFirst({
              where: { tenantId: scope.tenantId, ...ownerFilter, name: { contains: cleanPeer, mode: "insensitive" } },
              orderBy: { updatedAt: "desc" },
              select: { id: true },
            });
            customerId = fuzzyCustomer?.id ?? null;
          }
        }
      }
    }
  }

  let customer: {
    id: string;
    name: string;
    country: string | null;
    grade: string | null;
    tags: string[];
    mainProducts: string | null;
    remark: string | null;
    ownerId: string | null;
    status: { name: string } | null;
    group: { name: string } | null;
  } | null = null;

  if (customerId && scopeHasPerm(scope, "customer.view")) {
    const found = await prisma.customer.findFirst({
      where: { id: customerId, tenantId: scope.tenantId },
      select: {
        id: true,
        name: true,
        country: true,
        grade: true,
        tags: true,
        mainProducts: true,
        remark: true,
        ownerId: true,
        status: { select: { name: true } },
        group: { select: { name: true } },
      },
    });
    if (found && (found.ownerId ? scopeOwns(scope, found.ownerId) : scopeHasPerm(scope, "pool.view"))) {
      customer = found;
    }
  }

  const resolvedCustomerId = customer?.id ?? null;
  const docOwnerWhere = scope.ownerIds ? { ownerId: { in: scope.ownerIds } } : {};

  const [memories, quotations, orders, shipments] = await Promise.all([
    prisma.aiMemory.findMany({
      where: {
        tenantId: scope.tenantId,
        status: "active",
        OR: [
          { scope: "team", trusted: true },
          { scope: "personal", userId: scope.id },
          ...(resolvedCustomerId ? [{ scope: "customer", customerId: resolvedCustomerId }] : []),
        ],
      },
      orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
      take: 8,
      select: { scope: true, kind: true, title: true, content: true },
    }),
    resolvedCustomerId && scopeHasPerm(scope, "quotation.view")
      ? prisma.quotation.findMany({
          where: { tenantId: scope.tenantId, customerId: resolvedCustomerId, ...docOwnerWhere },
          orderBy: { quoteDate: "desc" },
          take: 3,
          include: { items: { orderBy: { sort: "asc" }, take: 5, select: { sku: true, name: true, quantity: true, unit: true, unitPrice: true } } },
        })
      : Promise.resolve([]),
    resolvedCustomerId && scopeHasPerm(scope, "order.view")
      ? prisma.order.findMany({
          where: { tenantId: scope.tenantId, customerId: resolvedCustomerId, ...docOwnerWhere },
          orderBy: { orderDate: "desc" },
          take: 3,
          include: {
            items: { orderBy: { sort: "asc" }, take: 5, select: { sku: true, name: true, quantity: true, unit: true } },
            payments: { select: { amount: true, fee: true, feeAbsorbed: true } },
          },
        })
      : Promise.resolve([]),
    resolvedCustomerId && scopeHasPerm(scope, "order.view")
      ? prisma.shipment.findMany({
          where: { tenantId: scope.tenantId, customerId: resolvedCustomerId },
          orderBy: { updatedAt: "desc" },
          take: 3,
          select: { no: true, status: true, mode: true, carrier: true, trackingNo: true, blNo: true, etd: true, eta: true },
        })
      : Promise.resolve([]),
  ]);

  let customerCard: CopilotCustomerCard = { matched: false };

  if (customer) {
    const cCountry = customer.country ? countryName(customer.country) : undefined;
    const summaryParts = [
      cCountry,
      customer.grade ? `${customer.grade}级` : null,
      customer.status?.name,
      quotations.length ? `近${quotations.length}份报价` : null,
      orders.length ? `${orders.length}笔订单` : null,
    ].filter(Boolean);

    customerCard = {
      matched: true,
      id: customer.id,
      name: customer.name,
      country: cCountry,
      grade: customer.grade ?? undefined,
      status: customer.status?.name ?? undefined,
      summary: summaryParts.join(" · ") || undefined,
      crmPath: `/customers/${customer.id}`,
    };

    const cLines = [
      `客户公司：${customer.name}${customer.grade ? `（${customer.grade}级）` : ""}`,
      cCountry && `国家/地区：${cCountry}`,
      customer.status?.name && `状态：${customer.status.name}`,
      customer.group?.name && `分组：${customer.group.name}`,
      customer.tags.length > 0 && `标签：${customer.tags.join("、")}`,
      customer.mainProducts && `关注/主营产品：${customer.mainProducts}`,
      customer.remark && `备注：${clipLine(customer.remark, 200)}`,
    ].filter(Boolean);
    sections.push(`【CRM 客户档案】\n${cLines.join("\n")}`);
    dataUsed.push(`客户：${customer.name}`);
  }

  if (memories.length > 0) {
    sections.push(
      `【AI 记忆与业务规则】\n${memories.map((m) => `- [${m.scope}] ${m.title}：${clipLine(m.content, 140)}`).join("\n")}`,
    );
    dataUsed.push(`${memories.length} 条 AI 记忆`);
  }

  if (quotations.length > 0) {
    const qLines = quotations.map((q) => {
      const itemsStr = q.items.map((it) => `${it.sku ? `${it.sku} ` : ""}${it.name}×${it.quantity}${it.unit}@${it.unitPrice}`).join("; ");
      return `- ${q.no} | 状态:${quotationStatus(q.status).label} | 合计:${formatMoney(q.total.toString(), q.currency)} ${q.tradeTerm ?? ""} | 有效期:${q.validUntil ? formatDate(q.validUntil, tz) : "未设"} | 明细:${clipLine(itemsStr, 160)}`;
    });
    sections.push(`【客户近期报价单】\n${qLines.join("\n")}`);
    dataUsed.push(`报价单 ${quotations[0].no}`);
  }

  if (orders.length > 0) {
    const oLines = orders.map((o) => {
      const settled = o.payments.reduce((sum, p) => sum + Number(p.amount) + (p.feeAbsorbed && p.fee ? Number(p.fee) : 0), 0);
      const unpaid = Math.max(0, Number(o.total) - settled);
      return `- ${o.no} | 状态:${orderStatus(o.status).label} | 总额:${formatMoney(o.total.toString(), o.currency)} | 未收:${formatMoney(unpaid.toFixed(2), o.currency)} | 交期:${o.deliveryDate ? formatDate(o.deliveryDate, tz) : "未设"}`;
    });
    sections.push(`【客户近期订单】\n${oLines.join("\n")}`);
    dataUsed.push(`订单 ${orders[0].no}`);
  }

  if (shipments.length > 0) {
    const sLines = shipments.map(
      (s) =>
        `- ${s.no} | ${shipmentStatus(s.status).label} | ${s.mode}${s.carrier ? `/${s.carrier}` : ""}${s.trackingNo ? ` | 单号:${s.trackingNo}` : ""}${s.blNo ? ` | 提单:${s.blNo}` : ""}${s.eta ? ` | ETA:${formatDate(s.eta, tz)}` : ""}`,
    );
    sections.push(`【客户物流发货】\n${sLines.join("\n")}`);
    dataUsed.push(`物流 ${shipments[0].no}`);
  }

  // 在售产品检索（严禁读取/输出 costPrice）
  if (scopeHasPerm(scope, "product.view")) {
    const terms = extractCopilotSearchTerms(chatTexts);
    const matchedProducts = terms.length
      ? await prisma.product.findMany({
          where: {
            tenantId: scope.tenantId,
            status: "ACTIVE",
            OR: terms.flatMap((t) => [
              { sku: { contains: t, mode: "insensitive" as const } },
              { model: { contains: t, mode: "insensitive" as const } },
              { name: { contains: t, mode: "insensitive" as const } },
              { nameEn: { contains: t, mode: "insensitive" as const } },
              { spec: { contains: t, mode: "insensitive" as const } },
              { keywords: { contains: t, mode: "insensitive" as const } },
            ]),
          },
          orderBy: { updatedAt: "desc" },
          take: 6,
          select: {
            sku: true,
            name: true,
            nameEn: true,
            model: true,
            spec: true,
            unit: true,
            price: true,
            currency: true,
            moq: true,
            cartonQty: true,
          },
        })
      : [];

    if (matchedProducts.length > 0) {
      sections.push(
        `【命中在售产品库（严禁编造未列出的价格与型号）】\n${matchedProducts
          .map(
            (p) =>
              `- SKU:${p.sku} | ${p.nameEn || p.name}${p.model ? ` | 型号:${p.model}` : ""}${p.spec ? ` | 规格:${clipLine(p.spec, 80)}` : ""} | 参考价:${Number(p.price) > 0 ? `${formatMoney(p.price.toString(), p.currency)}/${p.unit}` : "待核价"}${p.moq ? ` | MOQ:${p.moq}${p.unit}` : ""}`,
          )
          .join("\n")}`,
      );
      dataUsed.push(`产品库 (${matchedProducts.length}款)`);
    }
  }

  const toneParts: string[] = [];
  const learned = (autopilotCfg?.learnedStyle && typeof autopilotCfg.learnedStyle === "object"
    ? autopilotCfg.learnedStyle
    : null) as LearnedVoiceProfile | null;
  if (learned?.styleInstructions) {
    toneParts.push(`参考业务员平时真实回复口吻：${clipLine(learned.styleInstructions, 280)}`);
  }
  if (autopilotCfg?.toneCustomRules?.trim()) {
    toneParts.push(`业务员自定义口吻规则：${clipLine(autopilotCfg.toneCustomRules, 240)}`);
  }

  return {
    customerCard,
    promptBlock: sections.join("\n\n"),
    crmHistoryTranscript,
    dataUsed,
    toneBlock: toneParts.join("\n"),
    forbiddenWords: autopilotCfg?.toneForbiddenWords ?? [],
  };
}

type RawAiCopilotJson = {
  intent?: string;
  stage?: string;
  summaryZh?: string;
  memorySummary?: string | null;
  customerLang?: string;
  riskAlert?: string | null;
  suggestions?: RawCopilotSuggestion[];
};

/** 微信悬浮窗实时 AI 副驾：分析聊天上下文 + CRM 客户/单据/产品库，返回 3 条差异化一键可用回复 */
export async function generateWechatCopilotSuggestions(params: {
  actor: CopilotAuthActor;
  input: CopilotSuggestRequest;
}): Promise<CopilotSuggestResponse> {
  if (!aiConfigured()) {
    throw new Error("CRM 服务器尚未配置 AI_API_KEY，请联系管理员配置或在插件设置中切换直连大模型模式");
  }

  const scope = await loadWorkerUserScope(params.actor.userId);
  if (!scope) {
    throw new Error("无法加载业务员账号信息");
  }

  const { title: cleanPeer, inferredGroup } = cleanWechatPeerTitle(params.input.peerName);
  const isGroup = params.input.isGroup ?? inferredGroup;
  const messages = params.input.messages.slice(-40);
  const chatTexts = messages.map((m) => m.text);

  const includeCrm = params.input.includeCrmContext !== false;
  const crmCtx = includeCrm
    ? await gatherWechatCopilotContext({
        scope,
        peerName: cleanPeer,
        wechatNo: params.input.wechatNo,
        chatTexts: [...chatTexts, params.input.conversationSummary ?? "", params.input.instruction ?? ""].filter(Boolean),
      })
    : {
        customerCard: { matched: false } as CopilotCustomerCard,
        promptBlock: "",
        crmHistoryTranscript: "",
        dataUsed: [] as string[],
        toneBlock: "",
        forbiddenWords: [] as string[],
      };

  const transcript = messages.length
    ? messages
        .map((m) => {
          const who = m.sender === "me" ? "我方" : m.sender === "system" ? "系统提示" : m.senderName || "客户";
          return `${who}: ${m.text}`;
        })
        .join("\n")
    : "（当前聊天区暂无文字记录，可能是刚开启对话或仅含图片）";

  const toneHintMap: Record<string, string> = {
    balanced: "3 条候选分别覆盖：①专业推进（推荐）、②亲切自然、③简短高效。",
    professional: "整体偏正式专业外贸商务风格，条理清晰、促单明确。",
    friendly: "整体偏温暖亲切、拉近关系、口语自然，像老朋友聊天。",
    concise: "整体极度精简，适合微信手机端快速阅读，每条不超过 2～3 句话。",
  };
  const toneHint = toneHintMap[params.input.tone ?? "balanced"] ?? toneHintMap.balanced;

  const langRule =
    params.input.replyLanguage && params.input.replyLanguage !== "auto"
      ? `回复正文必须使用「${params.input.replyLanguage}」。`
      : "回复正文自动跟随客户最近使用的语言（客户说英文回英文，说中文回中文，说西语/法语/阿语/俄语则对应回复）；若尚无客户消息，根据客户国家/备注判断，外贸客户默认英文或中文自然开场。";

  const systemPrompt = [
    `你是「车车外贸 CRM」内置的微信实时聊天 AI 副驾，专门辅佐外贸业务员「${scope.name}」在微信中高效专业地回复客户。`,
    "核心要求：",
    "1. 只输出可直接粘贴到微信输入框发送的自然聊天正文，绝不带邮件抬头（如 Dear Sir/Madam）或邮件落款，不暴露自己是 AI。",
    "2. 严格基于 CRM 真实数据回复；遇到 CRM 中没有的具体价格、库存、交期、运费、银行账号，严禁编造，需要业务员补充的地方用 [待填:xxx] 标出。",
    `3. ${langRule}`,
    `4. ${toneHint}`,
    "5. 如果回复正文是外文，必须提供准确的简体中文 translationZh，方便业务员一键确认含义；如果正文已是中文，translationZh 设为 null。",
    "6. 始终输出唯一一个合法 JSON 对象，不要附加 markdown 代码块或任何解释文字。",
    crmCtx.toneBlock,
    crmCtx.forbiddenWords.length ? `严禁出现以下词汇：${crmCtx.forbiddenWords.join("、")}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = [
    `当前微信会话对象：${cleanPeer || "未知联系人"}${isGroup ? "（群聊，请注意区分不同发言人角色与诉求）" : "（单聊）"}`,
    crmCtx.promptBlock ? `===== CRM 实时关联数据 =====\n${clip(crmCtx.promptBlock, 6000)}` : "",
    params.input.conversationSummary?.trim()
      ? `===== 本会话早期长期记忆摘要（跨屏沉淀，请与最新对话结合理解） =====\n${clip(params.input.conversationSummary, 1600)}`
      : "",
    crmCtx.crmHistoryTranscript
      ? `===== CRM 历史已归档微信记录（参考背景） =====\n${clip(crmCtx.crmHistoryTranscript, 2200)}`
      : "",
    `===== 当前微信连续上下文（含已保存的历史拼接，按时间从旧到新） =====\n${clip(transcript, 6000)}`,
    params.input.instruction?.trim()
      ? `===== 业务员本轮特别要求 / 回复要点（优先满足） =====\n${params.input.instruction.trim()}`
      : "",
    `请输出如下 JSON：
{
  "intent": "询盘 | 询价议价 | 样品打样 | 交期催单 | 物流查询 | 付款确认 | 售后投诉 | 日常沟通 | 其他",
  "stage": "破冰 | 需求澄清 | 报价谈判 | 促单成交 | 履约售后",
  "summaryZh": "用简体中文 1 句话概括当前对话焦点或对方最新诉求（不超过 45 字）",
  "memorySummary": "把早期记忆与本轮新对话合并浓缩为 1 段长期备忘（简体中文，≤160字，保留关键人名/型号/数量/报价/约定交期/未决事项，便于群聊或数天后无缝衔接）",
  "customerLang": "zh | en | es | fr | de | ar | ru | ja | ko | other",
  "riskAlert": "仅当涉及压价红线/改收款账号/索赔投诉/高风险承诺时给一句简短中文警示，否则为 null",
  "suggestions": [
    {
      "label": "专业推进",
      "tag": "推荐",
      "text": "可直接发送的微信回复正文",
      "translationZh": "若正文为外文则给精准简体中文翻译，中文正文则为 null",
      "strategy": "15字以内说明这条回复的目的"
    },
    {
      "label": "友好亲切",
      "tag": "自然",
      "text": "...",
      "translationZh": null,
      "strategy": "..."
    },
    {
      "label": "简短高效",
      "tag": "快回",
      "text": "...",
      "translationZh": null,
      "strategy": "..."
    }
  ]
}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const raw = await aiJson<RawAiCopilotJson>({
    system: systemPrompt,
    messages: [{ role: "user", content: userPrompt }],
    maxTokens: 2000,
    temperature: 0.4,
    timeoutMs: 35_000,
  });

  const suggestions = normalizeCopilotSuggestions(raw.suggestions, crmCtx.forbiddenWords);
  if (suggestions.length === 0) {
    throw new Error("AI 未生成可用回复建议，请稍后重试");
  }

  const memorySummary = raw.memorySummary && String(raw.memorySummary).trim()
    ? String(raw.memorySummary).trim().slice(0, 320)
    : undefined;

  return {
    ok: true,
    customer: crmCtx.customerCard,
    analysis: {
      intent: String(raw.intent ?? "日常沟通").trim().slice(0, 24) || "日常沟通",
      stage: String(raw.stage ?? "需求澄清").trim().slice(0, 24) || "需求澄清",
      summaryZh: String(raw.summaryZh ?? "").trim().slice(0, 120) || "已读取当前对话上下文",
      customerLang: String(raw.customerLang ?? "auto").trim().slice(0, 16) || "auto",
      riskAlert: raw.riskAlert && String(raw.riskAlert).trim() ? String(raw.riskAlert).trim().slice(0, 120) : null,
      dataUsed: crmCtx.dataUsed,
    },
    memorySummary,
    suggestions,
    generatedAt: new Date().toISOString(),
  };
}
