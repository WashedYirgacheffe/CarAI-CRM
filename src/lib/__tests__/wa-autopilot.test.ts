import test from "node:test";
import assert from "node:assert/strict";
import {
  WA_AUTOPILOT_DISCLAIMER_VERSION,
  classifyOutboundMessageForLearning,
  evaluateAutopilotScope,
  filterHumanVoiceSamples,
  findEscalationHit,
  isDisclaimerAccepted,
  isWithinActiveHours,
  normalizeReceptionFlow,
  redactSampleText,
  sanitizeAutopilotReply,
  type OutboundCandidate,
  type ScopeConfigInput,
} from "../wa-autopilot";

test("口吻学习过滤：严格剔除 AI托管 / AI助手 / 系统模板 / 群发 / 短噪音，只保留真实人工消息", () => {
  const now = new Date().toISOString();
  const broadcast = "Hello dear friend, we have new promotion discount this week, welcome to check!";
  const samples: OutboundCandidate[] = [
    // 1. AI 全自动托管发出的 -> 必须过滤
    { id: "m1", chatId: "c1", body: "Sure, let me check the stock for you right away.", type: "text", sendSource: "autopilot", timestamp: now },
    // 2. AI 助手代发 -> 必须过滤
    { id: "m2", chatId: "c1", body: "Dear customer, thank you for your inquiry.", type: "text", sendSource: "ai_assistant", timestamp: now },
    // 3. 系统发送 -> 必须过滤
    { id: "m3", chatId: "c1", body: "Product info sent", type: "text", sendSource: "system", timestamp: now },
    // 4. 历史遗留系统报价单模板（无 sendSource 标记）-> 启发式必须过滤
    {
      id: "m4",
      chatId: "c1",
      body: "Please find our quotation *QT20261201-001* below:\nhttps://crm.caraicrm.com/s/q/abc.123",
      type: "text",
      sendSource: "manual",
      timestamp: now,
    },
    // 5. 历史遗留产品卡分享链接 -> 必须过滤
    {
      id: "m5",
      chatId: "c2",
      body: "*Brake Pad*\nDetails & photos: https://crm.caraicrm.com/s/p/xyz.456",
      type: "text",
      sendSource: "manual",
      timestamp: now,
    },
    // 6. 纯图片/短消息噪音 -> 必须过滤
    { id: "m6", chatId: "c1", body: "[图片]", type: "image", sendSource: "manual", timestamp: now },
    { id: "m7", chatId: "c1", body: "ok", type: "text", sendSource: "manual", timestamp: now },
    // 7. 同一句群发给 3 个不同客户 -> 必须过滤
    { id: "m8", chatId: "c1", body: broadcast, type: "text", sendSource: "manual", timestamp: now },
    { id: "m9", chatId: "c2", body: broadcast, type: "text", sendSource: "manual", timestamp: now },
    { id: "m10", chatId: "c3", body: broadcast, type: "text", sendSource: "manual", timestamp: now },
    // 8. 真实手打的手机端消息 -> 保留
    { id: "m11", chatId: "c1", body: "Hi Tom, just checked with our workshop, 500pcs takes around 12 days", type: "text", sendSource: "manual", timestamp: now },
    // 9. 真实手打的 CRM 消息 -> 取决于 includeCrmManual
    { id: "m12", chatId: "c2", body: "no worries bro, send me the qty when u ready", type: "text", sendSource: "crm_manual", timestamp: now },
  ];

  const withCrm = filterHumanVoiceSamples(samples, { includeCrmManual: true });
  assert.deepEqual(
    withCrm.kept.map((x) => x.id),
    ["m11", "m12"],
  );
  assert.equal(withCrm.stats.excludedAutopilot, 1);
  assert.equal(withCrm.stats.excludedAi, 1);
  assert.equal(withCrm.stats.excludedSystem, 1);
  assert.equal(withCrm.stats.excludedTemplate, 2);
  assert.equal(withCrm.stats.excludedNoise, 2);
  assert.equal(withCrm.stats.excludedBroadcast, 3);
  assert.equal(withCrm.stats.usedCount, 2);
  assert.equal(withCrm.stats.chatSpread, 2);

  const phoneOnly = filterHumanVoiceSamples(samples, { includeCrmManual: false });
  assert.deepEqual(
    phoneOnly.kept.map((x) => x.id),
    ["m11"],
  );
  assert.equal(phoneOnly.stats.excludedCrm, 1);

  assert.equal(
    classifyOutboundMessageForLearning(
      { id: "x", chatId: "c1", body: "To quote you accurately, could you fill in this short inquiry form?", type: "text", sendSource: "manual", timestamp: now },
      { includeCrmManual: true },
    ),
    "template",
  );
});

