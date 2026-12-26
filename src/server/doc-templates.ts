import "server-only";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { aiJson, aiConfigured } from "@/server/ai";
import type { CurrentUser } from "@/server/auth";
import { tenantDb } from "@/server/db";
import { officeToPdf } from "@/server/office";
import { deleteObject, getObject, putObject } from "@/server/storage";
import { amountInWords, formatMoneySymbol, formatPrice, formatQty } from "@/lib/docs";
import {
  FIELDS,
  FIELD_KEYS,
  ITEM_COLS,
  TEMPLATES,
  dedupDocRemark,
  fmtDate,
  goodsDescription,
  isDocType,
  isFieldKey,
  lineAmount,
  packagesInWords,
  parseNum,
  totals,
  type DocData,
  type DocItem,
  type DocType,
  type ItemCol,
} from "@/lib/trade-docs/schema";
import {
  SPECIAL_FIELD_LABELS,
  type CellMapping,
  type DateStyle,
  type DocxItemsTableMapping,
  type DocxTargetMapping,
  type ItemsTableMapping,
  type MappedFieldKey,
  type SpecialFieldKey,
  type TemplateMapping,
  type TemplateSheetSummary,
  type TradeDocTemplateSummary,
} from "@/lib/trade-docs/template-types";

/*
 * 企业自定义原版模板（.xlsx / .docx）引擎：
 * 1. 上传：原文件存入 storage（支持 .xlsx / .docx；若服务器有 LibreOffice，旧版 .xls / .doc 自动转成 .xlsx / .docx）。
 * 2. AI 识别：抽取每个工作表的非空单元格坐标与内容（或 Word 段落/表格坐标），交给 AI 自动生成结构化字段映射（零占位符语法）。
 * 3. 原样保真导出：直接打开原始 ZIP 包进行外科手术式 XML 补丁替换——100% 保留原文件的字体、边框、列宽、行高、合并单元格、公式、打印缩放以及原件内嵌的红章/手写签名图片！
 */

const SOFFICE = process.env.SOFFICE_PATH || "soffice";

// ── XML / 坐标工具 ──

export function xmlEscape(s: string) {
  return s
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function xmlUnescape(s: string) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h: string) => {
      const cp = parseInt(h, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#(\d+);/g, (m, d: string) => {
      const cp = parseInt(d, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&amp;/g, "&");
}

export function parseCellRef(ref: string): { col: string; row: number } | null {
  const m = /^([A-Z]+)(\d+)$/.exec(ref.toUpperCase().trim());
  return m ? { col: m[1], row: Number(m[2]) } : null;
}

export function colToIndex(col: string): number {
  let n = 0;
  for (const ch of col.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** 将旧版 .xls / .doc 通过 LibreOffice 转为 .xlsx / .docx（服务器 Docker 镜像已装 soffice） */
export async function convertLegacyOffice(buf: Buffer, ext: "xls" | "doc"): Promise<Buffer | null> {
  const target = ext === "xls" ? "xlsx" : "docx";
  const dir = await mkdtemp(path.join(os.tmpdir(), "crm-tpl-conv-"));
  try {
    const input = path.join(dir, `in.${ext}`);
    await writeFile(input, buf);
    await new Promise<void>((resolve, reject) =>
      execFile(
        SOFFICE,
        [
          `-env:UserInstallation=file://${path.join(dir, "lo-profile")}`,
          "--headless",
          "--norestore",
          "--nologo",
          "--nolockcheck",
          "--convert-to",
          target,
          "--outdir",
          dir,
          input,
        ],
        { timeout: 60_000 },
        (err) => (err ? reject(err) : resolve()),
      ),
    );
    const out = await readFile(path.join(dir, `in.${target}`));
    return out.length > 200 ? out : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ── 1. 解析 .xlsx 结构给 AI 识别 ──

type ExtractedCell = { ref: string; row: number; col: string; text: string; isFormula: boolean; formula?: string };
type ExtractedSheet = { name: string; target: string; hasImages: boolean; cells: ExtractedCell[] };

export function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml))) {
    // 剔除中日文注音 <rPh> 节点，避免把拼音/假名拼进正文
    const body = m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
    let text = "";
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(body))) text += xmlUnescape(tm[1]);
    out.push(text);
  }
  return out;
}

export function parseWorkbookSheets(wbXml: string, relsXml: string): { name: string; target: string }[] {
  const relMap = new Map<string, string>();
  const relRe = /<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"[^>]*\/?>/g;
  let rm: RegExpExecArray | null;
  while ((rm = relRe.exec(relsXml))) relMap.set(rm[1], rm[2]);
  // 兼容 Target 在 Id 前的属性顺序
  const relRe2 = /<Relationship\b[^>]*\bTarget="([^"]+)"[^>]*\bId="([^"]+)"[^>]*\/?>/g;
  while ((rm = relRe2.exec(relsXml))) if (!relMap.has(rm[2])) relMap.set(rm[2], rm[1]);

  const sheets: { name: string; target: string }[] = [];
  const shRe = /<sheet\b([^>]+)\/?>/g;
  let sm: RegExpExecArray | null;
  while ((sm = shRe.exec(wbXml))) {
    const attrs = sm[1];
    const name = /\bname="([^"]+)"/.exec(attrs)?.[1];
    const rid = /\br:id="([^"]+)"/.exec(attrs)?.[1];
    if (!name || !rid) continue;
    const rawTarget = relMap.get(rid);
    if (!rawTarget) continue;
    const clean = rawTarget.replace(/^\/+/, "");
    const target = clean.startsWith("xl/") ? clean : `xl/${clean}`;
    sheets.push({ name: xmlUnescape(name), target });
  }
  return sheets;
}

export function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 36526 || serial > 60000) return null; // 2000 ~ 2064
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export async function inspectXlsxStructure(buf: Buffer): Promise<ExtractedSheet[]> {
  const zip = await JSZip.loadAsync(buf);
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !relsXml) throw new Error("无效的 .xlsx 文件");
  const ssXml = await zip.file("xl/sharedStrings.xml")?.async("string");
  const ss = ssXml ? parseSharedStrings(ssXml) : [];
  const sheets = parseWorkbookSheets(wbXml, relsXml);

  const out: ExtractedSheet[] = [];
  for (const sh of sheets) {
    const xml = await zip.file(sh.target)?.async("string");
    if (!xml) continue;
    const hasImages = /<drawing\b/.test(xml);
    const cells: ExtractedCell[] = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(xml))) {
      const attrs = cm[1];
      const inner = cm[2] ?? "";
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      if (!ref) continue;
      const parsed = parseCellRef(ref);
      if (!parsed) continue;
      const t = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "";
      const fMatch = /<f\b[^>]*?(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner);
      const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
      let text = "";
      if (t === "s" && vMatch) {
        const idx = Number(vMatch[1]);
        text = ss[idx] ?? "";
      } else if (t === "inlineStr") {
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(inner))) text += xmlUnescape(tm[1]);
      } else if (vMatch) {
        text = xmlUnescape(vMatch[1]);
        // Excel 日期序列号提示给 AI
        if (!t && /^\d{5}$/.test(text) && !fMatch) {
          const iso = excelSerialToIso(Number(text));
          if (iso) text = `${text} (Excel日期约 ${iso})`;
        }
      }
      if (text.trim() || fMatch) {
        cells.push({
          ref,
          row: parsed.row,
          col: parsed.col,
          text: text.trim().slice(0, 400),
          isFormula: !!fMatch,
          ...(fMatch?.[1] ? { formula: xmlUnescape(fMatch[1]).slice(0, 120) } : {}),
        });
      }
    }
    out.push({ name: sh.name, target: sh.target, hasImages, cells });
  }
  return out;
}

// ── 2. 解析 .docx 结构给 AI 识别 ──

type XmlNodeRange = { start: number; end: number; content: string };

