import "server-only";
import path from "node:path";
import JSZip from "jszip";
import {
  buildCellXml,
  colToIndex,
  excelSerialToIso,
  findBalancedTags,
  paragraphText,
  parseCellRef,
  parseSharedStrings,
  parseWorkbookSheets,
  replaceParagraphTextPreservingStyle,
  shiftFormulaRefs,
  shiftRangeRef,
  shiftRowXml,
  shiftSheetDrawings,
  xmlUnescape,
} from "@/server/doc-templates";
import {
  TEMPLATE_NAME_RE,
  anchorOf,
  colLetter,
  colNumber,
  isDocxRef,
  parseRef,
  shiftDocxRef,
  shiftedRow,
  type FillCell,
  type FillDocxBlock,
  type FillDocxModel,
  type FillImage,
  type FillItem,
  type FillMerge,
  type FillSheetModel,
  type FillTable,
  type FillWrite,
} from "@/lib/trade-docs/fill-types";

/*
 * 「模板 A + 数据 B → 填好的 A」直填引擎：
 * 1. 读模板：把 Excel 工作表还原成可视化网格（列宽、行高、合并、边框、底色、图片），Word 还原成段落 + 表格；
 * 2. 给 AI 一份「逐格清单」：哪些格子是标签、哪些空格子等着填；
 * 3. AI 按格子坐标逐行吐出写入指令（边生成边执行，前端蜂群光标同步动画）；
 * 4. 外科手术式写回原文件：只改目标格子的值，字体、边框、公式、印章原样保留，明细超出样本行自动插行。
 */

const MAX_ROWS = 220;
const MAX_COLS = 40;
const MAX_IMAGE_BYTES = 2_500_000;
const MAX_IMAGES_TOTAL = 8_000_000;
const EMU_PER_PX = 9525;

function resolveZipTarget(baseDir: string, target: string) {
  return target.startsWith("/") ? target.replace(/^\/+/, "") : path.posix.normalize(path.posix.join(baseDir, target));
}

function mediaMime(mediaPath: string) {
  const ext = path.posix.extname(mediaPath).slice(1).toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "gif") return "image/gif";
  if (ext === "webp") return "image/webp";
  if (ext === "svg") return "image/svg+xml";
  if (ext === "bmp") return "image/bmp";
  return "image/png";
}

// ─────────────────────────────── 通用 XML 工具 ───────────────────────────────

