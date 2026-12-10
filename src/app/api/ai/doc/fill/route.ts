import { randomBytes } from "node:crypto";
import { can, getCurrentUser } from "@/server/auth";
import { aiConfigured, aiToolStream, AiError, type ChatMessage, type ContentPart } from "@/server/ai";
import type { DocAttachment } from "@/server/doc-ai";
import {
  applyDocxFill,
  applyXlsxFill,
  buildDocxModel,
  buildXlsxModel,
  describeDocxForAi,
  describeXlsxForAi,
  mergeFill,
  parseFillLine,
} from "@/server/doc-fill";
import { canUseTradeDocs, findOrders, orderPrefill } from "@/server/trade-docs";
import { getObject, putObject } from "@/server/storage";
import { FIELD_KEYS, isDocType, normalizeDoc, TEMPLATES, type DocData } from "@/lib/trade-docs/schema";
import type { FillEvent, FillItem, FillMissing, FillPrior, FillTable, FillTemplateRef, FillWrite } from "@/lib/trade-docs/fill-types";

// AI 边想边吐、服务端边收边执行，一轮可能要一两分钟
export const maxDuration = 300;

const MODEL = process.env.AI_DOC_MODEL || undefined;
const THINKING = process.env.AI_FILL_THINKING === "high" ? ("high" as const) : undefined;

const fail = (message: string, status = 400) => new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

const RULES = `
你是「车车 AI」单证蜂群的调度员。用户给了一份【模板 A】（Excel / Word 原件）和若干【数据 B】（装箱单、发票、信用证、PI、截图，或 CRM 里的现成资料）。
你的任务：把数据 B 里的信息逐格填进模板 A，生成最终需要的 A 文件。系统会按你给的坐标原样写回原文件，模板的字体、边框、公式、印章一律不动。

## 输出格式（极其重要，违反则无法执行）
只输出若干行，每行一个 JSON 对象。不要任何解释文字，不要代码块，不要编号。可用的行：
{"reset":true}                                                                        ← 仅当用户指出上一轮改错/要求回到原模板重来时，在第一行输出
{"w":"B4","v":"ROBE MEDICAL GMBH\\nINDUSTRIESTR. 14, MUNICH, GERMANY","l":"Consignee"} ← 写一个格子（l 是这格的标签，简短）
{"table":{"start":11,"sample":2}}                                                     ← 单行明细表（1行=1条货物）需要整体重写时才用
{"item":{"B":"50 PCS/CTN","C":"BC68001-B","D":"AIR COMPRESSOR NEBULIZER","G":"50","H":"26.5"}}  ← 每条货物一行
{"miss":"Manufacturer","ref":"B7"}                                                    ← 数据里找不到、留空的格子
{"say":"中文一两句总结"}                                                               ← 最后一行

## 规则
1. "w" 必须是下方模板清单里出现过的坐标：Excel 如 B4（合并区只写左上角）；Word 段落如 p:3，表格格子如 t:0:r:1:c:2。
2. 标签格本身不要改，值写进标签右边或下面那个 <空> 格子（看版式判断）。若标签和填写位在同一格（如 "Date: ______"、"Shipper:" 右边没有空格子），就把整格写成「原标签 + 值」，例如 {"w":"A5","v":"Date: 2026-12-01"}。
3. **区分「全量换血」与「原地微调」（极重要）**：
   - **有新数据 B（用户上传了新数据文件 / 提供了新订单或新客户资料）**：把旧模板里的旧客户、旧单号、旧货物用新数据覆盖；上一票专属但新数据没有的项输出 {"w":"坐标","v":""} 清空并输出 miss。
   - **原地微调（用户未提供新数据文件，只在旧模板上口头要求修改某几项）**：**严禁清空用户没提要改的旧客户、旧单号、旧品名、旧单价、旧港口、旧条款！** 只输出用户明确要求修改或删除的格子。
   - **绝不把卖方/我方公司信息填进买方（To / Consignee / Buyer）栏！**
4. **多行合并产品块 vs 单行明细表**：
   - 如果模板里 **1 条产品占 1 行**：用 table + item 整体重写；超出样本行时系统自动插行，下方格子仍用原坐标。
   - 如果模板里 **1 条产品占多行（例如品名行 + 规格/UDI 子行，或右侧 Qty/Amount/N.W./G.W. 纵向合并跨多行）**：**不要用 table + item！** 直接用 {"w":"坐标","v":"新值"} 修改要保留产品的对应格子（例如只改数量为 "1500"），并用 {"w":"坐标","v":""} 把要删除的产品块所占用的**每一行、每一个非公式格子（含品名、UDI 子行、数量、单价、体积、毛净重、唛头）全部清空**。
5. **纠错重来**：如果用户说「上一轮不对 / 改错了 / 保留原模板里的第一项产品」，先在第一行输出 {"reset":true} 丢弃上一轮错误改动，然后直接以原模板内容为准输出正确修改！
6. 按模板从上到下的顺序，想好一格就立刻输出一行，不要憋到最后。
7. 找不到的数据：留空并输出 miss 行。不要编造，不要写 N/A / TBA。
8. 标了 [公式] 的格子（合计、金额等）不要写，系统打开时会自动重算。
9. 最后一行 say：说清实际改了哪些格、还缺什么（直接打字补充即可，不要让用户去选什么）。

## 填写原则
- 忠实保真：公司名、地址、品名型号、港口、提单号、柜号、金额、数量、重量照抄原文，一字不改。
- 语言跟随模板：英文单证用英文（大写），中文模板用中文。
- 日期跟随模板里已有的写法（如 16-Nov-26、2026-11-16、NOV.16,2026），没有示例就用 YYYY-MM-DD。
- 数字不带千分位和币种符号（模板格子本身写着币种的除外）。
- 合理默认：原产地 CHINA；没有唛头写 N/M；包装单位 CARTONS（原地微调时若模板已有值则保持原值）。`.trim();

