// AI 单据工作台：单据类型、字段、模板定义（前后端共用）。
// 所有单据共用一份基础数据（DocData），并把各单据独有的日期/栏位独立拆开（如提单签发日 blIssueDate、产地证声明日 coDeclDate、提单另通知方 alsoNotifyParty），
// 避免互转时串字段、重复声明或日期倒签。

import { integerToWords, round2 } from "@/lib/docs";

export const DOC_TYPES = ["pi", "sc", "ci", "pl", "si", "bl", "co", "sa", "bc", "bx"] as const;
export type DocType = (typeof DOC_TYPES)[number];
export const isDocType = (v: unknown): v is DocType => typeof v === "string" && (DOC_TYPES as readonly string[]).includes(v);

export type DocItem = {
  itemNo?: string;
  name?: string;
  desc?: string;
  /** 规格参数（PI 单独占 Specifications 列；CI/PL/SC 拼在品名下方） */
  spec?: string;
  imageUrl?: string;
  packing?: string;
  unit?: string;
  qty?: string;
  unitPrice?: string;
  cartons?: string;
  nw?: string;
  gw?: string;
  cbm?: string;
  hsCode?: string;
};
export type DocCharge = { label?: string; amount?: string };

// ── 字段 ──

export type FieldKind = "text" | "textarea" | "date" | "number" | "select";
export type FieldDef = {
  label: string;
  kind: FieldKind;
  /** 快速选择的选项（表单里显示成可点的小标签）；select 以外的字段也可以有，用来一键填入 */
  options?: readonly string[];
  placeholder?: string;
  hint?: string;
};

const PORTS_CN = [
  "XIAMEN, CHINA",
  "XIAMEN PORT OF CHINA",
  "SHANGHAI, CHINA",
  "NINGBO, CHINA",
  "SHENZHEN, CHINA",
  "QINGDAO, CHINA",
  "GUANGZHOU, CHINA",
  "TIANJIN, CHINA",
  "FOSHAN, CHINA",
];

export const CERT_PRESETS = [
  "THE GOODS SUPPLIED UNDER THIS CREDIT ARE BRAND NEW WITHOUT ANY MANUFACTURING DEFECT, QUANTITY AND QUALITY AS PER L/C TERMS.",
  "PACKING IS IN STANDARD EXPORT PACKING.",
  "COUNTRY OF ORIGIN \"CHINA\" HAS BEEN MENTIONED CLEARLY ON THE FACE OF GOODS / PACKAGES.",
  "ONE SET OF NON-NEGOTIABLE DOCUMENTS INCLUDING DETAILED PACKING LIST HAS BEEN DISPATCHED TO THE APPLICANT WITHIN 05 (FIVE) WORKING DAYS AFTER SHIPMENT BY COURIER / EMAIL.",
  "BATCH NUMBER, MANF. DATE, EXP. DATE AND COUNTRY OF ORIGIN HAVE BEEN MENTIONED OUTSIDE OF THE PACK / BODY OF EACH PACKING AND ON THE INVOICE.",
  "INSURANCE IS COVERED BY THE APPLICANT. SHIPMENT DETAILS HAVE BEEN ADVISED TO THE INSURANCE COMPANY WITHIN 10 (TEN) WORKING DAYS AFTER SHIPMENT.",
  "IMPORTER'S NAME, ADDRESS, TIN AND BIN HAVE BEEN INSCRIBED OR PRINTED IN INDELIBLE INK ON THE PACKAGES CONTAINING THE IMPORTED GOODS.",
] as const;