const attr = (s: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(s)?.[1];

/** 工作表里的每一行（兼容自闭合 <row/>） */
const ROW_RE = /<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g;
const rowNumOf = (rowXml: string) => Number(attr(/^<row\b[^>]*>/.exec(rowXml)?.[0] ?? "", "r") ?? 0);

/** 单元格（兼容自闭合 <c/>） */
const CELL_RE = /<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g;

function cellRegex(ref: string) {
  return new RegExp(`<c\\b[^>]*?\\br="${ref}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`);
}

function toHex(rgb?: string) {
  if (!rgb) return undefined;
  const v = rgb.replace(/^#/, "");
  if (v.length === 8) return `#${v.slice(2)}`;
  if (v.length === 6) return `#${v}`;
  return undefined;
}

// ─────────────────────────────── 1. Excel → 可视化网格 ───────────────────────────────

type XfStyle = { b?: boolean; fs?: number; fc?: string; bg?: string; a?: "l" | "c" | "r"; bd?: [boolean, boolean, boolean, boolean]; w?: boolean };

function isExcelDateNumFmt(numFmtId: number, customFmts: Map<number, string>): boolean {
  // Excel 内置日期/时间格式 ID：14-22、27-36（中日韩日期）、45-47、50-58
  if ((numFmtId >= 14 && numFmtId <= 22) || (numFmtId >= 27 && numFmtId <= 36) || (numFmtId >= 45 && numFmtId <= 47) || (numFmtId >= 50 && numFmtId <= 58)) {
    return true;
  }
  const code = customFmts.get(numFmtId);
  if (!code) return false;
  // 去掉双引号文本和方括号颜色/区域前缀，仅检查日期/时间占位符且不包含数字金额符号
  const cleaned = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
  return /[ymdhs]/i.test(cleaned) && !/[#0?]/.test(cleaned);
}

function parseStyles(xml: string | undefined): { styles: XfStyle[]; dateStyles: Set<number> } {
  const dateStyles = new Set<number>();
  if (!xml) return { styles: [], dateStyles };
  const section = (tag: string) => new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml)?.[1] ?? "";

  const customFmts = new Map<number, string>();
  for (const nf of section("numFmts").match(/<numFmt\b[^>]*\/?>/g) ?? []) {
    const id = Number(attr(nf, "numFmtId") ?? -1);
    const code = attr(nf, "formatCode");
    if (id >= 0 && code) customFmts.set(id, xmlUnescape(code));
  }

  const fonts: { b: boolean; fs?: number; fc?: string }[] = [];
  for (const f of section("fonts").match(/<font\b[^>]*?(?:\/>|>[\s\S]*?<\/font>)/g) ?? []) {
    const sz = Number(attr(/<sz\b[^>]*>/.exec(f)?.[0] ?? "", "val") ?? 0);
    const color = attr(/<color\b[^>]*>/.exec(f)?.[0] ?? "", "rgb");
    fonts.push({ b: /<b\s*\/>|<b\s+val="(1|true)"/.test(f), fs: sz ? Math.round(sz * 1.333) : undefined, fc: toHex(color) });
  }
  const fills: (string | undefined)[] = [];
  for (const f of section("fills").match(/<fill\b[^>]*?(?:\/>|>[\s\S]*?<\/fill>)/g) ?? []) {
    const solid = /patternType="solid"/.test(f);
    const fg = attr(/<fgColor\b[^>]*>/.exec(f)?.[0] ?? "", "rgb");
    fills.push(solid ? toHex(fg) : undefined);
  }
  const borders: [boolean, boolean, boolean, boolean][] = [];
  for (const b of section("borders").match(/<border\b[^>]*?(?:\/>|>[\s\S]*?<\/border>)/g) ?? []) {
    const has = (side: string) => new RegExp(`<${side}\\b[^>]*\\bstyle="(?!none)[^"]+"`).test(b);
    borders.push([has("top"), has("right"), has("bottom"), has("left")]);
  }
  const out: XfStyle[] = [];
  for (const xf of section("cellXfs").match(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g) ?? []) {
    const head = /^<xf\b[^>]*>/.exec(xf)?.[0] ?? xf;
    const font = fonts[Number(attr(head, "fontId") ?? 0)];
    const bg = fills[Number(attr(head, "fillId") ?? 0)];
    const bd = borders[Number(attr(head, "borderId") ?? 0)];
    const numFmtId = Number(attr(head, "numFmtId") ?? 0);
    if (isExcelDateNumFmt(numFmtId, customFmts)) dateStyles.add(out.length);
    const al = /<alignment\b[^>]*>/.exec(xf)?.[0] ?? "";
    const h = attr(al, "horizontal");
    const st: XfStyle = {};
    if (font?.b) st.b = true;
    if (font?.fs && font.fs !== 15) st.fs = font.fs;
    if (font?.fc && font.fc !== "#000000") st.fc = font.fc;
    if (bg && bg !== "#FFFFFF") st.bg = bg;
    if (bd && bd.some(Boolean)) st.bd = bd;
    if (h === "center" || h === "centerContinuous") st.a = "c";
    else if (h === "right") st.a = "r";
    else if (h === "left") st.a = "l";
    if (attr(al, "wrapText") === "1" || attr(al, "wrapText") === "true") st.w = true;
    out.push(st);
  }
  return { styles: out, dateStyles };
}

async function sheetImages(zip: JSZip, sheetTarget: string): Promise<FillImage[]> {
  const dir = path.posix.dirname(sheetTarget);
  const relsXml = await zip.file(`${dir}/_rels/${path.posix.basename(sheetTarget)}.rels`)?.async("string");
  if (!relsXml) return [];
  const out: FillImage[] = [];
  let budget = MAX_IMAGES_TOTAL;
  for (const m of relsXml.matchAll(/Target="([^"]*drawing[^"]*\.xml)"/gi)) {
    const drawPath = resolveZipTarget(dir, m[1]);
    const drawXml = await zip.file(drawPath)?.async("string");
    if (!drawXml) continue;
    const drawDir = path.posix.dirname(drawPath);
    const dRels = await zip.file(`${drawDir}/_rels/${path.posix.basename(drawPath)}.rels`)?.async("string");
    const relTarget = new Map<string, string>();
    for (const r of dRels?.matchAll(/<Relationship\b[^>]*>/g) ?? []) {
      const id = attr(r[0], "Id");
      const tg = attr(r[0], "Target");
      if (id && tg) relTarget.set(id, resolveZipTarget(drawDir, tg));
    }
    const anchorRe = /<(?:xdr:)?(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[\s\S]*?<\/(?:xdr:)?(?:twoCellAnchor|oneCellAnchor|absoluteAnchor)>/g;
    for (const mAnchor of drawXml.matchAll(anchorRe)) {
      const kind = mAnchor[1];
      const a = mAnchor[0];
      const embed = /r:(?:embed|link)="([^"]+)"/.exec(a)?.[1];
      const media = embed ? relTarget.get(embed) : undefined;
      if (!media) continue; // 跳过复选框/纯文本框等非图片形状

      let src: string | undefined;
      const bin = await zip.file(media)?.async("nodebuffer");
      if (bin && bin.length <= MAX_IMAGE_BYTES && bin.length <= budget) {
        const ext = path.posix.extname(media).slice(1).toLowerCase();
        if (ext !== "emf" && ext !== "wmf") {
          budget -= bin.length;
          src = `data:${mediaMime(media)};base64,${bin.toString("base64")}`;
        }
      }
      if (!src) continue;

      const extTag = /<(?:xdr:)?ext\b[^>]*>/.exec(a)?.[0] ?? /<a:ext\b[^>]*>/.exec(a)?.[0] ?? "";
      const cx = Number(attr(extTag, "cx") ?? 0);
      const cy = Number(attr(extTag, "cy") ?? 0);
      const wPx = cx > 0 ? Math.max(16, Math.round(cx / EMU_PER_PX)) : undefined;
      const hPx = cy > 0 ? Math.max(16, Math.round(cy / EMU_PER_PX)) : undefined;

      if (kind === "absoluteAnchor") {
        const posTag = /<(?:xdr:)?pos\b[^>]*>/.exec(a)?.[0] ?? "";
        const px = Math.round(Number(attr(posTag, "x") ?? 0) / EMU_PER_PX);
        const py = Math.round(Number(attr(posTag, "y") ?? 0) / EMU_PER_PX);
        out.push({ r1: 1, c1: 1, r2: 1, c2: 1, dx1: px, dy1: py, wPx, hPx, src });
        continue;
      }

      const pos = (tag: string) => {
        const block = new RegExp(`<(?:xdr:)?${tag}>([\\s\\S]*?)</(?:xdr:)?${tag}>`).exec(a)?.[1];
        if (!block) return null;
        return {
          c: Number(/<(?:xdr:)?col>(-?\d+)<\/(?:xdr:)?col>/.exec(block)?.[1] ?? 0) + 1,
          r: Number(/<(?:xdr:)?row>(-?\d+)<\/(?:xdr:)?row>/.exec(block)?.[1] ?? 0) + 1,
          dx: Math.round(Number(/<(?:xdr:)?colOff>(-?\d+)<\/(?:xdr:)?colOff>/.exec(block)?.[1] ?? 0) / EMU_PER_PX),
          dy: Math.round(Number(/<(?:xdr:)?rowOff>(-?\d+)<\/(?:xdr:)?rowOff>/.exec(block)?.[1] ?? 0) / EMU_PER_PX),
        };
      };
      const from = pos("from");
      if (!from) continue;
      const to = pos("to");
      out.push({
        r1: Math.max(1, from.r),
        c1: Math.max(1, from.c),
        r2: to ? Math.max(from.r, to.r) : from.r,
        c2: to ? Math.max(from.c, to.c) : from.c,
        dx1: from.dx,
        dy1: from.dy,
        ...(to ? { dx2: to.dx, dy2: to.dy } : {}),
        ...(wPx ? { wPx } : {}),
        ...(hPx ? { hPx } : {}),
        src,
      });
    }
  }
  return out;
}

export type XlsxFillSource = { model: FillSheetModel; target: string };

export async function buildXlsxModel(buf: Buffer, preferSheet?: string | null): Promise<XlsxFillSource> {
  const zip = await JSZip.loadAsync(buf);
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !relsXml) throw new Error("模板不是有效的 Excel 文件");
  const sheets = parseWorkbookSheets(wbXml, relsXml);
  if (!sheets.length) throw new Error("模板里没有工作表");
  const ssXml = await zip.file("xl/sharedStrings.xml")?.async("string");
  const ss = ssXml ? parseSharedStrings(ssXml) : [];
  const { styles, dateStyles } = parseStyles(await zip.file("xl/styles.xml")?.async("string"));

  // 默认选「内容最多」的工作表（多表模板时用户也可以在话里指定）
  let chosen = sheets.find((s) => s.name === preferSheet) ?? null;
  if (!chosen) {
    let best = -1;
    for (const s of sheets) {
      const xml = (await zip.file(s.target)?.async("string")) ?? "";
      const n = (xml.match(/<c\b/g) ?? []).length;
      if (n > best) {
        best = n;
        chosen = s;
      }
    }
  }
  const sh = chosen!;
  const xml = (await zip.file(sh.target)?.async("string")) ?? "";

  const fmt = /<sheetFormatPr\b[^>]*>/.exec(xml)?.[0] ?? "";
  const baseW = Number(attr(fmt, "baseColWidth") ?? 0);
  const defW = Number(attr(fmt, "defaultColWidth") ?? 0) || (baseW ? baseW + 0.43 : 8.43);
  const defH = Number(attr(fmt, "defaultRowHeight") ?? 0) || 15;
  const colPx = (w: number) => Math.max(0, Math.round(w * 7 + 5));
  const rowPx = (pt: number) => Math.max(0, Math.round(pt * (4 / 3)));

  const cells: FillCell[] = [];
  const rowHeights = new Map<number, number>();
  let maxR = 1;
  let maxC = 1;
  for (const rowXml of xml.match(ROW_RE) ?? []) {
    const head = /^<row\b[^>]*>/.exec(rowXml)?.[0] ?? "";
    const r = Number(attr(head, "r") ?? 0);
    if (!r || r > MAX_ROWS) continue;
    if (attr(head, "hidden") === "1") rowHeights.set(r, 0);
    else if (attr(head, "ht")) rowHeights.set(r, rowPx(Number(attr(head, "ht"))));
    for (const cXml of rowXml.match(CELL_RE) ?? []) {
      const cHead = /^<c\b[^>]*>/.exec(cXml)?.[0] ?? "";
      const ref = attr(cHead, "r");
      const p = ref ? parseCellRef(ref) : null;
      if (!p) continue;
      const c = colToIndex(p.col);
      if (c > MAX_COLS) continue;
      const t = attr(cHead, "t") ?? "";
      const f = /<f\b[^>]*>([\s\S]*?)<\/f>|<f\b[^>]*\/>/.exec(cXml);
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cXml)?.[1];
      const styleIdx = Number(attr(cHead, "s") ?? 0);
      const isDateCell = dateStyles.has(styleIdx);
      let text = "";
      if (t === "s" && v !== undefined) text = ss[Number(v)] ?? "";
      else if (t === "inlineStr") text = [...cXml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => xmlUnescape(x[1])).join("");
      else if (v !== undefined) {
        text = xmlUnescape(v);
        if (!t && isDateCell && /^\d{5}(\.\d+)?$/.test(text)) {
          const iso = excelSerialToIso(Number(text));
          if (iso) text = iso;
        } else if (!t && /^-?\d+\.\d{5,}$/.test(text)) text = String(Math.round(Number(text) * 100) / 100);
      }
      const st = styles[styleIdx] ?? {};
      const hasLook = !!(st.bd || st.bg);
      // 只有引用其他格子的才算公式（=6.75*6.6 这种常数式当普通值，可以被覆盖）
      const isFx = !!f && (/<f\b[^>]*\/>/.test(f[0]) || /\$?[A-Z]{1,3}\$?\d+/.test(f[1] ?? ""));
      if (!text.trim() && !hasLook && !isFx) continue;
      cells.push({ r, c, v: text.trim().slice(0, 300), ...st, ...(isFx ? { fx: true } : {}) });
      if (text.trim() || hasLook) {
        maxR = Math.max(maxR, r);
        maxC = Math.max(maxC, c);
      }
    }
  }

  const merges: FillMerge[] = [];
  for (const m of xml.matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+\d+):([A-Z]+\d+)"/g)) {
    const a = parseRef(m[1]);
    const b = parseRef(m[2]);
    if (!a || !b || a.r > MAX_ROWS || a.c > MAX_COLS) continue;
    merges.push({ r1: a.r, c1: a.c, r2: Math.min(b.r, MAX_ROWS), c2: Math.min(b.c, MAX_COLS) });
    maxR = Math.max(maxR, Math.min(b.r, MAX_ROWS));
    maxC = Math.max(maxC, Math.min(b.c, MAX_COLS));
  }

  const images = await sheetImages(zip, sh.target);
  for (const im of images) {
    maxR = Math.max(maxR, Math.min(im.r2, MAX_ROWS));
    maxC = Math.max(maxC, Math.min(im.c2, MAX_COLS));
  }

  const cols: number[] = Array.from({ length: maxC }, () => colPx(defW));
  for (const m of xml.matchAll(/<col\b[^>]*>/g)) {
    const min = Number(attr(m[0], "min") ?? 0);
    const max = Number(attr(m[0], "max") ?? 0);
    const w = Number(attr(m[0], "width") ?? 0);
    const hidden = attr(m[0], "hidden") === "1";
    for (let c = Math.max(1, min); c <= Math.min(max, maxC); c++) cols[c - 1] = hidden ? 0 : colPx(w || defW);
  }
  const rows: number[] = Array.from({ length: maxR }, (_, i) => rowHeights.get(i + 1) ?? rowPx(defH));

  return {
    target: sh.target,
    model: {
      kind: "xlsx",
      sheet: sh.name,
      sheets: sheets.map((s) => s.name),
      cols,
      rows,
      cells: cells.filter((c) => c.r <= maxR && c.c <= maxC),
      merges,
      images,
    },
  };
}