/** 在 Word XML 中查找平衡标签（避免嵌套表格导致正则误匹配） */
export function findBalancedTags(xml: string, tag: string): XmlNodeRange[] {
  const out: XmlNodeRange[] = [];
  const openRe = new RegExp(`<${tag}(?:\\s[^>]*)?>`, "g");
  const closeStr = `</${tag}>`;
  let pos = 0;
  while (pos < xml.length) {
    openRe.lastIndex = pos;
    const m = openRe.exec(xml);
    if (!m) break;
    if (m[0].endsWith("/>")) {
      out.push({ start: m.index, end: m.index + m[0].length, content: m[0] });
      pos = m.index + m[0].length;
      continue;
    }
    let depth = 1;
    let cursor = m.index + m[0].length;
    while (depth > 0 && cursor < xml.length) {
      const nextClose = xml.indexOf(closeStr, cursor);
      if (nextClose < 0) break;
      openRe.lastIndex = cursor;
      const nextOpen = openRe.exec(xml);
      if (nextOpen && nextOpen.index < nextClose) {
        if (!nextOpen[0].endsWith("/>")) depth++;
        cursor = nextOpen.index + nextOpen[0].length;
      } else {
        depth--;
        cursor = nextClose + closeStr.length;
      }
    }
    if (depth === 0) {
      out.push({ start: m.index, end: cursor, content: xml.slice(m.index, cursor) });
      pos = cursor;
    } else {
      break;
    }
  }
  return out;
}

export function paragraphText(pXml: string): string {
  let out = "";
  const tokenRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:br\b[^>]*\/?>|<w:tab\b[^>]*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(pXml))) {
    if (m[1] !== undefined) out += xmlUnescape(m[1]);
    else if (m[0].startsWith("<w:br")) out += "\n";
    else out += " ";
  }
  return out.trim();
}

type ExtractedDocxNode = { loc: string; text: string };

export async function inspectDocxStructure(buf: Buffer): Promise<{ nodes: ExtractedDocxNode[]; tableCount: number }> {
  const zip = await JSZip.loadAsync(buf);
  const docXml = await zip.file("word/document.xml")?.async("string");
  if (!docXml) throw new Error("无效的 .docx 文件");
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(docXml);
  if (!bodyMatch) throw new Error("无法读取 Word 正文");
  const body = bodyMatch[1];

  const tables = findBalancedTags(body, "w:tbl");
  const allParagraphs = findBalancedTags(body, "w:p");
  const inTable = (idx: number) => tables.some((tb) => idx >= tb.start && idx < tb.end);

  const nodes: ExtractedDocxNode[] = [];
  let pIdx = 0;
  for (const p of allParagraphs) {
    if (inTable(p.start)) continue;
    const txt = paragraphText(p.content);
    if (txt) nodes.push({ loc: `p:${pIdx}`, text: txt.slice(0, 400) });
    pIdx++;
  }
  tables.forEach((tb, tIdx) => {
    const rows = findBalancedTags(tb.content, "w:tr");
    rows.forEach((tr, rIdx) => {
      const cells = findBalancedTags(tr.content, "w:tc");
      cells.forEach((tc, cIdx) => {
        const ps = findBalancedTags(tc.content, "w:p");
        ps.forEach((p, pi) => {
          const txt = paragraphText(p.content);
          if (txt) nodes.push({ loc: `t:${tIdx}:r:${rIdx}:c:${cIdx}:p:${pi}`, text: txt.slice(0, 400) });
        });
      });
    });
  });

  return { nodes, tableCount: tables.length };
}

// ── 3. AI 自动识别字段映射（零占位符语法！） ──

const ALL_SPECIAL_KEYS = Object.keys(SPECIAL_FIELD_LABELS) as SpecialFieldKey[];
const isValidMappedField = (k: unknown): k is MappedFieldKey =>
  typeof k === "string" && (isFieldKey(k) || (ALL_SPECIAL_KEYS as string[]).includes(k));
const VALID_ITEM_FIELDS = new Set<string>([...Object.keys(ITEM_COLS), "lineNo", "lineAmount", "fullDesc"]);

function fieldCatalogForMapper() {
  const normal = FIELD_KEYS.map((k) => `${k}(${FIELDS[k].label})`).join("、");
  const special = ALL_SPECIAL_KEYS.map((k) => `${k}(${SPECIAL_FIELD_LABELS[k]})`).join("、");
  const items = [
    ...Object.entries(ITEM_COLS).map(([k, l]) => `${k}(${l})`),
    "lineNo(序号)",
    "lineAmount(行金额)",
    "fullDesc(完整品名+规格)",
  ].join("、");
  return `普通字段：${normal}\n聚合/特殊字段：${special}\n明细行字段：${items}`;
}

export async function analyzeXlsxTemplateWithAi(
  buf: Buffer,
  docType: DocType | "multi",
  sheetName?: string | null,
): Promise<{ mapping: TemplateMapping; sheets: TemplateSheetSummary[] }> {
  const extracted = await inspectXlsxStructure(buf);
  const sheets: TemplateSheetSummary[] = extracted.map((s) => ({
    name: s.name,
    nonEmptyCells: s.cells.length,
    hasImages: s.hasImages,
  }));

  const targetSheets = sheetName
    ? extracted.filter((s) => s.name === sheetName)
    : docType === "multi"
      ? extracted.filter((s) => s.cells.length > 0).slice(0, 10)
      : extracted.filter((s) => s.cells.length > 0).slice(0, 1);

  if (!aiConfigured() || !targetSheets.length) {
    return {
      sheets,
      mapping: { format: "xlsx", summary: "未配置 AI 或工作表为空，请手动添加映射。", cells: [], itemsTables: [], chargesRows: [] },
    };
  }

  const sheetDump = targetSheets
    .map((sh) => {
      const lines = sh.cells
        .slice(0, 140)
        .map((c) => `  ${c.ref}${c.isFormula ? ` [公式:${c.formula}]` : ""}: ${c.text.replace(/\n/g, "\\n")}`)
        .join("\n");
      return `### 工作表 "${sh.name}"（非空单元格 ${sh.cells.length} 个）\n${lines}`;
    })
    .join("\n\n");

  const typeHint = docType === "multi" ? "多工作表外贸全套单据" : `${TEMPLATES[docType].name}（${TEMPLATES[docType].en}）`;

  const raw = await aiJson<Partial<TemplateMapping>>({
    system:
      "你是资深外贸单证系统架构师，负责分析企业上传的原版 Excel 外贸单据，找出其中「需要按新订单动态替换的单元格」以及「产品明细循环行」，输出严格 JSON。",
    messages: [
      {
        role: "user",
        content: `下面是一份企业原版 Excel 模板（目标单据类型：${typeHint}）。请分析哪些单元格是动态业务数据（**不要**映射静态表头标题、不要映射带公式的计算单元格或跨表引用公式单元格，因为公式会被原样保留并自动重算！）。

${fieldCatalogForMapper()}

请严格输出以下结构的 JSON（只输出 JSON，不要解释文字）：
{
  "summary": "一句简体中文总结：识别了哪几个工作表、多少个字段与明细表",
  "cells": [
    {
      "sheet": "工作表名",
      "ref": "单元格坐标如 F4",
      "field": "单据字段键名，如果是多个字段拼在一起或带固定英文前缀则填 __composite__",
      "pattern": "仅当 field 为 __composite__ 或需要保留前缀时填写，如 'DATE:{{date}}' 或 '{{buyerName}}\\n{{buyerAddress}}'",
      "dateStyle": "如果是日期单元格，选 upper | upperSpace | en | dmy | iso 之一",
      "valueType": "数字单元格填 number，其余填 string",
      "sample": "原格示例值（最多 40 字）",
      "label": "给用户看的中文说明，如 'PI 编号'、'买方信息块'"
    }
  ],
  "itemsTables": [
    {
      "sheet": "工作表名",
      "startRow": 11,
      "sampleRowCount": 2,
      "columns": [
        { "col": "C", "itemField": "itemNo", "valueType": "string" },
        { "col": "G", "itemField": "qty", "valueType": "number" },
        { "col": "I", "itemField": "lineAmount", "valueType": "number", "preserveFormula": true }
      ]
    }
  ],
  "chargesRows": [
    { "sheet": "工作表名", "row": 13, "labelCol": "A", "amountCol": "I" }
  ]
}

规则：
1. **绝对不要**把带 [公式:...] 的合计单元格、跨表引用单元格（如 '7份Packing list'!B6）放进 cells！只映射真正的数据源单元格，下游引用公式会自动跟着更新。
2. 明细行里的金额列如果原文件是公式（如 H11*G11），在 itemsTables.columns 里标 "preserveFormula": true；同时记得把包装列（packing）也映射进 itemsTables.columns。
3. 数量、单价、箱数、净重、毛重、体积、运费金额请设 "valueType": "number"，保证 Excel SUM() 等公式正常运算。
4. 字段精确对应：PI No / Invoice No → no；Job No → jobNo；Contract No → contractNo；Loading port → loadingPort；Type（如 by express / 1 X 40'HQ）→ containerType；不要把静态标签或备注地址误映射成其他字段。
5. 如果某格原本是「固定标签 + 值」混在一格里（如 "ON BOARD DATE:NOV.11.2026"、"CONTAINER NO.:TCNU9032637"），务必用 field="__composite__" 和 pattern="ON BOARD DATE:{{onBoardDate}}" 保留原标签！
6. 单元格不要同时既放在 itemsTables 里又放在 cells 里。

原文件内容：
${sheetDump}`,
      },
    ],
    maxTokens: 6000,
    timeoutMs: 90_000,
  });

  return { sheets, mapping: sanitizeMapping({ ...raw, format: "xlsx" }) };
}

