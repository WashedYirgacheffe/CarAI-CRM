import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { amountInWords, formatMoneySymbol } from "@/lib/docs";
import {
  dedupDocRemark,
  emptyDoc,
  fmtDate,
  nonRedundantRemark,
  parseNum,
  totals,
} from "@/lib/trade-docs/schema";
import { anchorOf, shiftDocxRef, shiftedRow, TEMPLATE_NAME_RE } from "@/lib/trade-docs/fill-types";
import { fillReducer } from "@/app/(app)/doc/fill-state";

describe("trade-docs schema & calculations", () => {
  it("does not sum mixed-unit quantities and calculates exact 3-decimal CBM", () => {
    const d = {
      ...emptyDoc(),
      items: [
        { name: "MACHINE", unit: "SET", qty: "5", unitPrice: "118", cbm: "0.1234" },
        { name: "BOOTS M", unit: "PAIRS", qty: "30", unitPrice: "17.5", cbm: "0.2345" },
        { name: "BOOTS XL", unit: "PAIRS", qty: "20", unitPrice: "21", cbm: "0.1111" },
      ],
      charges: [{ label: "EXPRESS FEE", amount: "26" }],
    };
    const t = totals(d);
    assert.equal(t.mixedUnits, true);
    assert.equal(t.qty, 0);
    assert.equal(t.qtyUnit, "");
    assert.equal(t.subtotal, 1535);
    assert.equal(t.total, 1561);
    assert.equal(t.cbm, 0.469);
  });

  it("sums same-unit quantities properly", () => {
    const d = {
      ...emptyDoc(),
      items: [
        { name: "ITEM A", unit: "PCS", qty: "100", unitPrice: "4", cartons: "10", nw: "120.5", gw: "130.5", cbm: "1.2" },
        { name: "ITEM B", unit: "pcs", qty: "50", unitPrice: "2", cartons: "5", nw: "60.25", gw: "65.25", cbm: "0.6" },
      ],
    };
    const t = totals(d);
    assert.equal(t.mixedUnits, false);
    assert.equal(t.qty, 150);
    assert.equal(t.qtyUnit, "PCS");
    assert.equal(t.packages, 15);
    assert.equal(t.nw, 180.75);
    assert.equal(t.gw, 195.75);
    assert.equal(t.cbm, 1.8);
  });

  it("rejects malformed numeric strings cleanly", () => {
    assert.equal(parseNum("1,234.50"), 1234.5);
    assert.equal(parseNum("$22,920.00"), 22920);
    assert.equal(parseNum("100-200"), 0);
    assert.equal(parseNum("12.3.4"), 0);
  });

  it("deduplicates APPLICANT / ISSUING BANK / redundant L/C lines", () => {
    const d = {
      ...emptyDoc(),
      lcNo: "089926010711",
      buyerName: "REJIMED INTERNATIONAL",
      issuingBank: "ISLAMI BANK BANGLADESH PLC",
      origin: "CHINA",
      docRemark: [
        "CFR CHATTOGRAM PORT, BANGLADESH",
        "L/C NO.: 089926010711",
        "APPLICANT: REJIMED INTERNATIONAL",
        "DHAKA BANGLADESH",
        "ISSUING BANK: ISLAMI BANK BANGLADESH PLC",
        "COUNTRY OF ORIGIN : CHINA",
        "H.S. CODE NO. 9019.20.90",
      ].join("\n"),
    };
    const deduped = dedupDocRemark(d);
    assert.ok(deduped.includes("CFR CHATTOGRAM PORT"));
    assert.ok(deduped.includes("H.S. CODE NO. 9019.20.90"));
    assert.ok(!deduped.includes("APPLICANT:"));
    assert.ok(!deduped.includes("ISSUING BANK:"));

    const nonRed = nonRedundantRemark("NEBULIZER MACHINE\nCFR CHATTOGRAM PORT, BANGLADESH", deduped);
    assert.ok(!nonRed.includes("CFR CHATTOGRAM PORT, BANGLADESH"));
    assert.ok(nonRed.includes("H.S. CODE NO. 9019.20.90"));
  });

  it("formats dates and currency symbols accurately", () => {
    assert.equal(fmtDate("2026-10-22", "dmy"), "22-Oct-26");
    assert.equal(fmtDate("2026-11-11", "upper"), "NOV.11,2026");
    assert.equal(fmtDate("2026-11-11", "upperSpace"), "NOV 11, 2026");
    assert.equal(formatMoneySymbol(22920, "USD"), "$22,920.00");
    assert.equal(formatMoneySymbol(44.55, "CNY"), "¥44.55");
    assert.equal(amountInWords(-100, "USD"), "");
    assert.equal(amountInWords(1500, "JPY"), "SAY JAPANESE YEN ONE THOUSAND FIVE HUNDRED ONLY");
  });
});

describe("trade-docs direct fill helpers & reducer", () => {
  it("shifts xlsx/docx refs and matches template names accurately", () => {
    assert.deepEqual(anchorOf([{ r1: 4, c1: 2, r2: 4, c2: 4 }], 4, 3), { r: 4, c: 2 });
    assert.equal(shiftedRow(15, { start: 11, sample: 2 }, 4), 17);
    assert.equal(shiftedRow(10, { start: 11, sample: 2 }, 4), 10);
    assert.equal(shiftDocxRef("t:0:r:5:c:1", { table: 0, start: 2, sample: 1 }, 4), "t:0:r:8:c:1");
    assert.equal(TEMPLATE_NAME_RE.test("ISF Form Blank.xlsx"), true);
    assert.equal(TEMPLATE_NAME_RE.test("Packing List 2026.xlsx"), false);
  });

  it("accumulates streaming fill events and preserves base values across follow-up edits", () => {
    const tpl = { key: "t1/doc-fill/tpl-1.xlsx", name: "ISF Form Blank.xlsx", format: "xlsx" as const };
    let st = fillReducer(null, { type: "start", template: tpl, data: [], continueFrom: false });
    assert.ok(st);
    assert.equal(st.phase, "reading");
    st = fillReducer(st, { type: "event", e: { t: "write", ref: "B4", v: "ACME CORP", label: "买方" } });
    assert.equal(st!.phase, "filling");
    assert.equal(st!.tasks.length, 1);
    assert.equal(st!.writes[0].v, "ACME CORP");
    st = fillReducer(st, { type: "event", e: { t: "missing", items: [{ ref: "E6", label: "船名航次" }] } });
    assert.equal(st!.missing.length, 1);
    // Multi-turn follow-up preserves base writes
    const st2 = fillReducer(st, { type: "start", template: tpl, data: [], continueFrom: true });
    assert.equal(st2!.run, 2);
    assert.equal(st2!.base.writes["B4"], "ACME CORP");
    assert.equal(st2!.tasks.length, 0);
    // Reset event discards prior bad edits back to original template
    const st3 = fillReducer(st2, { type: "event", e: { t: "reset" } });
    assert.deepEqual(st3!.base.writes, {});
    assert.equal(st3!.writes.length, 0);
  });
});
