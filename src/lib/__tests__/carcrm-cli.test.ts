import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DELETE_ACTION_KINDS,
  OUTWARD_ACTION_KINDS,
  hashActionParams,
  issueConfirmToken,
  verifyConfirmToken,
} from "../cli-confirm";
import {
  buildCarcrmAgentPrompt,
  buildCarcrmSkillMd,
  CARCRM_VERSION,
  formatDataScopeLabel,
  formatTokenPolicyLabel,
  resolveCliBaseUrl,
} from "../carcrm-skill";

const TEST_SECRET = "unit-test-confirm-secret-2026";

describe("cli-confirm HMAC 二次确认机制", () => {
  it("高风险集合覆盖所有外发与删除动作", () => {
    for (const k of ["send_email", "send_whatsapp", "send_quotation", "reply_social_thread"]) {
      assert.equal(OUTWARD_ACTION_KINDS.has(k), true, `应包含外发动作 ${k}`);
    }
    for (const k of ["delete_customer", "delete_order", "delete_lead", "batch_delete_leads", "delete_product"]) {
      assert.equal(DELETE_ACTION_KINDS.has(k), true, `应包含删除动作 ${k}`);
    }
  });

  it("hashActionParams 对键顺序无关但对内容敏感", () => {
    const h1 = hashActionParams({ to: "buyer@acme.com", subject: "Quote", text: "Hi" });
    const h2 = hashActionParams({ text: "Hi", to: "buyer@acme.com", subject: "Quote" });
    const h3 = hashActionParams({ to: "other@acme.com", subject: "Quote", text: "Hi" });
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
  });

  it("签发与校验合法 confirmToken 通过", () => {
    const now = 1_700_000_000_000;
    const params = { to: "buyer@acme.com", subject: "FOB Quotation", text: "Please check attached." };
    const token = issueConfirmToken(
      { userId: "u_1", kind: "send_email", params },
      { secret: TEST_SECRET, now },
    );
    assert.ok(token.startsWith("cc_cfm_"));

    const ok = verifyConfirmToken(
      token,
      { userId: "u_1", kind: "send_email", params: { text: params.text, subject: params.subject, to: params.to } },
      { secret: TEST_SECRET, now: now + 60_000 },
    );
    assert.deepEqual(ok, { ok: true });
  });

  it("超时、跨账号、跨动作、参数篡改与伪造签名均被拒绝", () => {
    const now = 1_700_000_000_000;
    const params = { customerId: "cust_123" };
    const token = issueConfirmToken(
      { userId: "u_1", kind: "delete_customer", params },
      { secret: TEST_SECRET, now, ttlMs: 300_000 },
    );

    const expired = verifyConfirmToken(token, { userId: "u_1", kind: "delete_customer", params }, { secret: TEST_SECRET, now: now + 300_001 });
    assert.equal(expired.ok, false);

    const wrongUser = verifyConfirmToken(token, { userId: "u_2", kind: "delete_customer", params }, { secret: TEST_SECRET, now });
    assert.equal(wrongUser.ok, false);

    const wrongKind = verifyConfirmToken(token, { userId: "u_1", kind: "delete_order", params }, { secret: TEST_SECRET, now });
    assert.equal(wrongKind.ok, false);

    const tamperedParams = verifyConfirmToken(
      token,
      { userId: "u_1", kind: "delete_customer", params: { customerId: "cust_999" } },
      { secret: TEST_SECRET, now },
    );
    assert.equal(tamperedParams.ok, false);

    const tamperedSig = verifyConfirmToken(`${token.slice(0, -4)}AAAA`, { userId: "u_1", kind: "delete_customer", params }, { secret: TEST_SECRET, now });
    assert.equal(tamperedSig.ok, false);

    const badPrefix = verifyConfirmToken("not_a_token", { userId: "u_1", kind: "delete_customer", params }, { secret: TEST_SECRET, now });
    assert.equal(badPrefix.ok, false);
  });

  it("consume=true 模式下 confirmToken 严格一次性防重放", () => {
    const now = 1_700_000_123_000;
    const params = { customerId: "cust_once" };
    const token = issueConfirmToken({ userId: "u_replay", kind: "delete_customer", params }, { secret: TEST_SECRET, now });
    const first = verifyConfirmToken(token, { userId: "u_replay", kind: "delete_customer", params }, { secret: TEST_SECRET, now, consume: true });
    assert.deepEqual(first, { ok: true });
    const second = verifyConfirmToken(token, { userId: "u_replay", kind: "delete_customer", params }, { secret: TEST_SECRET, now: now + 1000, consume: true });
    assert.equal(second.ok, false);
  });
});