export const FIELDS = {
  // 卖方
  sellerName: { label: "卖方名称（英文）", kind: "text", placeholder: "XIAMEN YF MEDICAL CO., LTD." },
  sellerNameCn: { label: "卖方中文名", kind: "text", hint: "CI / PL 抬头第三行（加粗大字），可不填" },
  sellerAddress: { label: "卖方地址", kind: "textarea" },
  sellerTel: { label: "卖方电话", kind: "text" },
  sellerEmail: { label: "卖方邮箱", kind: "text" },
  sellerWebsite: { label: "卖方网站", kind: "text" },
  sellerLogoUrl: { label: "卖方 Logo 图片", kind: "text", hint: "自动从「设置 → 单据设置」带入" },
  sellerStampUrl: { label: "公司电子公章", kind: "text", hint: "透明底 PNG，显示在签章处" },
  sellerSignatureUrl: { label: "手写签名图片", kind: "text", hint: "透明底 PNG，显示在公章旁" },
  sellerSalesContact: {
    label: "业务员底部联系栏",
    kind: "text",
    placeholder: "Mail address:fofo5@fofomedical.com / contact person:Cindy / Tel:+86-13599527496(wechat/whatsapp)",
    hint: "PI 右下角显示的业务员联系行",
  },
  bankInfo: { label: "收款银行信息", kind: "textarea", placeholder: "BENEFICIARY BANK / SWIFT / A/C NO. / BENEFICIARY NAME / ADDRESS" },
  signer: { label: "签字人", kind: "text", hint: "签字栏下方显示" },

  // 单号与日期
  no: { label: "单据号", kind: "text", hint: "PI / 发票号 / 合同号；不填时用订单号" },
  date: { label: "发票 / 单据日期", kind: "date" },
  blIssueDate: { label: "提单签发日", kind: "date", hint: "不填时自动取装船日期（绝不早于装船日）" },
  coDeclDate: { label: "产地证声明日（第 11 栏）", kind: "date", hint: "不填时自动取装船日期或单据日期，可与第 10 栏发票日不同" },
  contractNo: { label: "合同号", kind: "text" },
  jobNo: { label: "Job No.", kind: "text", hint: "PI 右上角的工单号，可不填" },
  validity: { label: "报价有效期", kind: "text", options: ["VALID FOR 15 DAYS", "VALID FOR 30 DAYS"] },

  // 信用证
  lcNo: { label: "L/C 号", kind: "text" },
  lcDate: { label: "开证日期", kind: "date" },
  issuingBank: { label: "开证行（名称 + 地址）", kind: "textarea" },
  docRemark: {
    label: "单据统一声明",
    kind: "textarea",
    hint: "L/C 要求每份单据显示的声明（贸易术语 + AS PER PI + L/C 号 + HS / IRC / TIN / BIN 等）；不必重复写 APPLICANT 和 ISSUING BANK，页脚会自动附带",
  },

  // 买方
  buyerName: { label: "买方名称", kind: "text" },
  buyerAddress: { label: "买方地址", kind: "textarea" },
  buyerContact: { label: "买方联系人", kind: "text" },
  buyerTel: { label: "买方电话", kind: "text" },
  buyerEmail: { label: "买方邮箱", kind: "text" },
  buyerWebsite: { label: "买方网站", kind: "text" },
  consignee: { label: "收货人 Consignee", kind: "textarea", options: ["TO ORDER", "TO ORDER OF SHIPPER", "SAME AS BUYER"], hint: "L/C 项下一般是 TO THE ORDER OF 开证行" },
  notifyParty: { label: "通知人 Notify Party", kind: "textarea", options: ["SAME AS CONSIGNEE", "SAME AS BUYER"] },
  alsoNotifyParty: { label: "另通知方 / 路由说明（B/L）", kind: "textarea", hint: "仅显示在提单补料 Also Notify Party 栏，不与发票备注混淆" },
  recipients: { label: "致（收件方）", kind: "textarea", hint: "装运通知 / 证明的 TO: 抬头，多个收件方用空行隔开" },

  // 贸易条款
  currency: { label: "币种", kind: "select", options: ["USD", "EUR", "CNY", "GBP", "JPY", "AUD", "CAD", "HKD"] },
  tradeTerm: { label: "贸易术语", kind: "select", options: ["EXW", "FOB", "FCA", "CFR", "CIF", "CPT", "CIP", "DAP", "DDP"] },
  tradePlace: { label: "术语地点", kind: "text", placeholder: "CHATTOGRAM PORT, BANGLADESH", hint: "FOB 写装运港，CFR/CIF 写目的港" },
  paymentTerm: {
    label: "付款方式",
    kind: "text",
    options: [
      "T/T 30% DEPOSIT, 70% BEFORE SHIPMENT",
      "T/T 30% DEPOSIT, 70% AGAINST B/L COPY",
      "T/T 100% IN ADVANCE",
      "L/C AT SIGHT",
      "D/P AT SIGHT",
    ],
  },
  deliveryTime: { label: "交货期", kind: "text", options: ["15 DAYS AFTER RECEIPT OF DEPOSIT", "25-30 DAYS AFTER RECEIPT OF DEPOSIT", "30 DAYS AFTER RECEIPT OF DEPOSIT"] },
  latestShipDate: { label: "最迟装运日", kind: "date" },
  partialShipment: { label: "分批装运", kind: "select", options: ["ALLOWED", "NOT ALLOWED"] },
  transhipment: { label: "转运", kind: "select", options: ["ALLOWED", "NOT ALLOWED"] },
  terms: { label: "条款", kind: "textarea", hint: "一行一条" },
  remark: { label: "备注", kind: "textarea" },

  // 运输
  shipMode: { label: "运输方式", kind: "select", options: ["BY SEA", "BY AIR", "BY EXPRESS", "BY RAIL", "BY TRUCK"] },
  loadingPort: { label: "装运港", kind: "text", options: PORTS_CN },
  dischargePort: { label: "卸货港", kind: "text" },
  destination: { label: "最终目的地", kind: "text", hint: "不填时同卸货港" },
  destCountry: { label: "目的国", kind: "text" },
  containerType: { label: "柜型 / 装运类型", kind: "text", options: ["1 X 20'GP", "1 X 40'GP", "1 X 40'HQ", "LCL", "BY EXPRESS"] },
  shippingMode: { label: "装运方式", kind: "select", options: ["CY-CY", "CY-CFS", "CFS-CY", "CFS-CFS"] },
  freightTerm: { label: "运费支付", kind: "select", options: ["FREIGHT PREPAID", "FREIGHT COLLECT"] },
  blType: { label: "提单类型", kind: "select", options: ["ORIGINAL B/L", "TELEX RELEASE", "SEAWAY BILL"] },
  forwarder: { label: "货代", kind: "text" },
  carrier: { label: "承运人 / 船公司", kind: "text" },
  bookingNo: { label: "订舱号 Booking No.", kind: "text" },
  soNo: { label: "S/O No. (D/R No.)", kind: "text" },
  consolCode: { label: "Consol Code No.", kind: "text", hint: "拼箱/托书编号，可不填" },
  blNo: { label: "提单号", kind: "text" },
  vessel: { label: "船名航次", kind: "text", placeholder: "MYD ZHANGZHOU V.2601S" },
  closingTime: { label: "截关时间 Clsg Time", kind: "text", placeholder: "NOV.09,2026 12:00", hint: "订舱托书航线栏第 2 列" },
  onBoardDate: { label: "装船日期", kind: "date" },
  eta: { label: "预计到港", kind: "date" },
  containers: { label: "柜号 / 封号", kind: "textarea", placeholder: "TCNU9032637/CX0665205/40'HQ", hint: "一行一个柜" },
  cargoReadyDate: { label: "货好时间", kind: "date" },
  pickupAddress: { label: "提货 / 装柜地址", kind: "textarea" },
  bookingContact: { label: "订舱联系人", kind: "text", hint: "姓名 / 电话 / 邮箱" },
  exportRef: { label: "Export References", kind: "text", hint: "提单补料右上参考号，可不填" },
  forwardingAgent: { label: "Forwarding Agent", kind: "textarea", hint: "提单补料货代栏，可不填" },
  serviceContractNo: { label: "Service Contract No.", kind: "text", hint: "提单补料合约号，可不填" },
  commodityCode: { label: "Commodity Code", kind: "text", hint: "提单补料商品编码，可不填" },
  movementType: { label: "Type of Movement", kind: "text", options: ["FCL/FCL", "CY/CY", "LCL/LCL", "CFS/CFS"] },

  // 货物
  marks: { label: "唛头", kind: "textarea", options: ["N/M"] },
  goodsDesc: { label: "货物描述（纯品名规格）", kind: "textarea", hint: "只写品名、品牌、型号规格；不要把 L/C 声明、申请人、开证行重复写进来" },
  hsCode: { label: "HS 编码", kind: "text" },
  origin: { label: "原产地", kind: "text", options: ["CHINA"] },
  packageUnit: { label: "包装单位", kind: "select", options: ["CARTONS", "PALLETS", "WOODEN CASES", "BAGS", "PACKAGES", "ROLLS"] },
  totalPackages: { label: "总件数", kind: "number", hint: "不填时按明细箱数合计" },
  totalNw: { label: "总净重（KGS）", kind: "number" },
  totalGw: { label: "总毛重（KGS）", kind: "number" },
  totalCbm: { label: "总体积（CBM）", kind: "number" },
  batchNo: { label: "批号", kind: "text" },
  manfDate: { label: "生产日期", kind: "text" },
  expDate: { label: "有效期", kind: "text" },
  packingNote: { label: "包装说明", kind: "text", options: ["EXPORT STANDARD.", "PACKED IN CARTONS."] },

  // 证明 / 汇票 / 产地证
  coSerialNo: { label: "Serial No.", kind: "text", hint: "原产地证右上序列号（申领后填写）" },
  coCertNo: { label: "Certificate No.", kind: "text", hint: "原产地证证书号（申领后填写）" },
  certTitle: { label: "证明标题", kind: "text", options: ["CERTIFICATE", "BENEFICIARY'S CERTIFICATE"] },
  certText: { label: "证明内容", kind: "textarea", options: CERT_PRESETS, hint: "以 WE HEREBY CERTIFY THAT 开头的那句之后的内容" },
  certShowShipment: { label: "附装运明细", kind: "select", options: ["YES", "NO"], hint: "保险声明类证明要附上船名、提单号、金额等" },
  coverNote: { label: "保单号 / Cover Note", kind: "text" },
  draftTenor: { label: "汇票期限", kind: "text", options: ["AT SIGHT", "AT 30 DAYS AFTER SIGHT", "AT 60 DAYS AFTER SIGHT", "AT 90 DAYS AFTER SIGHT"] },
  payee: { label: "收款人（Pay to the order of）", kind: "text", hint: "一般是议付行" },
  drawee: { label: "付款人（To）", kind: "textarea", hint: "L/C 项下留空时自动取开证行" },
  draftAmount: { label: "汇票金额", kind: "number", hint: "不填时等于发票总额" },
  issuePlace: { label: "签发地点", kind: "text", options: ["XIAMEN, CHINA", "SHANGHAI, CHINA", "NINGBO, CHINA", "SHENZHEN, CHINA", "GUANGZHOU, CHINA"] },
} as const satisfies Record<string, FieldDef>;