/** 给 AI 的「逐格清单」：标签原文 + 可填写的空格子 */
export function describeXlsxForAi(model: FillSheetModel): string {
  const byKey = new Map(model.cells.map((c) => [`${c.r}:${c.c}`, c]));
  const mergeAt = new Map(model.merges.map((m) => [`${m.r1}:${m.c1}`, m]));
  const inMergeNotAnchor = (r: number, c: number) => model.merges.some((m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2 && !(r === m.r1 && c === m.c1));
  const hasText = (r: number, c: number) => {
    const a = anchorOf(model.merges, r, c);
    return !!byKey.get(`${a.r}:${a.c}`)?.v;
  };
  const lines: string[] = [];
  const nR = model.rows.length;
  const nC = model.cols.length;
  for (let r = 1; r <= nR; r++) {
    const parts: string[] = [];
    for (let c = 1; c <= nC; c++) {
      if (inMergeNotAnchor(r, c)) continue;
      const cell = byKey.get(`${r}:${c}`);
      const m = mergeAt.get(`${r}:${c}`);
      const ref = `${colLetter(c)}${r}`;
      const span = m ? `(合并${ref}:${colLetter(m.c2)}${m.r2})` : "";
      if (cell?.v) {
        parts.push(`${ref}${span}="${cell.v.replace(/\s+/g, " ").slice(0, 120)}"${cell.fx ? "[公式]" : ""}`);
        continue;
      }
      // 空格子：只列出「看起来要填」的——合并区左上角、带边框/底色、或紧挨着标签的右边 / 下面
      const nearLabel = (c > 1 && hasText(r, c - 1)) || (r > 1 && hasText(r - 1, c));
      if (m || cell?.bd || cell?.bg || nearLabel) parts.push(`${ref}${span}=<空>${cell?.fx ? "[公式]" : ""}`);
    }
    if (parts.length) lines.push(`R${r}: ${parts.join(" | ")}`);
  }
  let text = lines.join("\n");
  if (text.length > 16_000) text = `${text.slice(0, 16_000)}\n…（后面还有内容，已截断）`;
  return `工作表「${model.sheet}」（${nR} 行 × ${nC} 列${model.sheets.length > 1 ? `；文件内共有工作表：${model.sheets.join("、")}` : ""}）${model.images.length ? `，含 ${model.images.length} 张图片（Logo/印章/签名，保持不动）` : ""}\n${text}`;
}

// ─────────────────────────────── 2. Word → 段落 + 表格 ───────────────────────────────

function paraLook(pXml: string) {
  const jc = attr(/<w:jc\b[^>]*>/.exec(pXml)?.[0] ?? "", "w:val");
  const sz = Number(attr(/<w:sz\b[^>]*>/.exec(pXml)?.[0] ?? "", "w:val") ?? 0);
  return {
    b: /<w:b\s*\/>|<w:b\s+w:val="(1|true)"/.test(pXml) || undefined,
    a: jc === "center" ? ("c" as const) : jc === "right" || jc === "end" ? ("r" as const) : undefined,
    size: sz ? Math.round((sz / 2) * (4 / 3)) : undefined,
  };
}

async function docxRelMediaMap(zip: JSZip, relsPath: string, baseDir: string) {
  const relsXml = await zip.file(relsPath)?.async("string");
  const out = new Map<string, string>();
  if (!relsXml) return out;
  let budget = MAX_IMAGES_TOTAL;
  for (const r of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(r[0], "Id");
    const tg = attr(r[0], "Target");
    const type = attr(r[0], "Type") ?? "";
    if (!id || !tg || !type.includes("image")) continue;
    const mediaPath = resolveZipTarget(baseDir, tg);
    const ext = path.posix.extname(mediaPath).slice(1).toLowerCase();
    if (ext === "emf" || ext === "wmf") continue;
    const bin = await zip.file(mediaPath)?.async("nodebuffer");
    if (bin && bin.length <= MAX_IMAGE_BYTES && bin.length <= budget) {
      budget -= bin.length;
      out.set(id, `data:${mediaMime(mediaPath)};base64,${bin.toString("base64")}`);
    }
  }
  return out;
}

function extractXmlImages(xml: string, mediaMap: Map<string, string>): { src: string; w?: number; h?: number }[] {
  const out: { src: string; w?: number; h?: number }[] = [];
  const seen = new Set<string>();
  for (const d of xml.match(/<w:drawing\b[\s\S]*?<\/w:drawing>|<w:pict\b[\s\S]*?<\/w:pict>/g) ?? []) {
    const rid = /r:(?:embed|id)="([^"]+)"/.exec(d)?.[1];
    const src = rid ? mediaMap.get(rid) : undefined;
    if (!src || seen.has(`${rid}:${d.length}`)) continue;
    seen.add(`${rid}:${d.length}`);
    const extTag = /<wp:extent\b[^>]*>/.exec(d)?.[0] ?? /<a:ext\b[^>]*>/.exec(d)?.[0] ?? "";
    const cx = Number(attr(extTag, "cx") ?? 0);
    const cy = Number(attr(extTag, "cy") ?? 0);
    out.push({
      src,
      ...(cx > 0 ? { w: Math.min(680, Math.max(20, Math.round(cx / EMU_PER_PX))) } : {}),
      ...(cy > 0 ? { h: Math.min(480, Math.max(20, Math.round(cy / EMU_PER_PX))) } : {}),
    });
  }
  return out;
}

