import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeAcceleratedNextAt, computeNextSchedule } from "../sequences";

const DAY = 86_400_000;

describe("MailSequence 双节奏调度（已打开高频 vs 未打开月度降频 & 满次放弃）", () => {
  const steps = [{ delayDays: 0 }, { delayDays: 7 }, { delayDays: 7 }];
  const t0 = new Date("2026-01-01T09:00:00.000Z");

  it("未开启降频时：按步骤线性发完即 COMPLETED", () => {
    const r1 = computeNextSchedule({
      currentStep: 0,
      prevSentCount: 0,
      openedAt: null,
      steps,
      unopenedFallback: false,
      unopenedDelayDays: 30,
      unopenedMaxSends: 12,
      now: t0,
    });
    assert.equal(r1.status, "ACTIVE");
    assert.equal(r1.step, 1);
    assert.equal(r1.sentCount, 1);
    assert.equal(r1.nextAt?.getTime(), t0.getTime() + 7 * DAY);

    const r3 = computeNextSchedule({
      currentStep: 2,
      prevSentCount: 2,
      openedAt: null,
      steps,
      unopenedFallback: false,
      unopenedDelayDays: 30,
      unopenedMaxSends: 12,
      now: t0,
    });
    assert.equal(r3.status, "COMPLETED");
    assert.equal(r3.nextAt, null);
  });

  it("开启降频且一直未打开：按 30 天轮推各主题，发满 12 次后自动 ABANDONED", () => {
    let step = 0;
    let sentCount = 0;
    let now = t0;
    for (let i = 1; i <= 11; i++) {
      const r = computeNextSchedule({
        currentStep: step,
        prevSentCount: sentCount,
        openedAt: null,
        steps,
        unopenedFallback: true,
        unopenedDelayDays: 30,
        unopenedMaxSends: 12,
        now,
      });
      assert.equal(r.status, "ACTIVE");
      assert.equal(r.sentCount, i);
      assert.equal(r.step, i % steps.length);
      assert.equal(r.nextAt?.getTime(), now.getTime() + 30 * DAY);
      step = r.step;
      sentCount = r.sentCount;
      now = r.nextAt!;
    }

    // 第 12 次发出后仍未打开 -> 自动放弃
    const r12 = computeNextSchedule({
      currentStep: step,
      prevSentCount: sentCount,
      openedAt: null,
      steps,
      unopenedFallback: true,
      unopenedDelayDays: 30,
      unopenedMaxSends: 12,
      now,
    });
    assert.equal(r12.status, "ABANDONED");
    assert.equal(r12.sentCount, 12);
    assert.equal(r12.nextAt, null);
  });

  it("开启降频但已打开过邮件：走 7 天高频节奏，发完步骤正常 COMPLETED", () => {
    const r1 = computeNextSchedule({
      currentStep: 0,
      prevSentCount: 0,
      openedAt: new Date(t0.getTime() + 3600_000),
      steps,
      unopenedFallback: true,
      unopenedDelayDays: 30,
      unopenedMaxSends: 12,
      now: t0,
    });
    assert.equal(r1.status, "ACTIVE");
    assert.equal(r1.step, 1);
    assert.equal(r1.nextAt?.getTime(), t0.getTime() + 7 * DAY);

    const r3 = computeNextSchedule({
      currentStep: 2,
      prevSentCount: 2,
      openedAt: new Date(t0.getTime() + 3600_000),
      steps,
      unopenedFallback: true,
      unopenedDelayDays: 30,
      unopenedMaxSends: 12,
      now: t0,
    });
    assert.equal(r3.status, "COMPLETED");
    assert.equal(r3.nextAt, null);
  });

  it("低频期间突然打开邮件：自动把 30 天后的 nextAt 拉回 7 天高频", () => {
    const lastSentAt = t0;
    const currentNextAt = new Date(t0.getTime() + 30 * DAY);

    // 第 2 天打开 -> 拉回到第 7 天
    const openedDay2 = new Date(t0.getTime() + 2 * DAY);
    const acc1 = computeAcceleratedNextAt({ lastSentAt, currentNextAt, nextStepDelayDays: 7, now: openedDay2 });
    assert.equal(acc1?.getTime(), t0.getTime() + 7 * DAY);

    // 第 10 天才打开（已经超过 7 天） -> 立即切回 now
    const openedDay10 = new Date(t0.getTime() + 10 * DAY);
    const acc2 = computeAcceleratedNextAt({ lastSentAt, currentNextAt, nextStepDelayDays: 7, now: openedDay10 });
    assert.equal(acc2?.getTime(), openedDay10.getTime());

    // 如果已经在高频里（nextAt 本就是 7 天后） -> 无需调整
    const acc3 = computeAcceleratedNextAt({
      lastSentAt,
      currentNextAt: new Date(t0.getTime() + 7 * DAY),
      nextStepDelayDays: 7,
      now: openedDay2,
    });
    assert.equal(acc3, null);

    // 轮推回绕到第 0 步（delayDays=0）时使用 fallbackDelayDays，避免刚打开 1 分钟后立刻重发第 1 封
    const accWrap = computeAcceleratedNextAt({
      lastSentAt,
      currentNextAt,
      nextStepDelayDays: 0,
      fallbackDelayDays: 7,
      now: openedDay2,
    });
    assert.equal(accWrap?.getTime(), t0.getTime() + 7 * DAY);
  });
});
