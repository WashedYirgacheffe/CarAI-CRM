"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma, tenantDb } from "@/server/db";
import { can, requireUser, type CurrentUser } from "@/server/auth";
import { audit } from "@/server/audit";
import { aiConfigured, aiJson, AiError } from "@/server/ai";
import { inScope, ownedWhere } from "@/server/scope";
import { enroll, type Recipient } from "@/server/sequences";
import { MAX_SEQUENCE_STEPS } from "@/lib/sequences";
import { fieldErrorsOf, type ActionState } from "@/lib/action";
import { countryName, countryNameEn } from "@/lib/crm";

const denied = (message = "没有操作权限"): ActionState => ({ ok: false, message });

async function mailUser() {
  const user = await requireUser();
  return can(user, "mail.use") ? user : null;
}

async function ownSequence(user: CurrentUser, id: string) {
  const seq = await tenantDb(user.tenantId).mailSequence.findFirst({ where: { id } });
  if (!seq || !(await inScope(user, seq.ownerId))) return null;
  return seq;
}

function revalidate(id?: string) {
  revalidatePath("/marketing");
  if (id) revalidatePath(`/marketing/${id}`);
}

const stepSchema = z.object({
  delayDays: z.coerce.number().int().min(0, "间隔不能为负").max(365),
  subject: z.string().trim().min(1, "每封邮件都要有主题").max(300),
  body: z.string().trim().min(1, "每封邮件都要有正文").max(20000),
});

const schema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1, "请填写名称").max(100),
  accountId: z.string().min(1, "请选择发件邮箱"),
  dailyLimit: z.coerce.number().int().min(1, "至少 1 封").max(2000, "每天最多 2000 封"),
  workHours: z
    .string()
    .optional()
    .transform((v) => v === "on"),
  stopOnReply: z
    .string()
    .optional()
    .transform((v) => v === "on"),
  unopenedFallback: z
    .string()
    .optional()
    .transform((v) => v === "on"),
  unopenedDelayDays: z.preprocess(
    (v) => (v === undefined || v === null || v === "" ? 30 : v),
    z.coerce.number().int().min(1, "至少 1 天").max(365, "最多 365 天"),
  ),
  unopenedMaxSends: z.preprocess(
    (v) => (v === undefined || v === null || v === "" ? 12 : v),
    z.coerce.number().int().min(1, "至少 1 次").max(60, "最多 60 次"),
  ),
  steps: z
    .string()
    .transform((v, ctx) => {
      try {
        return JSON.parse(v) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "邮件内容格式不正确" });
        return z.NEVER;
      }
    })
    .pipe(z.array(stepSchema).min(1, "至少要有一封邮件").max(MAX_SEQUENCE_STEPS, `最多 ${MAX_SEQUENCE_STEPS} 封`)),
});

export async function saveSequenceAction(_p: ActionState, fd: FormData): Promise<ActionState & { id?: string }> {
  const user = await mailUser();
  if (!user) return denied();
  const parsed = schema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) {
    const r = fieldErrorsOf(parsed.error);
    const stepErr = parsed.error.issues.find((i) => i.path[0] === "steps");
    return stepErr ? { ...r, message: stepErr.message } : r;
  }
  const { id, steps, ...data } = parsed.data;
  const db = tenantDb(user.tenantId);
  const seq = id ? await ownSequence(user, id) : null;
  if (id && !seq) return denied();
  // 只能用自己绑定的邮箱；主管编辑下属的序列时可以保留原邮箱
  const account = await db.mailAccount.findFirst({ where: { id: data.accountId, userId: user.id } });
  if (!account && data.accountId !== seq?.accountId) return { ok: false, fieldErrors: { accountId: ["只能用自己绑定的邮箱发送"] } };

  const stepRows = steps.map((s, i) => ({ ...s, sort: i }));
  if (id) {
    await prisma.$transaction([
      prisma.mailSequence.update({ where: { id }, data }),
      prisma.mailSequenceStep.deleteMany({ where: { sequenceId: id } }),
      prisma.mailSequenceStep.createMany({ data: stepRows.map((s) => ({ ...s, sequenceId: id })) }),
      // 换了发件邮箱：还没发完的收件人跟着换
      prisma.mailEnrollment.updateMany({ where: { sequenceId: id, status: "ACTIVE" }, data: { accountId: data.accountId } }),
    ]);
    revalidate(id);
    return { ok: true, message: "已保存", id };
  }
  const created = await prisma.mailSequence.create({
    data: { ...data, tenantId: user.tenantId, ownerId: user.id, steps: { create: stepRows } },
  });
  revalidate();
  return { ok: true, message: "已创建，接下来添加收件人", id: created.id };
}

