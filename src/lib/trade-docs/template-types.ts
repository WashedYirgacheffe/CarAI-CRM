// 企业自定义上传模板（原版 .xlsx / .docx）的共享类型定义（前后端共用）。
// 用户只需上传公司原版 Excel/Word 样本，无需懂任何占位符语法；由 AI 自动识别单元格/段落映射并支持可视化核对微调。

import type { DocType, FieldKey, ItemCol } from "./schema";

export type SpecialFieldKey =
  | "__composite__"
  | "__total__"
  | "__subtotal__"
  | "__totalQty__"
  | "__totalPackages__"
  | "__totalNw__"
  | "__totalGw__"
  | "__totalCbm__"
  | "__amountWords__"
  | "__goodsDesc__"
  | "__termText__"
  | "__packagesWords__";

export type MappedFieldKey = FieldKey | SpecialFieldKey;

export const SPECIAL_FIELD_LABELS: Record<SpecialFieldKey, string> = {
  __composite__: "多字段组合内容",
  __total__: "合计总金额",
  __subtotal__: "货值小计",
  __totalQty__: "总数量",
  __totalPackages__: "总件数 / 总箱数",
  __totalNw__: "总净重 (KGS)",
  __totalGw__: "总毛重 (KGS)",
  __totalCbm__: "总体积 (CBM)",
  __amountWords__: "金额英文大写",
  __goodsDesc__: "整票货物描述",
  __termText__: "贸易术语 + 地点",
  __packagesWords__: "件数英文大写",
};

export type DateStyle = "upper" | "upperSpace" | "en" | "dmy" | "iso";

export type CellMapping = {
  sheet: string;
  /** 如 "F4"、"B8" */
  ref: string;
  field: MappedFieldKey;
  /** 内部组合模板（仅当一个格子里拼了多个字段或保留原前缀，如 "DATE:{{date}}" 时由 AI 生成） */
  pattern?: string;
  dateStyle?: DateStyle;
  valueType?: "string" | "number";
  /** 原文件中的示例文字（帮助用户核对） */
  sample?: string;
  /** 给用户看的中文说明 */
  label?: string;
};

export type ItemsTableMapping = {
  sheet: string;
  /** 明细数据第一行（1-based） */
  startRow: number;
  /** 原样本里明细行数量 */
  sampleRowCount: number;
  columns: {
    col: string;
    itemField: ItemCol | "lineNo" | "lineAmount" | "fullDesc";
    valueType?: "string" | "number";
    preserveFormula?: boolean;
  }[];
};

export type ChargesRowMapping = {
  sheet: string;
  row: number;
  labelCol: string;
  amountCol: string;
};

export type DocxTargetMapping = {
  /** "p:<pIdx>" 或 "t:<tableIdx>:r:<rowIdx>:c:<colIdx>:p:<pIdx>" */
  loc: string;
  field: MappedFieldKey;
  pattern?: string;
  dateStyle?: DateStyle;
  sample?: string;
  label?: string;
};

export type DocxItemsTableMapping = {
  tableIdx: number;
  startRow: number;
  sampleRowCount: number;
  columns: {
    colIdx: number;
    itemField: ItemCol | "lineNo" | "lineAmount" | "fullDesc";
  }[];
};

export type TemplateMapping = {
  format: "xlsx" | "docx";
  summary?: string;
  cells?: CellMapping[];
  itemsTables?: ItemsTableMapping[];
  chargesRows?: ChargesRowMapping[];
  docxTargets?: DocxTargetMapping[];
  docxItemsTables?: DocxItemsTableMapping[];
};

export type TemplateSheetSummary = {
  name: string;
  nonEmptyCells: number;
  hasImages?: boolean;
};

export type TradeDocTemplateSummary = {
  id: string;
  name: string;
  docType: DocType | "multi";
  fileName: string;
  fileFormat: "xlsx" | "docx";
  sheetName: string | null;
  sheets: TemplateSheetSummary[];
  mapping: TemplateMapping;
  updatedAt: string;
};