export async function buildDocxModel(buf: Buffer): Promise<FillDocxModel> {
  const zip = await JSZip.loadAsync(buf);
  const docXml = await zip.file("word/document.xml")?.async("string");
  if (!docXml) throw new Error("模板不是有效的 Word 文件");
  const mediaMap = await docxRelMediaMap(zip, "word/_rels/document.xml.rels", "word");
  const body = /<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(docXml)?.[1] ?? "";
  const tables = findBalancedTags(body, "w:tbl");
  const inTable = (i: number) => tables.some((t) => i >= t.start && i < t.end);
  const topP = findBalancedTags(body, "w:p").filter((p) => !inTable(p.start));

  const blocks: { at: number; block: FillDocxBlock }[] = [];
  topP.forEach((p, i) => {
    const look = paraLook(p.content);
    const images = extractXmlImages(p.content, mediaMap);
    blocks.push({
      at: p.start,
      block: { t: "p", id: `p:${i}`, text: paragraphText(p.content), ...look, ...(images.length ? { images } : {}) },
    });
  });
  tables.forEach((tb, ti) => {
    const rows = findBalancedTags(tb.content, "w:tr").map((tr, ri) =>
      findBalancedTags(tr.content, "w:tc").map((tc, ci) => {
        const span = Number(attr(/<w:gridSpan\b[^>]*>/.exec(tc.content)?.[0] ?? "", "w:val") ?? 1);
        const text = findBalancedTags(tc.content, "w:p")
          .map((p) => paragraphText(p.content))
          .join("\n")
          .trim();
        const images = extractXmlImages(tc.content, mediaMap);
        return {
          id: `t:${ti}:r:${ri}:c:${ci}`,
          text,
          ...(span > 1 ? { span } : {}),
          ...(paraLook(tc.content).b ? { b: true } : {}),
          ...(images.length ? { images } : {}),
        };
      }),
    );
    blocks.push({ at: tb.start, block: { t: "table", id: ti, rows } });
  });
  blocks.sort((a, b) => a.at - b.at);
  return { kind: "docx", blocks: blocks.map((b) => b.block) };
}

export function describeDocxForAi(model: FillDocxModel): string {
  const lines: string[] = [];
  for (const b of model.blocks) {
    if (b.t === "p") {
      if (b.text) lines.push(`${b.id}="${b.text.replace(/\s+/g, " ").slice(0, 200)}"`);
      continue;
    }
    lines.push(`表格 ${b.id}（${b.rows.length} 行）：`);
    b.rows.forEach((row) => {
      lines.push(`  ${row.map((c) => `${c.id}=${c.text ? `"${c.text.replace(/\s+/g, " ").slice(0, 120)}"` : "<空>"}`).join(" | ")}`);
    });
  }
  let text = lines.join("\n");
  if (text.length > 16_000) text = `${text.slice(0, 16_000)}\n…（已截断）`;
  return text;
}

// ─────────────────────────────── 3. 模板识别（上传时判断是模板还是数据） ───────────────────────────────