export async function setSequenceStatusAction(id: string, active: boolean): Promise<ActionState> {
  const user = await mailUser();
  if (!user) return denied();
  const seq = await ownSequence(user, id);
  if (!seq) return denied();
  await prisma.mailSequence.update({ where: { id }, data: { status: active ? "ACTIVE" : "PAUSED" } });
  revalidate(id);
  return { ok: true, message: active ? "已恢复发送" : "已暂停，进行中的收件人不会再收到邮件" };
}

export async function deleteSequenceAction(id: string): Promise<ActionState> {
  const user = await mailUser();
  if (!user) return denied();
  const seq = await ownSequence(user, id);
  if (!seq) return denied();
  await prisma.mailSequence.delete({ where: { id } });
  revalidate();
  return { ok: true, message: "已删除" };
}

export async function stopEnrollmentsAction(sequenceId: string, ids: string[]): Promise<ActionState> {
  const user = await mailUser();
  if (!user) return denied();
  if (!(await ownSequence(user, sequenceId))) return denied();
  const { count } = await prisma.mailEnrollment.updateMany({
    where: { sequenceId, id: { in: ids }, status: "ACTIVE" },
    data: { status: "STOPPED", nextAt: null },
  });
  revalidate(sequenceId);
  return { ok: true, message: count ? `已停止 ${count} 位收件人` : "选中的收件人都不在进行中" };
}

export async function retryFailedEnrollmentsAction(sequenceId: string, ids: string[]): Promise<ActionState> {
  const user = await mailUser();
  if (!user) return denied();
  if (!(await ownSequence(user, sequenceId))) return denied();
  const { count } = await prisma.mailEnrollment.updateMany({
    where: { sequenceId, id: { in: ids }, status: "FAILED" },
    data: { status: "ACTIVE", error: null, nextAt: new Date() },
  });
  revalidate(sequenceId);
  return { ok: count > 0, message: count ? `已重新排队 ${count} 位失败收件人` : "选中的收件人里没有发送失败的记录" };
}

export async function removeEnrollmentsAction(sequenceId: string, ids: string[]): Promise<ActionState> {
  const user = await mailUser();
  if (!user) return denied();
  if (!(await ownSequence(user, sequenceId))) return denied();
  // 已经发过信的保留记录，只删还没发过的
  const { count } = await prisma.mailEnrollment.deleteMany({ where: { sequenceId, id: { in: ids }, lastSentAt: null } });
  revalidate(sequenceId);
  return { ok: true, message: count === ids.length ? `已移除 ${count} 位` : `已移除 ${count} 位；已发过邮件的保留记录，可改为停止` };
}

// ── 添加收件人 ──

export type RecipientOption = { id: string; label: string; sub: string; email: string; enrolled?: boolean };