export type FieldKey = keyof typeof FIELDS;
export const FIELD_KEYS = Object.keys(FIELDS) as FieldKey[];
export const isFieldKey = (k: string): k is FieldKey => k in FIELDS;

/** 这些字段保留原样大小写（邮箱、网址、中文名、图片链接、业务员联系行） */
export const KEEP_CASE = new Set<string>([
  "sellerNameCn",
  "sellerEmail",
  "sellerWebsite",
  "sellerLogoUrl",
  "sellerStampUrl",
  "sellerSignatureUrl",
  "sellerSalesContact",
  "buyerEmail",
  "buyerWebsite",
]);

export type DocData = Partial<Record<FieldKey, string>> & { items: DocItem[]; charges: DocCharge[] };

export const ITEM_COLS = {
  imageUrl: "图片",
  packing: "包装",
  itemNo: "货号",
  name: "品名 / 描述",
  desc: "补充描述",
  spec: "规格（PI 独立列）",
  hsCode: "HS 编码",
  unit: "单位",
  qty: "数量",
  unitPrice: "单价",
  cartons: "箱数",
  nw: "净重 KG",
  gw: "毛重 KG",
  cbm: "体积 CBM",
} as const satisfies Record<keyof DocItem, string>;
export type ItemCol = keyof typeof ITEM_COLS;