export async function analyzeDocxTemplateWithAi(
  buf: Buffer,
  docType: DocType | "multi",
): Promise<{ mapping: TemplateMapping; sheets: TemplateSheetSummary[] }> {
  const { nodes, tableCount } = await inspectDocxStructure(buf);
  const sheets: TemplateSheetSummary[] = [{ name: `Word 正文（${tableCount} 个表格）`, nonEmptyCells: nodes.length }];

  if (!aiConfigured() || !nodes.length) {
    return {
      sheets,
      mapping: { format: "docx", summary: "未配置 AI 或文档为空，请手动添加映射。", docxTargets: [], docxItemsTables: [] },
    };
  }

  const dump = nodes
    .slice(0, 160)
    .map((n) => `  [${n.loc}]: ${n.text.replace(/\n/g, "\\n")}`)
    .join("\n");
  const typeHint = docType === "multi" ? "外贸单据" : `${TEMPLATES[docType].name}（${TEMPLATES[docType].en}）`;

  const raw = await aiJson<Partial<TemplateMapping>>({
    system: "你是资深外贸单证系统架构师，负责分析企业上传的原版 Word（.docx）外贸单据，识别动态业务字段所在段落或表格单元格坐标，输出严格 JSON。",
    messages: [
      {
        role: "user",
        content: `下面是一份企业原版 Word 单据（目标类型：${typeHint}）。请识别出所有需要按新单据替换的坐标 [loc]（静态标签不要映射；如果是「标签 + 值」在同一段落，用 __composite__ 和 pattern 保留原标签）。

${fieldCatalogForMapper()}

请严格输出 JSON：
{
  "summary": "一句简体中文总结：识别了多少个动态字段",
  "docxTargets": [
    {
      "loc": "原坐标，如 t:0:r:1:c:1:p:0 或 p:2",
      "field": "单据字段键名或 __composite__",
      "pattern": "仅当组合字段或需保留原标签前缀时填，如 'Dear {{buyerContact}},'",
      "dateStyle": "日期格式 upper | upperSpace | en | dmy | iso",
      "sample": "原段示例文字（最多 40 字）",
      "label": "给用户看的中文说明"
    }
  ],
  "docxItemsTables": [
    {
      "tableIdx": 0,
      "startRow": 1,
      "sampleRowCount": 1,
      "columns": [
        { "colIdx": 0, "itemField": "itemNo" }
      ]
    }
  ]
}

Word 节点清单：
${dump}`,
      },
    ],
    maxTokens: 5000,
    timeoutMs: 90_000,
  });

  return { sheets, mapping: sanitizeMapping({ ...raw, format: "docx" }) };
}

/** 清洗并规范化映射 JSON（前后端保存前统一过一遍） */
export function sanitizeMapping(raw: Partial<TemplateMapping>): TemplateMapping {
  const format = raw.format === "docx" ? "docx" : "xlsx";
  const validDate = (v: unknown): DateStyle | undefined =>
    v === "upper" || v === "upperSpace" || v === "en" || v === "dmy" || v === "iso" ? v : undefined;

  const cells: CellMapping[] = (Array.isArray(raw.cells) ? raw.cells : [])
    .slice(0, 300)
    .filter((c) => c && typeof c.sheet === "string" && typeof c.ref === "string" && parseCellRef(c.ref) && isValidMappedField(c.field))
    .map((c) => ({
      sheet: c.sheet,
      ref: c.ref.toUpperCase().trim(),
      field: c.field,
      ...(typeof c.pattern === "string" && c.pattern.trim() ? { pattern: c.pattern.slice(0, 1000) } : {}),
      ...(validDate(c.dateStyle) ? { dateStyle: validDate(c.dateStyle) } : {}),
      valueType: c.valueType === "number" ? "number" : "string",
      ...(typeof c.sample === "string" ? { sample: c.sample.slice(0, 120) } : {}),
      ...(typeof c.label === "string" ? { label: c.label.slice(0, 80) } : {}),
    }));

  const itemsTables: ItemsTableMapping[] = (Array.isArray(raw.itemsTables) ? raw.itemsTables : [])
    .slice(0, 20)
    .filter((t) => t && typeof t.sheet === "string" && Number.isInteger(t.startRow) && t.startRow > 0)
    .map((t) => ({
      sheet: t.sheet,
      startRow: t.startRow,
      sampleRowCount: Math.max(1, Math.min(50, Math.floor(Number(t.sampleRowCount) || 1))),
      columns: (Array.isArray(t.columns) ? t.columns : [])
        .filter((col) => col && typeof col.col === "string" && /^[A-Z]+$/i.test(col.col.trim()) && VALID_ITEM_FIELDS.has(col.itemField))
        .map((col) => ({
          col: col.col.toUpperCase().trim(),
          itemField: col.itemField,
          valueType: (col.valueType === "number" ? "number" : "string") as "string" | "number",
          ...(col.preserveFormula ? { preserveFormula: true } : {}),
        })),
    }))
    .filter((t) => t.columns.length > 0);

  const chargesRows = (Array.isArray(raw.chargesRows) ? raw.chargesRows : [])
    .slice(0, 20)
    .filter(
      (r) =>
        r &&
        typeof r.sheet === "string" &&
        Number.isInteger(r.row) &&
        r.row > 0 &&
        /^[A-Z]+$/i.test(r.labelCol || "") &&
        /^[A-Z]+$/i.test(r.amountCol || ""),
    )
    .map((r) => ({
      sheet: r.sheet,
      row: r.row,
      labelCol: r.labelCol.toUpperCase().trim(),
      amountCol: r.amountCol.toUpperCase().trim(),
    }));

  const docxTargets: DocxTargetMapping[] = (Array.isArray(raw.docxTargets) ? raw.docxTargets : [])
    .slice(0, 300)
    .filter((t) => t && typeof t.loc === "string" && /^(p:\d+|t:\d+:r:\d+:c:\d+:p:\d+)$/.test(t.loc) && isValidMappedField(t.field))
    .map((t) => ({
      loc: t.loc,
      field: t.field,
      ...(typeof t.pattern === "string" && t.pattern.trim() ? { pattern: t.pattern.slice(0, 1000) } : {}),
      ...(validDate(t.dateStyle) ? { dateStyle: validDate(t.dateStyle) } : {}),
      ...(typeof t.sample === "string" ? { sample: t.sample.slice(0, 120) } : {}),
      ...(typeof t.label === "string" ? { label: t.label.slice(0, 80) } : {}),
    }));

  const docxItemsTables: DocxItemsTableMapping[] = (Array.isArray(raw.docxItemsTables) ? raw.docxItemsTables : [])
    .slice(0, 10)
    .filter((t) => t && Number.isInteger(t.tableIdx) && t.tableIdx >= 0 && Number.isInteger(t.startRow) && t.startRow >= 0)
    .map((t) => ({
      tableIdx: t.tableIdx,
      startRow: t.startRow,
      sampleRowCount: Math.max(1, Math.min(50, Math.floor(Number(t.sampleRowCount) || 1))),
      columns: (Array.isArray(t.columns) ? t.columns : [])
        .filter((c) => c && Number.isInteger(c.colIdx) && c.colIdx >= 0 && VALID_ITEM_FIELDS.has(c.itemField))
        .map((c) => ({ colIdx: c.colIdx, itemField: c.itemField })),
    }))
    .filter((t) => t.columns.length > 0);

  return {
    format,
    ...(typeof raw.summary === "string" ? { summary: raw.summary.slice(0, 400) } : {}),
    ...(format === "xlsx" ? { cells, itemsTables, chargesRows } : { docxTargets, docxItemsTables }),
  };
}

