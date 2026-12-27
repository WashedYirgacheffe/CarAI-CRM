import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cleanWechatPeerTitle, extractCopilotSearchTerms, normalizeCopilotSuggestions } from "@/lib/wechat-copilot";

describe("wechat-copilot helpers", () => {
  it("strips group member counts from WeChat titles", () => {
    assert.deepEqual(cleanWechatPeerTitle("德国客户项目群 (12)"), { title: "德国客户项目群", inferredGroup: true });
    assert.deepEqual(cleanWechatPeerTitle("Alex Müller（5）"), { title: "Alex Müller", inferredGroup: true });
    assert.deepEqual(cleanWechatPeerTitle("客户-Hans Auto"), { title: "客户-Hans Auto", inferredGroup: false });
  });

  it("extracts product search terms while filtering generic stop words", () => {
    const terms = extractCopilotSearchTerms([
      "Hello friend, please quote price for SKU-8820 hydraulic valve and M12 sensor",
      "请问一下你们有 CNC-500 型号吗？",
    ]);
    assert.ok(terms.includes("SKU-8820"));
    assert.ok(terms.includes("hydraulic"));
    assert.ok(terms.includes("CNC-500"));
    assert.ok(!terms.includes("hello"));
    assert.ok(!terms.includes("price"));
  });

  it("normalizes AI suggestions, strips forbidden words, and keeps zh translation for foreign text", () => {
    const out = normalizeCopilotSuggestions(
      [
        {
          label: "专业推进",
          tag: "推荐",
          text: "Hi Alex, sure we can ship [待填:数量] units within 15 days. Guarantee!",
          translationZh: "你好 Alex，没问题，我们可以在 15 天内发运 [待填:数量] 件。",
          strategy: "确认交期并推动下单",
        },
        {
          label: "中文版本",
          tag: "自然",
          text: "没问题，我马上发报价单给您。",
          translationZh: "没问题，我马上发报价单给您。",
          strategy: "快速响应",
        },
      ],
      ["Guarantee!"],
    );
    assert.equal(out.length, 2);
    assert.equal(out[0].text, "Hi Alex, sure we can ship [待填:数量] units within 15 days.");
    assert.ok(out[0].translationZh?.includes("15 天内发运"));
    assert.equal(out[1].translationZh, undefined);
  });
});