export const UNITS = ["PCS", "SETS", "SET", "PAIRS", "UNITS", "BOXES", "CARTONS", "KGS", "TONS", "METERS", "ROLLS"] as const;

// ── 模板 ──

export type DocTemplate = {
  type: DocType;
  name: string;
  en: string;
  short: string;
  desc: string;
  groups: { title: string; fields: FieldKey[] }[];
  /** 必填字段；"items" 表示至少一行明细 */
  required: (FieldKey | "items")[];
  /** 表单显示的明细列；空数组 = 不需要明细 */
  itemCols: ItemCol[];
  charges?: boolean;
  /** 版式要点（1:1 对标公司样板） */
  rules: string[];
};

const SELLER: FieldKey[] = ["sellerName", "sellerNameCn", "sellerAddress", "sellerTel", "sellerEmail"];
const BUYER: FieldKey[] = ["buyerName", "buyerAddress", "buyerContact", "buyerTel", "buyerEmail"];
const LC: FieldKey[] = ["lcNo", "lcDate", "issuingBank", "docRemark"];

export const TEMPLATES: Record<DocType, DocTemplate> = {
  pi: {
    type: "pi",
    name: "形式发票",
    en: "PROFORMA INVOICE",
    short: "PI",
    desc: "报价确认、客户付定金、开 L/C 的依据（1:1 复刻公司 PI 版式）",
    groups: [
      { title: "单据", fields: ["no", "date", "jobNo", "validity"] },
      { title: "买方", fields: [...BUYER, "buyerWebsite"] },
      { title: "条款", fields: ["currency", "tradeTerm", "tradePlace", "paymentTerm", "deliveryTime", "shipMode", "loadingPort", "containerType"] },
      { title: "其他与签章", fields: ["remark", "terms", "bankInfo", "sellerSalesContact", "signer"] },
      { title: "卖方", fields: [...SELLER, "sellerWebsite"] },
    ],
    required: ["no", "date", "sellerName", "buyerName", "currency", "tradeTerm", "paymentTerm", "items"],
    itemCols: ["imageUrl", "packing", "itemNo", "name", "spec", "unit", "qty", "unitPrice"],
    charges: true,
    rules: [
      "1:1 对标公司 PI 样本：大号居中抬头 + 地址 + PROFORMA INVOICE；左 TO/Address/Tel/Website/Mail/Contact，右 PI No/Job No/Date/Loading port/Type",
      "白底粗外框 9 列：Picture / Packing / Item No / Description / Specifications / Units / Qty / Unit price / Amount；同图/同包装相邻行自动纵向合并",
      "价格与金额带货币符号（$ / ¥ / €）；明细下方独立显示 ****TERM: ...*** 横栏与附加费用行，Total 行不误加总混单位数量",
      "底部左侧 Remark / Payment Term / Delivery time / Bank Information，右侧直接叠加电子公章与手写签名，右下显示业务员联系栏",
    ],
  },
  sc: {
    type: "sc",
    name: "销售合同",
    en: "SALES CONTRACT",
    short: "S/C",
    desc: "正式成交合同，双方签字盖章",
    groups: [
      { title: "单据", fields: ["no", "date", "issuePlace"] },
      { title: "买方", fields: BUYER },
      { title: "条款", fields: ["currency", "tradeTerm", "tradePlace", "paymentTerm", "deliveryTime", "latestShipDate", "loadingPort", "dischargePort", "partialShipment", "transhipment", "shipMode"] },
      { title: "包装与唛头", fields: ["packingNote", "marks"] },
      { title: "其他", fields: ["terms", "bankInfo", "signer"] },
      { title: "卖方", fields: SELLER },
    ],
    required: ["no", "date", "sellerName", "buyerName", "currency", "tradeTerm", "paymentTerm", "items"],
    itemCols: ["itemNo", "name", "spec", "unit", "qty", "unitPrice"],
    charges: true,
    rules: [
      "标题 SALES CONTRACT，右上 Contract No. / Date / Signed at",
      "THE SELLER 与 THE BUYER 两栏并排，各写名称、地址、电话邮箱",
      "明细表 + 合计 + 大写金额（混单位时不加总数量）",
      "编号条款 1–6（包装、唛头、装期、港口、分批转运、付款）+ 自定义条款，底部双签盖章",
    ],
  },
  ci: {
    type: "ci",
    name: "商业发票",
    en: "COMMERCIAL INVOICE",
    short: "CI",
    desc: "报关、交单、清关用的正式发票（1:1 复刻公司 CI 样本）",
    groups: [
      { title: "单据", fields: ["no", "date", "contractNo"] },
      { title: "买方", fields: ["buyerName", "buyerAddress"] },
      { title: "条款", fields: ["currency", "tradeTerm", "tradePlace"] },
      { title: "货物", fields: ["marks", "hsCode", "batchNo", "manfDate", "expDate", "origin"] },
      { title: "信用证", fields: LC },
      { title: "卖方", fields: [...SELLER, "signer"] },
    ],
    required: ["no", "date", "sellerName", "buyerName", "buyerAddress", "currency", "tradeTerm", "tradePlace", "items"],
    itemCols: ["name", "desc", "spec", "unit", "qty", "unitPrice"],
    charges: true,
    rules: [
      "1:1 对标公司 CI 样本：微软雅黑粗体三行抬头（英文名 / 地址 / 大号加粗中文名）+ 下划线 COMMERCIAL INVOICE，正文 Times New Roman",
      "顶部 CONTRACT NO. / INVOICE NO. / L/C NO. / DATE / MESSRS. 带完整网格细线边框",
      "明细列：Shipping Marks / DESCRIPTION OF GOODS / QTY / UNIT PRICE / AMOUNT，金额居中带币种符号，合计数字带下划线",
      "表下依次：BATCH NO. / MANF.DATE / EXP.DATE、COUNTRY OF ORIGIN、单据统一声明（不重复写 APPLICANT/ISSUING BANK）、APPLICANT、ISSUING BANK 及电子签章",
    ],
  },
  pl: {
    type: "pl",
    name: "装箱单",
    en: "PACKING LIST",
    short: "PL",
    desc: "每项货物的箱数、净毛重、体积（1:1 复刻公司 PL 样本）",
    groups: [
      { title: "单据", fields: ["no", "date", "contractNo"] },
      { title: "买方", fields: ["buyerName", "buyerAddress"] },
      { title: "货物", fields: ["marks", "packageUnit", "packingNote", "origin", "totalPackages", "totalNw", "totalGw", "totalCbm"] },
      { title: "信用证", fields: LC },
      { title: "卖方", fields: [...SELLER, "signer"] },
    ],
    required: ["no", "date", "sellerName", "buyerName", "items"],
    itemCols: ["name", "desc", "spec", "unit", "qty", "cartons", "nw", "gw", "cbm"],
    rules: [
      "1:1 对标公司 PL 样本：与 CI 同款三行抬头 + 网格信息头，正文 Times New Roman",
      "表头结构：Shipping Marks / DESCRIPTION OF GOODS / QTY（跨 PCS、CTN(S)）/ WEIGHT(KGS)（跨 N.W.、G.W.）/ MEAS.(CBM)，重量保留两位小数",
      "表下依次：包装说明、原产地、单据统一声明、APPLICANT、ISSUING BANK，不出现单价和金额",
    ],
  },
  si: {
    type: "si",
    name: "订舱委托书",
    en: "BOOKING / SHIPPING INSTRUCTION",
    short: "托书",
    desc: "发给货代订舱的托运单（1:1 复刻公司托书样本）",
    groups: [
      { title: "收发货人", fields: ["sellerName", "sellerAddress", "consignee", "notifyParty"] },
      { title: "订舱", fields: ["bookingNo", "soNo", "consolCode", "blNo", "forwarder", "containerType", "shippingMode", "freightTerm", "blType", "tradeTerm"] },
      { title: "航线", fields: ["vessel", "closingTime", "loadingPort", "dischargePort", "destination", "cargoReadyDate", "pickupAddress"] },
      { title: "货物", fields: ["marks", "goodsDesc", "totalPackages", "packageUnit", "totalGw", "totalCbm", "hsCode", "docRemark"] },
      { title: "其他", fields: ["remark", "bookingContact", "date"] },
    ],
    required: ["sellerName", "consignee", "notifyParty", "loadingPort", "dischargePort", "containerType", "freightTerm", "goodsDesc", "totalPackages", "totalGw", "totalCbm"],
    itemCols: [],
    rules: [
      "1:1 对标公司托书样本：右上 Booking No. / S/O No. / Consol Code No. / B/L No.；右侧带 Service Code / SHIPPING MODE / Freight terms / Types of B/L 分区头",
      "5 列航线栏含 Clsg Time（截关时间），单格下划线柜型填空不折行",
      "货物描述自动衔接 L/C 声明、HS 编码和运费条款且去重；底部含 6 条完整托运注意事项与盖章栏",
    ],
  },
  bl: {
    type: "bl",
    name: "提单补料",
    en: "BILL OF LADING (DRAFT)",
    short: "B/L",
    desc: "给船公司 / 货代的提单补料草稿（1:1 复刻补料单样本）",
    groups: [
      { title: "收发货人", fields: ["sellerName", "sellerAddress", "consignee", "notifyParty", "alsoNotifyParty"] },
      { title: "船务与参考", fields: ["blNo", "carrier", "vessel", "loadingPort", "dischargePort", "destination", "onBoardDate", "blIssueDate", "freightTerm", "exportRef", "forwardingAgent", "serviceContractNo", "commodityCode", "movementType"] },
      { title: "货物", fields: ["marks", "containers", "goodsDesc", "docRemark", "totalPackages", "packageUnit", "totalGw", "totalCbm", "hsCode", "origin"] },
      { title: "其他", fields: ["issuePlace"] },
    ],
    required: ["sellerName", "consignee", "notifyParty", "loadingPort", "dischargePort", "goodsDesc", "totalPackages", "packageUnit", "totalGw", "totalCbm", "freightTerm"],
    itemCols: [],
    rules: [
      "1:1 对标船公司提单补料原件：大外框 + 极简无内线分区 + Times New Roman，补齐 Export References / Forwarding Agent / Service Contract / Commodity Code / Type of Movement",
      "第 11 栏完整 7 列运费表头（Revenue Tons / Rate / Per / Amount / Prepaid / Collect / Payable at）+ Date Laden on Board",
      "提单签发日独立（blIssueDate，默认取装船日 onBoardDate），绝不混用发票日造成倒签；Also Notify Party 独立字段不串入发票备注",
    ],
  },
  co: {
    type: "co",
    name: "原产地证",
    en: "CERTIFICATE OF ORIGIN",
    short: "CO",
    desc: "一般原产地证核对草稿（1:1 复刻贸促会 CO 格位）",
    groups: [
      { title: "出口商 / 收货人", fields: ["sellerName", "sellerAddress", "buyerName", "buyerAddress"] },
      { title: "证书与运输", fields: ["coSerialNo", "coCertNo", "loadingPort", "dischargePort", "shipMode", "destCountry"] },
      { title: "货物", fields: ["marks", "goodsDesc", "totalPackages", "packageUnit", "hsCode", "origin"] },
      { title: "发票与声明", fields: ["no", "date", "coDeclDate", "docRemark", "issuingBank", "issuePlace"] },
    ],
    required: ["sellerName", "sellerAddress", "buyerName", "buyerAddress", "loadingPort", "dischargePort", "destCountry", "goodsDesc", "totalPackages", "hsCode", "no", "date"],
    itemCols: ["name", "unit", "qty"],
    rules: [
      "1:1 对标贸促会 CO 格位：居中 ORIGINAL（屏幕标注「核对草稿」）、2px 加粗外框、右上 Serial No. + Certificate No.、Box 3 与 Box 4 独立横线分隔",
      "Box 7 自动拼接大写件数 + 纯品名 + 去重后的 L/C 声明 + ***，严格控制在 1 页 A4 内",
      "Box 10 填发票号与发票日期（date），Box 11 出口商声明日独立取 coDeclDate（默认装船日）",
    ],
  },
  sa: {
    type: "sa",
    name: "装运通知",
    en: "SHIPMENT ADVICE",
    short: "S/A",
    desc: "开船后通知客户 / 保险公司 / 开证行（1:1 复刻公司样本）",
    groups: [
      { title: "收件方", fields: ["date", "recipients", "coverNote"] },
      { title: "船务", fields: ["carrier", "blNo", "vessel", "onBoardDate", "eta", "loadingPort", "dischargePort", "containers"] },
      { title: "货物", fields: ["no", "currency", "goodsDesc", "marks", "totalPackages", "packageUnit", "totalNw", "totalGw", "totalCbm", "origin"] },
      { title: "信用证", fields: LC },
      { title: "卖方", fields: ["sellerName", "signer"] },
    ],
    required: ["date", "recipients", "blNo", "vessel", "onBoardDate", "loadingPort", "dischargePort", "no", "goodsDesc", "totalPackages"],
    itemCols: [],
    rules: [
      "1:1 对标公司 SHIPMENT ADVICE 样本：居中大号标题 + Times New Roman，RE: SHIPMENT ADVICE / DATE / 多组 TO:",
      "逐行装运要素（金额/数量/重量/体积规范留空格），底部原产地 + 去重 L/C 声明 + APPLICANT + ISSUING BANK + 卖方与 ETD 签章，确保 1 页 A4",
    ],
  },
  bc: {
    type: "bc",
    name: "受益人证明",
    en: "BENEFICIARY'S CERTIFICATE",
    short: "证明",
    desc: "L/C 要求的各类 CERTIFICATE（1:1 复刻公司证明样本）",
    groups: [
      { title: "证明", fields: ["certTitle", "certText", "date", "recipients", "certShowShipment", "coverNote"] },
      { title: "信用证", fields: ["no", "lcNo", "lcDate", "issuingBank", "docRemark", "buyerName", "buyerAddress", "origin"] },
      { title: "装运明细（保险声明等附装运明细时）", fields: ["carrier", "blNo", "vessel", "onBoardDate", "eta", "loadingPort", "dischargePort", "containers", "goodsDesc", "totalPackages", "totalNw", "totalGw", "marks"] },
      { title: "卖方", fields: ["sellerName", "signer"] },
    ],
    required: ["certText", "date", "sellerName"],
    itemCols: [],
    rules: [
      "1:1 对标公司 CERTIFICATE 样本：居中大号 CERTIFICATE 标题 + WE HEREBY CERTIFY THAT 证明正文（Times New Roman）",
      "正文下依次 COUNTRY OF ORIGIN / 单据统一声明（去重） / APPLICANT / ISSUING BANK，右下卖方名称 + ETD/日期 + 电子公章；保险声明类支持附装运明细",
    ],
  },
  bx: {
    type: "bx",
    name: "汇票",
    en: "BILL OF EXCHANGE",
    short: "汇票",
    desc: "L/C / 托收交单用的汇票（一式两份 FIRST & SECOND）",
    groups: [
      { title: "汇票", fields: ["no", "date", "issuePlace", "currency", "draftAmount", "draftTenor", "payee", "drawee"] },
      { title: "信用证", fields: ["issuingBank", "lcNo", "lcDate"] },
      { title: "卖方", fields: ["sellerName", "signer"] },
    ],
    required: ["no", "date", "currency", "draftTenor", "payee", "drawee", "sellerName"],
    itemCols: [],
    rules: [
      "一页 A4 排 FIRST / SECOND 两联，Times New Roman 正式票据质感",
      "To 付款人未单填时自动沿用开证行（issuingBank），金额留空自动取发票总额",
    ],
  },
};

