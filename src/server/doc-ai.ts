import "server-only";
import { aiToolStream, AiError, type ChatMessage, type ContentPart, type ToolCall, type ToolSpec } from "@/server/ai";
import type { CurrentUser } from "@/server/auth";
import { customerPrefill, findCustomers, findOrders, findProducts, orderPrefill } from "@/server/trade-docs";
import {
  CERT_PRESETS,
  DOC_TYPES,
  FIELDS,
  FIELD_KEYS,
  ITEM_COLS,
  TEMPLATES,
  applyPatch,
  fieldLabel,
  isDocType,
  isFieldKey,
  missingFields,
  totals,
  type DocData,
  type DocPatch,
  type DocType,
  type FieldKey,
} from "@/lib/trade-docs/schema";

/*
 * AI 单据工作台的对话引擎。
 * - 模型（默认 DeepSeek V4.1 Flash）开高强度思考：核对 L/C 条款、合计、缺什么，都要推理。
 * - 支持多模态附件：用户可直接上传 L/C PDF、Excel 装箱单、Word、图片截图，自动抽文本或传图解析。
 * - AI 只通过 update_document 填字段，不直接输出纯文字单据；严禁重复写入页脚固定段与篡改用户原词。
 */

const MODEL = process.env.AI_DOC_MODEL || undefined;
const MAX_STEPS = 8;

export type DocAttachment = {
  name: string;
  mime: string;
  /** 从 PDF / Excel / Word 抽出的纯文本 */
  text?: string;
  /** 单张图片 data URL（多模态直接识图） */
  imageDataUrl?: string;
  /** 扫描件 PDF 渲染出的多页图片 data URL（最多 6 页） */
  imageDataUrls?: string[];
  /** Excel / Word 原文件在存储里的 key（直填模式用作模板 A） */
  fileKey?: string;
  /** 原文件可直填的格式（.xls/.doc 已在服务器转成 xlsx/docx） */
  fileFormat?: "xlsx" | "docx";
  /** 这份文件是「要填的模板」还是「数据来源」（上传时自动判断，用户可切换） */
  role?: "template" | "data";
};

export type DocTurnInput = {
  type: DocType | null;
  data: DocData;
  message: string;
  history: { role: "user" | "assistant"; text: string }[];
  attachments?: DocAttachment[];
};

export type CardField = { key: string; label: string; kind: string; options?: string[]; placeholder?: string; required?: boolean; value?: string };
export type DocCard = { title: string; note?: string; fields: CardField[] };

export type DocEvent =
  | { t: "thinking"; text: string }
  | { t: "text"; text: string }
  | { t: "status"; text: string; done?: string }
  | { t: "type"; type: DocType }
  | { t: "patch"; patch: DocPatch; changed?: string[] }
  | { t: "card"; card: DocCard }
  | { t: "error"; message: string }
  | { t: "done" };

// ── 工具 ──

const fieldProps = Object.fromEntries(
  FIELD_KEYS.map((k) => {
    const f = FIELDS[k] as { label: string; kind: string; options?: readonly string[] };
    return [k, { type: "string", description: `${f.label}${f.kind === "date" ? "（YYYY-MM-DD）" : ""}` }];
  }),
);
const itemProps = Object.fromEntries(Object.entries(ITEM_COLS).map(([k, l]) => [k, { type: "string", description: l }]));

const TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "update_document",
      description:
        "填写或修改当前单据。只传要改的字段；传空字符串表示清空。items / charges 一旦传就是整张表替换，必须传完整列表。type 用来新建或切换单据类型（数据会保留）。",
      parameters: {
        type: "object",
        properties: {
          type: { type: "string", enum: [...DOC_TYPES], description: "单据类型" },
          set: { type: "object", properties: fieldProps, additionalProperties: false },
          items: { type: "array", items: { type: "object", properties: itemProps, additionalProperties: false }, description: "产品明细（完整列表）" },
          charges: {
            type: "array",
            items: { type: "object", properties: { label: { type: "string" }, amount: { type: "string" } } },
            description: "附加费用行（FREIGHT、EXPRESS FEE…；折扣用负数），完整列表",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "ask_user",
      description:
        "【极少使用】只有两种情况才能调用：① 用户明确要求「给我一个表单/卡片来填」；② 完全判断不出要做哪种单据。其余任何「缺信息」都不许调用，而是先把已有资料填进单据，缺的留空，在回复末尾用一句话列出。调用后这一轮结束。",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "卡片标题，如「还差这些信息」" },
          note: { type: "string", description: "一句话说明为什么要这些" },
          fields: {
            type: "array",
            items: {
              type: "object",
              properties: {
                key: { type: "string", description: `字段名，必须是单据字段之一（${FIELD_KEYS.join(", ")}）；问产品明细用 items_text` },
                label: { type: "string", description: "给用户看的中文标签" },
                options: { type: "array", items: { type: "string" }, description: "可点选的候选值" },
                placeholder: { type: "string" },
                required: { type: "boolean" },
                value: { type: "string", description: "你推测的默认值（用户可改）" },
              },
              required: ["key"],
            },
          },
        },
        required: ["title", "fields"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "find_orders",
      description: "在 CRM 里按订单号或买方名称找销售订单",
      parameters: { type: "object", properties: { query: { type: "string" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "load_order",
      description: "把一张 CRM 订单（含买方、条款、明细、产品装箱资料、最近一票物流的船名提单柜号）一次性带入当前单据",
      parameters: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"] },
    },
  },
  {
    type: "function",
    function: {
      name: "find_customers",
      description: "在 CRM 里按名称找客户",
      parameters: { type: "object", properties: { query: { type: "string" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "load_customer",
      description: "把 CRM 客户的名称、地址、联系人带入买方信息",
      parameters: { type: "object", properties: { customer_id: { type: "string" } }, required: ["customer_id"] },
    },
  },
  {
    type: "function",
    function: {
      name: "find_products",
      description: "在产品库里找产品（货号、中英文名、规格、单价、HS 编码、每箱数量、箱规、每箱毛净重、每箱体积）",
      parameters: { type: "object", properties: { query: { type: "string" } } },
    },
  },
];

const STATUS: Record<string, { doing: string; done: string }> = {
  update_document: { doing: "正在呼叫小弟填写", done: "已呼叫小弟填写单据" },
  ask_user: { doing: "整理需要你补充的信息", done: "已发送补充信息卡片" },
  find_orders: { doing: "在 CRM 里找订单", done: "已查询 CRM 订单" },
  load_order: { doing: "带入订单数据，准备呼叫小弟填写", done: "已带入订单数据" },
  find_customers: { doing: "在 CRM 里找客户", done: "已查询 CRM 客户" },
  load_customer: { doing: "带入客户信息，准备呼叫小弟填写", done: "已带入客户信息" },
  find_products: { doing: "查产品库", done: "已查询产品库" },
};

// ── 提示词 ──

const RULES = `
## 你的工作方式
1. 你是「车车 AI」的单据专员，精通 UCP600、ISBP745、Incoterms 2020 和中国出口单证实务。
2. 单据版式由系统按公司样本 1:1 渲染（或用户上传的原版模板填充）。你**只能通过 update_document 填字段**，绝不在回复里把单据写成文字或表格。
3. 单据内容一律英文大写（sellerNameCn、邮箱、网址、sellerSalesContact 除外），日期一律 YYYY-MM-DD，数字不带千分位和币种符号。
4. **忠实保真，不编造、不擅自篡改**：
   - 用户已经明确给出的港口名（如 XIAMEN PORT OF CHINA）、品名型号原文、银行全称地址、L/C 号、提单号、船名、柜号、价格、数量、重量体积，必须**一字不改**填入，严禁自行缩写或改成“XIAMEN, CHINA”。
   - 可以合理默认的：origin=CHINA；marks 没有时 N/M；packageUnit=CARTONS；CFR/CIF/CPT/CIP/DAP/DDP 运费 FREIGHT PREPAID，EXW/FOB/FCA 为 FREIGHT COLLECT；单据日期默认今天；L/C 项下 consignee 默认 TO THE ORDER OF + 开证行全称地址，notifyParty 默认申请人全称地址（46A 要求同时通知开证行时两家都写，空行隔开）；汇票 drawee 默认开证行、draftTenor 照 42C。
   - 用了默认值要在回复里点明「按惯例默认了 xx，请核对」。
5. **严禁跨字段重复与串字段（极重要！）**：
   - **goodsDesc 只写纯货物描述**（品名、品牌、型号规格、必要时含 QTY），**绝对不要**把 CFR/PI 声明、L/C 号、APPLICANT、ISSUING BANK、H.S. CODE、FREIGHT PREPAID 塞进 goodsDesc！否则 CO、SI、SA 会重复印 2–3 遍并把 A4 撑成两页！
   - **docRemark 只写 L/C 公共声明正文**（如贸易术语 + AS PER PI + L/C NO. + DATE OF ISSUE + H.S. CODE + IRC / TIN / BIN + 46A 要求的原产地认证句），**绝对不要**把 "APPLICANT: ..."、"ISSUING BANK: ..."、"COUNTRY OF ORIGIN: CHINA" 写进 docRemark——系统页脚会自动从 buyerName/buyerAddress、issuingBank、origin 渲染它们，写进去必重印两遍！
   - **items[i].desc / items[i].spec 只写产品规格**（如品牌、型号、插头/电压规格），不要把 BATCH NO. / MANF.DATE / COUNTRY OF ORIGIN 塞进明细行描述里（它们有专门的 batchNo / manfDate / expDate / origin 字段）。
   - **日期严格分离**：date = 发票/PI/合同日期；onBoardDate = 装船日期；**blIssueDate = 提单签发日（必须 ≥ onBoardDate，默认等于 onBoardDate，绝不能填早于装船日的发票日！）**；coDeclDate = 产地证第 11 栏声明日（默认等于 onBoardDate 或今天）。
   - **提单另通知方用 alsoNotifyParty**，绝不要把发票运费说明写进 remark 导致串进提单。
6. **先出单、后补缺，绝不卡住用户（极重要！）**：
   - 用户的诉求是「用现有资料直接生成单据」。拿到资料就**立刻用 update_document 把能填的全部填上**，哪怕必填项不全也要先生成，**绝不因为缺字段而停下来追问**。
   - 缺的字段：先想能不能从 CRM 查到（find_orders / load_order 等）；还是查不到就**留空**（预览里会自动标黄），在回复末尾用一句话列出「还缺：A、B、C，直接打字告诉我即可补上」。
   - **禁止调用 ask_user 收集缺失字段，禁止让用户逐项点选。** 能合理默认的直接默认并点明。
7. 用户贴来或上传 L/C（MT700）时，一次性提取全部可用字段填入（包括 consignee、notifyParty、drawee、draftTenor、coverNote、recipients 等，方便用户后续直接转出整套单据），并在回复中：
   - 逐条核对 **46A 全部单据要求与必填项**（特别检查 EXP.DATE、BATCH NO.、MANF.DATE、TIN/BIN、寄单邮箱、保险公司地址等，如果用户没提供某项如 EXP.DATE，**必须明确提醒缺失并建议补填**）；
   - 列出整套要做的单据清单及份数，提醒用户点顶部类型下拉即可「基于当前资料生成同套新单据（不覆盖当前这张）」。
8. 修改 items 时必须传完整列表；PI 的规格写进 spec（独立占 Specifications 列），品名写进 name。有明细装箱数据时不要另外硬填 totalPackages/totalGw/totalNw/totalCbm（除非用户只给了整票总数而无分行数据）。
9. 回复用简体中文，简短清晰：做了什么 → 用了哪些默认值 → 还缺什么 / 有什么 L/C 不符点风险 → 下一步建议。
`.trim();

function catalog() {
  return DOC_TYPES.map((t) => `- ${t}：${TEMPLATES[t].name}（${TEMPLATES[t].en}）——${TEMPLATES[t].desc}`).join("\n");
}

function fieldDictionary() {
  return FIELD_KEYS.map((k) => {
    const f = FIELDS[k] as { label: string; kind: string; options?: readonly string[]; hint?: string };
    const opts = f.options && k !== "certText" ? ` 可选：${f.options.join(" / ")}` : "";
    return `- ${k}：${f.label}${f.hint ? `（${f.hint}）` : ""}${opts}`;
  }).join("\n");
}

function compactData(d: DocData) {
  const o: Record<string, unknown> = {};
  for (const k of FIELD_KEYS) if (d[k]) o[k] = d[k];
  if (d.items.length) o.items = d.items;
  if (d.charges.length) o.charges = d.charges;
  return JSON.stringify(o);
}

function systemPrompt(user: CurrentUser, type: DocType | null, data: DocData) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: user.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const t = type ? TEMPLATES[type] : null;
  const missing = type ? missingFields(type, data) : [];
  const tt = totals(data);
  return `${RULES}

## 可做的单据类型
${catalog()}

## 单据字段（update_document.set 的键）
${fieldDictionary()}
明细 items 每行的键：${Object.entries(ITEM_COLS)
    .map(([k, l]) => `${k}(${l})`)
    .join("、")}
受益人证明常用内容：
${CERT_PRESETS.map((s) => `- ${s}`).join("\n")}

## 当前状态
今天：${today}；操作人：${user.name}（${user.tenantName}）
当前单据类型：${t ? `${type} ${t.name}（${t.en}）` : "还没选"}
${
  t
    ? `这种单据的版式要点（1:1 对标公司样本）：
${t.rules.map((r) => `- ${r}`).join("\n")}
必填：${t.required.map(fieldLabel).join("、")}
还缺：${missing.length ? missing.map(fieldLabel).join("、") : "无"}`
    : ""
}
系统算出的合计：金额 ${tt.total || 0}，数量 ${tt.mixedUnits ? "（多单位不合并）" : `${tt.qty || 0}${tt.qtyUnit ? ` ${tt.qtyUnit}` : ""}`}，件数 ${tt.packages || 0}，净重 ${tt.nw || 0}，毛重 ${tt.gw || 0}，体积 ${tt.cbm || 0}
当前单据数据（JSON）：
${compactData(data)}`;
}

// ── 执行 ──

type Ctx = { user: CurrentUser; type: DocType | null; data: DocData; emit: (e: DocEvent) => void; card: DocCard | null; message: string };

/** 用户是否主动要求「给我一张卡片 / 表单 / 让我选」；否则 ask_user 一律不弹卡片（客户反馈：一直让我们选这选那很不智能） */
const WANTS_FORM = /卡片|表单|让我(来)?(选|填)|给我.{0,4}(选项|选择)|问我|逐项/;

const parseArgs = (call: ToolCall) => {
  try {
    return JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
};

function setType(ctx: Ctx, type: unknown) {
  if (isDocType(type) && type !== ctx.type) {
    ctx.type = type;
    ctx.emit({ t: "type", type });
  }
}

function patchDoc(ctx: Ctx, patch: DocPatch) {
  const changed: string[] = [];
  for (const k of Object.keys(patch.set ?? {})) if (isFieldKey(k)) changed.push(FIELDS[k].label);
  if (Array.isArray(patch.items)) changed.push("产品明细");
  if (Array.isArray(patch.charges)) changed.push("附加费用");
  ctx.data = applyPatch(ctx.data, patch);
  ctx.emit({ t: "patch", patch, changed });
}

function prefillPatch(p: Partial<DocData>): DocPatch {
  const { items, charges, ...rest } = p;
  return { set: rest, ...(items?.length ? { items } : {}), ...(charges?.length ? { charges } : {}) };
}

async function runTool(ctx: Ctx, call: ToolCall): Promise<unknown> {
  const a = parseArgs(call);
  const q = typeof a.query === "string" ? a.query : "";
  switch (call.function.name) {
    case "update_document": {
      setType(ctx, a.type);
      const set = (a.set && typeof a.set === "object" ? a.set : {}) as Record<string, unknown>;
      const unknown = Object.keys(set).filter((k) => !isFieldKey(k));
      patchDoc(ctx, { set, items: a.items, charges: a.charges });
      const missing = ctx.type ? missingFields(ctx.type, ctx.data).map(fieldLabel) : [];
      return { ok: true, type: ctx.type, unknownFields: unknown.length ? unknown : undefined, stillMissing: missing, totals: totals(ctx.data) };
    }
    case "ask_user": {
      // 先出单、后补缺：除非用户主动要卡片，或连单据类型都定不下来，否则拒绝弹卡片并让模型继续生成
      if (ctx.type && !WANTS_FORM.test(ctx.message)) {
        return {
          ok: false,
          error:
            "不要用卡片追问。请立即用 update_document 把现有资料能填的全部填上（缺的留空），然后在回复末尾用一句话列出还缺哪些，告诉用户直接打字补充即可。",
        };
      }
      const fields = (Array.isArray(a.fields) ? a.fields : [])
        .slice(0, 10)
        .map((raw): CardField | null => {
          const f = (raw ?? {}) as Record<string, unknown>;
          const key = String(f.key ?? "");
          const def = isFieldKey(key) ? (FIELDS[key] as { label: string; kind: string; options?: readonly string[]; placeholder?: string }) : null;
          if (!def && key !== "items_text" && key !== "doc_type") return null;
          const options = Array.isArray(f.options) ? f.options.map(String).slice(0, 12) : def?.options && key !== "certText" ? [...def.options] : undefined;
          return {
            key,
            label: String(f.label || def?.label || (key === "items_text" ? "产品明细" : "单据类型")),
            kind: key === "items_text" ? "textarea" : (def?.kind ?? "text"),
            options: options?.length ? options : undefined,
            placeholder: typeof f.placeholder === "string" ? f.placeholder : (def?.placeholder ?? (key === "items_text" ? "每行一个产品：品名 / 规格 / 数量 / 单价 / 箱数 / 毛重 / 体积" : undefined)),
            required: f.required === true,
            value: typeof f.value === "string" ? f.value : ctx.data[key as FieldKey],
          };
        })
        .filter((f): f is CardField => !!f);
      if (!fields.length) return { ok: false, error: "fields 里没有合法字段名" };
      ctx.card = { title: String(a.title || "还差这些信息"), note: typeof a.note === "string" ? a.note : undefined, fields };
      ctx.emit({ t: "card", card: ctx.card });
      return { ok: true, note: "卡片已发给用户，这一轮到此为止" };
    }
    case "find_orders":
      return { orders: await findOrders(ctx.user, q) };
    case "load_order": {
      const p = await orderPrefill(ctx.user, String(a.order_id ?? ""));
      if (!p) return { ok: false, error: "找不到这张订单，或没有权限" };
      patchDoc(ctx, prefillPatch(p));
      return { ok: true, loaded: Object.keys(p), stillMissing: ctx.type ? missingFields(ctx.type, ctx.data).map(fieldLabel) : [] };
    }
    case "find_customers":
      return { customers: await findCustomers(ctx.user, q) };
    case "load_customer": {
      const p = await customerPrefill(ctx.user, String(a.customer_id ?? ""));
      if (!p) return { ok: false, error: "找不到这个客户，或没有权限" };
      patchDoc(ctx, prefillPatch(p));
      return { ok: true, loaded: p };
    }
    case "find_products":
      return { products: await findProducts(ctx.user, q) };
    default:
      return { ok: false, error: `没有这个工具：${call.function.name}` };
  }
}

function buildUserContent(message: string, attachments?: DocAttachment[]): string | ContentPart[] {
  const list = attachments?.filter((a) => a.text || a.imageDataUrl || a.imageDataUrls?.length) ?? [];
  if (!list.length) return message;
  const textParts: string[] = [message];
  const images: ContentPart[] = [];
  for (const a of list) {
    if (a.text) {
      textParts.push(`\n\n--- 附件：${a.name} ---\n${a.text.slice(0, 24_000)}`);
    } else if (a.imageDataUrls?.length) {
      textParts.push(`\n\n[附带扫描 PDF：${a.name}（共 ${a.imageDataUrls.length} 页图像），请逐页仔细读取全部条款、号码、金额、品名与 46A/47A 要求]`);
      for (const u of a.imageDataUrls.slice(0, 6)) images.push({ type: "image_url", image_url: { url: u } });
    } else if (a.imageDataUrl) {
      textParts.push(`\n\n[附带图片：${a.name}，请识别图中全部文字/表格/信用证信息]`);
      images.push({ type: "image_url", image_url: { url: a.imageDataUrl } });
    }
  }
  const combined = textParts.join("");
  if (!images.length) return combined;
  return [{ type: "text", text: combined }, ...images];
}

export async function runDocTurn(user: CurrentUser, input: DocTurnInput, emit: (e: DocEvent) => void, signal?: AbortSignal) {
  const ctx: Ctx = { user, type: input.type, data: input.data, emit, card: null, message: input.message };
  const messages: ChatMessage[] = [
    ...input.history.slice(-16).map((m) => ({ role: m.role, content: m.text }) as ChatMessage),
    { role: "user", content: buildUserContent(input.message, input.attachments) },
  ];
  try {
    for (let step = 0; step < MAX_STEPS && !ctx.card; step++) {
      if (signal?.aborted) return;
      let text = "";
      let calls: ToolCall[] = [];
      let reasoning = "";
      for await (const ev of aiToolStream({
        system: systemPrompt(user, ctx.type, ctx.data),
        messages,
        tools: TOOLS,
        toolChoice: step === MAX_STEPS - 1 ? "none" : "auto",
        thinking: "high",
        model: MODEL,
        maxTokens: 16_000,
        timeoutMs: 240_000,
      })) {
        if (signal?.aborted) return;
        if (ev.type === "reasoning") emit({ t: "thinking", text: ev.text });
        else if (ev.type === "text") {
          text += ev.text;
          emit({ t: "text", text: ev.text });
        } else {
          calls = ev.calls;
          reasoning = ev.reasoning;
        }
      }
      if (!calls.length) break;
      if (text) emit({ t: "text", text: "\n\n" });
      messages.push({ role: "assistant", content: text || null, tool_calls: calls, ...(reasoning ? { reasoning_content: reasoning } : {}) });
      for (const call of calls) {
        const st = STATUS[call.function.name] ?? { doing: "处理中", done: "已完成处理" };
        emit({ t: "status", text: st.doing, done: st.done });
        const result = await runTool(ctx, call).catch((e) => ({ ok: false, error: (e as Error).message }));
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result).slice(0, 12_000) });
      }
    }
  } catch (e) {
    console.error("[doc-ai]", e);
    emit({ t: "error", message: e instanceof AiError ? e.message : "AI 出错了，请重试" });
  }
  emit({ t: "done" });
}
