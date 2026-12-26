// AI 单据工作台：10 套外贸单据 1:1 精修 A4 版式（逐一对照「外贸样板」真实公司文件排版）。
// 只读数据、不含状态，预览和打印页共用。缺的必填项在屏幕上显示成黄色占位，打印时自动隐去。

import { amountInWords, currencySymbol, formatAmount, formatMoneySymbol, formatPrice, formatQty } from "@/lib/docs";
import {
  type DocData,
  type DocItem,
  type DocType,
  TEMPLATES,
  dedupDocRemark,
  fmtDate,
  goodsDescription,
  hasNum,
  lineAmount,
  nonRedundantRemark,
  packagesInWords,
  parseNum,
  totals,
} from "@/lib/trade-docs/schema";
import { cn } from "@/lib/utils";

/** PI 干净瑞士无衬线风（对标 Swis721 Lt BT） */
const FONT_PI = { fontFamily: '"Helvetica Neue", Helvetica, Arial, "PingFang SC", "Microsoft YaHei", sans-serif' };
/** 抬头中文/英文黑体（对标微软雅黑 18pt 粗体） */
const FONT_HEAD = { fontFamily: '"Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", Arial, sans-serif' };
/** 正式外贸单证衬线正文字体（对标 Times New Roman 12pt：CI / PL / B/L / SA / BC / BX） */
const FONT_SERIF = { fontFamily: '"Times New Roman", Times, Georgia, "Songti SC", "SimSun", serif' };
/** 表单网格风无衬线（SI / CO / SC） */
const FONT_SANS = { fontFamily: 'Arial, "Helvetica Neue", Helvetica, "PingFang SC", "Microsoft YaHei", sans-serif' };

function Blank({ label }: { label: string }) {
  return (
    <span className="rounded-[2px] bg-amber-100 px-1 text-[0.92em] font-normal text-amber-700 normal-case print:hidden">
      [{label}]
    </span>
  );
}

/** 有值显示值，没值显示占位；带 fk 时供 AI 蜂群光标精准定位 */
function V({ v, l, fk, className }: { v?: string | number | null; l: string; fk?: string; className?: string }) {
  const s = v == null ? "" : String(v).trim();
  if (!s) return <span data-fk={fk}><Blank label={l} /></span>;
  return (
    <span data-fk={fk} className={cn("whitespace-pre-line", className)}>
      {s}
    </span>
  );
}

function Sheet({ children, className, style }: { children: React.ReactNode; className?: string; style?: React.CSSProperties }) {
  return (
    <article
      style={style ?? FONT_SANS}
      className={cn(
        "trade-doc mx-auto box-border w-[210mm] min-h-[297mm] bg-white p-[12mm] text-[10.5px] leading-[1.42] text-neutral-900 shadow-sm",
        "print:min-h-0 print:w-auto print:p-0 print:shadow-none",
        className,
      )}
    >
      {children}
    </article>
  );
}

/** 电子公章 + 手写签名叠加组件（来自单据设置，有则展示，无则优雅留白） */
function StampOverlay({ d, className }: { d: DocData; className?: string }) {
  if (!d.sellerStampUrl && !d.sellerSignatureUrl) return null;
  return (
    <div className={cn("pointer-events-none flex items-center justify-end gap-3", className)}>
      {d.sellerStampUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- 电子公章直接原图渲染
        <img src={d.sellerStampUrl} alt="Company Stamp" className="max-h-[28mm] max-w-[38mm] object-contain opacity-95 mix-blend-multiply" />
      )}
      {d.sellerSignatureUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- 手写签名直接原图渲染
        <img src={d.sellerSignatureUrl} alt="Signature" className="max-h-[16mm] max-w-[30mm] object-contain mix-blend-multiply" />
      )}
    </div>
  );
}

/** CI / PL 三行正式抬头（1:1 复刻微软雅黑 18pt 粗体 + 10pt 地址 + 17pt 粗体中文名） */
function InvoiceLetterhead({ d }: { d: DocData }) {
  return (
    <header style={FONT_HEAD} className="text-center">
      {d.sellerLogoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={d.sellerLogoUrl} alt="" className="mx-auto mb-1 max-h-[12mm] object-contain" />
      )}
      <p className="text-[18px] leading-tight font-bold tracking-[0.03em] uppercase">
        <V v={d.sellerName} l="卖方名称" />
      </p>
      {d.sellerAddress && <p className="mx-auto mt-0.5 max-w-[178mm] text-[9.5px] leading-snug whitespace-pre-line uppercase">{d.sellerAddress}</p>}
      {d.sellerNameCn && <p className="mt-0.5 text-[16px] leading-tight font-bold tracking-wide">{d.sellerNameCn}</p>}
    </header>
  );
}