export async function guessTemplateRole(buf: Buffer, format: "xlsx" | "docx", name: string): Promise<"template" | "data"> {
  if (TEMPLATE_NAME_RE.test(name)) return "template";
  try {
    if (format === "xlsx") {
      const { model } = await buildXlsxModel(buf);
      const byKey = new Map(model.cells.map((c) => [`${c.r}:${c.c}`, c]));
      let labels = 0;
      let blanks = 0;
      let numbers = 0;
      for (const c of model.cells) {
        if (!c.v) continue;
        if (/^-?[\d,.]+$/.test(c.v)) {
          numbers++;
          continue;
        }
        if (/[:：]\s*$/.test(c.v) || /_{3,}/.test(c.v)) labels++;
        const right = byKey.get(`${c.r}:${c.c + 1}`);
        if (!right?.v && (right?.bd || model.merges.some((m) => m.r1 === c.r && m.c1 === c.c + 1))) blanks++;
      }
      return labels + blanks >= 5 && numbers < (labels + blanks) * 2 ? "template" : "data";
    }
    const model = await buildDocxModel(buf);
    let blanks = 0;
    let filled = 0;
    for (const b of model.blocks) {
      if (b.t === "p") {
        if (/_{3,}|[:：]\s*$/.test(b.text)) blanks++;
      } else
        for (const row of b.rows)
          for (const c of row) {
            if (!c.text) blanks++;
            else filled++;
          }
    }
    return blanks >= 4 && blanks >= filled * 0.3 ? "template" : "data";
  } catch {
    return "data";
  }
}

// ─────────────────────────────── 4. 写回 Excel ───────────────────────────────

const looksNumeric = (v: string) => /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(v.trim());

function findRow(xml: string, r: number) {
  const m = new RegExp(`<row\\b[^>]*?\\br="${r}"[^>]*?(?:/>|>[\\s\\S]*?</row>)`).exec(xml);
  return m ? { start: m.index, end: m.index + m[0].length, content: m[0] } : null;
}

function openRow(rowXml: string) {
  return rowXml.endsWith("/>") ? `${rowXml.slice(0, -2).replace(/\s+$/, "")}></row>` : rowXml;
}

/** 确保第 r 行存在（按行号顺序插入），返回新的 sheet XML */
function ensureRow(xml: string, r: number): string {
  if (findRow(xml, r)) return xml;
  const row = `<row r="${r}"></row>`;
  if (/<sheetData\s*\/>/.test(xml)) return xml.replace(/<sheetData\s*\/>/, `<sheetData>${row}</sheetData>`);
  ROW_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ROW_RE.exec(xml))) {
    if (rowNumOf(m[0]) > r) return xml.slice(0, m.index) + row + xml.slice(m.index);
  }
  return xml.replace(/<\/sheetData>/, `${row}</sheetData>`);
}

/** 写一个格子：保留样式；公式格保留公式、只刷新缓存值 */
function writeCell(rowXml: string, ref: string, value: string, asNumber: boolean): string {
  let row = openRow(rowXml);
  const ex = cellRegex(ref).exec(row);
  if (ex) {
    const cXml = ex[0];
    const head = /^<c\b[^>]*?(?=\/?>)/.exec(cXml)?.[0] ?? `<c r="${ref}"`;
    const s = attr(head, "s");
    const styleAttr = s ? ` s="${s}"` : "";
    const f = /<f\b[^>]*>[\s\S]*?<\/f>|<f\b[^>]*\/>/.exec(cXml)?.[0];
    const isRefFormula = !!f && (/<f\b[^>]*\/>/.test(f) || /\$?[A-Z]{1,3}\$?\d+/.test(f.replace(/<[^>]+>/g, "")));
    let next: string;
    if (isRefFormula) {
      // 引用其他格子的公式（H11*G11、SUM、自闭合共享公式）保留，只刷新缓存值
      const n = Number(value.replace(/,/g, ""));
      next = `<c r="${ref}"${styleAttr}>${f}${value && Number.isFinite(n) ? `<v>${n}</v>` : ""}</c>`;
    } else {
      // 普通格，或「=6.75*6.6」这种只有常数的公式：直接换成新值
      next = buildCellXml(ref, styleAttr, value, asNumber ? "number" : "string");
    }
    return row.slice(0, ex.index) + next + row.slice(ex.index + cXml.length);
  }
  const target = colToIndex(parseCellRef(ref)!.col);
  const cell = buildCellXml(ref, "", value, asNumber ? "number" : "string");
  CELL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CELL_RE.exec(row))) {
    const r = attr(/^<c\b[^>]*>/.exec(m[0])?.[0] ?? "", "r");
    const p = r ? parseCellRef(r) : null;
    if (p && colToIndex(p.col) > target) return row.slice(0, m.index) + cell + row.slice(m.index);
  }
  row = row.replace(/<\/row>$/, () => `${cell}</row>`);
  return row;
}

/** 清空一行里的普通值（保留样式与引用公式），用于明细样本行 */
function clearRowValues(rowXml: string): string {
  return openRow(rowXml).replace(CELL_RE, (cXml) => {
    const f = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(cXml)?.[1];
    if (f !== undefined && /\$?[A-Z]{1,3}\$?\d+/.test(f)) return cXml.replace(/<v\b[^>]*>[\s\S]*?<\/v>/, "");
    if (/<f\b[^>]*\/>/.test(cXml)) return cXml.replace(/<v\b[^>]*>[\s\S]*?<\/v>/, "");
    const head = /^<c\b[^>]*?(?=\/?>)/.exec(cXml)?.[0] ?? "";
    const r = attr(head, "r");
    const s = attr(head, "s");
    return r ? `<c r="${r}"${s ? ` s="${s}"` : ""}/>` : cXml;
  });
}

function setInSheet(xml: string, r: number, ref: string, value: string, asNumber: boolean): string {
  let out = ensureRow(xml, r);
  const row = findRow(out, r)!;
  out = out.slice(0, row.start) + writeCell(row.content, ref, value, asNumber) + out.slice(row.end);
  return out;
}

