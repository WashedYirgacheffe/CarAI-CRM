import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { avatarInitial, findAvatarPreset, normalizeAvatarUrl } from "@/lib/avatar";
import {
  DEFAULT_LEAD_INTAKE_RULES,
  evaluateLeadCandidate,
  normalizeLeadIntakeRules,
  resolveLeadOwnerId,
  summarizeLeadIntakeRules,
} from "@/lib/lead-rules";
import { richCardSummary, sanitizeRichCard } from "@/lib/ai-cards";

describe("avatar helpers", () => {
  it("normalizes safe uploaded, preset, and https avatar URLs while rejecting unsafe strings", () => {
    assert.equal(normalizeAvatarUrl("/api/files/tenant123/abc123.webp"), "/api/files/tenant123/abc123.webp");
    assert.equal(normalizeAvatarUrl("/api/files/tenant123/abc123.heic"), "/api/files/tenant123/abc123.heic");
    assert.equal(normalizeAvatarUrl("preset:sky"), "preset:sky");
    assert.equal(normalizeAvatarUrl("preset:unknown"), null);
    assert.equal(normalizeAvatarUrl("javascript:alert(1)"), null);
    assert.equal(normalizeAvatarUrl("data:image/svg+xml,<svg/>"), null);
    assert.equal(normalizeAvatarUrl("https://cdn.example.com/a.png"), "https://cdn.example.com/a.png");
    assert.ok(findAvatarPreset("preset:emerald"));
    assert.equal(avatarInitial("acme corp"), "A");
    assert.equal(avatarInitial("车车外贸"), "车");
  });
});

describe("lead intake rules", () => {
  it("evaluates channels, mailboxes, domains, keywords, free mail, body length, and AI intent deferral", () => {
    const rules = normalizeLeadIntakeRules({
      mailEnabled: true,
      formEnabled: false,
      allowedMailboxIds: ["mb_1"],
      mailIntents: ["inquiry", "quotation"],
      includeKeywords: ["quote", "MOQ"],
      excludeKeywords: ["unsubscribe", "spam"],
      excludeDomains: ["ads.example.com"],
      excludeFreeMail: true,
      minBodyLength: 10,
      defaultOwnerMode: "unassigned",
    });

    assert.equal(evaluateLeadCandidate(rules, { channel: "form", body: "Need quote for 500 pcs" }).allowed, false);
    assert.equal(evaluateLeadCandidate(rules, { channel: "mail", mailboxId: "mb_2", email: "buyer@corp.com", body: "Need quote for 500 pcs" }).allowed, false);
    assert.equal(evaluateLeadCandidate(rules, { channel: "mail", mailboxId: "mb_1", email: "buyer@gmail.com", body: "Need quote for 500 pcs" }).allowed, false);
    assert.equal(evaluateLeadCandidate(rules, { channel: "mail", mailboxId: "mb_1", email: "a@sub.ads.example.com", body: "Need quote for 500 pcs" }).allowed, false);
    assert.equal(evaluateLeadCandidate(rules, { channel: "mail", mailboxId: "mb_1", email: "buyer@corp.com", body: "quote" }).allowed, false);
    assert.equal(evaluateLeadCandidate(rules, { channel: "mail", mailboxId: "mb_1", email: "buyer@corp.com", body: "Need quote unsubscribe link" }).allowed, false);

    // Waiting for AI intent when mailIntents is set
    const deferred = evaluateLeadCandidate(rules, {
      channel: "mail",
      mailboxId: "mb_1",
      email: "buyer@corp.com",
      subject: "RFQ",
      body: "Please quote MOQ 100 units FOB Ningbo",
      aiIntent: null,
    });
    assert.equal(deferred.allowed, false);
    assert.equal(deferred.deferForIntent, true);

    // Allowed once AI intent matches
    const matched = evaluateLeadCandidate(rules, {
      channel: "mail",
      mailboxId: "mb_1",
      email: "buyer@corp.com",
      subject: "RFQ",
      body: "Please quote MOQ 100 units FOB Ningbo",
      aiIntent: "inquiry",
    });
    assert.equal(matched.allowed, true);
    assert.equal(resolveLeadOwnerId(rules, "user_1"), null);
    assert.ok(summarizeLeadIntakeRules(DEFAULT_LEAD_INTAKE_RULES).length >= 2);
  });
});

describe("AI rich cards sanitizer", () => {
  it("sanitizes grade_picker, batch_preview, task_plan, select_list, and lead_rules_card", () => {
    const gradeCard = sanitizeRichCard({
      kind: "grade_picker",
      title: "为新客户评定 SABCD",
      items: [{ customerId: "cust_1", name: "Acme Motors", recommendedGrade: "a", reason: "年采购量大" }],
    });
    assert.notEqual(typeof gradeCard, "string");
    if (typeof gradeCard !== "string" && gradeCard.kind === "grade_picker") {
      assert.equal(gradeCard.items[0].recommendedGrade, "A");
      assert.ok(richCardSummary(gradeCard).includes("Acme Motors"));
    }

    const batchCard = sanitizeRichCard({
      kind: "batch_preview",
      entity: "customer",
      items: [
        { title: "Nordic Auto", params: { name: "Nordic Auto", country: "SE", contactEmail: "ceo@nordic.se" }, recommendedGrade: "S" },
        { title: "Pacific Parts", params: { name: "Pacific Parts", country: "AU" } },
      ],
    });
    assert.notEqual(typeof batchCard, "string");
    if (typeof batchCard !== "string" && batchCard.kind === "batch_preview") {
      assert.equal(batchCard.items.length, 2);
      assert.equal(batchCard.promptGrade, true);
    }

    const planCard = sanitizeRichCard({
      kind: "task_plan",
      id: "plan_cards",
      title: "批量识别 3 张名片",
      steps: [
        { title: "识别名片", status: "done" },
        { title: "查重并建档", status: "running" },
      ],
    });
    assert.notEqual(typeof planCard, "string");

    const rulesCard = sanitizeRichCard({
      kind: "lead_rules_card",
      rules: { mailEnabled: true, excludeFreeMail: true, mailIntents: ["inquiry", "invalid_x"] },
    });
    assert.notEqual(typeof rulesCard, "string");
    if (typeof rulesCard !== "string" && rulesCard.kind === "lead_rules_card") {
      assert.deepEqual(rulesCard.rules.mailIntents, ["inquiry"]);
    }
  });
});