// ── 数据工具 ──

export const emptyDoc = (): DocData => ({ items: [], charges: [] });

/** 严格解析数字：去逗号与空白，合法小数才返回数值，避免 "100-200" 被错拼 */
const num = (v: string | undefined | null) => {
  if (v == null) return 0;
  const cleaned = String(v).trim().replace(/,/g, "");
  if (!cleaned) return 0;
  const strict = /^[+-]?(?:\d+\.?\d*|\.\d+)$/.exec(cleaned);
  if (strict) {
    const n = Number(strict[0]);
    return Number.isFinite(n) ? n : 0;
  }
  // 容忍前后带币种/单位前缀（如 "$4.00"、"120KGS"），只提取第一段合法数字
  const loose = /^[A-Z$€¥£\s]*([+-]?(?:\d+\.?\d*|\.\d+))[A-Z%\s]*$/i.exec(cleaned);
  if (!loose) return 0;
  const n = Number(loose[1]);
  return Number.isFinite(n) ? n : 0;
};
export const hasNum = (v: string | undefined | null) => {
  if (!v) return false;
  const cleaned = String(v).trim().replace(/,/g, "");
  return /^[A-Z$€¥£\s]*[+-]?(?:\d+\.?\d*|\.\d+)[A-Z%\s]*$/i.test(cleaned);
};
export { num as parseNum };