async function finalizeWorkbook(zip: JSZip) {
  const wbXml = (await zip.file("xl/workbook.xml")?.async("string")) ?? "";
  let wb = wbXml;
  if (/<calcPr\b/.test(wb)) {
    wb = wb.replace(/<calcPr\b([^>]*?)\s*\/?>/, (m, a: string) =>
      /\bfullCalcOnLoad="[^"]*"/.test(a)
        ? m.replace(/\bfullCalcOnLoad="[^"]*"/, 'fullCalcOnLoad="1"')
        : `<calcPr${a.replace(/\/$/, "")} fullCalcOnLoad="1"/>`,
    );
  } else if (/<(oleSize|customWorkbookViews|pivotCaches|smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)\b/.test(wb)) {
    wb = wb.replace(/<(oleSize|customWorkbookViews|pivotCaches|smartTagPr|smartTagTypes|webPublishing|fileRecoveryPr|webPublishObjects|extLst)\b/, '<calcPr fullCalcOnLoad="1"/><$1');
  } else {
    wb = wb.replace(/<\/workbook>/, '<calcPr fullCalcOnLoad="1"/></workbook>');
  }
  zip.file("xl/workbook.xml", wb);
  if (zip.file("xl/calcChain.xml")) {
    zip.remove("xl/calcChain.xml");
    const ct = await zip.file("[Content_Types].xml")?.async("string");
    if (ct) zip.file("[Content_Types].xml", ct.replace(/<Override[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/g, ""));
    const rels = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
    if (rels) zip.file("xl/_rels/workbook.xml.rels", rels.replace(/<Relationship[^>]*Target="calcChain\.xml"[^>]*\/>/g, ""));
  }
}

export async function applyXlsxFill(
  buf: Buffer,
  target: string,
  merges: FillMerge[],
  writes: FillWrite[],
  table: FillTable | null,
  items: FillItem[],
): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buf);
  let xml = (await zip.file(target)?.async("string")) ?? "";
  if (!xml) throw new Error("模板工作表读取失败");

  // ① 明细：超出样本行就复制最后一个样本行插入，下面的行、合并区、公式、图片整体下移
  if (table && items.length) {
    const tailStart = table.start + table.sample;
    const extra = Math.max(0, items.length - table.sample);
    // 样本行先清空（保留样式和公式）
    for (let r = table.start; r < tailStart; r++) {
      xml = ensureRow(xml, r);
      const row = findRow(xml, r)!;
      xml = xml.slice(0, row.start) + clearRowValues(row.content) + xml.slice(row.end);
    }
    if (extra > 0) {
      const protoNum = tailStart - 1;
      const proto = findRow(xml, protoNum)!.content;
      xml = xml.replace(ROW_RE, (rowXml) => {
        const r = rowNumOf(rowXml);
        return r >= tailStart ? shiftRowXml(rowXml, r, r + extra, tailStart, extra) : rowXml;
      });
      // 样本行之外、引用下移区域的公式也要平移（比如表头上方的汇总格）；兼容自闭合 <f/>
      xml = xml.replace(ROW_RE, (rowXml) => {
        const r = rowNumOf(rowXml);
        if (r >= tailStart + extra) return rowXml;
        return rowXml.replace(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/g, (full, fAttrs: string, f?: string) =>
          f === undefined ? full : `<f${fAttrs}>${shiftFormulaRefs(f, tailStart, extra)}</f>`,
        );
      });
      const clones = Array.from({ length: extra }, (_, k) => shiftRowXml(proto, protoNum, protoNum + k + 1));
      const at = findRow(xml, protoNum)!;
      xml = xml.slice(0, at.end) + clones.join("") + xml.slice(at.end);
      // 扩展共享公式主定义范围（如果共享公式结束于最后一个样本行）
      xml = xml.replace(/<f\b([^>]*?\bt="shared"[^>]*?\bref=")([A-Z]+)(\d+):([A-Z]+)(\d+)("[^>]*>)/g, (full, p1: string, c1: string, r1: string, c2: string, r2: string, p6: string) => {
        const a1 = Number(r1);
        const a2 = Number(r2);
        return a1 >= table.start && a1 <= protoNum && a2 === protoNum ? `${p1}${c1}${r1}:${c2}${a2 + extra}${p6}` : full;
      });
      // 合并区：下移；样本行里的合并区复制给新行
      const protoMerges: string[] = [];
      xml = xml.replace(/(<mergeCell\b[^>]*\bref=")([^"]+)(")/g, (_, a: string, ref: string, b: string) => {
        const [p1, p2] = ref.split(":").map((x) => parseRef(x));
        if (p1 && p2 && p1.r === protoNum && p2.r === protoNum) {
          for (let k = 1; k <= extra; k++) protoMerges.push(`<mergeCell ref="${colLetter(p1.c)}${protoNum + k}:${colLetter(p2.c)}${protoNum + k}"/>`);
        }
        return `${a}${shiftRangeRef(ref, tailStart, extra)}${b}`;
      });
      if (protoMerges.length) {
        xml = xml.replace(/<\/mergeCells>/, () => `${protoMerges.join("")}</mergeCells>`);
        xml = xml.replace(/(<mergeCells\b[^>]*\bcount=")(\d+)(")/, (_, a: string, n: string, b: string) => `${a}${Number(n) + protoMerges.length}${b}`);
      }
      // 汇总公式：SUM(I11:I12) 这类正好收在最后一个样本行的区间，扩到新的最后一行
      xml = xml.replace(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/g, (full, fAttrs: string, f?: string) => {
        if (f === undefined) return full;
        const nf = f.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+):(\$?)([A-Z]{1,3})(\$?)(\d+)/g, (rf, d1, c1, d2, r1, d3, c2, d4, r2) => {
          const a1 = Number(r1);
          const a2 = Number(r2);
          return a1 >= table.start && a1 <= protoNum && a2 === protoNum ? `${d1}${c1}${d2}${r1}:${d3}${c2}${d4}${a2 + extra}` : rf;
        });
        return `<f${fAttrs}>${nf}</f>`;
      });
      xml = xml.replace(/(<dimension\b[^>]*\bref=")([^"]+)(")/, (_, a: string, ref: string, b: string) => `${a}${shiftRangeRef(ref, tailStart, extra)}${b}`);
      const ht = Number(attr(/^<row\b[^>]*>/.exec(proto)?.[0] ?? "", "ht") ?? 15);
      await shiftSheetDrawings(zip, target, tailStart, extra, ht * extra);
    }
    // 写明细
    items.forEach((it, i) => {
      const r = table.start + i;
      for (const [col, v] of Object.entries(it)) {
        if (!/^[A-Z]{1,3}$/.test(col) || v == null) continue;
        const a = anchorOf(merges, Math.min(r, table.start + table.sample - 1), colNumber(col));
        const ref = `${colLetter(a.c)}${r}`;
        xml = setInSheet(xml, r, ref, String(v), looksNumeric(String(v)));
      }
    });
  }

  // ② 普通格子：合并区写左上角；样本行之后的行按插行数下移
  const itemRowEnd = table && items.length ? table.start + Math.max(table.sample, items.length) : -1;
  for (const w of writes) {
    const p = parseRef(w.ref);
    if (!p) continue;
    const a = anchorOf(merges, p.r, p.c);
    const r = shiftedRow(a.r, table, items.length);
    // 防反杀：如果本轮用 table+items 写了明细，严禁历史残留的空字符串把刚写好的明细格擦掉
    if (itemRowEnd > 0 && w.v === "" && r >= table!.start && r < itemRowEnd) continue;
    const ref = `${colLetter(a.c)}${r}`;
    const asNum = w.num ?? looksNumeric(w.v);
    xml = setInSheet(xml, r, ref, w.v, asNum);
  }

  zip.file(target, refreshFormulaCache(xml));
  await finalizeWorkbook(zip);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// ── 公式缓存：Excel 打开会自己重算，但微信 / 手机 / QuickLook 预览只看缓存值，简单公式顺手算好 ──