// ── 4. 计算字段值（支持普通字段、聚合字段、日期格式化、组合 pattern） ──

const DATE_FIELDS = new Set<string>(["date", "blIssueDate", "coDeclDate", "lcDate", "latestShipDate", "onBoardDate", "eta", "cargoReadyDate"]);

function resolveFieldValue(d: DocData, field: MappedFieldKey, dateStyle?: DateStyle, pattern?: string): string {
  const t = totals(d);
  const currency = d.currency || "USD";
  const fmtD = (v?: string) => {
    if (!v) return "";
    if (dateStyle === "iso") return v;
    return fmtDate(v, dateStyle ?? "upper");
  };

  const single = (k: string): string => {
    if (k === "__total__") return String(t.total || 0);
    if (k === "__subtotal__") return String(t.subtotal || 0);
    if (k === "__totalQty__") return t.mixedUnits ? "" : String(t.qty || 0);
    if (k === "__totalPackages__") return String(t.packages || 0);
    if (k === "__totalNw__") return String(t.nw || 0);
    if (k === "__totalGw__") return String(t.gw || 0);
    if (k === "__totalCbm__") return String(t.cbm || 0);
    if (k === "__amountWords__") return t.total > 0 ? amountInWords(t.total, currency) : "";
    if (k === "__goodsDesc__") return goodsDescription(d);
    if (k === "__termText__") return [d.tradeTerm, d.tradePlace].filter(Boolean).join(" ").toUpperCase();
    if (k === "__packagesWords__") return t.packages ? packagesInWords(t.packages, d.packageUnit || "CARTONS") : "";
    if (k === "docRemark") return dedupDocRemark(d);
    if (k === "drawee") return d.drawee?.trim() || d.issuingBank?.trim() || "";
    if (k === "blIssueDate") return fmtD(d.blIssueDate || d.onBoardDate || d.date);
    if (k === "coDeclDate") return fmtD(d.coDeclDate || d.onBoardDate || d.date);
    if (k === "contractNo") return d.contractNo || d.no || "";
    if (k === "destination") return d.destination || d.dischargePort || "";
    if (!isFieldKey(k)) return "";
    const raw = d[k] ?? "";
    return DATE_FIELDS.has(k) ? fmtD(raw) : raw;
  };

  if (pattern && pattern.includes("{{")) {
    return pattern
      .replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, key: string) => single(key))
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  return single(field);
}

function resolveItemValue(it: DocItem, idx: number, itemField: ItemCol | "lineNo" | "lineAmount" | "fullDesc", currency: string, asNumber?: boolean): string {
  if (itemField === "lineNo") return String(idx + 1);
  if (itemField === "lineAmount") {
    const amt = lineAmount(it);
    return asNumber ? String(amt) : formatMoneySymbol(amt, currency);
  }
  if (itemField === "fullDesc") {
    return [it.name, it.desc, it.spec].filter((s) => s?.trim()).join("\n");
  }
  const v = it[itemField] ?? "";
  if (asNumber) return v ? String(parseNum(v)) : "";
  if (itemField === "unitPrice" && v) return formatPrice(parseNum(v));
  if (itemField === "qty" && v) return formatQty(parseNum(v));
  return v;
}

// ── 5. 外科手术式 .xlsx 原样填充引擎（100% 保留字体、边框、列宽、行高、公式、红章签名图！） ──

export function shiftFormulaRefs(formula: string, fromRow: number, delta: number): string {
  if (!delta) return formula;
  return formula.replace(/(\$?[A-Z]+)(\$?)(\d+)/g, (full, col: string, abs: string, rowStr: string) => {
    const r = Number(rowStr);
    if (r >= fromRow) return `${col}${abs}${r + delta}`;
    return full;
  });
}

function remapRowFormula(formula: string, oldRow: number, newRow: number): string {
  if (oldRow === newRow) return formula;
  return formula.replace(/(\$?[A-Z]+)(\$?)(\d+)/g, (full, col: string, abs: string, rowStr: string) => {
    if (abs === "$") return full;
    return Number(rowStr) === oldRow ? `${col}${newRow}` : full;
  });
}

export function shiftRangeRef(range: string, fromRow: number, delta: number): string {
  return range.replace(/([A-Z]+)(\d+)/g, (_, col: string, r: string) => {
    const n = Number(r);
    return `${col}${n >= fromRow ? n + delta : n}`;
  });
}

export function buildCellXml(ref: string, styleAttr: string, value: string, valueType: "string" | "number"): string {
  if (value === "") return `<c r="${ref}"${styleAttr}/>`;
  if (valueType === "number") {
    const n = parseNum(value);
    if (Number.isFinite(n) && value.trim() !== "") return `<c r="${ref}"${styleAttr}><v>${n}</v></c>`;
  }
  return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
}

/** 替换或插入某行 XML 中的指定单元格（保留原 s="..." 样式索引） */
export function setCellInRowXml(rowXml: string, ref: string, value: string, valueType: "string" | "number"): string {
  const openRowXml = rowXml.endsWith("/>") ? `${rowXml.slice(0, -2).replace(/\s+$/, "")}></row>` : rowXml;
  const targetCol = colToIndex(parseCellRef(ref)!.col);
  // 匹配完整 <c r="REF"...>...</c> 或自闭合 <c r="REF".../>
  const existingRe = new RegExp(`<c\\b([^>]*?\\br="${ref}"[^>]*?)(?:/>|>([\\s\\S]*?)</c>)`);
  const existing = existingRe.exec(openRowXml);
  if (existing) {
    const attrs = existing[1];
    const styleMatch = /\bs="(\d+)"/.exec(attrs);
    const styleAttr = styleMatch ? ` s="${styleMatch[1]}"` : "";
    const replacement = buildCellXml(ref, styleAttr, value, valueType);
    return openRowXml.slice(0, existing.index) + replacement + openRowXml.slice(existing.index + existing[0].length);
  }
  // 该格原本不存在：按列序插入，保持 Excel 列序规范
  const newCell = buildCellXml(ref, "", value, valueType);
  const cellRe = /<c\b[^>]*\br="([A-Z]+)\d+"[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = cellRe.exec(openRowXml))) {
    if (colToIndex(m[1]) > targetCol) {
      return openRowXml.slice(0, m.index) + newCell + openRowXml.slice(m.index);
    }
  }
  return openRowXml.replace(/<\/row>$/, () => `${newCell}</row>`);
}

export function shiftRowXml(rowXml: string, oldRow: number, newRow: number, shiftThreshold?: number, delta?: number): string {
  let out = rowXml.replace(/^(<row\b[^>]*\br=")\d+(")/, `$1${newRow}$2`);
  out = out.replace(/(<c\b[^>]*\br="[A-Z]+)\d+(")/g, `$1${newRow}$2`);
  // 更新公式里的行引用并清掉缓存 <v> 让 Excel 重算；兼容自闭合共享公式 <f t="shared" si="0"/>
  out = out.replace(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)(?:\s*<v>[\s\S]*?<\/v>)?/g, (full, fAttrs: string, fBody?: string) => {
    if (fBody === undefined) return `<f${fAttrs}/>`;
    const isClone = shiftThreshold === undefined || delta === undefined;
    const nf = isClone ? remapRowFormula(fBody, oldRow, newRow) : shiftFormulaRefs(fBody, shiftThreshold, delta);
    let attrs = fAttrs;
    if (isClone && /\bt="shared"/.test(attrs)) {
      // 克隆行不能重复声明共享公式主定义，退化为普通独立公式
      attrs = attrs.replace(/\s+\bt="shared"/g, "").replace(/\s+\bref="[^"]*"/g, "").replace(/\s+\bsi="\d+"/g, "");
    } else if (!isClone && /\bref="([^"]+)"/.test(attrs)) {
      attrs = attrs.replace(/(\bref=")([^"]+)(")/, (_, p1: string, r: string, p3: string) => `${p1}${shiftRangeRef(r, shiftThreshold, delta)}${p3}`);
    }
    return `<f${attrs}>${nf}</f>`;
  });
  return out;
}