function SignBlock({ d, label, right = true, etdDate }: { d: DocData; label?: string; right?: boolean; etdDate?: string }) {
  const hasVisual = !!(d.sellerStampUrl || d.sellerSignatureUrl);
  return (
    <div className={cn("mt-6 w-[74mm] break-inside-avoid text-center", right && "ml-auto")}>
      {label && <p className="mb-1 text-left text-neutral-600">{label}</p>}
      {hasVisual ? (
        <div className="relative flex flex-col items-center">
          <StampOverlay d={d} className="justify-center" />
          <p className="mt-1 font-bold uppercase">
            <V v={d.sellerName} l="卖方名称" />
          </p>
          {etdDate && <p className="text-[10.5px] uppercase">ETD: {etdDate}</p>}
        </div>
      ) : (
        <>
          <p className="font-bold uppercase">
            <V v={d.sellerName} l="卖方名称" />
          </p>
          {etdDate ? (
            <p className="mt-1 uppercase">ETD: {etdDate}</p>
          ) : (
            <>
              <div className="mt-9 border-b border-neutral-800" />
              <p className="mt-1 text-[9.5px] text-neutral-600">{d.signer ? `${d.signer} · Authorized Signature` : "Authorized Signature"}</p>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** L/C 项下单据底部的固定几行：原产地、去重后统一声明、申请人、开证行（绝不重印） */
function LcFooter({ d, origin = true, compact = false }: { d: DocData; origin?: boolean; compact?: boolean }) {
  const cleanRemark = dedupDocRemark(d);
  const goods = goodsDescription(d);
  const remarkToShow = nonRedundantRemark(goods, cleanRemark);
  return (
    <div className={cn(compact ? "mt-2.5 space-y-1 text-[10px] leading-[1.35]" : "mt-3.5 space-y-1.5 text-[10.5px] leading-[1.38]", "uppercase break-inside-avoid")}>
      {origin && d.origin && <p>COUNTRY OF ORIGIN : {d.origin}</p>}
      {remarkToShow && <p className="whitespace-pre-line">{remarkToShow}</p>}
      {d.lcNo && d.buyerName && (
        <p className="whitespace-pre-line">
          APPLICANT: {d.buyerName}
          {d.buyerAddress ? `, ${d.buyerAddress}` : ""}
        </p>
      )}
      {d.issuingBank && <p className="whitespace-pre-line">ISSUING BANK: {d.issuingBank}</p>}
    </div>
  );
}

const th = "border border-neutral-800 px-1.5 py-1 font-bold";
const td = "border border-neutral-800 px-1.5 py-1 align-top";
const num = "text-right tabular-nums whitespace-nowrap";

const cur = (d: DocData) => d.currency || "USD";
const termText = (d: DocData) => [d.tradeTerm, d.tradePlace].filter(Boolean).join(" ").toUpperCase();
const itemText = (it: DocItem) => [it.name, it.desc, it.spec].filter((s) => s?.trim()).join("\n");
const unitOf = (it: DocItem) => (it.unit || "PCS").toUpperCase();
const nz = (n: number, f: (n: number) => string) => (n ? f(n) : "");
/** 重量固定 2 位小数（对标 12,329.30 / 12,902.30） */
const kg2 = (n: number) => new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
/** 体积最多 3 位小数（对标 67.145） */
const cbm3 = (n: number) => formatQty(Math.round(n * 1000) / 1000);
const cleanPackingNote = (s?: string) => (s || "").trim().replace(/^PACKING\s*[:：]\s*/i, "");

/** 计算相邻行同值合并的 rowSpan（用于 PI 同产品图 / 同包装纵向合并，1:1 对标 PI-HF261022） */
function computeRowSpans(rows: DocItem[], key: "imageUrl" | "packing"): number[] {
  const spans = new Array<number>(rows.length).fill(1);
  let i = 0;
  while (i < rows.length) {
    const val = (rows[i][key] || "").trim();
    if (!val) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < rows.length && (rows[j][key] || "").trim() === val) {
      spans[j] = 0;
      j++;
    }
    spans[i] = j - i;
    i = j;
  }
  return spans;
}

// ── 1. 形式发票 PI（1:1 对标 PI-HF261022.pdf & PI-YF261116.xlsx） ──

function ProformaInvoice({ d }: { d: DocData }) {
  const t = totals(d);
  const currency = cur(d);
  const rows = d.items.length ? d.items : [{} as DocItem];
  const hasImg = d.items.some((i) => i.imageUrl?.trim());
  const hasPacking = d.items.some((i) => i.packing?.trim());
  const hasSpec = d.items.some((i) => i.spec?.trim());
  const imgSpans = hasImg ? computeRowSpans(rows, "imageUrl") : [];
  const packSpans = hasPacking ? computeRowSpans(rows, "packing") : [];
  const totalCols = 6 + (hasImg ? 1 : 0) + (hasPacking ? 1 : 0) + (hasSpec ? 1 : 0);

  const meta: [string, React.ReactNode][] = [
    ["PI No:", <V key="no" fk="no" v={d.no} l="PI 号" />],
    ...(d.jobNo ? ([["Job No:", <span key="job" data-fk="jobNo">{d.jobNo}</span>]] as [string, React.ReactNode][]) : []),
    ["Date:", <V key="date" fk="date" v={fmtDate(d.date, "dmy")} l="日期" />],
    ...(d.loadingPort ? ([["Loading port:", <span key="pol" data-fk="loadingPort">{d.loadingPort}</span>]] as [string, React.ReactNode][]) : []),
    ...(d.containerType || d.shipMode ? ([["Type:", <span key="ct" data-fk="containerType">{d.containerType || d.shipMode}</span>]] as [string, React.ReactNode][]) : []),
    ...(d.validity ? ([["Validity:", <span key="val" data-fk="validity">{d.validity}</span>]] as [string, React.ReactNode][]) : []),
  ];

  const hasVisualStamp = !!(d.sellerStampUrl || d.sellerSignatureUrl);

  return (
    <Sheet style={FONT_PI} className="text-[10.5px] leading-[1.4]">
      {/* 居中大气抬头（无多余电话邮箱行，完全还原样本） */}
      <header className="text-center">
        {d.sellerLogoUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={d.sellerLogoUrl} alt="" className="mx-auto mb-1 max-h-[13mm] object-contain" />
        )}
        <p className="text-[21px] leading-tight font-normal tracking-[0.02em]">
          <V v={d.sellerName} l="卖方名称" />
        </p>
        {d.sellerAddress && <p className="mx-auto mt-0.5 max-w-[172mm] text-[8.5px] tracking-wide whitespace-pre-line text-neutral-700 uppercase">{d.sellerAddress}</p>}
      </header>

      <h1 className="mt-2 mb-3 text-center text-[23px] leading-none font-light tracking-[0.08em] uppercase">PROFORMA INVOICE</h1>

      {/* 顶部双栏：左买方详情（TO/Address/Tel/Website/Mail/Contact），右 PI 元信息 */}
      <section className="grid grid-cols-[1.3fr_1fr] gap-6 text-[10.5px]">
        <table className="w-full self-start">
          <tbody className="[&_td]:py-[2px] [&_td]:align-top">
            <tr>
              <td className="w-[26mm] pr-2 font-semibold whitespace-nowrap">TO:</td>
              <td className="font-semibold uppercase">
                <V fk="buyerName" v={d.buyerName} l="买方名称" />
              </td>
            </tr>
            <tr>
              <td className="pr-2 font-semibold whitespace-nowrap">Address:</td>
              <td data-fk="buyerAddress" className="whitespace-pre-line">{d.buyerAddress || ""}</td>
            </tr>
            {d.buyerTel && (
              <tr>
                <td className="pr-2 font-semibold whitespace-nowrap">Tel:</td>
                <td data-fk="buyerTel">{d.buyerTel}</td>
              </tr>
            )}
            {d.buyerWebsite && (
              <tr>
                <td className="pr-2 font-semibold whitespace-nowrap">Website:</td>
                <td data-fk="buyerWebsite">{d.buyerWebsite}</td>
              </tr>
            )}
            {d.buyerEmail && (
              <tr>
                <td className="pr-2 font-semibold whitespace-nowrap">Mail address:</td>
                <td data-fk="buyerEmail">{d.buyerEmail}</td>
              </tr>
            )}
            {d.buyerContact && (
              <tr>
                <td className="pr-2 font-semibold whitespace-nowrap">Contact person:</td>
                <td data-fk="buyerContact">{d.buyerContact}</td>
              </tr>
            )}
          </tbody>
        </table>
        <table className="w-full self-start">
          <tbody className="[&_td]:py-[2px] [&_td]:align-top">
            {meta.map(([k, v]) => (
              <tr key={k}>
                <td className="w-[25mm] pr-2 font-semibold whitespace-nowrap">{k}</td>
                <td className="text-center">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* 白底粗外框 + 细内框 9 列明细表（对标 PI-HF261022 / PI-YF261116，支持同图同包装纵向合并） */}
      <table className="mt-2.5 w-full border-collapse border-[1.5px] border-neutral-900">
        <thead className="border-b-[1.5px] border-neutral-900 text-center text-[10px]">
          <tr>
            {hasImg && <th className="w-[22mm] border border-neutral-800 px-1.5 py-1 font-semibold">Picture</th>}
            {hasPacking && <th className="w-[22mm] border border-neutral-800 px-1.5 py-1 font-semibold">packing</th>}
            <th className="w-[24mm] border border-neutral-800 px-1.5 py-1 font-semibold">item no</th>
            <th className="border border-neutral-800 px-1.5 py-1 font-semibold">Description</th>
            {hasSpec && <th className="w-[24mm] border border-neutral-800 px-1.5 py-1 font-semibold">Specifications</th>}
            <th className="w-[12mm] border border-neutral-800 px-1 py-1 font-semibold">Units</th>
            <th className="w-[12mm] border border-neutral-800 px-1 py-1 font-semibold">Qty</th>
            <th className="w-[18mm] border border-neutral-800 px-1.5 py-1 font-semibold">Unit price</th>
            <th className="w-[20mm] border border-neutral-800 px-1.5 py-1 font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((it, i) => (
            <tr key={i} className="break-inside-avoid">
              {hasImg && imgSpans[i] > 0 && (
                <td rowSpan={imgSpans[i]} className="border border-neutral-800 p-1 text-center align-middle">
                  {it.imageUrl && (
                    // eslint-disable-next-line @next/next/no-img-element -- 单据直接用原图
                    <img src={it.imageUrl} alt="" className="mx-auto max-h-[20mm] max-w-[20mm] object-contain" />
                  )}
                </td>
              )}
              {hasPacking && packSpans[i] > 0 && (
                <td rowSpan={packSpans[i]} className="border border-neutral-800 px-1.5 py-1 text-center align-middle whitespace-pre-line uppercase">
                  {it.packing}
                </td>
              )}
              <td data-fk={`item:${i}:itemNo`} className="border border-neutral-800 px-1.5 py-1.5 text-center align-middle whitespace-pre-line">{it.itemNo}</td>
              <td data-fk={`item:${i}:name`} className="border border-neutral-800 px-1.5 py-1.5 align-middle">
                {it.name ? <p className="uppercase">{it.name}</p> : <Blank label="品名" />}
                {it.desc && <p className="mt-0.5 text-[9.5px] whitespace-pre-line text-neutral-700">{it.desc}</p>}
              </td>
              {hasSpec && <td data-fk={`item:${i}:spec`} className="border border-neutral-800 px-1.5 py-1.5 text-center align-middle whitespace-pre-line">{it.spec}</td>}
              <td className="border border-neutral-800 px-1 py-1.5 text-center align-middle lowercase">{it.unit || "pcs"}</td>
              <td data-fk={`item:${i}:qty`} className="border border-neutral-800 px-1 py-1.5 text-center align-middle tabular-nums">
                {hasNum(it.qty) ? formatQty(parseNum(it.qty)) : <Blank label="数量" />}
              </td>
              <td data-fk={`item:${i}:unitPrice`} className="border border-neutral-800 px-1.5 py-1.5 text-right align-middle tabular-nums whitespace-nowrap">
                {hasNum(it.unitPrice) ? `${currencySymbol(currency)}${formatPrice(parseNum(it.unitPrice))}` : <Blank label="单价" />}
              </td>
              <td className="border border-neutral-800 px-1.5 py-1.5 text-right align-middle tabular-nums whitespace-nowrap">
                {formatMoneySymbol(lineAmount(it), currency)}
              </td>
            </tr>
          ))}
          {termText(d) && (
            <tr className="border-t-[1.5px] border-neutral-900">
              <td className="border border-neutral-800 px-2 py-1 text-center font-semibold tracking-wide uppercase" colSpan={totalCols - 1}>
                <span className="underline underline-offset-2">****TERM: {termText(d)}***</span>
              </td>
              <td className="border border-neutral-800 px-1.5 py-1" />
            </tr>
          )}
          {d.charges.map((c, i) => (
            <tr key={`c${i}`}>
              <td className="border border-neutral-800 px-2 py-1 text-center uppercase" colSpan={totalCols - 1}>
                {c.label}
              </td>
              <td className="border border-neutral-800 px-1.5 py-1 text-right tabular-nums whitespace-nowrap">
                {formatMoneySymbol(parseNum(c.amount), currency)}
              </td>
            </tr>
          ))}
          <tr className="border-t-[1.5px] border-neutral-900 font-bold">
            <td className="border border-neutral-800 px-2 py-1.5 text-center" colSpan={totalCols - 3}>
              <span className="underline underline-offset-2">Total:</span>
            </td>
            <td className="border border-neutral-800 px-1 py-1.5 text-center tabular-nums">
              {!t.mixedUnits && t.qty ? formatQty(t.qty) : ""}
            </td>
            <td className="border border-neutral-800 px-1.5 py-1.5" />
            <td className="border border-neutral-800 px-1.5 py-1.5 text-right tabular-nums whitespace-nowrap">
              <span className="italic underline underline-offset-2">{formatMoneySymbol(t.total, currency)}</span>
            </td>
          </tr>
        </tbody>
      </table>

      {t.total > 0 && (
        <p className="mt-1.5 text-[9.5px] font-semibold text-neutral-700 uppercase">{amountInWords(t.total, currency)}</p>
      )}

      {/* Remark / Payment Term / Delivery time */}
      <section className="mt-3.5 space-y-1.5 break-inside-avoid">
        <div className="grid grid-cols-[28mm_1fr]">
          <span className="font-semibold">Remark:</span>
          <span className="whitespace-pre-line">{d.remark || ""}</span>
        </div>
        <div className="grid grid-cols-[28mm_1fr]">
          <span className="font-semibold">Payment Term:</span>
          <span>
            <V v={d.paymentTerm} l="付款方式" />
          </span>
        </div>
        {d.deliveryTime && (
          <div className="grid grid-cols-[28mm_1fr]">
            <span className="font-semibold">Delivery time:</span>
            <span>{d.deliveryTime}</span>
          </div>
        )}
        {d.terms && (
          <div className="pt-1">
            <p className="font-semibold">Terms &amp; Conditions:</p>
            <p className="whitespace-pre-line text-neutral-800">{d.terms}</p>
          </div>
        )}
      </section>

      {/* 底部左右双栏：左无框银行信息 + 买方签章，右公司红章手签 + 业务员底栏（1:1 复刻 PI-HF261022 / PI-YF261116） */}
      <section className="mt-5 grid grid-cols-[1.25fr_1fr] items-start gap-6 break-inside-avoid">
        <div>
          {d.bankInfo && <p className="text-[10px] leading-[1.45] whitespace-pre-line text-neutral-800 uppercase">{d.bankInfo}</p>}
          {!hasVisualStamp && (
            <div className="mt-8">
              <p className="font-semibold">BUYER: {d.buyerName || ""}</p>
              <div className="mt-9 w-[58mm] border-b border-neutral-700" />
              <p className="mt-1 text-[9.5px] text-neutral-600">{d.buyerContact ? `${d.buyerContact} · ` : ""}Signature &amp; Stamp</p>
            </div>
          )}
        </div>
        <div className="flex flex-col items-end">
          {hasVisualStamp ? (
            <StampOverlay d={d} className="my-1" />
          ) : (
            <div className="w-[62mm] text-center">
              <p className="font-semibold uppercase">{d.sellerName || ""}</p>
              <div className="mt-10 border-b border-neutral-700" />
              <p className="mt-1 text-[9.5px] text-neutral-600">{d.signer ? `${d.signer} · ` : ""}Signature &amp; Stamp</p>
            </div>
          )}
          {(d.sellerSalesContact || d.sellerEmail || d.sellerTel) && (
            <p className="mt-4 text-right text-[9.5px] leading-snug text-neutral-700">
              {d.sellerSalesContact ||
                [d.sellerEmail && `Mail address:${d.sellerEmail}`, d.signer && `contact person:${d.signer}`, d.sellerTel && `Tel:${d.sellerTel}`]
                  .filter(Boolean)
                  .join(" / ")}
            </p>
          )}
        </div>
      </section>
    </Sheet>
  );
}

// ── 2. 销售合同 S/C ──

function SalesContract({ d }: { d: DocData }) {
  const t = totals(d);
  const rows = d.items.length ? d.items : [{} as DocItem];
  const clauses: [string, React.ReactNode][] = [
    ["Packing", cleanPackingNote(d.packingNote) || "EXPORT STANDARD PACKING."],
    ["Shipping Marks", d.marks || "N/M"],
    [
      "Time of Shipment",
      [d.deliveryTime, d.latestShipDate && `LATEST DATE OF SHIPMENT: ${fmtDate(d.latestShipDate)}`].filter(Boolean).join("; ") || <Blank label="交货期" />,
    ],
    [
      "Port of Loading & Destination",
      d.loadingPort || d.dischargePort ? (
        `FROM ${d.loadingPort || "CHINA"} TO ${d.dischargePort || d.destination || "___"}${d.shipMode ? ` ${d.shipMode}` : ""}`
      ) : (
        <Blank label="装运港 / 目的港" />
      ),
    ],
    ["Partial Shipment / Transhipment", `${d.partialShipment || "ALLOWED"} / ${d.transhipment || "ALLOWED"}`],
    ["Terms of Payment", <V key="pay" fk="paymentTerm" v={d.paymentTerm} l="付款方式" />],
  ];
  const extra = (d.terms || "")
    .split("\n")
    .map((s) => s.replace(/^\s*\d+[.)、]\s*/, "").trim())
    .filter(Boolean);
  return (
    <Sheet style={FONT_SERIF} className="text-[10.5px] leading-[1.38]">
      <InvoiceLetterhead d={d} />
      <h1 style={FONT_HEAD} className="mt-2.5 mb-2 text-center text-[17px] font-bold tracking-[0.12em] underline underline-offset-4">
        SALES CONTRACT
      </h1>
      <table className="ml-auto text-[10.5px]">
        <tbody className="[&_td]:py-0.5">
          <tr>
            <td className="pr-3 font-bold">Contract No.:</td>
            <td>
              <V fk="no" v={d.no} l="合同号" />
            </td>
          </tr>
          <tr>
            <td className="pr-3 font-bold">Date:</td>
            <td>
              <V fk="date" v={fmtDate(d.date, "en")} l="日期" />
            </td>
          </tr>
          {d.issuePlace && (
            <tr>
              <td className="pr-3 font-bold">Signed at:</td>
              <td>{d.issuePlace}</td>
            </tr>
          )}
        </tbody>
      </table>
      <section className="mt-2.5 grid grid-cols-2 gap-4">
        {[
          ["THE SELLER", d.sellerName, d.sellerAddress, [d.sellerTel, d.sellerEmail]],
          ["THE BUYER", d.buyerName, d.buyerAddress, [d.buyerContact, d.buyerTel, d.buyerEmail]],
        ].map(([who, name, addr, info]) => (
          <div key={who as string} className="border border-neutral-800 p-2">
            <p className="font-bold">{who as string}:</p>
            <p className="font-bold uppercase">
              <V v={name as string} l={who === "THE SELLER" ? "卖方名称" : "买方名称"} />
            </p>
            {addr && <p className="whitespace-pre-line uppercase">{addr as string}</p>}
            {(info as (string | undefined)[]).some(Boolean) && <p>{(info as (string | undefined)[]).filter(Boolean).join(" · ")}</p>}
          </div>
        ))}
      </section>
      <p className="mt-2.5">
        The undersigned Seller and Buyer have agreed to close the following transaction according to the terms and conditions stipulated below:
      </p>
      <table className="mt-2 w-full border-collapse">
        <thead className="bg-neutral-100 text-center text-[9.5px] uppercase">
          <tr>
            <th className={th}>No.</th>
            <th className={th}>Item No.</th>
            <th className={th}>Commodity &amp; Specification</th>
            <th className={th}>Quantity</th>
            <th className={th}>Unit Price ({cur(d)})</th>
            <th className={th}>Amount ({cur(d)})</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((it, i) => (
            <tr key={i} className="break-inside-avoid">
              <td className={cn(td, "text-center")}>{i + 1}</td>
              <td className={cn(td, "max-w-[28mm] break-words")}>{it.itemNo}</td>
              <td className={td}>
                {it.name ? <p className="font-bold uppercase">{it.name}</p> : <Blank label="品名" />}
                {(it.desc || it.spec) && <p className="whitespace-pre-line">{[it.desc, it.spec].filter(Boolean).join("\n")}</p>}
              </td>
              <td className={cn(td, num)}>{hasNum(it.qty) ? `${formatQty(parseNum(it.qty))} ${unitOf(it)}` : <Blank label="数量" />}</td>
              <td className={cn(td, num)}>{hasNum(it.unitPrice) ? formatPrice(parseNum(it.unitPrice)) : <Blank label="单价" />}</td>
              <td className={cn(td, num)}>{formatAmount(lineAmount(it))}</td>
            </tr>
          ))}
          {d.charges.map((c, i) => (
            <tr key={`c${i}`}>
              <td className={cn(td, "text-right uppercase")} colSpan={5}>
                {c.label}
              </td>
              <td className={cn(td, num)}>{formatAmount(parseNum(c.amount))}</td>
            </tr>
          ))}
          <tr className="font-bold">
            <td className={cn(td, "text-right uppercase")} colSpan={3}>
              Total {termText(d)}
            </td>
            <td className={cn(td, num)}>{!t.mixedUnits && t.qty ? `${formatQty(t.qty)} ${t.qtyUnit}` : ""}</td>
            <td className={td} />
            <td className={cn(td, num)}>{formatAmount(t.total, cur(d))}</td>
          </tr>
        </tbody>
      </table>
      {t.total > 0 && <p className="mt-1.5 font-bold uppercase">{amountInWords(t.total, cur(d))}</p>}
      <ol className="mt-3 space-y-1">
        {clauses.map(([k, v], i) => (
          <li key={k} className="grid grid-cols-[6mm_52mm_1fr] gap-x-1.5 break-inside-avoid">
            <span>{i + 1}.</span>
            <b>{k}:</b>
            <span className="whitespace-pre-line uppercase">{v}</span>
          </li>
        ))}
        {extra.map((s, i) => (
          <li key={`x${i}`} className="grid grid-cols-[6mm_1fr] gap-x-1.5 break-inside-avoid">
            <span>{clauses.length + i + 1}.</span>
            <span>{s}</span>
          </li>
        ))}
      </ol>
      {d.bankInfo && (
        <section className="mt-3 border border-neutral-800 p-2 break-inside-avoid">
          <p className="mb-0.5 font-bold">BANK INFORMATION</p>
          <p className="whitespace-pre-line uppercase">{d.bankInfo}</p>
        </section>
      )}
      <section className="mt-6 grid grid-cols-2 gap-14 break-inside-avoid">
        <div>
          <p className="font-bold">THE SELLER:</p>
          <p className="uppercase">{d.sellerName}</p>
          {d.sellerStampUrl || d.sellerSignatureUrl ? (
            <StampOverlay d={d} className="mt-1 justify-start" />
          ) : (
            <div className="mt-10 border-b border-neutral-800" />
          )}
          <p className="mt-1 text-[9.5px] text-neutral-600">Signature &amp; Company Chop</p>
        </div>
        <div>
          <p className="font-bold">THE BUYER:</p>
          <p className="uppercase">{d.buyerName}</p>
          <div className="mt-10 border-b border-neutral-800" />
          <p className="mt-1 text-[9.5px] text-neutral-600">Signature &amp; Company Chop</p>
        </div>
      </section>
    </Sheet>
  );
}

// ── 3 & 4. 商业发票 CI & 装箱单 PL（1:1 复刻 INVOICE+PACKING LIST-YF2604-188.xlsx） ──

function InvoiceHead({ d, title }: { d: DocData; title: string }) {
  return (
    <>
      <InvoiceLetterhead d={d} />
      <h1 style={FONT_HEAD} className="mt-1.5 mb-2.5 text-center text-[17px] font-bold tracking-[0.08em] underline underline-offset-4">
        {title}
      </h1>
      {/* 1:1 复刻原始 Excel 带完整细实线网格的顶部信息表 */}
      <table className="w-full table-fixed border-collapse border border-neutral-800 text-[11px]">
        <colgroup>
          <col className="w-[30mm]" />
          <col />
          <col className="w-[32mm]" />
          <col className="w-[46mm]" />
        </colgroup>
        <tbody>
          <tr>
            <td className="border border-neutral-800 px-2 py-1 font-bold">CONTRACT NO.:</td>
            <td data-fk="contractNo" className="border border-neutral-800 px-2 py-1 text-center uppercase">{d.contractNo || d.no}</td>
            <td className="border border-neutral-800 px-2 py-1 text-right font-bold">INVOICE NO.:</td>
            <td className="border border-neutral-800 px-2 py-1 text-center uppercase">
              <V fk="no" v={d.no} l="发票号" />
            </td>
          </tr>
          <tr>
            <td className="border border-neutral-800 px-2 py-1 font-bold">L/C NO.:</td>
            <td data-fk="lcNo" className="border border-neutral-800 px-2 py-1 text-center uppercase">{d.lcNo || ""}</td>
            <td className="border border-neutral-800 px-2 py-1 text-right font-bold">DATE:</td>
            <td className="border border-neutral-800 px-2 py-1 text-center uppercase">
              <V fk="date" v={fmtDate(d.date)} l="日期" />
            </td>
          </tr>
          <tr>
            <td className="border border-neutral-800 px-2 py-1.5 align-middle font-bold">MESSRS.:</td>
            <td colSpan={3} className="border border-neutral-800 px-2 py-1.5 leading-snug whitespace-pre-line uppercase">
              <V fk="buyerName" v={d.buyerName} l="买方名称" />
              {d.buyerAddress ? <span data-fk="buyerAddress">{`, ${d.buyerAddress}`}</span> : ""}
            </td>
          </tr>
        </tbody>
      </table>
    </>
  );
}

function CommercialInvoice({ d }: { d: DocData }) {
  const t = totals(d);
  const currency = cur(d);
  const rows = d.items.length ? d.items : [{} as DocItem];
  const span = rows.length + d.charges.length;
  const cleanRemark = dedupDocRemark(d);
  const remarkHasHs = !!d.hsCode && cleanRemark.toUpperCase().includes(d.hsCode.toUpperCase());

  return (
    <Sheet style={FONT_SERIF} className="text-[11px] leading-[1.4]">
      <InvoiceHead d={d} title="COMMERCIAL INVOICE" />
      <table className="mt-3 w-full border-collapse border border-neutral-800 text-[11px]">
        <thead className="text-center text-[10.5px]">
          <tr>
            <th className={cn(th, "w-[28mm] align-middle")} rowSpan={2}>
              Shipping Marks
            </th>
            <th className={cn(th, "align-middle uppercase")} rowSpan={2}>
              Description of Goods
            </th>
            <th className={cn(th, "w-[22mm] uppercase")}>Qty</th>
            <th className={cn(th, "w-[22mm] uppercase")}>Unit Price</th>
            <th className={cn(th, "w-[28mm] uppercase")}>Amount</th>
          </tr>
          <tr>
            <th className={cn(th, "uppercase")}>{t.mixedUnits ? "UNITS" : t.qtyUnit || "PCS"}</th>
            <th className={cn(th, "text-[10px] uppercase")} colSpan={2}>
              {termText(d) || <Blank label="贸易术语" />} ({currency})
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((it, i) => (
            <tr key={i} className="break-inside-avoid">
              {i === 0 && (
                <td data-fk="marks" className={cn(td, "align-middle whitespace-pre-line uppercase")} rowSpan={span}>
                  {d.marks || "N/M"}
                </td>
              )}
              <td data-fk={`item:${i}:name`} className={cn(td, "py-1.5 align-middle whitespace-pre-line uppercase")}>{itemText(it) || <Blank label="品名" />}</td>
              <td data-fk={`item:${i}:qty`} className={cn(td, "text-center align-middle tabular-nums")}>
                {hasNum(it.qty) ? `${formatQty(parseNum(it.qty))}${t.mixedUnits ? ` ${unitOf(it)}` : ""}` : <Blank label="数量" />}
              </td>
              <td data-fk={`item:${i}:unitPrice`} className={cn(td, "text-center align-middle tabular-nums")}>
                {hasNum(it.unitPrice) ? formatPrice(parseNum(it.unitPrice)) : <Blank label="单价" />}
              </td>
              <td className={cn(td, "text-center align-middle tabular-nums whitespace-nowrap")}>
                {formatMoneySymbol(lineAmount(it), currency)}
              </td>
            </tr>
          ))}
          {d.charges.map((c, i) => (
            <tr key={`c${i}`}>
              <td className={cn(td, "py-1.5 uppercase")}>{c.label}</td>
              <td className={td} />
              <td className={td} />
              <td className={cn(td, "text-center align-middle tabular-nums whitespace-nowrap")}>
                {formatMoneySymbol(parseNum(c.amount), currency)}
              </td>
            </tr>
          ))}
          <tr className="font-bold">
            <td className={cn(td, "text-right")} colSpan={2}>
              TOTAL:
            </td>
            <td className={cn(td, "text-center tabular-nums")}>
              {!t.mixedUnits && t.qty ? <span className="underline underline-offset-2">{formatQty(t.qty)}</span> : ""}
            </td>
            <td className={td} />
            <td className={cn(td, "text-center tabular-nums whitespace-nowrap")}>
              <span className="underline underline-offset-2">{formatMoneySymbol(t.total, currency)}</span>
            </td>
          </tr>
        </tbody>
      </table>

      {(d.batchNo || d.manfDate || d.expDate || (d.hsCode && !remarkHasHs)) && (
        <table className="mt-3 text-[11px]">
          <tbody className="[&_td]:py-0.5 [&_td]:pr-5">
            {d.batchNo && (
              <tr>
                <td>BATCH NO.</td>
                <td>{d.batchNo}</td>
              </tr>
            )}
            {d.manfDate && (
              <tr>
                <td>MANF.DATE</td>
                <td>{d.manfDate}</td>
              </tr>
            )}
            {d.expDate && (
              <tr>
                <td>EXP.DATE</td>
                <td>{d.expDate}</td>
              </tr>
            )}
            {d.hsCode && !remarkHasHs && (
              <tr>
                <td>H.S. CODE</td>
                <td>{d.hsCode}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}

      <LcFooter d={d} />
      <SignBlock d={d} etdDate={d.onBoardDate ? fmtDate(d.onBoardDate) : undefined} />
    </Sheet>
  );
}

function PackingList({ d }: { d: DocData }) {
  const t = totals(d);
  const rows = d.items.length ? d.items : [{} as DocItem];
  const pkgShort = (d.packageUnit || "CTN(S)").replace("CARTONS", "CTN(S)");
  return (
    <Sheet style={FONT_SERIF} className="text-[11px] leading-[1.4]">
      <InvoiceHead d={d} title="PACKING LIST" />
      {/* 1:1 复刻原样本表头：QTY 跨 PCS / CTN(S)，WEIGHT(KGS) 跨 N.W. / G.W.，MEAS. / CBM */}
      <table className="mt-3 w-full border-collapse border border-neutral-800 text-[11px]">
        <thead className="text-center text-[10.5px]">
          <tr>
            <th className={cn(th, "w-[26mm] align-middle")} rowSpan={2}>
              Shipping Marks
            </th>
            <th className={cn(th, "align-middle uppercase")} rowSpan={2}>
              Description of Goods
            </th>
            <th className={cn(th, "uppercase")} colSpan={2}>
              Qty
            </th>
            <th className={cn(th, "uppercase")} colSpan={2}>
              Weight (KGS)
            </th>
            <th className={cn(th, "w-[18mm] uppercase")}>Meas.</th>
          </tr>
          <tr>
            <th className={cn(th, "w-[16mm] uppercase")}>{t.mixedUnits ? "UNITS" : t.qtyUnit || "PCS"}</th>
            <th className={cn(th, "w-[16mm] uppercase")}>{pkgShort}</th>
            <th className={cn(th, "w-[20mm]")}>N.W.</th>
            <th className={cn(th, "w-[20mm]")}>G.W.</th>
            <th className={th}>CBM</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((it, i) => (
            <tr key={i} className="break-inside-avoid">
              {i === 0 && (
                <td data-fk="marks" className={cn(td, "align-middle whitespace-pre-line uppercase")} rowSpan={rows.length}>
                  {d.marks || "N/M"}
                </td>
              )}
              <td data-fk={`item:${i}:name`} className={cn(td, "py-1.5 align-middle whitespace-pre-line uppercase")}>{itemText(it) || <Blank label="品名" />}</td>
              <td data-fk={`item:${i}:qty`} className={cn(td, "text-center align-middle tabular-nums")}>
                {hasNum(it.qty) ? `${formatQty(parseNum(it.qty))}${t.mixedUnits ? ` ${unitOf(it)}` : ""}` : <Blank label="数量" />}
              </td>
              <td data-fk={`item:${i}:cartons`} className={cn(td, "text-center align-middle tabular-nums")}>{hasNum(it.cartons) ? formatQty(parseNum(it.cartons)) : ""}</td>
              <td data-fk={`item:${i}:nw`} className={cn(td, "text-center align-middle tabular-nums")}>{hasNum(it.nw) ? kg2(parseNum(it.nw)) : ""}</td>
              <td data-fk={`item:${i}:gw`} className={cn(td, "text-center align-middle tabular-nums")}>{hasNum(it.gw) ? kg2(parseNum(it.gw)) : ""}</td>
              <td data-fk={`item:${i}:cbm`} className={cn(td, "text-center align-middle tabular-nums")}>{hasNum(it.cbm) ? cbm3(parseNum(it.cbm)) : ""}</td>
            </tr>
          ))}
          <tr className="font-bold">
            <td className={cn(td, "text-right")} colSpan={2}>
              TOTAL:
            </td>
            <td className={cn(td, "text-center tabular-nums")}>{!t.mixedUnits ? nz(t.qty, formatQty) : ""}</td>
            <td className={cn(td, "text-center tabular-nums")}>{t.packages ? formatQty(t.packages) : <Blank label="件数" />}</td>
            <td className={cn(td, "text-center tabular-nums")}>{nz(t.nw, kg2)}</td>
            <td className={cn(td, "text-center tabular-nums")}>{t.gw ? kg2(t.gw) : <Blank label="毛重" />}</td>
            <td className={cn(td, "text-center tabular-nums")}>{nz(t.cbm, cbm3)}</td>
          </tr>
        </tbody>
      </table>
      {d.packingNote && <p className="mt-3 uppercase">PACKING: {cleanPackingNote(d.packingNote)}</p>}
      <LcFooter d={d} />
      <SignBlock d={d} etdDate={d.onBoardDate ? fmtDate(d.onBoardDate) : undefined} />
    </Sheet>
  );
}

// ── 5. 订舱委托书 SI（1:1 复刻 BL YF2604-188.xls） ──

const box = "border border-neutral-800 p-1.5 align-top";
const lab = "text-[9px] font-bold text-neutral-800";

function Check({ on, children }: { on: boolean; children: React.ReactNode }) {
  return (
    <span className="mr-2.5 inline-flex items-center gap-1 whitespace-nowrap">
      <span className="inline-grid size-[10px] place-items-center border border-neutral-800 text-[8px] leading-none">{on ? "✓" : ""}</span>
      {children}
    </span>
  );
}

/** 修复正则识别 Bug：支持 "40'HQ"、"1 X 40'HQ"、"2x20GP"、"LCL"、"AIR"、"TRUCK" */
export function containerChecks(type?: string) {
  const s = (type || "").toUpperCase().replace(/\s/g, "");
  const count = (pat: string) => {
    const withCount = new RegExp(`(\\d+)X${pat}`).exec(s);
    if (withCount) return withCount[1];
    return new RegExp(pat).test(s) ? "1" : "";
  };
  return {
    lcl: /\bLCL\b|LCL/.test(s),
    air: /AIR|EXPRESS/.test(s),
    land: /TRUCK|LAND|RAIL/.test(s),
    gp20: count("20'?GP"),
    gp40: count("40'?GP"),
    hq40: count("40'?HQ"),
    hq45: count("45'?(?:HQ)?"),
  };
}

function BookingInstruction({ d }: { d: DocData }) {
  const t = totals(d);
  const c = containerChecks(d.containerType);
  const fcl = !!(c.gp20 || c.gp40 || c.hq40 || c.hq45);
  const slot = (v: string) => (
    <span className="inline-block min-w-[5mm] border-b border-neutral-900 px-0.5 text-center font-semibold leading-none">{v || "\u00A0"}</span>
  );
  const goods = goodsDescription(d);
  const extraRemark = nonRedundantRemark(goods, dedupDocRemark(d));
  const combinedText = `${goods}\n${extraRemark}`.toUpperCase();
  const needHs = !!d.hsCode && !combinedText.includes(d.hsCode.toUpperCase());
  const needFreight = !!d.freightTerm && !combinedText.includes(d.freightTerm.toUpperCase());

  return (
    <Sheet style={FONT_SANS} className="text-[10px] leading-[1.35]">
      <h1 className="text-center text-[15px] font-bold tracking-[0.08em]">BOOKING NOTE / SHIPPING INSTRUCTION</h1>
      <p className="mb-1.5 text-center text-[9.5px] text-neutral-600">订舱委托书 {d.date ? `· ${fmtDate(d.date)}` : ""}</p>

      {/* 上部双栏：左 Shipper/Consignee/Notify，右 Booking/S/O/Consol/BL + Service Code + Shipping Mode + Freight + Types of B/L */}
      <table className="w-full table-fixed border-collapse border-[1.5px] border-neutral-900">
        <colgroup>
          <col className="w-[54%]" />
          <col />
        </colgroup>
        <tbody>
          <tr>
            <td className={box}>
              <p className={lab}>Shipper（发货人）:</p>
              <p className="mt-0.5 font-bold uppercase">
                <V v={d.sellerName} l="发货人" />
              </p>
              <p className="whitespace-pre-line uppercase">{d.sellerAddress}</p>
            </td>
            <td className="border border-neutral-800 p-0 align-top">
              <div className="divide-y divide-neutral-800 text-[9.5px]">
                <p className="px-1.5 py-1">
                  <span className={lab}>Booking No.: </span>
                  <span className="uppercase">{d.bookingNo}</span>
                </p>
                <p className="px-1.5 py-1">
                  <span className={lab}>S/O No. (D/R No.): </span>
                  <span className="uppercase">{d.soNo}</span>
                </p>
                <p className="px-1.5 py-1">
                  <span className={lab}>Consol Code No.: </span>
                  <span className="uppercase">{d.consolCode}</span>
                </p>
                <p className="px-1.5 py-1">
                  <span className={lab}>B/L No.: </span>
                  <span className="uppercase">{d.blNo}</span>
                  {d.forwarder && <span className="ml-2 text-neutral-600">({d.forwarder})</span>}
                </p>
              </div>
            </td>
          </tr>
          <tr>
            <td className={box}>
              <p className={lab}>Consignee（收货人）:</p>
              <div className="mt-0.5 uppercase">
                <V fk="consignee" v={d.consignee} l="收货人" />
              </div>
            </td>
            <td className="border border-neutral-800 p-0 align-top">
              <div className="divide-y divide-neutral-800">
                <p className="bg-neutral-50 px-1.5 py-0.5 text-center text-[9.5px] font-bold">Service Code</p>
                <div className="px-1.5 py-1">
                  <Check on={c.lcl}>LCL</Check>
                  <Check on={fcl}>FCL</Check>
                  <Check on={c.air}>AIR</Check>
                  <Check on={c.land}>Land transportation</Check>
                </div>
                <p className="px-1.5 py-1 text-[9.5px] whitespace-nowrap">
                  FCL: {slot(c.gp20)}×20&apos;GP; {slot(c.gp40)}×40&apos;GP; {slot(c.hq40)}×40&apos;HQ; {slot(c.hq45)}×45&apos;
                </p>
                <p className="bg-neutral-50 px-1.5 py-0.5 text-center text-[9.5px] font-bold">SHIPPING MODE</p>
                <div className="px-1.5 py-1">
                  {["CY-CY", "CY-CFS", "CFS-CY", "CFS-CFS"].map((m) => (
                    <Check key={m} on={(d.shippingMode || "").toUpperCase() === m}>
                      {m}
                    </Check>
                  ))}
                </div>
              </div>
            </td>
          </tr>
          <tr>
            <td className={box}>
              <p className={lab}>Notify Party（通知人）:</p>
              <div className="mt-0.5 uppercase">
                <V fk="notifyParty" v={d.notifyParty} l="通知人" />
              </div>
            </td>
            <td className="border border-neutral-800 p-0 align-top">
              <div className="divide-y divide-neutral-800">
                <p className="px-1.5 py-0.5 text-[9.5px] font-bold">Freight terms（运费付费方式）</p>
                <div className="px-1.5 py-1">
                  <Check on={/PREPAID/i.test(d.freightTerm || "")}>PREPAID（预付）</Check>
                  <Check on={/COLLECT/i.test(d.freightTerm || "")}>COLLECT（到付）</Check>
                </div>
                <p className="bg-neutral-50 px-1.5 py-0.5 text-center text-[9.5px] font-bold">Types of B/L</p>
                <div className="px-1.5 py-1.5">
                  <Check on={/ORIGINAL/i.test(d.blType || "")}>Original bill</Check>
                  <Check on={/TELEX|TLX/i.test(d.blType || "")}>Tlx release bill</Check>
                  <Check on={/SEAWAY/i.test(d.blType || "")}>Seaway bill</Check>
                </div>
              </div>
            </td>
          </tr>
        </tbody>
      </table>

      {/* 5 列航线栏（补回原始样本中的 Clsg Time 截关时间！-mt-px 消除双粗边框） */}
      <table className="-mt-px w-full table-fixed border-collapse border-x-[1.5px] border-neutral-900">
        <colgroup>
          <col className="w-[21%]" />
          <col className="w-[15%]" />
          <col className="w-[22%]" />
          <col className="w-[22%]" />
          <col className="w-[20%]" />
        </colgroup>
        <tbody>
          <tr>
            {[
              ["Vessel Name / Voy. No.", d.vessel, "", "vessel"],
              ["Clsg Time（截关时间）", d.closingTime, "", "closingTime"],
              ["Port of Loading（装货港）", d.loadingPort, "装货港", "loadingPort"],
              ["Port of Discharge（卸货港）", d.dischargePort, "卸货港", "dischargePort"],
              ["Final Destination", d.destination || d.dischargePort, "", "destination"],
            ].map(([k, v, l, fk]) => (
              <td key={k} className={box}>
                <p className="text-[8.5px] font-bold text-neutral-700">{k}</p>
                <p data-fk={!l ? fk : undefined} className="mt-0.5 uppercase">{l ? <V fk={fk} v={v} l={l} /> : v}</p>
              </td>
            ))}
          </tr>
        </tbody>
      </table>

      {/* 五列货物栏（-mt-px 消除双粗边框） */}
      <table className="-mt-px w-full border-collapse border-x-[1.5px] border-neutral-900">
        <thead className="text-center text-[9px]">
          <tr>
            <th className={cn(th, "w-[26mm]")}>Marks &amp; Numbers<br />（唛头）</th>
            <th className={cn(th, "w-[20mm]")}>Quantity<br />（件数）</th>
            <th className={th}>Description of Goods<br />（货物描述）</th>
            <th className={cn(th, "w-[24mm]")}>Gross Weight<br />（毛重）</th>
            <th className={cn(th, "w-[20mm]")}>Measurement<br />（体积）</th>
          </tr>
        </thead>
        <tbody>
          <tr className="h-[58mm]">
            <td className={cn(td, "whitespace-pre-line uppercase")}>{d.marks || "N/M"}</td>
            <td className={cn(td, "text-center uppercase")}>
              {t.packages ? `${formatQty(t.packages)} ${(d.packageUnit || "CTNS").replace("CARTONS", "CTNS")}` : <Blank label="件数" />}
            </td>
            <td className={cn(td, "text-[9.5px] leading-[1.35] whitespace-pre-line uppercase")}>
              {goods || <Blank label="货物描述" />}
              {!t.mixedUnits && t.qty > 0 && !combinedText.includes("QTY:") && `\nQTY: ${formatQty(t.qty)} ${t.qtyUnit || "PCS"}`}
              {d.origin && !combinedText.includes("ORIGIN") && `\nORIGIN: ${d.origin}`}
              {extraRemark && `\n${extraRemark}`}
              {needHs && `\nH.S. CODE: ${d.hsCode}`}
              {needFreight && `\n${d.freightTerm}`}
            </td>
            <td className={cn(td, "text-center tabular-nums")}>{t.gw ? `${kg2(t.gw)} KGS` : <Blank label="毛重" />}</td>
            <td className={cn(td, "text-center tabular-nums")}>{t.cbm ? `${cbm3(t.cbm)} CBM` : <Blank label="体积" />}</td>
          </tr>
        </tbody>
      </table>

      {/* 底部提货/联系/盖章栏 */}
      <table className="-mt-px w-full table-fixed border-collapse border-[1.5px] border-t-0 border-neutral-900">
        <colgroup>
          <col className="w-[54%]" />
          <col />
        </colgroup>
        <tbody>
          <tr>
            <td className={box}>
              <p>
                <span className={lab}>Shipment terms: </span>
                {termText(d)}
              </p>
              <p className="mt-1">
                <span className={lab}>提货 / 装柜地址：</span>
                <span className="whitespace-pre-line">{d.pickupAddress}</span>
              </p>
              <p className="mt-1">
                <span className={lab}>货好时间：</span>
                {fmtDate(d.cargoReadyDate)}
              </p>
              {d.remark && (
                <p className="mt-1 whitespace-pre-line">
                  <span className={lab}>备注 / Remarks：</span>
                  {d.remark}
                </p>
              )}
            </td>
            <td className={box}>
              <p className={lab}>Contact Person（订舱联系人）:</p>
              <p className="whitespace-pre-line">{d.bookingContact || d.signer}</p>
              <p className={cn(lab, "mt-3")}>Company Chop（公司盖章） / Signature（签字）:</p>
              {d.sellerStampUrl || d.sellerSignatureUrl ? <StampOverlay d={d} className="mt-1 justify-start" /> : <div className="h-10" />}
            </td>
          </tr>
        </tbody>
      </table>

      {/* 1:1 复刻原样本 6 条完整注意事项 */}
      <div className="mt-1.5 text-[8.5px] leading-[1.35] text-neutral-600">
        <p className="font-bold text-neutral-700">注意事项：</p>
        <ol className="list-decimal space-y-0.5 pl-4">
          <li>托运单是安排托运货物和出具提单的依据，各项内容必须认真填写；唛头、件数、货名、尺码等须填全。</li>
          <li>因托运单填写错误或资料不全引起的货物不能及时出运、运错目的地、提单错误、不能结汇或不能提货等责任与费用，由订舱单位和托运人承担。</li>
          <li>订舱单位和托运人需确保实际出运货物与托运单申报内容完全相符，否则由此产生的一切责任与损失自行承担。</li>
          <li>危险品、含电池或化工品托运请如实申报品名并提供 MSDS / 运输鉴定报告。</li>
          <li>如选择电放（Telex Release）或海运单（Seaway Bill），须另行提交加盖公章的电放保函。</li>
          <li>因托运人委托出运货物存在侵犯第三方知识产权或其他权利导致的损失和责任，均由托运人承担。</li>
        </ol>
      </div>
    </Sheet>
  );
}

// ── 6. 提单补料 B/L Draft（1:1 复刻 XMCX61405600 补料草稿核对.doc） ──

function BillOfLading({ d }: { d: DocData }) {
  const t = totals(d);
  const unit = (d.packageUnit || "CARTONS").toUpperCase();
  const goods = goodsDescription(d);
  const cleanRemark = dedupDocRemark(d);
  const extraRemark = nonRedundantRemark(goods, cleanRemark);
  const combinedText = `${goods}\n${extraRemark}`.toUpperCase();
  const issueDate = d.blIssueDate || d.onBoardDate || d.date;
  const isCollect = /COLLECT/i.test(d.freightTerm || "");
  const isPrepaid = /PREPAID/i.test(d.freightTerm || "");

  return (
    <Sheet style={FONT_SERIF} className="text-[10.5px] leading-[1.35]">
      <div className="border-[1.5px] border-neutral-900">
        {/* 上半区：经典船公司无多余内线双栏布局 */}
        <div className="grid grid-cols-2 border-b border-neutral-700">
          {/* 左列：1.Shipper / 2.Consignee / 3.Notify Party */}
          <div className="divide-y divide-neutral-300 border-r border-neutral-700">
            <div className="min-h-[26mm] p-2">
              <p className="text-[9.5px] font-bold">1. Shipper</p>
              <p className="mt-0.5 uppercase">
                <V v={d.sellerName} l="发货人" />
              </p>
              <p className="whitespace-pre-line uppercase">{d.sellerAddress}</p>
            </div>
            <div className="min-h-[28mm] p-2">
              <p className="text-[9.5px] font-bold">2. Consignee</p>
              <div className="mt-0.5 uppercase">
                <V fk="consignee" v={d.consignee} l="收货人" />
              </div>
            </div>
            <div className="min-h-[30mm] p-2">
              <p className="text-[9.5px] font-bold">3. Notify Party</p>
              <div className="mt-0.5 uppercase">
                <V fk="notifyParty" v={d.notifyParty} l="通知人" />
              </div>
            </div>
          </div>

          {/* 右列：Bill of Lading No. / Export References / Forwarding Agent / Point of Origin / Also Notify Party */}
          <div className="flex flex-col divide-y divide-neutral-300">
            <div className="flex items-start justify-between gap-2 p-2">
              <div>
                <p className="text-[9.5px] font-bold">Bill of Lading No.</p>
                <p data-fk="blNo" className="mt-0.5 text-[11.5px] font-bold uppercase">{d.blNo || "—"}</p>
              </div>
              <div className="text-right">
                <p className="text-[11px] font-bold tracking-wider uppercase">{d.carrier || "BILL OF LADING"}</p>
                <p className="text-[9px] font-bold text-red-700 print:text-neutral-700">DRAFT · FOR CHECKING ONLY</p>
              </div>
            </div>
            <div className="min-h-[14mm] p-2">
              <p className="text-[9.5px] font-bold">Export References</p>
              <p className="mt-0.5 whitespace-pre-line uppercase">{d.exportRef || ""}</p>
            </div>
            <div className="min-h-[16mm] p-2">
              <p className="text-[9.5px] font-bold">Forwarding Agent and References</p>
              <p className="mt-0.5 whitespace-pre-line uppercase">{d.forwardingAgent || d.forwarder || ""}</p>
            </div>
            <div className="min-h-[12mm] p-2">
              <p className="text-[9.5px] font-bold">Point and Country of Origin</p>
              <p className="mt-0.5 uppercase">{d.origin || ""}</p>
            </div>
            <div className="flex-1 p-2">
              <p className="text-[9.5px] font-bold">Also Notify Party - routing &amp; Instructions</p>
              <p className="mt-0.5 whitespace-pre-line uppercase">{d.alsoNotifyParty || ""}</p>
            </div>
          </div>
        </div>

        {/* 中部航次与港口区（4–9 号 + Service Contract No. / Commodity Code / Type of Movement） */}
        <div className="divide-y divide-neutral-300 border-b border-neutral-700 text-[10px]">
          <div className="grid grid-cols-2">
            <div className="p-1.5">
              <p className="text-[9px] font-bold">4. Combined Transport Pre-Carriage by</p>
            </div>
            <div className="p-1.5">
              <p className="text-[9px] font-bold">5. Combined Transport Place of Receipt</p>
              <p className="uppercase">{d.loadingPort || ""}</p>
            </div>
          </div>
          <div className="grid grid-cols-[1.15fr_1.15fr_0.9fr_0.8fr]">
            <div className="p-1.5">
              <p className="text-[9px] font-bold">6. Ocean Vessel Voy No.</p>
              <p data-fk="vessel" className="uppercase">{d.vessel || ""}</p>
            </div>
            <div className="p-1.5">
              <p className="text-[9px] font-bold">7. Port of Loading</p>
              <p className="uppercase">
                <V fk="loadingPort" v={d.loadingPort} l="装货港" />
              </p>
            </div>
            <div className="p-1.5">
              <p className="text-[9px] font-bold">Service Contract No.</p>
              <p className="uppercase">{d.serviceContractNo || ""}</p>
            </div>
            <div className="p-1.5">
              <p className="text-[9px] font-bold">Commodity Code</p>
              <p className="uppercase">{d.commodityCode || ""}</p>
            </div>
          </div>
          <div className="grid grid-cols-[1.15fr_1.15fr_1.7fr]">
            <div className="p-1.5">
              <p className="text-[9px] font-bold">8. Port of Discharge</p>
              <p className="uppercase">
                <V fk="dischargePort" v={d.dischargePort} l="卸货港" />
              </p>
            </div>
            <div className="p-1.5">
              <p className="text-[9px] font-bold">9. Combined Transport Place of Delivery</p>
              <p data-fk="destination" className="uppercase">{d.destination || d.dischargePort || ""}</p>
            </div>
            <div className="p-1.5">
              <p className="text-[9px] font-bold">Type of Movement</p>
              <p className="uppercase">{d.movementType || d.shippingMode || ""}</p>
            </div>
          </div>
        </div>

        {/* 货物明细区（无垂直网格线，复刻船公司原件开放排版） */}
        <div className="border-b border-neutral-700 px-2 pt-1.5 pb-2">
          <div className="grid grid-cols-[34mm_22mm_1fr_24mm_22mm] gap-2 border-b border-neutral-400 pb-1 text-center text-[9.5px] font-bold">
            <div>Marks &amp; Nos.<br />Container/Seal No.</div>
            <div>No. of Packages</div>
            <div>Description of Goods</div>
            <div>Gross Weight</div>
            <div>Measurement</div>
          </div>
          <div className="mt-2 grid min-h-[78mm] grid-cols-[34mm_22mm_1fr_24mm_22mm] gap-2 text-[10px] leading-[1.38] uppercase">
            <div className="whitespace-pre-line">
              {d.marks || "N/M"}
              {d.containers && `\n\nCNTR NO.:\n${d.containers}`}
            </div>
            <div className="text-center">
              {t.packages ? `${formatQty(t.packages)} ${unit}` : <Blank label="件数" />}
            </div>
            <div className="text-center whitespace-pre-line">
              {goods || <Blank label="货物描述" />}
              {!t.mixedUnits && t.qty > 0 && !combinedText.includes("QTY:") && `\nQTY: ${formatQty(t.qty)} ${t.qtyUnit || "PCS"}`}
              {d.origin && !combinedText.includes("ORIGIN") && `\nORIGIN : ${d.origin}`}
              {extraRemark && `\n${extraRemark}`}
              {d.hsCode && !combinedText.includes(d.hsCode.toUpperCase()) && `\nH.S. CODE NO.: ${d.hsCode}`}
            </div>
            <div className="flex flex-col items-center justify-between text-center tabular-nums">
              <span>{t.gw ? `${kg2(t.gw)} KGS` : <Blank label="毛重" />}</span>
              {d.onBoardDate && (
                <span className="mt-6 text-[9.5px] leading-snug whitespace-pre-line">
                  {"SHIPPED ON BOARD\n"}
                  {fmtDate(d.onBoardDate, "upperSpace")}
                </span>
              )}
            </div>
            <div className="text-center tabular-nums">{t.cbm ? `${cbm3(t.cbm)} CBM` : <Blank label="体积" />}</div>
          </div>
          <p className="mt-2 text-center text-[9px] text-neutral-600">
            Description of Contents for Shipper&apos;s Use Only (Not part of This B/L Contract)
          </p>
        </div>

        {/* 第 10 栏：件数大写 */}
        <div className="border-b border-neutral-400 px-2 py-1.5 text-[10px]">
          <span className="font-bold">10. Total Number of Containers and/or Packages (in words)</span>
          <span className="ml-4 font-bold uppercase">
            {t.packages ? `SAY TOTAL: ${packagesInWords(t.packages, unit).replace(/ \(\d+\)/, "")} ONLY.` : <Blank label="件数" />}
          </span>
        </div>

        {/* 第 11 栏：完整 7 列运费表头 + 签发栏 */}
        <div className="px-2 pt-1.5 pb-2 text-[9.5px]">
          <div className="grid grid-cols-[1.2fr_0.9fr_0.6fr_0.5fr_0.8fr_0.9fr_0.8fr_1.3fr] gap-1 font-bold">
            <span>11. Freight &amp; Charges</span>
            <span className="text-center">Revenue Tons</span>
            <span className="text-center">Rate</span>
            <span className="text-center">Per</span>
            <span className="text-center">Amount</span>
            <span className="text-center">Prepaid</span>
            <span className="text-center">Collect</span>
            <span className="text-center">Freight &amp; Charges Payable at/by</span>
          </div>
          <div className="mt-2 grid grid-cols-[1.2fr_0.9fr_0.6fr_0.5fr_0.8fr_0.9fr_0.8fr_1.3fr] gap-1 text-[10px] font-bold uppercase">
            <span />
            <span />
            <span />
            <span />
            <span />
            <span className="col-span-2 text-center">{isPrepaid ? "FREIGHT PREPAID" : isCollect ? "FREIGHT COLLECT" : <V v={d.freightTerm} l="运费条款" />}</span>
            <span />
          </div>
          <div className="mt-4 grid grid-cols-2 items-end gap-4 text-[10px]">
            <div className="space-y-2">
              <p>
                <span className="font-bold">Date of Issue: </span>
                <span className="uppercase">{fmtDate(issueDate, "upperSpace")}</span>
                <span className="ml-6 font-bold">Place of Issue: </span>
                <span className="uppercase">{d.issuePlace || d.loadingPort || ""}</span>
              </p>
            </div>
            <div className="space-y-3 pl-4">
              <p>
                <span className="font-bold">Date Laden on Board: </span>
                <span className="uppercase">{fmtDate(d.onBoardDate, "upperSpace")}</span>
              </p>
              <p className="font-bold">Signed for the Carrier,</p>
            </div>
          </div>
        </div>
      </div>
    </Sheet>
  );
}

// ── 7. 原产地证 CO（1:1 复刻贸促会 CO.pdf 格位，含独立 Box 3/4 分隔线、居中 ORIGINAL、1 页 A4 控制） ──

function CertificateOfOrigin({ d }: { d: DocData }) {
  const t = totals(d);
  const unit = (d.packageUnit || "CARTONS").toUpperCase();
  const route = d.loadingPort || d.dischargePort ? `FROM ${d.loadingPort || "CHINA"} TO ${d.dischargePort || "___"} ${d.shipMode || "BY SEA"}` : "";
  const qty = !t.mixedUnits && t.qty ? `${formatQty(t.qty)} ${(t.qtyUnit || "PIECES").replace(/^PCS$/, "PIECES")}` : "";
  const goods = goodsDescription(d);
  const cleanRemark = dedupDocRemark(d);
  const extraRemark = nonRedundantRemark(goods, cleanRemark);
  const combinedUpper = `${goods}\n${extraRemark}`.toUpperCase();
  const declDate = d.coDeclDate || d.onBoardDate || d.date;

  return (
    <Sheet style={FONT_SANS} className="text-[10px] leading-[1.34]">
      <div className="relative mb-1 text-center">
        <p className="text-[12px] font-bold tracking-[0.14em]">ORIGINAL</p>
        <span className="absolute top-0 right-0 rounded bg-amber-50 px-1.5 py-0.5 text-[9px] text-amber-700 print:hidden">
          申报核对草稿 · 正式正本须向贸促会/海关申领
        </span>
      </div>

      {/* 整张 CO 统一包在 1.5px 加粗外框内，彻底消除多表拼接双粗边框 */}
      <div className="border-[1.5px] border-neutral-900">
        {/* 上半区：Box 1 / 2 / 3 / 4 与右上标题 & Box 5 */}
        <table className="w-full table-fixed border-collapse">
          <colgroup>
            <col className="w-1/2" />
            <col />
          </colgroup>
          <tbody>
            <tr>
              <td className="border-r border-b border-neutral-800 p-1.5 align-top">
                <p className={lab}>1. Exporter</p>
                <p className="mt-0.5 uppercase">
                  <V v={d.sellerName} l="出口商" />
                </p>
                <p className="whitespace-pre-line uppercase">{d.sellerAddress}</p>
                <p>***</p>
              </td>
              <td className="border-b border-neutral-800 p-1.5 align-top" rowSpan={2}>
                <p className="text-[9px]">
                  <span className="font-bold">Serial No.</span> {d.coSerialNo || ""}
                </p>
                <p className="mt-1 text-[9px]">
                  <span className="font-bold">Certificate No.</span> {d.coCertNo || ""}
                </p>
                <p className="mt-8 text-center text-[14px] font-bold tracking-wide">CERTIFICATE OF ORIGIN</p>
                <p className="my-1 text-center font-bold">OF</p>
                <p className="text-center text-[12.5px] font-bold">THE PEOPLE&apos;S REPUBLIC OF CHINA</p>
              </td>
            </tr>
            <tr>
              <td className="border-r border-b border-neutral-800 p-1.5 align-top">
                <p className={lab}>2. Consignee</p>
                <p className="mt-0.5 whitespace-pre-line uppercase">
                  <V fk="buyerName" v={d.buyerName} l="收货人" />
                  {d.buyerAddress ? <span data-fk="buyerAddress">{`\n${d.buyerAddress}`}</span> : ""}
                </p>
              </td>
            </tr>
            {/* Box 3 和 Box 4 独立两行分隔，Box 5 占两行（1:1 对标 CO.pdf） */}
            <tr>
              <td className="h-[18mm] border-r border-b border-neutral-800 p-1.5 align-top">
                <p className={lab}>3. Means of transport and route</p>
                <p className="mt-0.5 uppercase">{route || <Blank label="运输路线" />}</p>
              </td>
              <td className="border-b border-neutral-800 p-1.5 align-top" rowSpan={2}>
                <p className={lab}>5. For certifying authority use only</p>
              </td>
            </tr>
            <tr>
              <td className="h-[12mm] border-r border-b border-neutral-800 p-1.5 align-top">
                <p className={lab}>4. Country / region of destination</p>
                <p className="mt-0.5 uppercase">
                  <V fk="destCountry" v={d.destCountry} l="目的国" />
                </p>
              </td>
            </tr>
          </tbody>
        </table>

        {/* 中部：Box 6–10 货物栏（居中表头，Box 7 自动防重复严格控制 1 页内） */}
        <table className="w-full table-fixed border-collapse">
          <colgroup>
            <col className="w-[24mm]" />
            <col />
            <col className="w-[21mm]" />
            <col className="w-[23mm]" />
            <col className="w-[26mm]" />
          </colgroup>
          <thead className="text-center text-[8.5px]">
            <tr>
              <th className="border-r border-b border-neutral-800 px-1 py-1 font-bold">6. Marks and numbers</th>
              <th className="border-r border-b border-neutral-800 px-1 py-1 font-bold">7. Number and kind of packages; description of goods</th>
              <th className="border-r border-b border-neutral-800 px-1 py-1 font-bold">8. H.S. Code</th>
              <th className="border-r border-b border-neutral-800 px-1 py-1 font-bold">9. Quantity</th>
              <th className="border-b border-neutral-800 px-1 py-1 font-bold">10. Number and date of invoices</th>
            </tr>
          </thead>
          <tbody>
            <tr className="h-[100mm]">
              <td className="border-r border-b border-neutral-800 p-1.5 align-top whitespace-pre-line uppercase">{d.marks || "N/M"}</td>
              <td className="border-r border-b border-neutral-800 p-1.5 align-top text-[9.5px] leading-[1.32] whitespace-pre-line uppercase">
                {t.packages ? `${packagesInWords(t.packages, unit)} OF ` : <Blank label="件数" />}
                {goods || <Blank label="货物描述" />}
                {d.origin && !combinedUpper.includes("ORIGIN") && `\nORIGIN : ${d.origin}`}
                {extraRemark && `\n${extraRemark}`}
                {d.lcNo && d.buyerName && !combinedUpper.includes("APPLICANT:") && `\nAPPLICANT: ${d.buyerName}${d.buyerAddress ? `, ${d.buyerAddress}` : ""}`}
                {d.issuingBank && !combinedUpper.includes("ISSUING BANK") && `\nISSUING BANK: ${d.issuingBank}`}
                {"\n***"}
              </td>
              <td data-fk="hsCode" className="border-r border-b border-neutral-800 p-1.5 text-center align-top tabular-nums">
                {d.hsCode ? d.hsCode.replace(/\./g, "") : <Blank label="HS 编码" />}
              </td>
              <td className="border-r border-b border-neutral-800 p-1.5 text-center align-top uppercase">{qty}</td>
              <td className="border-b border-neutral-800 p-1.5 text-center align-top uppercase">
                <V fk="no" v={d.no} l="发票号" />
                <br />
                <V fk="date" v={fmtDate(d.date)} l="发票日期" />
              </td>
            </tr>
          </tbody>
        </table>

        {/* 底部：Box 11 / Box 12 */}
        <table className="w-full table-fixed border-collapse">
          <tbody>
            <tr>
              <td className="h-[46mm] w-1/2 border-r border-neutral-800 p-2 align-top">
                <p className={lab}>11. Declaration by the exporter</p>
                <p className="mt-1 text-[9.5px]">
                  The undersigned hereby declares that the above details and statements are correct, that all the goods were produced in China and that
                  they comply with the Rules of Origin of the People&apos;s Republic of China.
                </p>
                <p className="mt-8 text-center uppercase">
                  {[d.issuePlace || d.loadingPort?.split(",")[0], fmtDate(declDate)].filter(Boolean).join("   ")}
                </p>
                <p className="border-t border-dashed border-neutral-700 pt-0.5 text-center text-[8.5px] text-neutral-700">
                  Place and date, signature and stamp of authorized signatory
                </p>
              </td>
              <td className="w-1/2 p-2 align-top">
                <p className={lab}>12. Certification</p>
                <p className="mt-1 text-[9.5px]">It is hereby certified that the declaration by the exporter is correct.</p>
                <div className="h-[22mm]" />
                <p className="border-t border-dashed border-neutral-700 pt-0.5 text-center text-[8.5px] text-neutral-700">
                  Place and date, signature and stamp of certifying authority
                </p>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </Sheet>
  );
}

// ── 8 & 9. 装运通知 SA & 受益人证明 BC（1:1 复刻 SHIPMENT ADVISE & 6 张 CERTIFICATE Sheet） ──

function ShipmentLines({ d }: { d: DocData }) {
  const t = totals(d);
  const rows: [string, React.ReactNode][] = [];
  const add = (k: string, v: React.ReactNode, show = true) => show && rows.push([k, v]);
  add("COVER NOTE NO.:", d.coverNote, !!d.coverNote);
  add("CARRIER:", d.carrier, !!d.carrier);
  add("L/C NO.:", d.lcNo, !!d.lcNo);
  add("B/L NO.:", <V key="bl" fk="blNo" v={d.blNo} l="提单号" />);
  add("VESSEL NAME / VOY:", <V key="v" fk="vessel" v={d.vessel} l="船名航次" />);
  add("ON BOARD DATE:", <V key="ob" fk="onBoardDate" v={fmtDate(d.onBoardDate)} l="装船日期" />);
  add("ETA DESTINATION PORT:", fmtDate(d.eta), !!d.eta);
  add("PORT OF LOADING:", <V key="pol" fk="loadingPort" v={d.loadingPort} l="装货港" />);
  add("PORT OF DISCHARGE:", <V key="pod" fk="dischargePort" v={d.dischargePort} l="卸货港" />);
  add("INVOICE NO.:", <V key="no" fk="no" v={d.no} l="发票号" />);
  add("AMOUNT:", t.total ? `${cur(d)} ${formatAmount(t.total)}` : "", !!t.total);
  add("CONTAINER NO.:", d.containers, !!d.containers);
  add("DESCRIPTION:", goodsDescription(d) || <Blank key="g" label="货物描述" />);
  add("QUANTITY OF GOODS:", !t.mixedUnits && t.qty ? `${formatQty(t.qty)} ${t.qtyUnit || "PCS"}` : "", !t.mixedUnits && !!t.qty);
  add("NO. OF PACKAGES:", t.packages ? `${formatQty(t.packages)} ${d.packageUnit || "CARTONS"}` : <Blank key="p" label="件数" />);
  add("TOTAL NET WEIGHT:", `${kg2(t.nw)} KGS`, !!t.nw);
  add("TOTAL GROSS WEIGHT:", `${kg2(t.gw)} KGS`, !!t.gw);
  add("TOTAL MEASUREMENT:", `${cbm3(t.cbm)} CBM`, !!t.cbm);
  add("SHIPPING MARK:", d.marks, !!d.marks);
  return (
    <table className="mt-2.5 w-full text-[10.5px] leading-[1.35]">
      <tbody className="[&_td]:py-[2px] [&_td]:align-top">
        {rows.map(([k, v]) => (
          <tr key={k}>
            <td className="w-[46mm] pr-3 font-bold whitespace-nowrap">{k}</td>
            <td className="whitespace-pre-line uppercase">{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Recipients({ text }: { text?: string }) {
  const blocks = (text || "")
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!blocks.length) return null;
  return (
    <div className="mt-2.5 space-y-1.5 text-[10.5px] leading-[1.35]">
      {blocks.map((b, i) => (
        <div key={i} className="grid grid-cols-[12mm_1fr]">
          <b>TO:</b>
          <p className="whitespace-pre-line uppercase">{b}</p>
        </div>
      ))}
    </div>
  );
}

function ShipmentAdvice({ d }: { d: DocData }) {
  return (
    <Sheet style={FONT_SERIF} className="text-[10.5px] leading-[1.36]">
      <h1 style={FONT_HEAD} className="mb-3 text-center text-[20px] font-normal tracking-[0.06em] uppercase">
        SHIPMENT ADVICE
      </h1>
      <p className="font-bold">RE: SHIPMENT ADVICE</p>
      <p>
        DATE: <V v={fmtDate(d.onBoardDate || d.date)} l="日期" />
      </p>
      {d.recipients ? (
        <Recipients text={d.recipients} />
      ) : (
        <p className="mt-2.5">
          <b>TO:</b> <Blank label="收件方" />
        </p>
      )}
      {d.remark && <p className="mt-2 whitespace-pre-line">{d.remark}</p>}
      <ShipmentLines d={d} />
      <LcFooter d={d} compact />
      <SignBlock d={d} etdDate={fmtDate(d.onBoardDate || d.date)} />
    </Sheet>
  );
}

function BeneficiaryCertificate({ d }: { d: DocData }) {
  const statement = (d.certText || "").trim().replace(/^WE\s+(HEREBY\s+)?CERTIFY(ING)?\s+THAT\s*/i, "");
  return (
    <Sheet style={FONT_SERIF} className="text-[11px] leading-[1.45]">
      <h1 style={FONT_HEAD} className="mb-5 text-center text-[22px] font-normal tracking-[0.08em] uppercase">
        {(d.certTitle || "CERTIFICATE").toUpperCase()}
      </h1>
      <p data-fk="certText" className="text-[11.5px] leading-[1.55] uppercase">
        WE HEREBY CERTIFY THAT {statement ? statement : <Blank label="证明内容" />}
      </p>
      <Recipients text={d.recipients} />
      {d.certShowShipment === "YES" && <ShipmentLines d={d} />}
      <LcFooter d={d} compact={d.certShowShipment === "YES"} />
      <SignBlock d={d} etdDate={fmtDate(d.onBoardDate || d.date)} />
    </Sheet>
  );
}

// ── 10. 汇票 BX（一式两份 FIRST / SECOND，自动回退开证行为付款人） ──

function BillOfExchange({ d }: { d: DocData }) {
  const t = totals(d);
  const amount = hasNum(d.draftAmount) ? parseNum(d.draftAmount) : t.total;
  const drawee = d.drawee?.trim() || d.issuingBank?.trim();
  const copy = (which: "FIRST" | "SECOND") => (
    <section className="border-2 border-neutral-900 p-5 break-inside-avoid">
      <div className="flex items-start justify-between">
        <p>
          <b>No.</b> <V fk="no" v={d.no} l="发票号" />
        </p>
        <p style={FONT_HEAD} className="text-[16px] font-bold tracking-[0.14em]">
          BILL OF EXCHANGE
        </p>
        <p className="font-semibold text-neutral-600">{which}</p>
      </div>
      <div className="mt-3 flex justify-between">
        <p>
          <b>For</b> {amount ? formatAmount(amount, cur(d)) : <Blank label="金额" />}
        </p>
        <p className="uppercase">{[d.issuePlace, fmtDate(d.date)].filter(Boolean).join(", ") || <Blank label="地点日期" />}</p>
      </div>
      <p className="mt-4 leading-[1.95] uppercase">
        AT <b>{(d.draftTenor || "").replace(/^AT\s+/i, "") || <Blank label="期限" />}</b> OF THIS {which} OF EXCHANGE (
        {which === "FIRST" ? "SECOND" : "FIRST"} OF THE SAME TENOR AND DATE BEING UNPAID) PAY TO THE ORDER OF{" "}
        <b>
          <V fk="payee" v={d.payee} l="收款人 / 议付行" />
        </b>{" "}
        THE SUM OF <b>{amount ? amountInWords(amount, cur(d)).replace(/^SAY\s+/, "") : <Blank label="大写金额" />}</b>
      </p>
      <p className="mt-3 uppercase">
        DRAWN UNDER {d.issuingBank ? d.issuingBank.split("\n")[0] : <Blank label="开证行" />}
        {d.lcNo && ` L/C NO. ${d.lcNo}`}
        {d.lcDate && ` DATED ${fmtDate(d.lcDate)}`}
      </p>
      <div className="mt-5 grid grid-cols-2 gap-8">
        <div>
          <p className="font-bold">TO:</p>
          <p className="whitespace-pre-line uppercase">
            <V fk="drawee" v={drawee} l="付款人" />
          </p>
        </div>
        <div className="text-center">
          <p className="font-bold uppercase">FOR AND ON BEHALF OF {d.sellerName || ""}</p>
          {d.sellerStampUrl || d.sellerSignatureUrl ? (
            <StampOverlay d={d} className="mt-1 justify-center" />
          ) : (
            <div className="mt-10 border-b border-neutral-800" />
          )}
          <p className="mt-1 text-[9.5px] text-neutral-600">Authorized Signature</p>
        </div>
      </div>
    </section>
  );
  return (
    <Sheet style={FONT_SERIF} className="text-[11px] leading-[1.45]">
      <div className="space-y-[12mm]">
        {copy("FIRST")}
        {copy("SECOND")}
      </div>
    </Sheet>
  );
}

const RENDER: Record<DocType, (p: { d: DocData }) => React.ReactNode> = {
  pi: ProformaInvoice,
  sc: SalesContract,
  ci: CommercialInvoice,
  pl: PackingList,
  si: BookingInstruction,
  bl: BillOfLading,
  co: CertificateOfOrigin,
  sa: ShipmentAdvice,
  bc: BeneficiaryCertificate,
  bx: BillOfExchange,
};

export function TradeDocView({ type, data }: { type: DocType; data: DocData }) {
  const R = RENDER[type];
  return <R d={data} />;
}

export const docEnglishName = (type: DocType) => TEMPLATES[type].en;
