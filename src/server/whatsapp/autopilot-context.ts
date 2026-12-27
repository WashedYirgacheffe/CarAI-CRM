import "server-only";
import { prisma } from "@/server/db";
import { countryName, formatDate, formatDateTime, formatMoney } from "@/lib/crm";
import { orderStatus, quotationStatus } from "@/lib/docs";
import { shipmentStatus } from "@/lib/shipping";
import { fileCategoryLabel } from "@/lib/files";
import type { DataReadRecord } from "@/lib/wa-autopilot";

export type WorkerUserScope = {
  id: string;
  tenantId: string;
  name: string;
  departmentId: string | null;
  timezone: string;
  isOwner: boolean;
  permissions: Set<string>;
  dataScope: string;
  ownerIds: string[] | null;
};

/** 在 worker 进程内解析用户角色权限与数据范围（不依赖 Next.js headers / React cache） */
export async function loadWorkerUserScope(userId: string): Promise<WorkerUserScope | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      tenantId: true,
      name: true,
      status: true,
      isOwner: true,
      departmentId: true,
      tenant: { select: { timezone: true } },
      role: { select: { permissions: true, dataScope: true } },
    },
  });
  if (!user || user.status !== "ACTIVE") return null;

  let ownerIds: string[] | null = null;
  if (!user.isOwner && user.role.dataScope !== "ALL") {
    if (user.role.dataScope === "SELF" || !user.departmentId) {
      ownerIds = [user.id];
    } else {
      const depts = await prisma.department.findMany({
        where: { tenantId: user.tenantId },
        select: { id: true, parentId: true },
      });
      const deptIds = new Set([user.departmentId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const d of depts) {
          if (d.parentId && deptIds.has(d.parentId) && !deptIds.has(d.id)) {
            deptIds.add(d.id);
            grew = true;
          }
        }
      }
      const members = await prisma.user.findMany({
        where: { tenantId: user.tenantId, departmentId: { in: [...deptIds] } },
        select: { id: true },
      });
      ownerIds = [...new Set([user.id, ...members.map((m) => m.id)])];
    }
  }

  return {
    id: user.id,
    tenantId: user.tenantId,
    name: user.name,
    departmentId: user.departmentId,
    timezone: user.tenant.timezone || "Asia/Shanghai",
    isOwner: user.isOwner,
    permissions: new Set(user.role.permissions),
    dataScope: user.isOwner ? "ALL" : user.role.dataScope,
    ownerIds,
  };
}

export function scopeHasPerm(scope: WorkerUserScope, perm: string) {
  return scope.isOwner || scope.permissions.has(perm);
}

export function scopeOwns(scope: WorkerUserScope, ownerId: string | null | undefined) {
  if (!ownerId) return false;
  return scope.ownerIds === null || scope.ownerIds.includes(ownerId);
}

/** 从最近客户消息中提取用于检索产品库的关键词（SKU/型号/英文词/中文词） */
function extractProductSearchTerms(texts: string[]): string[] {
  const joined = texts.join(" ").slice(0, 1200);
  const stop = new Set([
    "hello", "thanks", "thank", "please", "price", "quote", "quotation", "order", "shipping", "delivery", "sample",
    "model", "product", "products", "need", "want", "check", "send", "about", "with", "from", "this", "that", "have",
    "your", "what", "when", "where", "could", "would", "good", "morning", "afternoon", "evening", "friend", "dear",
  ]);
  const tokens = joined.match(/[A-Za-z0-9][A-Za-z0-9._-]{2,24}|[\u4e00-\u9fa5]{2,8}/g) ?? [];
  const out: string[] = [];
  for (const raw of tokens) {
    const t = raw.trim();
    const low = t.toLowerCase();
    if (stop.has(low) || /^\d{1,3}$/.test(t)) continue;
    if (!out.some((x) => x.toLowerCase() === low)) out.push(t);
    if (out.length >= 8) break;
  }
  return out;
}

export type AutopilotGroundedContext = {
  promptBlock: string;
  dataReads: DataReadRecord[];
  /** 以下为严格校验过的可推送实体白名单（供实验室进阶功能做服务端强校验） */
  eligibleProductIds: Set<string>;
  eligibleQuotationIds: Set<string>;
  eligibleFileIds: Set<string>;
  customerCanEdit: boolean;
  customerId: string | null;
  customerName: string | null;
  transcript: { id: string; fromMe: boolean; sendSource: string; body: string; type: string; timestamp: Date }[];
  openTaskTitles: string[];
};