/** 若动态插入明细行，平移该工作表关联 drawing 中位于插入点下方的图片（如红章与手签） */
export async function shiftSheetDrawings(
  zip: JSZip,
  sheetTarget: string,
  fromRow1Based: number,
  delta: number,
  insertedHeightPt = 0,
) {
  if (!delta) return;
  const dir = path.posix.dirname(sheetTarget);
  const base = path.posix.basename(sheetTarget);
  const relsPath = `${dir}/_rels/${base}.rels`;
  const relsXml = await zip.file(relsPath)?.async("string");
  if (!relsXml) return;
  const drawRe = /Target="([^"]*drawing[^"]*\.xml)"/gi;
  const deltaEmu = Math.round(insertedHeightPt * 12700);
  let m: RegExpExecArray | null;
  while ((m = drawRe.exec(relsXml))) {
    const drawPath = m[1].startsWith("/") ? m[1].replace(/^\/+/, "") : path.posix.normalize(path.posix.join(dir, m[1]));
    const drawXml = await zip.file(drawPath)?.async("string");
    if (!drawXml) continue;
    const threshold0 = fromRow1Based - 1; // drawing 行号是 0-based
    const updated = drawXml.replace(
      /<(?:xdr:)?(?:twoCellAnchor|oneCellAnchor)\b[\s\S]*?<\/(?:xdr:)?(?:twoCellAnchor|oneCellAnchor)>/g,
      (anchor) => {
        const fromRowMatch = /<(?:xdr:)?from>[\s\S]*?<(?:xdr:)?row>(\d+)<\/(?:xdr:)?row>/.exec(anchor);
        const shouldShiftY = fromRowMatch ? Number(fromRowMatch[1]) >= threshold0 : false;
        let out = anchor.replace(/(<(?:xdr:)?row>)(\d+)(<\/(?:xdr:)?row>)/g, (_, a: string, r: string, b: string) => {
          const n = Number(r);
          return `${a}${n >= threshold0 ? n + delta : n}${b}`;
        });
        if (shouldShiftY && deltaEmu > 0) {
          out = out.replace(/(<a:off\b[^>]*\by=")(\d+)(")/g, (_, a: string, y: string, b: string) => {
            return `${a}${Number(y) + deltaEmu}${b}`;
          });
        }
        return out;
      },
    );
    zip.file(drawPath, updated);
  }
}