export function lineAmount(it: DocItem) {
  return round2(num(it.qty) * num(it.unitPrice));
}

/** 金额、数量、件数、重量合计；表头填了的总数优先；混单位时不胡乱加总数量 */
export function totals(d: DocData) {
  const subtotal = round2(d.items.reduce((s, i) => s + lineAmount(i), 0));
  const chargesSum = round2(d.charges.reduce((s, c) => s + num(c.amount), 0));
  const sum = (k: keyof DocItem) => round2(d.items.reduce((s, i) => s + num(i[k]), 0));
  const sum3 = (k: keyof DocItem) => Math.round(d.items.reduce((s, i) => s + num(i[k]), 0) * 1000) / 1000;
  const units = [...new Set(d.items.filter((i) => hasNum(i.qty) || i.name?.trim()).map((i) => (i.unit || "PCS").trim().toUpperCase()).filter(Boolean))];
  const mixedUnits = units.length > 1;
  const qty = mixedUnits ? 0 : sum("qty");
  return {
    subtotal,
    total: round2(subtotal + chargesSum),
    qty,
    mixedUnits,
    qtyUnit: units.length === 1 ? units[0] : units.length > 1 ? "" : "PCS",
    packages: hasNum(d.totalPackages) ? num(d.totalPackages) : sum("cartons"),
    nw: hasNum(d.totalNw) ? num(d.totalNw) : sum("nw"),
    gw: hasNum(d.totalGw) ? num(d.totalGw) : sum("gw"),
    cbm: hasNum(d.totalCbm) ? num(d.totalCbm) : sum3("cbm"),
  };
}