test("托管范围判定：黑名单最高优先、单会话覆盖、条件筛选与未关联开关", () => {
  const baseCfg: ScopeConfigInput = {
    scopeMode: "customer_filter",
    includeUnlinked: false,
    scopeGrades: ["A", "B"],
    scopeStatusIds: ["st_active"],
    scopeTags: ["VIP"],
    allowChatIds: ["chat_allow"],
    blockChatIds: ["chat_block"],
    blockPhones: ["8613800138000"],
  };

  // 黑名单会话即使也加了白名单/满足条件仍被拦截
  assert.equal(
    evaluateAutopilotScope(baseCfg, {
      id: "chat_block",
      phone: "15551234567",
      autopilotMode: "on",
      customer: { id: "cu1", grade: "A", statusId: "st_active", tags: ["VIP"] },
    }).allowed,
    false,
  );

  // 黑名单手机号拦截
  assert.equal(
    evaluateAutopilotScope(baseCfg, {
      id: "chat_normal",
      phone: "8613800138000",
      autopilotMode: "inherit",
      customer: { id: "cu1", grade: "A", statusId: "st_active", tags: ["VIP"] },
    }).allowed,
    false,
  );

  // 单会话强制关闭拦截
  assert.equal(
    evaluateAutopilotScope(baseCfg, {
      id: "chat_allow",
      phone: "15550001111",
      autopilotMode: "off",
      customer: { id: "cu1", grade: "A", statusId: "st_active", tags: ["VIP"] },
    }).allowed,
    false,
  );

  // 满足全部筛选条件通过
  assert.equal(
    evaluateAutopilotScope(baseCfg, {
      id: "chat_ok",
      phone: "15550002222",
      autopilotMode: "inherit",
      customer: { id: "cu2", grade: "A", statusId: "st_active", tags: ["VIP", "Europe"] },
    }).allowed,
    true,
  );

  // 客户等级不符拦截
  assert.equal(
    evaluateAutopilotScope(baseCfg, {
      id: "chat_grade_c",
      phone: "15550003333",
      autopilotMode: "inherit",
      customer: { id: "cu3", grade: "C", statusId: "st_active", tags: ["VIP"] },
    }).allowed,
    false,
  );

  // 未关联客户按 includeUnlinked 决定
  assert.equal(
    evaluateAutopilotScope(baseCfg, { id: "chat_new", phone: "15559998888", autopilotMode: "inherit", customer: null }).allowed,
    false,
  );
  assert.equal(
    evaluateAutopilotScope({ ...baseCfg, includeUnlinked: true }, { id: "chat_new", phone: "15559998888", autopilotMode: "inherit", customer: null })
      .allowed,
    true,
  );
});

test("工作时段（含跨午夜）、敏感词升级、禁用词清洗、脱敏与责任声明校验", () => {
  // 同日时段
  assert.equal(isWithinActiveHours("10:30", "09:00", "22:00"), true);
  assert.equal(isWithinActiveHours("23:15", "09:00", "22:00"), false);
  // 跨午夜时段（22:00 - 08:00）
  assert.equal(isWithinActiveHours("23:30", "22:00", "08:00"), true);
  assert.equal(isWithinActiveHours("03:10", "22:00", "08:00"), true);
  assert.equal(isWithinActiveHours("14:00", "22:00", "08:00"), false);

  // 升级关键词检测
  assert.equal(findEscalationHit("We need a REFUND immediately!", ["complaint", "refund"]), "refund");
  assert.equal(findEscalationHit("Can you quote 200 pcs?", ["complaint", "refund"]), null);

  // 禁用词清洗
  assert.equal(sanitizeAutopilotReply("Hello from AI助手, we offer 保证最低价 for you.", ["AI助手", "保证最低价"]), "Hello from , we offer for you.");

  // 样本脱敏
  assert.equal(redactSampleText("Mail me at tom@acme.com or call 8613800138000"), "Mail me at [email] or call [number]");

  // 责任声明版本硬校验
  assert.equal(isDisclaimerAccepted({ disclaimerAcceptedAt: null, disclaimerVersion: WA_AUTOPILOT_DISCLAIMER_VERSION }), false);
  assert.equal(isDisclaimerAccepted({ disclaimerAcceptedAt: new Date(), disclaimerVersion: "v0.9" }), false);
  assert.equal(isDisclaimerAccepted({ disclaimerAcceptedAt: new Date(), disclaimerVersion: WA_AUTOPILOT_DISCLAIMER_VERSION }), true);

  // 接待流程规范化兜底
  assert.ok(normalizeReceptionFlow(null).length >= 5);
});