/** 弹窗里搜索客户 / 线索。客户取主联系人（没有主联系人就取第一个有邮箱的） */
export async function searchRecipientsAction(
  sequenceId: string,
  kind: "customer" | "lead",
  q: string,
  statusId?: string,
): Promise<RecipientOption[]> {
  const user = await mailUser();
  if (!user || !(await ownSequence(user, sequenceId))) return [];
  const db = tenantDb(user.tenantId);
  const contains = { contains: q.trim(), mode: "insensitive" as const };
  const enrolled = new Set(
    (await prisma.mailEnrollment.findMany({ where: { sequenceId }, select: { email: true } })).map((e) => e.email.toLowerCase()),
  );
  if (kind === "customer") {
    const rows = await db.customer.findMany({
      where: {
        AND: [
          await ownedWhere(user),
          { contacts: { some: { email: { not: null } } } },
          statusId ? { statusId } : {},
          q.trim() ? { OR: [{ name: contains }, { contacts: { some: { OR: [{ name: contains }, { email: contains }] } } }] } : {},
        ],
      },
      orderBy: { updatedAt: "desc" },
      take: 300,
      select: {
        id: true,
        name: true,
        country: true,
        contacts: {
          where: { email: { not: null } },
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          take: 1,
          select: { name: true, email: true },
        },
      },
    });
    return rows
      .filter((c) => c.contacts[0]?.email)
      .map((c) => {
        const ct = c.contacts[0];
        return {
          id: c.id,
          label: c.name,
          sub: [ct.name, c.country ? countryName(c.country) : null].filter(Boolean).join(" · "),
          email: ct.email!,
          enrolled: enrolled.has(ct.email!.toLowerCase()),
        };
      });
  }
  const scope = await ownedWhere(user);
  const rows = await db.lead.findMany({
    where: {
      AND: [
        { email: { not: null } },
        { status: { not: "INVALID" } },
        { OR: [scope, { ownerId: null }] },
        q.trim() ? { OR: [{ companyName: contains }, { contactName: contains }, { email: contains }] } : {},
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 300,
    select: { id: true, companyName: true, contactName: true, email: true, country: true },
  });
  return rows.map((l) => ({
    id: l.id,
    label: l.companyName || l.contactName || l.email!,
    sub: [l.contactName, l.country ? countryName(l.country) : null].filter(Boolean).join(" · "),
    email: l.email!,
    enrolled: enrolled.has(l.email!.toLowerCase()),
  }));
}

function summary(r: Awaited<ReturnType<typeof enroll>>): ActionState {
  const skipped = [
    r.duplicate > 0 && `${r.duplicate} 位已在序列中`,
    r.suppressed > 0 && `${r.suppressed} 位退订或退信`,
    r.invalid > 0 && `${r.invalid} 个邮箱格式不对`,
  ].filter(Boolean);
  return { ok: r.added > 0 || skipped.length > 0, message: `已添加 ${r.added} 位收件人${skipped.length ? `；跳过：${skipped.join("，")}` : ""}` };
}

export async function enrollAction(
  sequenceId: string,
  input: { kind: "customer" | "lead"; ids: string[] } | { kind: "paste"; text: string },
): Promise<ActionState> {
  const user = await mailUser();
  if (!user) return denied();
  if (!(await ownSequence(user, sequenceId))) return denied();
  const db = tenantDb(user.tenantId);
  let list: Recipient[] = [];

  if (input.kind === "customer") {
    const rows = await db.customer.findMany({
      where: { AND: [await ownedWhere(user), { id: { in: input.ids.slice(0, 2000) } }] },
      select: {
        id: true,
        name: true,
        country: true,
        contacts: {
          where: { email: { not: null } },
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          take: 1,
          select: { id: true, name: true, email: true },
        },
      },
    });
    list = rows
      .filter((c) => c.contacts[0])
      .map((c) => ({
        email: c.contacts[0].email!,
        name: c.contacts[0].name,
        company: c.name,
        country: c.country ? countryNameEn(c.country) : null,
        customerId: c.id,
        contactId: c.contacts[0].id,
      }));
  } else if (input.kind === "lead") {
    const scope = await ownedWhere(user);
    const rows = await db.lead.findMany({
      where: { id: { in: input.ids.slice(0, 2000) }, email: { not: null }, OR: [scope, { ownerId: null }] },
      select: { id: true, email: true, contactName: true, companyName: true, country: true, customerId: true },
    });
    list = rows.map((l) => ({
      email: l.email!,
      name: l.contactName,
      company: l.companyName,
      country: l.country ? countryNameEn(l.country) : null,
      leadId: l.id,
      customerId: l.customerId,
    }));
  } else if (input.kind === "paste") {
    // 每行一个：邮箱[, 姓名[, 公司[, 国家]]]，逗号 / Tab / 分号分隔都行
    list = input.text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 5000)
      .map((line) => {
        const cells = line.split(/[,\t;，；]/).map((c) => c.trim());
        const at = cells.findIndex((c) => c.includes("@"));
        const email = at >= 0 ? cells.splice(at, 1)[0].replace(/^<|>$/g, "") : line;
        return { email, name: cells[0] || null, company: cells[1] || null, country: cells[2] || null };
      });
    // 已在 CRM 里的邮箱关联到对应客户（仅限当前用户数据范围内）
    const emails = list.map((r) => r.email.toLowerCase());
    const scope = await ownedWhere(user);
    const contacts = can(user, "customer.view")
      ? await db.contact.findMany({
          where: { email: { in: emails, mode: "insensitive" }, customer: scope },
          select: { id: true, email: true, name: true, customer: { select: { id: true, name: true, country: true } } },
        })
      : [];
    const byEmail = new Map(contacts.map((c) => [c.email!.toLowerCase(), c]));
    list = list.map((r) => {
      const c = byEmail.get(r.email.toLowerCase());
      if (!c) return r;
      return {
        ...r,
        name: r.name ?? c.name,
        company: r.company ?? c.customer.name,
        country: r.country ?? (c.customer.country ? countryNameEn(c.customer.country) : null),
        customerId: c.customer.id,
        contactId: c.id,
      };
    });
  }

  if (!list.length) return { ok: false, message: "没有可添加的邮箱" };
  const r = await enroll(user.tenantId, sequenceId, list);
  revalidate(sequenceId);
  return summary(r);
}

// ── 邮件退订 / 退信黑名单管理 ──

const SUPPRESSION_REASONS = new Set(["manual", "unsubscribe", "bounce"]);

export async function addSuppressionAction(emailRaw: string, reasonRaw = "manual"): Promise<ActionState> {
  const user = await mailUser();
  if (!user) return denied();
  const email = emailRaw.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, message: "请输入有效的邮箱地址" };
  const reason = SUPPRESSION_REASONS.has(reasonRaw) ? reasonRaw : "manual";
  await prisma.mailSuppression.upsert({
    where: { tenantId_email: { tenantId: user.tenantId, email } },
    create: { tenantId: user.tenantId, email, reason },
    update: { reason },
  });
  // 同时停掉该地址在企业内所有进行中的营销序列
  await prisma.mailEnrollment.updateMany({
    where: { tenantId: user.tenantId, email, status: "ACTIVE" },
    data: { status: reason === "bounce" ? "BOUNCED" : "UNSUBSCRIBED", nextAt: null },
  });
  await audit(user, { action: "create", entity: "mail_suppression", entityName: email, summary: `将邮箱 ${email} 加入营销黑名单（${reason}）` });
  revalidatePath("/marketing");
  revalidatePath("/marketing/suppressions");
  return { ok: true, message: `已将 ${email} 加入黑名单` };
}