export async function renderCustomXlsx(templateBuf: Buffer, mapping: TemplateMapping, data: DocData): Promise<Buffer> {
  const zip = await JSZip.loadAsync(templateBuf);
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !relsXml) throw new Error("模板文件已损坏（缺少 workbook.xml）");

  const sheets = parseWorkbookSheets(wbXml, relsXml);
  const sheetTargetMap = new Map(sheets.map((s) => [s.name, s.target]));
  const currency = data.currency || "USD";

  // 逐工作表处理：先动态扩充明细行并平移下方行号，再按平移后的行号写入单元格与费用行
  const sheetRowShifts = new Map<string, { afterRow: number; delta: number }[]>();

  const rowReOf = (r: number) => new RegExp(`<row\\b[^>]*\\br="${r}"[^>]*?(?:\\/>|>[\\s\\S]*?<\\/row>)`);

  for (const tbl of mapping.itemsTables ?? []) {
    const target = sheetTargetMap.get(tbl.sheet);
    if (!target) continue;
    let xml = await zip.file(target)?.async("string");
    if (!xml) continue;

    const items = data.items;
    const extra = Math.max(0, items.length - tbl.sampleRowCount);
    const tailStart = tbl.startRow + tbl.sampleRowCount;

    if (extra > 0) {
      // 1. 提取作为克隆蓝本的明细行 XML
      const protoRowNum = tbl.startRow + tbl.sampleRowCount - 1;
      const protoRe = rowReOf(protoRowNum);
      const protoMatch = protoRe.exec(xml);
      if (protoMatch) {
        const protoXml = protoMatch[0];
        // 2. 平移 tailStart 及以下所有行（兼容自闭合 <row/>）
        xml = xml.replace(/<row\b[^>]*\br="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g, (rowBlock, rStr: string) => {
          const r = Number(rStr);
          if (r >= tailStart) return shiftRowXml(rowBlock, r, r + extra, tailStart, extra);
          return rowBlock;
        });
        // 3. 插入克隆的新明细行紧跟 protoRowNum 后
        const clones: string[] = [];
        for (let k = 1; k <= extra; k++) {
          clones.push(shiftRowXml(protoXml, protoRowNum, protoRowNum + k));
        }
        xml = xml.replace(protoRe, (m) => m + clones.join(""));
        // 4. 扩展共享公式主定义范围（如果共享公式结束于 protoRowNum）
        xml = xml.replace(/<f\b([^>]*?\bt="shared"[^>]*?\bref=")([A-Z]+)(\d+):([A-Z]+)(\d+)("[^>]*>)/g, (full, p1: string, c1: string, r1: string, c2: string, r2: string, p6: string) => {
          const a1 = Number(r1);
          const a2 = Number(r2);
          return a1 >= tbl.startRow && a1 <= protoRowNum && a2 === protoRowNum
            ? `${p1}${c1}${r1}:${c2}${a2 + extra}${p6}`
            : full;
        });
        // 5. 扩展收口在最后样本行的聚合公式（如 SUM(I11:I12) -> SUM(I11:I15)）
        xml = xml.replace(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/g, (full, fAttrs: string, fBody?: string) => {
          if (fBody === undefined) return full;
          const nf = fBody.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+):(\$?)([A-Z]{1,3})(\$?)(\d+)/g, (rf, d1, c1, d2, r1, d3, c2, d4, r2) => {
            const a1 = Number(r1);
            const a2 = Number(r2);
            return a1 >= tbl.startRow && a1 <= protoRowNum && a2 === protoRowNum
              ? `${d1}${c1}${d2}${r1}:${d3}${c2}${d4}${a2 + extra}`
              : rf;
          });
          return `<f${fAttrs}>${nf}</f>`;
        });
        // 6. 更新 mergeCells（复制样本行内横向合并区给新行 + 拉伸跨明细纵向合并 + 下移后续合并）与 dimension
        const clonedMerges: string[] = [];
        xml = xml.replace(/(<mergeCell\b[^>]*\bref=")([^"]+)(")/g, (_, a: string, ref: string, b: string) => {
          const parts = ref.split(":");
          const p1 = parts[0] ? parseCellRef(parts[0]) : null;
          const p2 = parts[1] ? parseCellRef(parts[1]) : null;
          if (p1 && p2) {
            if (p1.row === protoRowNum && p2.row === protoRowNum) {
              for (let k = 1; k <= extra; k++) {
                clonedMerges.push(`<mergeCell ref="${p1.col}${protoRowNum + k}:${p2.col}${protoRowNum + k}"/>`);
              }
            } else if (p1.row >= tbl.startRow && p1.row < protoRowNum && p2.row === protoRowNum) {
              return `${a}${p1.col}${p1.row}:${p2.col}${p2.row + extra}${b}`;
            }
          }
          return `${a}${shiftRangeRef(ref, tailStart, extra)}${b}`;
        });
        if (clonedMerges.length) {
          xml = xml.replace(/<\/mergeCells>/, () => `${clonedMerges.join("")}</mergeCells>`);
          xml = xml.replace(/(<mergeCells\b[^>]*\bcount=")(\d+)(")/, (_, a: string, n: string, b: string) => `${a}${Number(n) + clonedMerges.length}${b}`);
        }
        xml = xml.replace(/(<dimension\b[^>]*\bref=")([^"]+)(")/, (_, a: string, ref: string, b: string) => `${a}${shiftRangeRef(ref, tailStart, extra)}${b}`);
        // 7. 同步平移页脚图片（公章/手签），含 QuickLook / Numbers 读取的 a:off y 偏移
        const htMatch = /\bht="([\d.]+)"/.exec(protoXml);
        const protoHt = htMatch ? Number(htMatch[1]) : 18;
        await shiftSheetDrawings(zip, target, tailStart, extra, protoHt * extra);
        const list = sheetRowShifts.get(tbl.sheet) ?? [];
        list.push({ afterRow: tailStart, delta: extra });
        sheetRowShifts.set(tbl.sheet, list);
      }
    }

    // 写入所有明细行（多出的样本行置空；保留公式列按字段类型刷新缓存 <v> 或清除旧缓存）
    const totalRowsToTouch = Math.max(items.length, tbl.sampleRowCount);
    for (let i = 0; i < totalRowsToTouch; i++) {
      const rowNum = tbl.startRow + i;
      const rowRe = rowReOf(rowNum);
      const rowMatch = rowRe.exec(xml);
      if (!rowMatch) continue;
      let rowXml = rowMatch[0];
      const it = items[i];
      for (const colDef of tbl.columns) {
        const ref = `${colDef.col}${rowNum}`;
        if (colDef.preserveFormula) {
          // 保留原公式 <f>（含自闭合共享公式），按对应字段刷新缓存 <v> 或清空旧缓存由 Excel 重算
          let valNum: number | null = null;
          if (colDef.itemField === "lineAmount") {
            valNum = it ? lineAmount(it) : 0;
          } else if (colDef.itemField === "qty" || colDef.itemField === "unitPrice" || colDef.itemField === "cartons" || colDef.itemField === "nw" || colDef.itemField === "gw" || colDef.itemField === "cbm") {
            valNum = it ? parseNum(it[colDef.itemField]) : 0;
          }
          const fCellRe = new RegExp(`(<c\\b[^>]*\\br="${ref}"[^>]*>[\\s\\S]*?<f\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/f>))(?:\\s*<v>[\\s\\S]*?<\\/v>)?([\\s\\S]*?<\\/c>)`);
          rowXml = rowXml.replace(fCellRe, (_, p1: string, p2: string) => `${p1}${valNum !== null && Number.isFinite(valNum) ? `<v>${valNum}</v>` : ""}${p2}`);
          continue;
        }
        const val = it ? resolveItemValue(it, i, colDef.itemField, currency, colDef.valueType === "number") : "";
        rowXml = setCellInRowXml(rowXml, ref, val, colDef.valueType ?? "string");
      }
      xml = xml.slice(0, rowMatch.index) + rowXml + xml.slice(rowMatch.index + rowMatch[0].length);
    }

    zip.file(target, xml);
  }

  const shiftedRowOf = (sheet: string, origRow: number) => {
    let r = origRow;
    for (const s of sheetRowShifts.get(sheet) ?? []) {
      if (origRow >= s.afterRow) r += s.delta;
    }
    return r;
  };

  // 写入附加费用行（支持多条费用逐行填入；若模板仅映射 1 行而数据有多条费用则合并汇总以免漏账）
  const chargesList = data.charges ?? [];
  const chargeRowsBySheet = new Map<string, typeof mapping.chargesRows>();
  for (const cr of mapping.chargesRows ?? []) {
    const list = chargeRowsBySheet.get(cr.sheet) ?? [];
    list.push(cr);
    chargeRowsBySheet.set(cr.sheet, list);
  }
  for (const [sheetName, crs] of chargeRowsBySheet) {
    const target = sheetTargetMap.get(sheetName);
    if (!target || !crs?.length) continue;
    let xml = await zip.file(target)?.async("string");
    if (!xml) continue;
    for (let idx = 0; idx < crs.length; idx++) {
      const cr = crs[idx];
      const rowNum = shiftedRowOf(cr.sheet, cr.row);
      const rowRe = rowReOf(rowNum);
      const rowMatch = rowRe.exec(xml);
      if (!rowMatch) continue;
      let label = "";
      let amtStr = "";
      if (crs.length === 1 && chargesList.length > 1) {
        label = chargesList.map((c) => c.label).filter(Boolean).join(" + ");
        const sumAmt = Math.round((chargesList.reduce((s, c) => s + parseNum(c.amount), 0) + Number.EPSILON) * 100) / 100;
        amtStr = sumAmt ? String(sumAmt) : "";
      } else {
        const charge = chargesList[idx];
        label = charge?.label ?? "";
        amtStr = charge?.amount ? String(parseNum(charge.amount)) : "";
      }
      let rowXml = rowMatch[0];
      rowXml = setCellInRowXml(rowXml, `${cr.labelCol}${rowNum}`, label, "string");
      rowXml = setCellInRowXml(rowXml, `${cr.amountCol}${rowNum}`, amtStr, "number");
      xml = xml.slice(0, rowMatch.index) + rowXml + xml.slice(rowMatch.index + rowMatch[0].length);
    }
    zip.file(target, xml);
  }

  // 写入所有映射单元格（按 sheet 分组减少读写）
  const bySheet = new Map<string, CellMapping[]>();
  for (const c of mapping.cells ?? []) {
    const list = bySheet.get(c.sheet) ?? [];
    list.push(c);
    bySheet.set(c.sheet, list);
  }
  for (const [sheetName, cells] of bySheet) {
    const target = sheetTargetMap.get(sheetName);
    if (!target) continue;
    let xml = await zip.file(target)?.async("string");
    if (!xml) continue;
    for (const c of cells) {
      const parsed = parseCellRef(c.ref);
      if (!parsed) continue;
      const rowNum = shiftedRowOf(sheetName, parsed.row);
      const ref = `${parsed.col}${rowNum}`;
      const val = resolveFieldValue(data, c.field, c.dateStyle, c.pattern);
      const rowRe = rowReOf(rowNum);
      const rowMatch = rowRe.exec(xml);
      if (rowMatch) {
        const updatedRow = setCellInRowXml(rowMatch[0], ref, val, c.valueType ?? "string");
        xml = xml.slice(0, rowMatch.index) + updatedRow + xml.slice(rowMatch.index + rowMatch[0].length);
      }
    }
    zip.file(target, xml);
  }

  // 刷新单表简单 SUM(ColR1:ColR2) 公式的缓存值，并清除其余跨表/复杂公式的旧缓存以便 Excel 自动重算
  for (const sh of sheets) {
    const xml = await zip.file(sh.target)?.async("string");
    if (!xml) continue;
    // 收集该表当前所有数值格（排除自闭合格与 t="s" 共享字符串索引格）
    const nums = new Map<string, number>();
    const numRe = /<c\b([^>]*?[^/])>(?:(?!<\/c>).)*?<v>([+-]?(?:\d+\.?\d*|\.\d+))<\/v>/g;
    let nm: RegExpExecArray | null;
    while ((nm = numRe.exec(xml))) {
      const attrs = nm[1];
      if (/\bt="(?:s|str|b|e)"/.test(attrs)) continue;
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      if (ref) nums.set(ref, Number(nm[2]));
    }

    const refreshed = xml.replace(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)(?:\s*<v>[\s\S]*?<\/v>)?/g, (full, fAttrs: string, f?: string) => {
      if (f === undefined) return `<f${fAttrs}/>`;
      const sumMatch = /^SUM\(([A-Z]+)(\d+):([A-Z]+)(\d+)\)$/i.exec(f.trim());
      if (sumMatch && sumMatch[1].toUpperCase() === sumMatch[3].toUpperCase()) {
        const col = sumMatch[1].toUpperCase();
        const r1 = Number(sumMatch[2]);
        const r2 = Number(sumMatch[4]);
        let acc = 0;
        for (let r = r1; r <= r2; r++) acc += nums.get(`${col}${r}`) ?? 0;
        const val = Math.round((acc + Number.EPSILON) * 10000) / 10000;
        return `<f${fAttrs}>${f}</f><v>${val}</v>`;
      }
      // 保留刚刷新的单行乘积公式缓存（H11*G11）
      if (/^[A-Z]+\d+\*[A-Z]+\d+$/i.test(f.trim())) return full;
      return `<f${fAttrs}>${f}</f>`;
    });
    zip.file(sh.target, refreshed);
  }

  // 触发打开时全表重算，并移除旧 calcChain 防止 Excel 提示修复
  let newWb = wbXml;
  if (/<calcPr\b/.test(newWb)) {
    newWb = newWb.replace(/<calcPr\b([^>]*?)\s*\/?>/, (m, attrs: string) =>
      /\bfullCalcOnLoad="[^"]*"/.test(attrs)
        ? m.replace(/\bfullCalcOnLoad="[^"]*"/, 'fullCalcOnLoad="1"')
        : `<calcPr${attrs.replace(/\/$/, "")} fullCalcOnLoad="1"/>`,
    );
  } else {
    newWb = newWb.replace(/<\/workbook>/, '<calcPr fullCalcOnLoad="1"/></workbook>');
  }
  zip.file("xl/workbook.xml", newWb);

  if (zip.file("xl/calcChain.xml")) {
    zip.remove("xl/calcChain.xml");
    const ct = await zip.file("[Content_Types].xml")?.async("string");
    if (ct) zip.file("[Content_Types].xml", ct.replace(/<Override[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/g, ""));
    zip.file("xl/_rels/workbook.xml.rels", relsXml.replace(/<Relationship[^>]*Target="calcChain\.xml"[^>]*\/>/g, ""));
  }

  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// ── 6. 外科手术式 .docx 原样填充引擎（100% 保留 Word 排版、字体、线框、页眉页脚与图片！） ──

export function replaceParagraphTextPreservingStyle(pXml: string, newText: string): string {
  const pPr = /<w:pPr\b[\s\S]*?<\/w:pPr>/.exec(pXml)?.[0] ?? "";
  // 提取第一段文字的 <w:rPr> 保留字体/字号/颜色/加粗
  const firstRPr = /<w:r\b[^>]*>[\s\S]*?(<w:rPr\b[\s\S]*?<\/w:rPr>)/.exec(pXml)?.[1] ?? "";
  // 保留段落内嵌图片（drawing / pict）以免误删签章
  const drawings = (pXml.match(/<w:r\b[^>]*>(?:(?!<\/w:r>).)*?(?:<w:drawing|<w:pict)[\s\S]*?<\/w:r>/g) ?? []).join("");
  const lines = newText.split(/\r?\n/);
  const runs = lines
    .map((line, i) => `${i > 0 ? "<w:br/>" : ""}<w:t xml:space="preserve">${xmlEscape(line)}</w:t>`)
    .join("");
  const textRun = newText ? `<w:r>${firstRPr}${runs}</w:r>` : "";
  const rawOpen = /^<w:p\b[^>]*\/?>/.exec(pXml)?.[0] ?? "<w:p>";
  const openTag = rawOpen.endsWith("/>") ? `${rawOpen.slice(0, -2).replace(/\s+$/, "")}>` : rawOpen;
  return `${openTag}${pPr}${textRun}${drawings}</w:p>`;
}

export async function renderCustomDocx(templateBuf: Buffer, mapping: TemplateMapping, data: DocData): Promise<Buffer> {
  const zip = await JSZip.loadAsync(templateBuf);
  const docXml = await zip.file("word/document.xml")?.async("string");
  if (!docXml) throw new Error("模板文件已损坏（缺少 word/document.xml）");

  const bodyMatch = /(<w:body\b[^>]*>)([\s\S]*)(<\/w:body>)/.exec(docXml);
  if (!bodyMatch) throw new Error("无法解析 Word 正文");
  let body = bodyMatch[2];
  const currency = data.currency || "USD";

  // 记录每张表格因扩充明细行导致的下方行偏移，供第 2 步修正 docxTargets 坐标
  const tableRowShifts = new Map<number, { afterRow: number; delta: number }[]>();

  // 1. 先处理动态明细表格（如有）
  for (const tblMap of mapping.docxItemsTables ?? []) {
    const tables = findBalancedTags(body, "w:tbl");
    const tb = tables[tblMap.tableIdx];
    if (!tb) continue;
    let tblXml = tb.content;
    const rows = findBalancedTags(tblXml, "w:tr");
    const protoRow = rows[tblMap.startRow + tblMap.sampleRowCount - 1] ?? rows[tblMap.startRow];
    if (!protoRow) continue;

    const items = data.items;
    const extra = Math.max(0, items.length - tblMap.sampleRowCount);
    if (extra > 0) {
      const clones = protoRow.content.repeat(extra);
      tblXml = tblXml.slice(0, protoRow.end) + clones + tblXml.slice(protoRow.end);
      const list = tableRowShifts.get(tblMap.tableIdx) ?? [];
      list.push({ afterRow: tblMap.startRow + tblMap.sampleRowCount, delta: extra });
      tableRowShifts.set(tblMap.tableIdx, list);
    }

    const updatedRows = findBalancedTags(tblXml, "w:tr");
    const count = Math.max(items.length, tblMap.sampleRowCount);
    // 从后往前替换，避免偏移失效
    for (let i = count - 1; i >= 0; i--) {
      const tr = updatedRows[tblMap.startRow + i];
      if (!tr) continue;
      let trXml = tr.content;
      const cells = findBalancedTags(trXml, "w:tc");
      const it = items[i];
      for (let ci = cells.length - 1; ci >= 0; ci--) {
        const colDef = tblMap.columns.find((c) => c.colIdx === ci);
        if (!colDef) continue;
        const tc = cells[ci];
        const ps = findBalancedTags(tc.content, "w:p");
        if (!ps.length) continue;
        const val = it ? resolveItemValue(it, i, colDef.itemField, currency, false) : "";
        const newP = replaceParagraphTextPreservingStyle(ps[0].content, val);
        // 清理该格多余样本段落，避免多行样本残留幽灵文字
        let newTc = tc.content;
        for (let pi = ps.length - 1; pi >= 1; pi--) {
          newTc = newTc.slice(0, ps[pi].start) + newTc.slice(ps[pi].end);
        }
        newTc = newTc.slice(0, ps[0].start) + newP + newTc.slice(ps[0].end);
        trXml = trXml.slice(0, tc.start) + newTc + trXml.slice(tc.end);
      }
      tblXml = tblXml.slice(0, tr.start) + trXml + tblXml.slice(tr.end);
    }
    body = body.slice(0, tb.start) + tblXml + body.slice(tb.end);
  }

  const shiftedDocxRow = (tableIdx: number, origRow: number) => {
    let r = origRow;
    for (const s of tableRowShifts.get(tableIdx) ?? []) {
      if (origRow >= s.afterRow) r += s.delta;
    }
    return r;
  };

  // 2. 替换映射的段落和表格单元格（统一收集替换区间后倒序替换，零偏移错乱）
  const targets = mapping.docxTargets ?? [];
  if (targets.length) {
    const tables = findBalancedTags(body, "w:tbl");
    const allP = findBalancedTags(body, "w:p");
    const inTable = (idx: number) => tables.some((tb) => idx >= tb.start && idx < tb.end);
    const topP = allP.filter((p) => !inTable(p.start));

    const patches: { start: number; end: number; replacement: string }[] = [];

    for (const tg of targets) {
      const val = resolveFieldValue(data, tg.field, tg.dateStyle, tg.pattern);
      const pm = /^p:(\d+)$/.exec(tg.loc);
      if (pm) {
        const p = topP[Number(pm[1])];
        if (p) patches.push({ start: p.start, end: p.end, replacement: replaceParagraphTextPreservingStyle(p.content, val) });
        continue;
      }
      const tm = /^t:(\d+):r:(\d+):c:(\d+):p:(\d+)$/.exec(tg.loc);
      if (tm) {
        const tableIdx = Number(tm[1]);
        const tb = tables[tableIdx];
        if (!tb) continue;
        const rows = findBalancedTags(tb.content, "w:tr");
        const tr = rows[shiftedDocxRow(tableIdx, Number(tm[2]))];
        if (!tr) continue;
        const cells = findBalancedTags(tr.content, "w:tc");
        const tc = cells[Number(tm[3])];
        if (!tc) continue;
        const ps = findBalancedTags(tc.content, "w:p");
        const p = ps[Number(tm[4])];
        if (!p) continue;
        const absStart = tb.start + tr.start + tc.start + p.start;
        const absEnd = tb.start + tr.start + tc.start + p.end;
        patches.push({ start: absStart, end: absEnd, replacement: replaceParagraphTextPreservingStyle(p.content, val) });
      }
    }

    patches.sort((a, b) => b.start - a.start);
    for (const pt of patches) {
      body = body.slice(0, pt.start) + pt.replacement + body.slice(pt.end);
    }
  }

  zip.file("word/document.xml", docXml.slice(0, bodyMatch.index) + bodyMatch[1] + body + bodyMatch[3] + docXml.slice(bodyMatch.index + bodyMatch[0].length));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// ── 7. CRUD 与导出服务 ──

function toSummary(r: {
  id: string;
  name: string;
  docType: string;
  fileName: string;
  fileFormat: string;
  sheetName: string | null;
  sheets: unknown;
  mapping: unknown;
  updatedAt: Date;
}): TradeDocTemplateSummary {
  return {
    id: r.id,
    name: r.name,
    docType: r.docType === "multi" || isDocType(r.docType) ? r.docType : "pi",
    fileName: r.fileName,
    fileFormat: r.fileFormat === "docx" ? "docx" : "xlsx",
    sheetName: r.sheetName,
    sheets: Array.isArray(r.sheets) ? (r.sheets as TemplateSheetSummary[]) : [],
    mapping: sanitizeMapping((r.mapping ?? {}) as Partial<TemplateMapping>),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export async function listDocTemplates(tenantId: string): Promise<TradeDocTemplateSummary[]> {
  const rows = await tenantDb(tenantId).tradeDocTemplate.findMany({
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  return rows.map(toSummary);
}

export async function createDocTemplate(
  user: CurrentUser,
  input: { name: string; docType: DocType | "multi"; fileName: string; buf: Buffer; sheetName?: string | null },
): Promise<TradeDocTemplateSummary> {
  const lower = input.fileName.toLowerCase();
  let format: "xlsx" | "docx";
  let workBuf = input.buf;
  let storedName = input.fileName;

  if (lower.endsWith(".xlsx")) {
    format = "xlsx";
  } else if (lower.endsWith(".docx")) {
    format = "docx";
  } else if (lower.endsWith(".xls")) {
    const conv = await convertLegacyOffice(input.buf, "xls");
    if (!conv) throw new Error("旧版 .xls 文件需先在 Excel 中「另存为 .xlsx」后再上传（当前环境未安装 LibreOffice 自动转换）");
    format = "xlsx";
    workBuf = conv;
    storedName = input.fileName.replace(/\.xls$/i, ".xlsx");
  } else if (lower.endsWith(".doc")) {
    const conv = await convertLegacyOffice(input.buf, "doc");
    if (!conv) throw new Error("旧版 .doc 文件需先在 Word 中「另存为 .docx」后再上传（当前环境未安装 LibreOffice 自动转换）");
    format = "docx";
    workBuf = conv;
    storedName = input.fileName.replace(/\.doc$/i, ".docx");
  } else {
    throw new Error("请上传 Excel（.xlsx / .xls）或 Word（.docx / .doc）公司原版单据模板");
  }

  const analyzed =
    format === "xlsx"
      ? await analyzeXlsxTemplateWithAi(workBuf, input.docType, input.sheetName)
      : await analyzeDocxTemplateWithAi(workBuf, input.docType);

  const storageKey = `${user.tenantId}/doc-templates/${Date.now().toString(36)}${randomBytes(6).toString("hex")}.${format}`;
  const mime =
    format === "xlsx"
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  await putObject(storageKey, workBuf, { contentType: mime, size: workBuf.length });

  const row = await tenantDb(user.tenantId).tradeDocTemplate.create({
    data: {
      tenantId: user.tenantId,
      createdById: user.id,
      name: input.name.trim().slice(0, 100) || storedName.replace(/\.(xlsx|docx)$/i, ""),
      docType: input.docType,
      fileName: storedName.slice(0, 200),
      fileFormat: format,
      storageKey,
      sheetName: input.sheetName || null,
      sheets: JSON.parse(JSON.stringify(analyzed.sheets)),
      mapping: JSON.parse(JSON.stringify(analyzed.mapping)),
    },
  });
  return toSummary(row);
}

export async function updateDocTemplateMapping(
  tenantId: string,
  id: string,
  patch: { name?: string; docType?: DocType | "multi"; sheetName?: string | null; mapping?: Partial<TemplateMapping> },
): Promise<TradeDocTemplateSummary | null> {
  const db = tenantDb(tenantId);
  const existing = await db.tradeDocTemplate.findFirst({ where: { id } });
  if (!existing) return null;
  const nextMapping = patch.mapping
    ? sanitizeMapping({ ...patch.mapping, format: existing.fileFormat === "docx" ? "docx" : "xlsx" })
    : undefined;
  await db.tradeDocTemplate.updateMany({
    where: { id },
    data: {
      ...(patch.name?.trim() ? { name: patch.name.trim().slice(0, 100) } : {}),
      ...(patch.docType ? { docType: patch.docType } : {}),
      ...(patch.sheetName !== undefined ? { sheetName: patch.sheetName || null } : {}),
      ...(nextMapping ? { mapping: JSON.parse(JSON.stringify(nextMapping)) } : {}),
    },
  });
  const updated = await db.tradeDocTemplate.findFirst({ where: { id } });
  return updated ? toSummary(updated) : null;
}

export async function reanalyzeDocTemplate(
  tenantId: string,
  id: string,
  sheetName?: string | null,
  overrideDocType?: DocType | "multi",
): Promise<TradeDocTemplateSummary | null> {
  const db = tenantDb(tenantId);
  const existing = await db.tradeDocTemplate.findFirst({ where: { id } });
  if (!existing) return null;
  const buf = await getObject(existing.storageKey);
  const docType =
    overrideDocType ?? (existing.docType === "multi" || isDocType(existing.docType) ? existing.docType : "pi");
  const nextSheet = sheetName !== undefined ? sheetName : existing.sheetName;
  const analyzed =
    existing.fileFormat === "docx"
      ? await analyzeDocxTemplateWithAi(buf, docType)
      : await analyzeXlsxTemplateWithAi(buf, docType, nextSheet);
  await db.tradeDocTemplate.updateMany({
    where: { id },
    data: {
      docType,
      sheetName: nextSheet || null,
      sheets: JSON.parse(JSON.stringify(analyzed.sheets)),
      mapping: JSON.parse(JSON.stringify(analyzed.mapping)),
    },
  });
  const updated = await db.tradeDocTemplate.findFirst({ where: { id } });
  return updated ? toSummary(updated) : null;
}

export async function deleteDocTemplate(tenantId: string, id: string) {
  const db = tenantDb(tenantId);
  const existing = await db.tradeDocTemplate.findFirst({ where: { id } });
  if (!existing) return;
  await db.tradeDocTemplate.deleteMany({ where: { id } });
  await deleteObject(existing.storageKey).catch(() => undefined);
}

/** 按企业原版模板导出 .xlsx / .docx，或（服务器有 LibreOffice 时）直接转成原样 PDF */
export async function exportByCustomTemplate(
  tenantId: string,
  templateId: string,
  data: DocData,
  outputFormat: "native" | "pdf",
): Promise<{ buf: Buffer; mime: string; ext: string; templateName: string }> {
  const tpl = await tenantDb(tenantId).tradeDocTemplate.findFirst({ where: { id: templateId } });
  if (!tpl) throw new Error("找不到该自定义模板");
  const rawBuf = await getObject(tpl.storageKey);
  const mapping = sanitizeMapping((tpl.mapping ?? {}) as Partial<TemplateMapping>);
  const filled =
    tpl.fileFormat === "docx" ? await renderCustomDocx(rawBuf, mapping, data) : await renderCustomXlsx(rawBuf, mapping, data);

  if (outputFormat === "pdf") {
    const pdf = await officeToPdf(filled, `export.${tpl.fileFormat}`);
    if (!pdf) throw new Error("当前环境未安装 LibreOffice，请先下载原版 Excel/Word 文件，或使用浏览器「打印 / 另存 PDF」");
    return { buf: pdf, mime: "application/pdf", ext: "pdf", templateName: tpl.name };
  }

  return {
    buf: filled,
    mime:
      tpl.fileFormat === "docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ext: tpl.fileFormat,
    templateName: tpl.name,
  };
}
