import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isModelUnsupportedError,
  msUntilNextRefresh,
  parseRefreshTime,
  pickBestModel,
} from "./ai-model";

const UPSTREAM_MODELS = [
  "DeepSeek-V4.1-Flash",
  "deepseek-v4-pro",
  "deepseek-v4-pro-0813",
  "deepseek-v4.1-flash-1214",
];

describe("pickBestModel", () => {
  it("upgrades stale dated model to latest dated model of same family", () => {
    assert.equal(pickBestModel("deepseek-v4.1-flash-1017", UPSTREAM_MODELS), "deepseek-v4.1-flash-1214");
  });

  it("picks the newest date when multiple dated versions exist", () => {
    const models = ["deepseek-v4.1-flash-1017", "deepseek-v4.1-flash-1217", "deepseek-v4.1-flash-1214"];
    assert.equal(pickBestModel("deepseek-v4.1-flash-1017", models), "deepseek-v4.1-flash-1217");
  });

  it("falls back to non-dated family match when dated variant is removed", () => {
    assert.equal(
      pickBestModel("deepseek-v4.1-flash-1017", ["DeepSeek-V4.1-Flash", "deepseek-v4-pro"]),
      "DeepSeek-V4.1-Flash",
    );
  });

  it("keeps exact match when preferred model has no date suffix", () => {
    assert.equal(pickBestModel("deepseek-v4-pro", UPSTREAM_MODELS), "deepseek-v4-pro");
  });

  it("handles minor version bump in the same family", () => {
    const models = ["deepseek-v4.2-flash-0115", "deepseek-v4-pro"];
    assert.equal(pickBestModel("deepseek-v4.1-flash-1214", models), "deepseek-v4.2-flash-0115");
  });

  it("returns preferred model unchanged when upstream list is empty", () => {
    assert.equal(pickBestModel("deepseek-v4.1-flash-1214", []), "deepseek-v4.1-flash-1214");
  });
});

describe("isModelUnsupportedError", () => {
  it("detects moonup 403 unsupported model error", () => {
    const body =
      '{"error":{"message":"The current group does not support the requested model \\"deepseek-v4.1-flash-1017\\". Available models: deepseek-v4.1-flash-1214","type":"permission_error"}}';
    assert.equal(isModelUnsupportedError(403, body), true);
  });

  it("does not misclassify real auth errors", () => {
    assert.equal(isModelUnsupportedError(401, '{"error":{"message":"Invalid API key"}}'), false);
    assert.equal(isModelUnsupportedError(403, '{"error":{"message":"Insufficient quota"}}'), false);
  });
});

describe("parseRefreshTime & msUntilNextRefresh", () => {
  it("parses valid HH:MM and falls back to 04:00 on invalid input", () => {
    assert.deepEqual(parseRefreshTime("06:30"), { hour: 6, minute: 30 });
    assert.deepEqual(parseRefreshTime("bad"), { hour: 4, minute: 0 });
    assert.deepEqual(parseRefreshTime("25:99"), { hour: 4, minute: 0 });
  });

  it("schedules later today when target time has not passed (UTC+8)", () => {
    // 2026-12-22 02:30 UTC+8 = 2026-12-21T18:30:00Z -> next 04:00 UTC+8 is 90 min away
    const now = new Date("2026-12-21T18:30:00.000Z");
    assert.equal(msUntilNextRefresh(now, "04:00", 480), 90 * 60_000);
  });

  it("schedules tomorrow when target time has already passed (UTC+8)", () => {
    // 2026-12-22 05:00 UTC+8 = 2026-12-21T21:00:00Z -> next 04:00 UTC+8 is 23 hours away
    const now = new Date("2026-12-21T21:00:00.000Z");
    assert.equal(msUntilNextRefresh(now, "04:00", 480), 23 * 60 * 60_000);
  });
});