export async function removeSuppressionAction(id: string): Promise<ActionState> {
  const user = await mailUser();
  if (!user) return denied();
  const row = await tenantDb(user.tenantId).mailSuppression.findFirst({ where: { id }, select: { id: true, email: true } });
  if (!row) return { ok: false, message: "记录不存在" };
  await prisma.mailSuppression.delete({ where: { id: row.id } });
  await audit(user, { action: "delete", entity: "mail_suppression", entityId: row.id, entityName: row.email, summary: `从营销黑名单移除了 ${row.email}` });
  revalidatePath("/marketing");
  revalidatePath("/marketing/suppressions");
  return { ok: true, message: `已解封 ${row.email}，可重新加入营销序列` };
}

// ── P2：勾选产品系列 / 型号，AI 一键生成多轮主题开发信 ──

export type GenerateSequenceInput = {
  mode: "by_item" | "three_step";
  categoryIds: string[];
  productIds: string[];
  delayDays: number;
  language: "en" | "es" | "de" | "fr" | "ar" | "ru";
  note?: string;
};

export type GenerateSequenceResult =
  | { ok: true; suggestedName: string; steps: { delayDays: number; subject: string; body: string }[] }
  | { ok: false; message: string };

const LANG_LABEL: Record<GenerateSequenceInput["language"], string> = {
  en: "English",
  es: "Spanish",
  de: "German",
  fr: "French",
  ar: "Arabic",
  ru: "Russian",
};