/** 忽略仅含默认卖方/当天日期的空草稿，避免把公司自己的卖方信息误当成新买方数据 */
const DEFAULT_ONLY_KEYS = new Set<string>([
  "sellerName",
  "sellerNameCn",
  "sellerAddress",
  "sellerTel",
  "sellerEmail",
  "sellerWebsite",
  "sellerSalesContact",
  "sellerLogoUrl",
  "sellerStampUrl",
  "sellerSignatureUrl",
  "signer",
  "date",
  "currency",
  "origin",
  "packageUnit",
  "marks",
]);

function compactDoc(d: DocData) {
  const o: Record<string, unknown> = {};
  let hasBusiness = false;
  for (const k of FIELD_KEYS) {
    if (!d[k]) continue;
    if (k.startsWith("seller") || k === "signer") continue; // 绝不把卖方固定信息当客户数据喂给填表 AI
    if (!DEFAULT_ONLY_KEYS.has(k)) hasBusiness = true;
    o[k] = d[k];
  }
  if (d.items.length) {
    o.items = d.items;
    hasBusiness = true;
  }
  if (d.charges.length) {
    o.charges = d.charges;
    hasBusiness = true;
  }
  return hasBusiness ? JSON.stringify(o) : "";
}

function priorText(prior: FillPrior | null) {
  if (!prior || (!prior.writes.length && !prior.items?.length)) return "";
  const lines = prior.writes.map((w) => `${w.ref}=${JSON.stringify(w.v)}`);
  if (prior.table && prior.items?.length) {
    lines.push(`明细区 ${JSON.stringify(prior.table)}，共 ${prior.items.length} 条：`);
    prior.items.forEach((it) => lines.push(JSON.stringify(it)));
  }
  return lines.join("\n");
}

function isImgUrl(v: unknown): v is string {
  return typeof v === "string" && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(v) && v.length < 8_000_000;
}

function cleanAttachments(raw: unknown): DocAttachment[] {
  return (Array.isArray(raw) ? raw : [])
    .slice(0, 6)
    .map((x) => {
      const r = (x ?? {}) as Record<string, unknown>;
      const urls = Array.isArray(r.imageDataUrls) ? r.imageDataUrls.filter(isImgUrl).slice(0, 6) : [];
      return {
        name: typeof r.name === "string" ? r.name.slice(0, 200) : "file",
        mime: typeof r.mime === "string" ? r.mime.slice(0, 120) : "application/octet-stream",
        ...(typeof r.text === "string" && r.text.trim() ? { text: r.text.slice(0, 30_000) } : {}),
        ...(isImgUrl(r.imageDataUrl) ? { imageDataUrl: r.imageDataUrl } : {}),
        ...(urls.length ? { imageDataUrls: urls } : {}),
      };
    })
    .filter((a) => a.text || a.imageDataUrl || a.imageDataUrls?.length);
}

function cleanPrior(raw: unknown): FillPrior | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const writes: FillWrite[] = (Array.isArray(r.writes) ? r.writes : [])
    .slice(0, 800)
    .map((w) => w as Record<string, unknown>)
    .filter((w) => typeof w?.ref === "string" && typeof w?.v === "string")
    .map((w) => ({ ref: String(w.ref).slice(0, 40), v: String(w.v).slice(0, 2000), ...(typeof w.label === "string" ? { label: w.label.slice(0, 60) } : {}) }));
  const t = r.table as Record<string, unknown> | null | undefined;
  const table: FillTable | null =
    t && Number.isFinite(Number(t.start)) ? { start: Number(t.start), sample: Math.max(1, Number(t.sample ?? 1)), ...(t.table !== undefined ? { table: Number(t.table) } : {}) } : null;
  const items: FillItem[] = (Array.isArray(r.items) ? r.items : []).slice(0, 300).map((it) => {
    const o: FillItem = {};
    for (const [k, v] of Object.entries((it ?? {}) as Record<string, unknown>)) if (typeof v === "string") o[k.slice(0, 4)] = v.slice(0, 1000);
    return o;
  });
  return { writes, table, items };
}