function evalFormula(src: string, vals: Map<string, number>): number | null {
  const s = src.replace(/\s+/g, "").toUpperCase();
  let i = 0;
  const peek = () => s[i];
  const rangeVals = (a: string, b: string): number[] => {
    const p1 = parseRef(a.replace(/\$/g, ""));
    const p2 = parseRef(b.replace(/\$/g, ""));
    if (!p1 || !p2) throw new Error("bad range");
    const out: number[] = [];
    for (let r = Math.min(p1.r, p2.r); r <= Math.max(p1.r, p2.r); r++)
      for (let c = Math.min(p1.c, p2.c); c <= Math.max(p1.c, p2.c); c++) out.push(vals.get(`${colLetter(c)}${r}`) ?? 0);
    return out;
  };
  const args = (): number[] => {
    const out: number[] = [];
    if (peek() === ")") return out;
    for (;;) {
      const m = /^(\$?[A-Z]{1,3}\$?\d+):(\$?[A-Z]{1,3}\$?\d+)/.exec(s.slice(i));
      if (m) {
        i += m[0].length;
        out.push(...rangeVals(m[1], m[2]));
      } else out.push(expr());
      if (peek() === ",") {
        i++;
        continue;
      }
      return out;
    }
  };
  const atom = (): number => {
    if (peek() === "(") {
      i++;
      const v = expr();
      if (s[i++] !== ")") throw new Error(")");
      return v;
    }
    if (peek() === "-") {
      i++;
      return -atom();
    }
    if (peek() === "+") {
      i++;
      return atom();
    }
    const num = /^\d+(\.\d+)?/.exec(s.slice(i));
    if (num) {
      i += num[0].length;
      return Number(num[0]);
    }
    const fn = /^(SUM|ROUND|ABS|MAX|MIN)\(/.exec(s.slice(i));
    if (fn) {
      i += fn[0].length;
      const a = args();
      if (s[i++] !== ")") throw new Error(")");
      if (fn[1] === "SUM") return a.reduce((x, y) => x + y, 0);
      if (fn[1] === "ABS") return Math.abs(a[0] ?? 0);
      if (fn[1] === "MAX") return a.length ? Math.max(...a) : 0;
      if (fn[1] === "MIN") return a.length ? Math.min(...a) : 0;
      const k = 10 ** (a[1] ?? 0);
      return Math.round((a[0] ?? 0) * k) / k;
    }
    const ref = /^\$?([A-Z]{1,3})\$?(\d+)/.exec(s.slice(i));
    if (ref) {
      i += ref[0].length;
      return vals.get(`${ref[1]}${ref[2]}`) ?? 0;
    }
    throw new Error("unsupported");
  };
  const term = (): number => {
    let v = atom();
    while (peek() === "*" || peek() === "/") {
      const op = s[i++];
      const r = atom();
      v = op === "*" ? v * r : r === 0 ? 0 : v / r;
    }
    return v;
  };
  function expr(): number {
    let v = term();
    while (peek() === "+" || peek() === "-") {
      const op = s[i++];
      const r = term();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }
  try {
    const v = expr();
    return i === s.length && Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null;
  } catch {
    return null;
  }
}

function refreshFormulaCache(xml: string): string {
  const vals = new Map<string, number>();
  const formulas: { ref: string; f: string }[] = [];
  for (const cXml of xml.match(CELL_RE) ?? []) {
    const head = /^<c\b[^>]*?(?=\/?>)/.exec(cXml)?.[0] ?? "";
    const ref = attr(head, "r");
    if (!ref) continue;
    const t = attr(head, "t");
    const f = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(cXml)?.[1];
    if (f !== undefined) {
      if (!t || t === "n") formulas.push({ ref, f: xmlUnescape(f) });
      continue;
    }
    const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cXml)?.[1];
    if ((!t || t === "n") && v !== undefined && Number.isFinite(Number(v))) vals.set(ref, Number(v));
  }
  if (!formulas.length) return xml;
  const done = new Map<string, number>();
  for (let pass = 0; pass < 4; pass++) {
    for (const { ref, f } of formulas) {
      const v = evalFormula(f, vals);
      if (v !== null) {
        vals.set(ref, v);
        done.set(ref, v);
      }
    }
  }
  return xml.replace(CELL_RE, (cXml) => {
    const head = /^<c\b[^>]*?(?=\/?>)/.exec(cXml)?.[0] ?? "";
    const ref = attr(head, "r");
    if (!ref || !done.has(ref) || !/<f\b[^>]*>/.test(cXml)) return cXml;
    const without = cXml.replace(/<v\b[^>]*>[\s\S]*?<\/v>/, "");
    return without.replace(/(<\/f>)/, `$1<v>${done.get(ref)}</v>`);
  });
}

// ─────────────────────────────── 5. 写回 Word ───────────────────────────────

/** 整格替换：第一段写新值（保留字体），其余段落去掉 */
function replaceCellText(tcXml: string, value: string): string {
  const ps = findBalancedTags(tcXml, "w:p");
  if (!ps.length) return tcXml;
  let out = tcXml;
  for (let i = ps.length - 1; i >= 1; i--) out = out.slice(0, ps[i].start) + out.slice(ps[i].end);
  return out.slice(0, ps[0].start) + replaceParagraphTextPreservingStyle(ps[0].content, value) + out.slice(ps[0].end);
}

const DOCX_CELL_RE = /^t:(\d+):r:(\d+):c:(\d+)$/;
const DOCX_PARA_RE = /^p:(\d+)$/;

export async function applyDocxFill(buf: Buffer, writes: FillWrite[], table: FillTable | null, items: FillItem[]): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buf);
  const docXml = await zip.file("word/document.xml")?.async("string");
  if (!docXml) throw new Error("模板文件已损坏（缺少 word/document.xml）");
  const bm = /(<w:body\b[^>]*>)([\s\S]*)(<\/w:body>)/.exec(docXml);
  if (!bm) throw new Error("无法解析 Word 正文");
  let body = bm[2];

  // ① 明细表插行 + 写入
  if (table && table.table !== undefined && items.length) {
    const tb = findBalancedTags(body, "w:tbl")[table.table];
    if (tb) {
      let tblXml = tb.content;
      const rows = findBalancedTags(tblXml, "w:tr");
      const proto = rows[table.start + table.sample - 1] ?? rows[table.start];
      const extra = Math.max(0, items.length - table.sample);
      if (proto && extra > 0) tblXml = tblXml.slice(0, proto.end) + proto.content.repeat(extra) + tblXml.slice(proto.end);
      const updated = findBalancedTags(tblXml, "w:tr");
      const count = Math.max(items.length, table.sample);
      for (let i = count - 1; i >= 0; i--) {
        const tr = updated[table.start + i];
        if (!tr) continue;
        let trXml = tr.content;
        const cells = findBalancedTags(trXml, "w:tc");
        const it = items[i] ?? {};
        for (let ci = cells.length - 1; ci >= 0; ci--) {
          const v = it[String(ci)] ?? "";
          trXml = trXml.slice(0, cells[ci].start) + replaceCellText(cells[ci].content, v) + trXml.slice(cells[ci].end);
        }
        tblXml = tblXml.slice(0, tr.start) + trXml + tblXml.slice(tr.end);
      }
      body = body.slice(0, tb.start) + tblXml + body.slice(tb.end);
    }
  }

  // ② 段落 / 表格格子
  const tables = findBalancedTags(body, "w:tbl");
  const inTable = (i: number) => tables.some((t) => i >= t.start && i < t.end);
  const topP = findBalancedTags(body, "w:p").filter((p) => !inTable(p.start));
  const patches: { start: number; end: number; text: string }[] = [];
  for (const w of writes) {
    const ref = shiftDocxRef(w.ref, table, items.length);
    const pm = DOCX_PARA_RE.exec(ref);
    if (pm) {
      const p = topP[Number(pm[1])];
      if (p) patches.push({ start: p.start, end: p.end, text: replaceParagraphTextPreservingStyle(p.content, w.v) });
      continue;
    }
    const cm = DOCX_CELL_RE.exec(ref);
    if (!cm) continue;
    const tb = tables[Number(cm[1])];
    const tr = tb ? findBalancedTags(tb.content, "w:tr")[Number(cm[2])] : undefined;
    const tc = tr ? findBalancedTags(tr.content, "w:tc")[Number(cm[3])] : undefined;
    if (!tb || !tr || !tc) continue;
    const start = tb.start + tr.start + tc.start;
    patches.push({ start, end: start + tc.content.length, text: replaceCellText(tc.content, w.v) });
  }
  patches.sort((a, b) => b.start - a.start);
  let lastStart = Infinity;
  for (const p of patches) {
    if (p.end > lastStart) continue; // 重叠的跳过
    body = body.slice(0, p.start) + p.text + body.slice(p.end);
    lastStart = p.start;
  }

  zip.file("word/document.xml", docXml.slice(0, bm.index) + bm[1] + body + bm[3] + docXml.slice(bm.index + bm[0].length));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// ─────────────────────────────── 6. 解析 AI 逐行指令 ───────────────────────────────

