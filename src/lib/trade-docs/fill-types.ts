/**
 * 「模板 A + 数据 B → 填好的 A」直填模式的共享类型（服务端 / 客户端共用）。
 *
 * 和「公司模板」（字段映射到内置 10 种单据）不同：直填模式不要求模板是我们认识的单据，
 * AI 直接读模板每个格子的标签，从数据里找值按格子写进去，所以 ISF 表、报关草稿、
 * 客户自制的任意 Excel / Word 都能填。
 */

/** Excel 预览里的一个格子 */
export type FillCell = {
  /** 1 起的行号 */
  r: number;
  /** 1 起的列号（A=1） */
  c: number;
  /** 显示文字 */
  v: string;
  /** 加粗 */
  b?: boolean;
  /** 水平对齐 */
  a?: "l" | "c" | "r";
  /** 字号（px，可选） */
  fs?: number;
  /** 背景色 #RRGGBB */
  bg?: string;
  /** 字色 #RRGGBB */
  fc?: string;
  /** 四边框：上右下左 */
  bd?: [boolean, boolean, boolean, boolean];
  /** 自动换行 */
  w?: boolean;
  /** 公式格（导出时保留公式） */
  fx?: boolean;
};

export type FillMerge = { r1: number; c1: number; r2: number; c2: number };

/** 工作表里的图片（Logo / 红章 / 签名），按格子锚定，并保留 EMU 像素偏移与精准尺寸 */
export type FillImage = {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
  dx1?: number;
  dy1?: number;
  dx2?: number;
  dy2?: number;
  wPx?: number;
  hPx?: number;
  src?: string;
};

export type FillSheetModel = {
  kind: "xlsx";
  sheet: string;
  sheets: string[];
  /** 每列宽度（px），下标 0 = A 列 */
  cols: number[];
  /** 每行高度（px），下标 0 = 第 1 行 */
  rows: number[];
  cells: FillCell[];
  merges: FillMerge[];
  images: FillImage[];
};

export type FillDocxImage = { src: string; w?: number; h?: number };

export type FillDocxBlock =
  | { t: "p"; id: string; text: string; b?: boolean; a?: "l" | "c" | "r"; size?: number; images?: FillDocxImage[] }
  | { t: "table"; id: number; rows: { id: string; text: string; span?: number; b?: boolean; images?: FillDocxImage[] }[][] };

export type FillDocxModel = { kind: "docx"; blocks: FillDocxBlock[] };

export type FillModel = FillSheetModel | FillDocxModel;

/** 一次写入：Excel 用格子坐标（B4），Word 用段落 p:3 或表格格 t:0:r:1:c:2 */
export type FillWrite = { ref: string; v: string; label?: string; num?: boolean };

/**
 * 明细表：Excel 用 start（第一条明细所在行）/ sample（模板自带的样本行数），条目按列字母；
 * Word 用 table（第几个表格）+ start（第一条明细所在行，0 起）/ sample，条目按列序号 "0" "1"…
 */
export type FillTable = { start: number; sample: number; table?: number };
export type FillItem = Record<string, string>;

export type FillMissing = { label: string; ref?: string };

export type FillTemplateRef = { key: string; name: string; format: "xlsx" | "docx" };

/** 上一版结果（连续修改时带上，服务端在它的基础上合并新的改动） */
export type FillPrior = { writes: FillWrite[]; table?: FillTable | null; items?: FillItem[] };

export type FillEvent =
  | { t: "status"; text: string }
  | { t: "model"; model: FillModel; template: FillTemplateRef }
  | { t: "reset" }
  | { t: "write"; ref: string; v: string; label?: string }
  | { t: "table"; table: FillTable }
  | { t: "item"; idx: number; cells: FillItem }
  | { t: "items"; items: FillItem[] }
  | { t: "missing"; items: FillMissing[] }
  | { t: "text"; text: string }
  | { t: "file"; key: string; name: string; format: "xlsx" | "docx"; writes: FillWrite[]; table: FillTable | null; items: FillItem[] }
  | { t: "error"; message: string }
  | { t: "done" };

/** 列号 ⇄ 字母 */
export function colLetter(n: number): string {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function colNumber(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export function parseRef(ref: string): { r: number; c: number } | null {
  const m = /^([A-Z]{1,3})(\d{1,5})$/.exec(ref.trim().toUpperCase());
  return m ? { c: colNumber(m[1]), r: Number(m[2]) } : null;
}

/** 合并区内的任意格 → 左上角格（写入只写左上角） */
export function anchorOf(merges: FillMerge[], r: number, c: number): { r: number; c: number } {
  const m = merges.find((x) => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2);
  return m ? { r: m.r1, c: m.c1 } : { r, c };
}

/**
 * 明细插行后，模板原坐标 → 实际坐标：位于样本行之后的行整体下移 extra 行。
 * 预览和导出共用，保证动画写的位置和最终文件一致。
 */
export function shiftedRow(row: number, table: FillTable | null | undefined, itemCount: number): number {
  if (!table) return row;
  const extra = Math.max(0, itemCount - table.sample);
  return row >= table.start + table.sample ? row + extra : row;
}

/** 文件名里像模板的关键词 */
export const TEMPLATE_NAME_RE = /blank|template|form|模板|模版|空白|样板|格式|draft/i;

const DOCX_CELL_RE = /^t:(\d+):r:(\d+):c:(\d+)$/;
const DOCX_PARA_RE = /^p:(\d+)$/;

export function isDocxRef(ref: string) {
  return DOCX_CELL_RE.test(ref) || DOCX_PARA_RE.test(ref);
}

/** Word 明细插行后，同一表格样本行之后的格子行号下移 */
export function shiftDocxRef(ref: string, table: FillTable | null | undefined, itemCount: number): string {
  const m = DOCX_CELL_RE.exec(ref);
  if (!m || !table || table.table === undefined || Number(m[1]) !== table.table) return ref;
  const extra = Math.max(0, itemCount - table.sample);
  const r = Number(m[2]);
  return r >= table.start + table.sample ? `t:${m[1]}:r:${r + extra}:c:${m[3]}` : ref;
}
