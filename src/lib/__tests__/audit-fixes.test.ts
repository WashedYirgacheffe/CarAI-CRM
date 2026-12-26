import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { amountInWords, formatAmount, integerToWords } from "@/lib/docs";
import { countryNameEn } from "@/lib/crm";
import { fileKind } from "@/lib/files";
import { sanitizeRichCard } from "@/lib/ai-cards";

describe("P33 audit security & business logic regressions", () => {
  it("formats GBP minor unit as PENCE, JPY with 0 decimals, and supports TRILLION", () => {
    assert.equal(
      amountInWords(123.45, "GBP"),
      "SAY POUNDS STERLING ONE HUNDRED AND TWENTY-THREE AND PENCE FORTY-FIVE ONLY",
    );
    assert.equal(formatAmount(1500, "JPY"), "JPY 1,500");
    assert.equal(formatAmount(1500.5, "USD"), "USD 1,500.50");
    assert.equal(integerToWords(1_000_000_000_000), "ONE TRILLION");
  });

  it("resolves English country names for cold email template variables", () => {
    assert.equal(countryNameEn("DE"), "Germany");
    assert.equal(countryNameEn("US"), "United States");
    assert.equal(countryNameEn("GB"), "United Kingdom");
    assert.equal(countryNameEn(""), "");
  });

  it("blocks SVG and HTML files disguised with safe image/pdf MIME types in fileKind", () => {
    assert.equal(fileKind("avatar.svg", "image/png"), "text");
    assert.equal(fileKind("payload.html", "image/jpeg"), "text");
    assert.equal(fileKind("doc.xhtml", "application/pdf"), "text");
    assert.equal(fileKind("photo.jpg", "image/svg+xml"), "text");
    assert.equal(fileKind("photo.png", "image/png"), "image");
    assert.equal(fileKind("invoice.pdf", "application/pdf"), "pdf");
  });

  it("downgrades destructive or outward SelectListCard action targets to prompt mode", () => {
    const card = sanitizeRichCard({
      kind: "select_list",
      title: "批量操作",
      mode: "multi",
      items: [{ id: "c1", title: "Acme Corp" }],
      actions: [
        { label: "删除", mode: "action", target: "delete_customer" },
        { label: "发邮件", mode: "action", target: "send_email" },
        { label: "认领线索", mode: "action", target: "batch_claim_leads" },
      ],
    });
    assert.ok(card && typeof card !== "string" && card.kind === "select_list");
    assert.equal(card.actions[0].mode, "prompt");
    assert.equal(card.actions[1].mode, "prompt");
    assert.equal(card.actions[2].mode, "action");
    assert.equal(card.actions[2].target, "batch_claim_leads");
  });
});