/** 整票货物描述：没填就用明细品名拼 */
export function goodsDescription(d: DocData) {
  if (d.goodsDesc?.trim()) return d.goodsDesc.trim();
  const names = [...new Set(d.items.map((i) => [i.name, i.spec].filter((x) => x?.trim()).join(" ").trim()).filter(Boolean))];
  return names.join(", ").toUpperCase();
}

/** 从 docRemark 中剔除已被页脚单独渲染的 APPLICANT / ISSUING BANK / 重复 COUNTRY OF ORIGIN 行 */
export function dedupDocRemark(d: DocData): string {
  const raw = (d.docRemark || "").trim();
  if (!raw) return "";
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let skipBlock = false;
  for (const line of lines) {
    const u = line.trim().toUpperCase();
    // 跳过 AI 误塞进去的 APPLICANT: / ISSUING BANK: 段落（会由 LcFooter 统一渲染）
    if (d.lcNo && d.buyerName && /^APPLICANT\s*:/i.test(u)) {
      skipBlock = true;
      continue;
    }
    if (d.issuingBank && /^ISSUING\s+BAN[KG]\s*:/i.test(u)) {
      skipBlock = true;
      continue;
    }
    if (skipBlock) {
      // 遇到新的字段标签或空行就恢复
      if (!u || /^(CFR|CIF|FOB|EXW|L\/?C\s*NO|DATE\s+OF|H\.?S\.?|IRC|TIN|BIN|WE\s+HEREBY|BATCH|MANF|EXP|COUNTRY\s+OF|IMPORTER|APPLICANT'S\s+VAT)/i.test(u)) {
        skipBlock = false;
      } else {
        continue;
      }
    }
    // 如果页脚已渲染 COUNTRY OF ORIGIN，跳过纯单行重复
    if (d.origin && /^COUNTRY\s+OF\s+ORIGIN\s*[:：]?\s*CHINA\.?$/i.test(u)) continue;
    // 如果 CI 已有批号/生产日期表且行仅含批号/生产日期，仍保留在非 CI；此处不误删
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 避免 CO / SI / B/L 中 goodsDesc 已包含 docRemark 时再重复拼接一遍 */
export function nonRedundantRemark(goods: string, remark: string): string {
  const r = remark.trim();
  if (!r) return "";
  const gNorm = goods.toUpperCase().replace(/\s+/g, " ");
  // 逐行过滤已在 goodsDesc 中出现过的长行（>= 16 字符）
  const kept = r
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      const n = t.toUpperCase().replace(/\s+/g, " ");
      if (n.length >= 16 && gNorm.includes(n)) return false;
      return true;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return kept;
}

/** NINE HUNDRED AND FIFTY FIVE (955) CARTONS */
export function packagesInWords(n: number, unit = "CARTONS") {
  if (!n) return "";
  return `${integerToWords(Math.round(n)).replace(/-/g, " ")} (${Math.round(n)}) ${unit}`;
}

const isEmpty = (d: DocData, k: FieldKey | "items") => {
  if (k === "items") return !d.items.some((i) => i.name?.trim() || i.desc?.trim());
  if (k === "totalPackages") return !totals(d).packages;
  if (k === "totalGw") return !totals(d).gw;
  if (k === "totalCbm") return !totals(d).cbm;
  if (k === "goodsDesc") return !goodsDescription(d);
  if (k === "drawee") return !(d.drawee?.trim() || d.issuingBank?.trim());
  return !d[k]?.trim();
};

/** 当前类型还缺哪些必填项 */
export function missingFields(type: DocType, d: DocData) {
  return TEMPLATES[type].required.filter((k) => isEmpty(d, k));
}

export const fieldLabel = (k: FieldKey | "items") => (k === "items" ? "产品明细" : FIELDS[k].label);

// ── 合并补丁（AI 和表单共用，前后端结果一致） ──

export type DocPatch = {
  set?: Partial<Record<string, unknown>>;
  items?: unknown;
  charges?: unknown;
};

const str = (v: unknown, max = 4000) => (v == null ? "" : String(v).replace(/\r\n/g, "\n").slice(0, max));

function cleanItems(v: unknown): DocItem[] | null {
  if (!Array.isArray(v)) return null;
  return v.slice(0, 200).map((raw) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const it: DocItem = {};
    for (const k of Object.keys(ITEM_COLS) as ItemCol[]) if (r[k] != null && r[k] !== "") it[k] = str(r[k], 2000);
    return it;
  });
}

function cleanCharges(v: unknown): DocCharge[] | null {
  if (!Array.isArray(v)) return null;
  return v
    .slice(0, 20)
    .map((raw) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      return { label: str(r.label, 200), amount: str(r.amount, 40) };
    })
    .filter((c) => c.label || c.amount);
}

export function applyPatch(d: DocData, p: DocPatch): DocData {
  const next: DocData = { ...d, items: d.items, charges: d.charges };
  for (const [k, v] of Object.entries(p.set ?? {})) {
    if (!isFieldKey(k)) continue;
    const s = str(v).trim();
    if (s) next[k] = s;
    else delete next[k];
  }
  const items = cleanItems(p.items);
  if (items) next.items = items;
  const charges = cleanCharges(p.charges);
  if (charges) next.charges = charges;
  return next;
}

/** 从任意 JSON 还原成 DocData（读库、接收前端传来的数据时用） */
export function normalizeDoc(v: unknown): DocData {
  const r = (v ?? {}) as Record<string, unknown>;
  const set: Record<string, unknown> = {};
  for (const k of FIELD_KEYS) if (typeof r[k] === "string") set[k] = r[k];
  return applyPatch(emptyDoc(), { set, items: r.items ?? [], charges: r.charges ?? [] });
}

/** 单据文件名 / 标题：CI YF2604-188 - REJIMED */
export function docTitle(type: DocType, d: DocData) {
  const t = TEMPLATES[type];
  const no = d.no || d.blNo || d.contractNo || "";
  return [t.short, no, d.buyerName ? `- ${d.buyerName.split(/[,\n]/)[0].slice(0, 40)}` : ""].filter(Boolean).join(" ");
}

// ── 日期 ──

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/**
 * 日期格式化：
 * - upper: NOV.11,2026
 * - upperSpace: NOV 11, 2026
 * - en: Nov 11, 2026
 * - dmy: 22-Oct-26（对标公司 PI 样本）
 */
export function fmtDate(v: string | undefined, style: "upper" | "upperSpace" | "en" | "dmy" = "upper") {
  if (!v) return "";
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v.trim());
  if (!m) return v;
  const [, y, mo, da] = m;
  const mon = MONTHS[Number(mo) - 1];
  if (!mon) return v;
  const dd = da.padStart(2, "0");
  const titleMon = mon[0] + mon.slice(1).toLowerCase();
  if (style === "dmy") return `${dd}-${titleMon}-${y.slice(-2)}`;
  if (style === "en") return `${titleMon} ${dd}, ${y}`;
  if (style === "upperSpace") return `${mon} ${dd}, ${y}`;
  return `${mon}.${dd},${y}`;
}