/** 话里提到的订单号（如 SO20261022-01）顺手从 CRM 带出资料 */
async function orderFromMessage(user: Parameters<typeof findOrders>[0], message: string) {
  const token = /\b[A-Z]{1,4}-?\d{6,}(?:-\d+)?\b/i.exec(message)?.[0];
  if (!token) return null;
  const hit = (await findOrders(user, token, 1).catch(() => []))[0];
  if (!hit) return null;
  const data = await orderPrefill(user, hit.id).catch(() => null);
  return data ? { no: hit.no, data } : null;
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("请先登录", 401);
  if (!canUseTradeDocs(user)) return fail("没有访问单据工作台的权限", 403);
  if (!can(user, "ai.use")) return fail("没有使用 AI 的权限", 403);
  if (!aiConfigured()) return fail("AI 还没有配置", 503);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const tpl = (body?.template ?? {}) as Record<string, unknown>;
  const template: FillTemplateRef = {
    key: typeof tpl.key === "string" ? tpl.key : "",
    name: typeof tpl.name === "string" ? tpl.name.slice(0, 200) : "模板",
    format: tpl.format === "docx" ? "docx" : "xlsx",
  };
  if (!template.key.startsWith(`${user.tenantId}/doc-fill/tpl-`)) return fail("模板文件无效，请重新上传", 400);
  const message = typeof body?.message === "string" ? body.message.trim().slice(0, 20_000) : "";
  const attachments = cleanAttachments(body?.attachments);
  const prior = cleanPrior(body?.prior);
  const docData = body?.docData ? normalizeDoc(body.docData) : null;
  const docType = isDocType(body?.docType) ? body.docType : null;
  const history = (Array.isArray(body?.history) ? body.history : [])
    .filter((m): m is { role: "user" | "assistant"; text: string } => !!m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string")
    .slice(-6)
    .map((m) => ({ role: m.role, text: m.text.slice(0, 4000) }));

  const enc = new TextEncoder();
  const abort = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    async start(c) {
      const emit = (e: FillEvent) => {
        if (abort.signal.aborted) return;
        try {
          c.enqueue(enc.encode(`${JSON.stringify(e)}\n`));
        } catch {
          abort.abort();
        }
      };
      try {
        emit({ t: "status", text: "正在读取模板" });
        const tplBuf = await getObject(template.key);
        const xlsx = template.format === "xlsx" ? await buildXlsxModel(tplBuf) : null;
        const docx = template.format === "docx" ? await buildDocxModel(tplBuf) : null;
        const model = xlsx?.model ?? docx!;
        emit({ t: "model", model, template });

        const order = await orderFromMessage(user, message);
        const sources: string[] = [];
        const images: ContentPart[] = [];
        for (const a of attachments) {
          if (a.text) sources.push(`--- 数据：${a.name} ---\n${a.text.slice(0, 24_000)}`);
          else if (a.imageDataUrls?.length) {
            sources.push(`--- 数据：${a.name}（扫描件，共 ${a.imageDataUrls.length} 页，见附图）---`);
            for (const u of a.imageDataUrls.slice(0, 6)) images.push({ type: "image_url", image_url: { url: u } });
          } else if (a.imageDataUrl) {
            sources.push(`--- 数据：${a.name}（图片，见附图）---`);
            images.push({ type: "image_url", image_url: { url: a.imageDataUrl } });
          }
        }
        const docJson = docData ? compactDoc(docData) : "";
        if (docJson) sources.push(`--- 数据：单据工作台里现有的资料${docType ? `（当前是${TEMPLATES[docType].name}）` : ""} ---\n${docJson}`);
        if (order) sources.push(`--- 数据：CRM 订单 ${order.no} ---\n${JSON.stringify(order.data)}`);

        const priorBlock = priorText(prior);
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: user.timezone || "Asia/Shanghai",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date());
        const userText = [
          `## 今天日期\n${today}`,
          `## 用户要求\n${message || "把数据填进模板，生成最终文件。"}`,
          `## 模板 A：${template.name}\n${xlsx ? describeXlsxForAi(xlsx.model) : describeDocxForAi(docx!)}`,
          priorBlock
            ? `## 上一版已填内容（用户在此基础上要求修改）\n${priorBlock}\n若只是追加微调，只输出需要新增或修改的格子；若用户指出上一版改错了或要保留原模板里的某项内容，请先输出 {"reset":true} 回到原模板，再输出正确修改。`
            : "",
          sources.length
            ? `## 数据 B（全量换血模式：按下方数据覆盖模板中的旧客户/旧单号/旧货物）\n${sources.join("\n\n")}`
            : "## 模式：原地微调（用户未上传新数据文件）\n请严格保留原模板中用户未要求修改的旧买方、旧单号、旧品名、旧单价、旧港口与条款，严禁擅自清空！只修改或删除用户明确提到的项。",
        ]
          .filter(Boolean)
          .join("\n\n");

        const messages: ChatMessage[] = [
          ...history.map((m) => ({ role: m.role, content: m.text }) as ChatMessage),
          { role: "user", content: images.length ? [{ type: "text", text: userText }, ...images] : userText },
        ];

        emit({ t: "status", text: sources.length ? "正在比对模板与资料" : "正在分析模板" });

        const writes: FillWrite[] = [];
        const items: FillItem[] = [];
        const missing: FillMissing[] = [];
        let table: FillTable | null = null;
        let resetPrior = false;
        let summary = "";
        let pending = "";
        let started = false;

        const handleLine = (raw: string) => {
          // 模型偶尔把两条 JSON 挤在一行
          for (const piece of raw.split(/}\s*(?=\{")/).map((s, i, arr) => (i < arr.length - 1 ? `${s}}` : s))) {
            const line = parseFillLine(piece, template.format);
            if (!line) continue;
            if (!started) {
              started = true;
              emit({ t: "status", text: "正在呼叫小弟填写" });
            }
            switch (line.kind) {
              case "reset":
                resetPrior = true;
                writes.length = 0;
                items.length = 0;
                missing.length = 0;
                table = null;
                emit({ t: "reset" });
                break;
              case "write":
                writes.push(line.write);
                emit({ t: "write", ref: line.write.ref, v: line.write.v, ...(line.write.label ? { label: line.write.label } : {}) });
                break;
              case "table":
                table = line.table;
                items.length = 0;
                emit({ t: "table", table: line.table });
                break;
              case "item":
                if (!table) break;
                items.push(line.item);
                emit({ t: "item", idx: items.length - 1, cells: line.item });
                break;
              case "miss":
                missing.push({ label: line.label, ...(line.ref ? { ref: line.ref } : {}) });
                break;
              case "say":
                summary = line.text;
                break;
            }
          }
        };

        for await (const ev of aiToolStream({
          system: RULES,
          messages,
          model: MODEL,
          thinking: THINKING,
          maxTokens: 12_000,
          temperature: 0.1,
          timeoutMs: 240_000,
        })) {
          if (abort.signal.aborted) return;
          if (ev.type !== "text") continue;
          pending += ev.text;
          let i: number;
          while ((i = pending.indexOf("\n")) >= 0) {
            handleLine(pending.slice(0, i));
            pending = pending.slice(i + 1);
          }
        }
        if (pending.trim()) handleLine(pending);

        if (!writes.length && !items.length && !prior) {
          emit({ t: "error", message: "AI 没有找到能填的内容，请确认数据文件里有对应信息，或直接说要填什么" });
          return;
        }

        const merged = mergeFill(prior, { writes, table, items, reset: resetPrior });
        if (missing.length) emit({ t: "missing", items: missing });
        if (summary) emit({ t: "text", text: summary });

        emit({ t: "status", text: "正在生成文件" });
        const out =
          template.format === "xlsx"
            ? await applyXlsxFill(tplBuf, xlsx!.target, xlsx!.model.merges, merged.writes, merged.table, merged.items)
            : await applyDocxFill(tplBuf, merged.writes, merged.table, merged.items);
        const key = `${user.tenantId}/doc-fill/out-${Date.now().toString(36)}${randomBytes(6).toString("hex")}.${template.format}`;
        await putObject(key, out, {
          contentType:
            template.format === "xlsx"
              ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        });
        const base = template.name.replace(/\.(xlsx|xls|xlsm|docx|doc)$/i, "").replace(/（已填）$/, "");
        emit({
          t: "file",
          key,
          name: `${base}（已填）.${template.format}`,
          format: template.format,
          writes: merged.writes,
          table: merged.table,
          items: merged.items,
        });
      } catch (e) {
        console.error("[doc-fill]", e);
        emit({ t: "error", message: e instanceof AiError ? e.message : e instanceof Error ? e.message : "填写失败，请重试" });
      } finally {
        emit({ t: "done" });
        if (!abort.signal.aborted) c.close();
      }
    },
    cancel() {
      abort.abort();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