describe("carcrm SKILL.md 与基础 URL 解析", () => {
  it("生成的 SKILL.md 包含完整安装方式与二次确认协议", () => {
    const md = buildCarcrmSkillMd("https://demo.caraicrm.com");
    assert.ok(CARCRM_VERSION.length > 0);
    assert.ok(md.includes("name: carcrm"));
    assert.ok(md.includes("https://demo.caraicrm.com/api/cli/install.sh"));
    assert.ok(md.includes("https://demo.caraicrm.com/api/cli/install.ps1"));
    assert.ok(md.includes("npm i -g carcrm"));
    assert.ok(md.includes("--confirm-token"));
    assert.ok(md.includes("--dry-run"));
  });

  it("resolveCliBaseUrl 优先读取反代头与请求来源", () => {
    const prev = process.env.APP_URL;
    delete process.env.APP_URL;
    try {
      const h = new Headers({ "x-forwarded-proto": "https", "x-forwarded-host": "crm.example.com" });
      assert.equal(resolveCliBaseUrl({ headers: h, url: "http://localhost:3000/api/cli/install.sh" }), "https://crm.example.com");

      const h2 = new Headers({ host: "127.0.0.1:3000" });
      assert.equal(resolveCliBaseUrl({ headers: h2 }), "https://127.0.0.1:3000");

      // 非法 Host / Shell 命令注入 payload 必须被过滤回退到默认域名
      const injected = new Headers({
        "x-forwarded-proto": "https",
        "x-forwarded-host": 'evil.com"; rm -rf / #',
      });
      assert.equal(resolveCliBaseUrl({ headers: injected }), "https://crm.caraicrm.com");
      const injectedProto = new Headers({
        "x-forwarded-proto": "javascript",
        "x-forwarded-host": "crm.example.com",
      });
      assert.equal(resolveCliBaseUrl({ headers: injectedProto }), "https://crm.example.com");
    } finally {
      if (prev !== undefined) process.env.APP_URL = prev;
    }
  });

  it("formatDataScopeLabel 正确识别 DEPARTMENT 枚举", () => {
    assert.equal(formatDataScopeLabel("DEPARTMENT"), "本部门及下级数据");
    assert.equal(formatDataScopeLabel("ALL"), "全公司数据");
    assert.equal(formatDataScopeLabel("SELF"), "仅本人数据");
    assert.ok(formatTokenPolicyLabel({ readonly: true, allowOutward: false, allowDelete: false }).includes("只读"));
  });

  it("buildCarcrmAgentPrompt 生成包含安装、登录、技能、角色与二次确认红线的一句话提示词", () => {
    const prompt = buildCarcrmAgentPrompt({
      baseUrl: "https://crm.caraicrm.com/",
      token: "cc_pat_test_123456",
      memberName: "张三",
      memberEmail: "zhangsan@company.com",
      roleName: "业务员",
      dataScope: "SELF",
      readonly: false,
      allowOutward: true,
      allowDelete: false,
    });
    assert.ok(prompt.includes("https://crm.caraicrm.com/api/cli/install.sh"));
    assert.ok(prompt.includes("https://crm.caraicrm.com/api/cli/install.ps1"));
    assert.ok(prompt.includes("carcrm login --url https://crm.caraicrm.com --token cc_pat_test_123456"));
    assert.ok(prompt.includes("carcrm skill --install"));
    assert.ok(prompt.includes("carcrm me --json"));
    assert.ok(prompt.includes("张三"));
    assert.ok(prompt.includes("业务员"));
    assert.ok(prompt.includes("仅本人数据"));
    assert.ok(prompt.includes("--confirm-token"));
    assert.equal(formatDataScopeLabel("ALL"), "全公司数据");
    assert.equal(formatTokenPolicyLabel({ readonly: true }), "仅只读查询与分析（禁止修改、外发与删除）");
  });
});