const clipText = (s: string | null | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/**
 * 组装面向单次 AI 托管决策的完整 CRM 数据库上下文，并同步生成可审计的 `dataReads` 读取清单。
 * 安全约束：
 * - 严格按 tenantId 和用户权限过滤；
 * - 绝对不向对外回复上下文暴露产品内部成本价（costPrice）和运费成本（freight）。
 */
export async function gatherAutopilotContext(params: {
  scope: WorkerUserScope;
  chatId: string;
  accountId: string;
  labAllowedFileCategories: string[];
  includeFiles: boolean;
  incomingTexts: string[];
}): Promise<AutopilotGroundedContext | null> {
  const { scope, chatId, accountId, labAllowedFileCategories, includeFiles, incomingTexts } = params;
  const tz = scope.timezone;
  const dataReads: DataReadRecord[] = [];
  const sections: string[] = [];

  const [tenant, chat, rawMessages] = await Promise.all([
    prisma.tenant.findUnique({
      where: { id: scope.tenantId },
      select: {
        name: true,
        defaultCurrency: true,
        docCompanyName: true,
        docAddress: true,
        docPhone: true,
        docEmail: true,
        docWebsite: true,
        docQuotationTerms: true,
        quotationValidDays: true,
      },
    }),
    prisma.waChat.findFirst({
      where: { id: chatId, tenantId: scope.tenantId, accountId },
      include: {
        customer: {
          include: {
            status: { select: { name: true } },
            group: { select: { name: true } },
            owner: { select: { id: true, name: true } },
          },
        },
        contact: true,
      },
    }),
    prisma.waMessage.findMany({
      where: { tenantId: scope.tenantId, chatId, hiddenAt: null },
      orderBy: { timestamp: "desc" },
      take: 25,
      select: { id: true, fromMe: true, sendSource: true, body: true, type: true, timestamp: true },
    }),
  ]);
  if (!chat || !tenant) return null;

  const transcript = rawMessages.reverse();
  dataReads.push({
    source: "messages",
    label: "WhatsApp 聊天上下文",
    count: transcript.length,
    summary: `读取最近 ${transcript.length} 条对话消息`,
  });

  // 1. 企业基础资料
  const companyLines = [
    `公司名：${tenant.docCompanyName || tenant.name}`,
    tenant.docWebsite && `官网：${tenant.docWebsite}`,
    tenant.docEmail && `邮箱：${tenant.docEmail}`,
    tenant.docPhone && `电话：${tenant.docPhone}`,
    `默认币种：${tenant.defaultCurrency}，报价默认有效期：${tenant.quotationValidDays} 天`,
    tenant.docQuotationTerms && `默认报价条款：${clipText(tenant.docQuotationTerms, 240)}`,
  ].filter(Boolean);
  sections.push(`【我方企业信息】\n${companyLines.join("\n")}`);
  dataReads.push({
    source: "company",
    label: "企业抬头与贸易设置",
    count: 1,
    summary: tenant.docCompanyName || tenant.name,
  });

  // 校验该会话关联客户是否在用户可见范围内
  let customer = chat.customer;
  let customerCanEdit = false;
  if (customer) {
    const canView =
      scopeHasPerm(scope, "customer.view") &&
      (customer.ownerId ? scopeOwns(scope, customer.ownerId) : scopeHasPerm(scope, "pool.view"));
    if (!canView) {
      customer = null;
    } else {
      customerCanEdit =
        scopeHasPerm(scope, "customer.edit") &&
        (customer.ownerId ? scopeOwns(scope, customer.ownerId) : false);
    }
  }
  const customerId = customer?.id ?? null;

  const eligibleProductIds = new Set<string>();
  const eligibleQuotationIds = new Set<string>();
  const eligibleFileIds = new Set<string>();

  // 2. 客户档案 & 联系人 & 往来单据
  const docOwnerWhere = scope.ownerIds ? { ownerId: { in: scope.ownerIds } } : {};
  const [contacts, memories, quotations, orders, shipments, activities, openTasks, mails, files] = await Promise.all([
    customerId
      ? prisma.contact.findMany({
          where: { tenantId: scope.tenantId, customerId },
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          take: 8,
        })
      : Promise.resolve([]),
    prisma.aiMemory.findMany({
      where: {
        tenantId: scope.tenantId,
        status: "active",
        OR: [
          { scope: "team", trusted: true },
          { scope: "personal", userId: scope.id },
          ...(customerId ? [{ scope: "customer", customerId }] : []),
        ],
      },
      orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
      take: 15,
      select: { id: true, scope: true, kind: true, title: true, content: true, trusted: true },
    }),
    customerId && scopeHasPerm(scope, "quotation.view")
      ? prisma.quotation.findMany({
          where: { tenantId: scope.tenantId, customerId, ...docOwnerWhere },
          orderBy: { quoteDate: "desc" },
          take: 5,
          include: { items: { orderBy: { sort: "asc" }, take: 8, select: { sku: true, name: true, quantity: true, unit: true, unitPrice: true } } },
        })
      : Promise.resolve([]),
    customerId && scopeHasPerm(scope, "order.view")
      ? prisma.order.findMany({
          where: { tenantId: scope.tenantId, customerId, ...docOwnerWhere },
          orderBy: { orderDate: "desc" },
          take: 5,
          include: {
            items: { orderBy: { sort: "asc" }, take: 8, select: { sku: true, name: true, quantity: true, unit: true, unitPrice: true } },
            payments: { select: { amount: true, fee: true, feeAbsorbed: true, receivedAt: true } },
          },
        })
      : Promise.resolve([]),
    customerId && scopeHasPerm(scope, "order.view")
      ? prisma.shipment.findMany({
          where: { tenantId: scope.tenantId, customerId },
          orderBy: { updatedAt: "desc" },
          take: 5,
          select: {
            id: true,
            no: true,
            status: true,
            mode: true,
            carrier: true,
            blNo: true,
            trackingNo: true,
            portLoading: true,
            portDischarge: true,
            etd: true,
            eta: true,
            atd: true,
            ata: true,
            deliveredAt: true,
          },
        })
      : Promise.resolve([]),
    customerId
      ? prisma.activity.findMany({
          where: { tenantId: scope.tenantId, customerId },
          orderBy: { createdAt: "desc" },
          take: 6,
          select: { id: true, type: true, method: true, content: true, createdAt: true },
        })
      : Promise.resolve([]),
    prisma.task.findMany({
      where: {
        tenantId: scope.tenantId,
        ownerId: scope.id,
        done: false,
        OR: [{ link: `/whatsapp?chat=${chat.id}` }, ...(customerId ? [{ customerId }] : [])],
      },
      orderBy: { dueAt: "asc" },
      take: 10,
      select: { id: true, title: true, dueAt: true, kind: true, note: true },
    }),
    customerId && scopeHasPerm(scope, "mail.use")
      ? prisma.mailMessage.findMany({
          where: { tenantId: scope.tenantId, customerId, account: { userId: scope.id } },
          orderBy: { date: "desc" },
          take: 3,
          select: { id: true, folder: true, subject: true, aiSummary: true, snippet: true, date: true },
        })
      : Promise.resolve([]),
    customerId && includeFiles && labAllowedFileCategories.length > 0
      ? prisma.crmFile.findMany({
          where: { tenantId: scope.tenantId, customerId, category: { in: labAllowedFileCategories } },
          orderBy: { createdAt: "desc" },
          take: 10,
          select: { id: true, name: true, category: true, mime: true, size: true, note: true },
        })
      : Promise.resolve([]),
  ]);

  if (customer) {
    const cLines = [
      `客户公司：${customer.name}${customer.grade ? `（${customer.grade}级）` : ""}`,
      customer.country && `国家/地区：${countryName(customer.country)}`,
      customer.status?.name && `客户状态：${customer.status.name}`,
      customer.group?.name && `分组：${customer.group.name}`,
      customer.tags.length > 0 && `标签：${customer.tags.join("、")}`,
      customer.mainProducts && `主营产品：${customer.mainProducts}`,
      customer.remark && `备注：${clipText(customer.remark, 240)}`,
    ].filter(Boolean);
    sections.push(`【客户档案】\n${cLines.join("\n")}`);
    dataReads.push({
      source: "customer",
      label: "客户档案",
      count: 1,
      summary: `${customer.name}${customer.grade ? ` (${customer.grade}级)` : ""}${customer.status?.name ? ` · ${customer.status.name}` : ""}`,
      ids: [customer.id],
    });
  } else {
    sections.push(`【客户档案】\n该会话尚未关联 CRM 客户（联系人显示名：${chat.name || "未知"}，号码：${chat.phone ? `+${chat.phone}` : "未知"}）。`);
  }

  if (contacts.length > 0) {
    sections.push(
      `【客户联系人】\n${contacts
        .map((x) => `- ${x.name}${x.nickname ? `(${x.nickname})` : ""}${x.title ? ` / ${x.title}` : ""}${x.email ? ` / ${x.email}` : ""}`)
        .join("\n")}`,
    );
    dataReads.push({
      source: "contacts",
      label: "联系人",
      count: contacts.length,
      summary: contacts.map((x) => x.name).slice(0, 3).join("、"),
      ids: contacts.map((x) => x.id),
    });
  }

  if (memories.length > 0) {
    sections.push(
      `【CRM AI 记忆与业务规则】\n${memories
        .map((m) => `- [${m.scope}/${m.kind}${m.trusted ? "" : "/参考"}] ${m.title}：${clipText(m.content, 160)}`)
        .join("\n")}`,
    );
    dataReads.push({
      source: "memories",
      label: "AI 记忆与规则",
      count: memories.length,
      summary: `命中 ${memories.length} 条记忆（${memories.filter((m) => m.scope === "customer").length} 条客户记忆 / ${memories.filter((m) => m.scope !== "customer").length} 条个人与团队规则）`,
      ids: memories.map((m) => m.id),
    });
  }

  if (quotations.length > 0) {
    const qLines = quotations.map((q) => {
      const shareable = q.approval !== "PENDING" && q.approval !== "REJECTED" && q.status !== "DRAFT" && q.status !== "EXPIRED" && q.status !== "REJECTED";
      if (shareable) eligibleQuotationIds.add(q.id);
      const itemsStr = q.items.map((it) => `${it.sku ? `${it.sku} ` : ""}${it.name}×${it.quantity}${it.unit}@${it.unitPrice}`).join("; ");
      return `- [quotationId=${q.id}] ${q.no} | 状态:${quotationStatus(q.status).label}(审批:${q.approval}) | 合计:${formatMoney(q.total.toString(), q.currency)} ${q.tradeTerm ?? ""} | 有效期:${q.validUntil ? formatDate(q.validUntil, tz) : "未设"} | 可自动推送:${shareable ? "是" : "否"} | 明细:${clipText(itemsStr, 200)}`;
    });
    sections.push(`【该客户报价单】\n${qLines.join("\n")}`);
    dataReads.push({
      source: "quotations",
      label: "客户报价单",
      count: quotations.length,
      summary: quotations.map((q) => `${q.no}(${quotationStatus(q.status).label})`).join("、"),
      ids: quotations.map((q) => q.id),
    });
  }

  if (orders.length > 0) {
    const oLines = orders.map((o) => {
      const settled = o.payments.reduce((sum, p) => sum + Number(p.amount) + (p.feeAbsorbed && p.fee ? Number(p.fee) : 0), 0);
      const unpaid = Math.max(0, Number(o.total) - settled);
      const itemsStr = o.items.map((it) => `${it.sku ? `${it.sku} ` : ""}${it.name}×${it.quantity}${it.unit}`).join("; ");
      return `- ${o.no} | 状态:${orderStatus(o.status).label} | 总额:${formatMoney(o.total.toString(), o.currency)} | 已核销:${formatMoney(settled.toFixed(2), o.currency)} | 剩余应收:${formatMoney(unpaid.toFixed(2), o.currency)} | 交期:${o.deliveryDate ? formatDate(o.deliveryDate, tz) : "未设"} | 明细:${clipText(itemsStr, 180)}`;
    });
    sections.push(`【该客户销售订单与回款】\n${oLines.join("\n")}`);
    dataReads.push({
      source: "orders",
      label: "销售订单与回款",
      count: orders.length,
      summary: orders.map((o) => `${o.no}(${orderStatus(o.status).label})`).join("、"),
      ids: orders.map((o) => o.id),
    });
  }

  if (shipments.length > 0) {
    const sLines = shipments.map(
      (s) =>
        `- ${s.no} | 状态:${shipmentStatus(s.status).label} | 方式:${s.mode}${s.carrier ? ` / ${s.carrier}` : ""}${s.blNo ? ` | 提单:${s.blNo}` : ""}${s.trackingNo ? ` | 快递单号:${s.trackingNo}` : ""}${s.etd ? ` | ETD:${formatDate(s.etd, tz)}` : ""}${s.eta ? ` | ETA:${formatDate(s.eta, tz)}` : ""}${s.deliveredAt ? ` | 签收:${formatDate(s.deliveredAt, tz)}` : ""}`,
    );
    sections.push(`【该客户发货与物流】\n${sLines.join("\n")}`);
    dataReads.push({
      source: "shipments",
      label: "发货物流批次",
      count: shipments.length,
      summary: shipments.map((s) => `${s.no}(${shipmentStatus(s.status).label})`).join("、"),
      ids: shipments.map((s) => s.id),
    });
  }

  if (activities.length > 0) {
    sections.push(
      `【最近跟进动态】\n${activities.map((a) => `- [${formatDateTime(a.createdAt, tz)}] ${clipText(a.content, 160)}`).join("\n")}`,
    );
    dataReads.push({
      source: "activities",
      label: "历史跟进记录",
      count: activities.length,
      summary: `读取最近 ${activities.length} 条客户跟进记录`,
    });
  }

  const openTaskTitles = openTasks.map((t) => t.title);
  if (openTasks.length > 0) {
    sections.push(
      `【当前已有未完成待办（避免重复创建相同待办）】\n${openTasks
        .map((t) => `- ${t.title}（截止 ${formatDateTime(t.dueAt, tz)}${t.note ? `，备注：${clipText(t.note, 80)}` : ""}）`)
        .join("\n")}`,
    );
    dataReads.push({
      source: "tasks",
      label: "已有未完成待办",
      count: openTasks.length,
      summary: `检查 ${openTasks.length} 条已有待办避免重复创建`,
      ids: openTasks.map((t) => t.id),
    });
  }

  if (mails.length > 0) {
    sections.push(
      `【近期往来邮件】\n${mails
        .map((m) => `- [${formatDateTime(m.date, tz)} ${m.folder === "SENT" ? "我发" : "客户来信"}] ${m.subject}：${clipText(m.aiSummary || m.snippet, 120)}`)
        .join("\n")}`,
    );
    dataReads.push({
      source: "mails",
      label: "近期关联邮件",
      count: mails.length,
      summary: `参考 ${mails.length} 封最近往来邮件`,
      ids: mails.map((m) => m.id),
    });
  }

  // 3. 产品库智能检索（按客户提问关键词匹配 + 热门在售产品兜底；严禁读取/输出 costPrice！）
  if (scopeHasPerm(scope, "product.view")) {
    const terms = extractProductSearchTerms(incomingTexts);
    const matched = terms.length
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
          take: 10,
          select: {
            id: true,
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
            cartonSize: true,
            grossWeight: true,
            netWeight: true,
            bullets: true,
          },
        })
      : [];

    const products =
      matched.length >= 4
        ? matched
        : [
            ...matched,
            ...(await prisma.product.findMany({
              where: {
                tenantId: scope.tenantId,
                status: "ACTIVE",
                ...(matched.length ? { id: { notIn: matched.map((p) => p.id) } } : {}),
              },
              orderBy: { updatedAt: "desc" },
              take: Math.max(0, 10 - matched.length),
              select: {
                id: true,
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
                cartonSize: true,
                grossWeight: true,
                netWeight: true,
                bullets: true,
              },
            })),
          ];

    if (products.length > 0) {
      for (const p of products) eligibleProductIds.add(p.id);
      sections.push(
        `【CRM 在售产品库（严禁编造此列表之外的型号与参数）】\n${products
          .map(
            (p) =>
              `- [productId=${p.id}] SKU:${p.sku} | 品名:${p.nameEn || p.name}${p.nameEn && p.name !== p.nameEn ? `(${p.name})` : ""}${p.model ? ` | 型号:${p.model}` : ""}${p.spec ? ` | 规格:${clipText(p.spec, 100)}` : ""} | 参考单价:${Number(p.price) > 0 ? `${formatMoney(p.price.toString(), p.currency)}/${p.unit}` : "未标价"}${p.moq ? ` | MOQ:${p.moq}${p.unit}` : ""}${p.cartonQty ? ` | 装箱:${p.cartonQty}${p.unit}/箱${p.cartonSize ? ` ${p.cartonSize}` : ""}` : ""}`,
          )
          .join("\n")}`,
      );
      dataReads.push({
        source: "products",
        label: "在售产品库",
        count: products.length,
        summary: matched.length
          ? `关键词命中 ${matched.length} 款，共参考 ${products.length} 款在售产品`
          : `参考最新 ${products.length} 款在售产品`,
        ids: products.map((p) => p.id),
      });
    }
  }

  // 4. 客户文件资料（仅在实验室允许自动推送文件时加载白名单分类）
  if (files.length > 0) {
    for (const f of files) eligibleFileIds.add(f.id);
    sections.push(
      `【客户资料库中允许自动发送的文件】\n${files
        .map((f) => `- [fileId=${f.id}] [${fileCategoryLabel(f.category)}] ${f.name}${f.note ? `（${clipText(f.note, 60)}）` : ""}`)
        .join("\n")}`,
    );
    dataReads.push({
      source: "files",
      label: "客户资料文件",
      count: files.length,
      summary: `读取 ${files.length} 份符合白名单分类的客户文件`,
      ids: files.map((f) => f.id),
    });
  }

  return {
    promptBlock: sections.join("\n\n"),
    dataReads,
    eligibleProductIds,
    eligibleQuotationIds,
    eligibleFileIds,
    customerCanEdit,
    customerId,
    customerName: customer?.name ?? null,
    transcript,
    openTaskTitles,
  };
}