export type FillLine =
  | { kind: "reset" }
  | { kind: "write"; write: FillWrite }
  | { kind: "table"; table: FillTable }
  | { kind: "item"; item: FillItem }
  | { kind: "miss"; label: string; ref?: string }
  | { kind: "say"; text: string };

/** 一行 → 指令；不认识的行返回 null */
export function parseFillLine(line: string, format: "xlsx" | "docx"): FillLine | null {
  const s = line.trim().replace(/^[-*]\s*/, "").replace(/,\s*$/, "");
  if (!s.startsWith("{") || !s.endsWith("}")) return null;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(s) as Record<string, unknown>;
  } catch {
    return null;
  }
  const str = (v: unknown) => (v == null ? "" : typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
  if (o.reset === true) return { kind: "reset" };
  if (typeof o.w === "string") {
    const ref = o.w.trim();
    const ok = format === "xlsx" ? !!parseRef(ref) : isDocxRef(ref);
    if (!ok) return null;
    return {
      kind: "write",
      write: {
        ref: format === "xlsx" ? ref.toUpperCase() : ref,
        v: str(o.v).slice(0, 2000),
        ...(typeof o.l === "string" && o.l ? { label: o.l.slice(0, 60) } : {}),
        ...(o.n === 1 || o.n === true ? { num: true } : o.n === 0 || o.n === false ? { num: false } : {}),
      },
    };
  }
  if (o.table && typeof o.table === "object") {
    const t = o.table as Record<string, unknown>;
    const start = Number(t.start);
    const sample = Math.max(1, Number(t.sample ?? 1));
    if (!Number.isFinite(start) || start < 0) return null;
    return { kind: "table", table: { start, sample, ...(format === "docx" ? { table: Number(t.t ?? t.table ?? 0) } : {}) } };
  }
  if (o.item && typeof o.item === "object") {
    const item: FillItem = {};
    for (const [k, v] of Object.entries(o.item as Record<string, unknown>)) {
      const key = format === "xlsx" ? k.toUpperCase() : k;
      if (format === "xlsx" ? /^[A-Z]{1,3}$/.test(key) : /^\d{1,2}$/.test(key)) item[key] = str(v).slice(0, 1000);
    }
    return Object.keys(item).length ? { kind: "item", item } : null;
  }
  if (typeof o.miss === "string") return { kind: "miss", label: o.miss.slice(0, 80), ...(typeof o.ref === "string" ? { ref: o.ref } : {}) };
  if (typeof o.say === "string") return { kind: "say", text: o.say.slice(0, 1500) };
  return null;
}

function refInTableSample(ref: string, table: FillTable): boolean {
  if (table.table !== undefined) {
    const cm = DOCX_CELL_RE.exec(ref);
    if (!cm) return false;
    const ti = Number(cm[1]);
    const ri = Number(cm[2]);
    return ti === table.table && ri >= table.start && ri < table.start + table.sample;
  }
  const p = parseRef(ref);
  return !!p && p.r >= table.start && p.r < table.start + table.sample;
}

/** 合并上一版和这一轮：支持 reset 重置；同一格子以新的为准；本轮重写明细时自动剔除落在明细区内的历史清空指令 */
export function mergeFill(
  prior: { writes: FillWrite[]; table?: FillTable | null; items?: FillItem[] } | null,
  next: { writes: FillWrite[]; table: FillTable | null; items: FillItem[]; reset?: boolean },
) {
  const base = next.reset ? null : prior;
  const useNextItems = next.items.length > 0 || !!next.table;
  const table = useNextItems ? next.table : (base?.table ?? null);
  const items = useNextItems ? next.items : (base?.items ?? []);
  const map = new Map<string, FillWrite>();
  for (const w of base?.writes ?? []) {
    if (useNextItems && table && items.length > 0 && refInTableSample(w.ref, table)) continue;
    map.set(w.ref, w);
  }
  for (const w of next.writes) map.set(w.ref, w);
  return {
    writes: [...map.values()],
    table,
    items,
  };
}