export async function generateSequenceStepsAction(input: GenerateSequenceInput): Promise<GenerateSequenceResult> {
  const user = await mailUser();
  if (!user || !can(user, "ai.use")) return { ok: false, message: "没有 AI 使用权限" };
  if (!aiConfigured()) return { ok: false, message: "尚未配置 AI 服务（AI_API_KEY）" };

  const delayDays = Math.min(90, Math.max(1, Math.round(Number(input.delayDays) || 7)));
  const db = tenantDb(user.tenantId);

  const canViewProduct = can(user, "product.view");
  const [tenant, categories, products] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { name: true, docCompanyName: true, docWebsite: true } }),
    canViewProduct && input.categoryIds.length
      ? db.productCategory.findMany({
          where: { id: { in: input.categoryIds.slice(0, MAX_SEQUENCE_STEPS) } },
          orderBy: { sort: "asc" },
          include: {
            products: {
              where: { status: "ACTIVE" },
              take: 5,
              orderBy: { updatedAt: "desc" },
              select: { sku: true, name: true, nameEn: true, model: true, spec: true, moq: true, bullets: true },
            },
          },
        })
      : Promise.resolve([]),
    canViewProduct && input.productIds.length
      ? db.product.findMany({
          where: { id: { in: input.productIds.slice(0, MAX_SEQUENCE_STEPS) }, status: "ACTIVE" },
          orderBy: { updatedAt: "desc" },
          select: {
            sku: true,
            name: true,
            nameEn: true,
            model: true,
            spec: true,
            moq: true,
            listingTitle: true,
            bullets: true,
            listingDesc: true,
            category: { select: { name: true } },
          },
        })
      : Promise.resolve([]),
  ]);

  type TopicItem = { label: string; detail: string };
  const topics: TopicItem[] = [];

  for (const c of categories) {
    const prodSummary = c.products
      .map((p) => {
        const title = p.nameEn || p.name;
        const extras = [p.model ? `Model: ${p.model}` : "", p.spec ? `Spec: ${p.spec.slice(0, 80)}` : "", p.moq ? `MOQ: ${p.moq}` : ""]
          .filter(Boolean)
          .join(", ");
        return `${title}${extras ? ` (${extras})` : ""}`;
      })
      .join("; ");
    topics.push({
      label: `产品系列：${c.name}`,
      detail: prodSummary || c.name,
    });
  }

  for (const p of products) {
    const title = p.listingTitle || p.nameEn || p.name;
    const parts = [
      p.category?.name ? `Series: ${p.category.name}` : "",
      p.model ? `Model: ${p.model}` : "",
      `SKU: ${p.sku}`,
      p.spec ? `Spec: ${p.spec.slice(0, 120)}` : "",
      p.moq ? `MOQ: ${p.moq}` : "",
      p.bullets.length ? `Highlights: ${p.bullets.slice(0, 3).join(" | ")}` : "",
      p.listingDesc ? `Desc: ${p.listingDesc.slice(0, 160)}` : "",
    ].filter(Boolean);
    topics.push({ label: title, detail: parts.join("; ") });
  }

  const targetCount =
    input.mode === "three_step"
      ? 3
      : Math.min(MAX_SEQUENCE_STEPS, Math.max(topics.length || 3, 1));

  const companyName = tenant?.docCompanyName || tenant?.name || "Our company";
  const langName = LANG_LABEL[input.language] || "English";

  const system = `You are a senior B2B foreign trade cold-email copywriter.
Generate a multi-touch outreach email sequence in ${langName}.
Strict rules:
1. Return ONLY valid JSON with shape:
   {"suggestedName":"short Chinese sequence title (max 24 chars)","steps":[{"subject":"...","body":"..."}]}
2. Generate EXACTLY ${targetCount} emails.
3. EVERY email must have a FRESH, distinct subject line (do NOT use "Re:" on different product/theme emails) so repeated touches keep reminding the buyer of our brand from different angles.
4. Keep each email concise (80–140 words), natural, human-sounding B2B trade style (no spammy ALL CAPS, no fake urgency, clear low-friction CTA).
5. Use these template variables naturally where appropriate: {{first_name}}, {{company}}, {{country}}, {{sender}}.
6. Do NOT include any unsubscribe footer or markdown formatting; plain text paragraphs separated by blank lines only.`;

  const topicLines = topics.length
    ? topics.map((t, idx) => `${idx + 1}. ${t.label} — ${t.detail}`).join("\n")
    : "No specific product selected; write general B2B factory/supplier outreach emails.";

  const modeInstruction =
    input.mode === "three_step"
      ? `Strategy: 3-step progressive sequence combining the selected products:
- Email 1: Company + core product lineup introduction & catalog offer
- Email 2: Best-selling models, quality/certification/OEM advantages & market fit for {{country}}
- Email 3: Low-friction evaluation sample or tailored quotation offer`
      : `Strategy: Rotate through each selected product series/model one by one (${targetCount} emails total, 1 distinct focus per email) so repeated outreach every ${delayDays} days builds strong brand & catalog recall.`;

  const userPrompt = `Sender company: ${companyName}${tenant?.docWebsite ? ` (${tenant.docWebsite})` : ""}
${modeInstruction}
Selected product series / models:
${topicLines}
${input.note?.trim() ? `Extra requirements from sales rep: ${input.note.trim()}` : ""}`;

  try {
    const res = await aiJson<{ suggestedName?: string; steps?: { subject?: string; body?: string }[] }>({
      system,
      messages: [{ role: "user", content: userPrompt }],
      maxTokens: Math.min(6000, 700 + targetCount * 380),
      temperature: 0.7,
      timeoutMs: 90_000,
    });
    const rawSteps = Array.isArray(res.steps) ? res.steps : [];
    const steps = rawSteps
      .map((s, i) => ({
        delayDays: i === 0 ? 0 : delayDays,
        subject: (s.subject ?? "").trim(),
        body: (s.body ?? "").trim(),
      }))
      .filter((s) => s.subject && s.body)
      .slice(0, MAX_SEQUENCE_STEPS);

    if (!steps.length) return { ok: false, message: "AI 没有生成有效的邮件内容，请重试" };
    return {
      ok: true,
      suggestedName: (res.suggestedName ?? "").trim().slice(0, 60) || "AI 多主题开发信序列",
      steps,
    };
  } catch (e) {
    return { ok: false, message: e instanceof AiError ? e.message : "AI 生成失败，请稍后重试" };
  }
}
