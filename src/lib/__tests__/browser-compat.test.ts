import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";
import { BROWSER_COMPAT_SCRIPT } from "../browser-compat";
import { timezoneDiffHours, timezoneOffsetMinutes } from "../timezone";

describe("BROWSER_COMPAT_SCRIPT", () => {
  it("contains only ES5 syntax (no const/let/arrow/template literals) and parses cleanly", () => {
    assert.doesNotMatch(BROWSER_COMPAT_SCRIPT, /\b(const|let)\s+/);
    assert.doesNotMatch(BROWSER_COMPAT_SCRIPT, /=>/);
    assert.doesNotMatch(BROWSER_COMPAT_SCRIPT, /`/);
    assert.doesNotThrow(() => new vm.Script(BROWSER_COMPAT_SCRIPT));
  });

  it("renders compatibility guidance overlay for IE11", () => {
    const appended: { id?: string; innerHTML?: string; style?: { cssText?: string } }[] = [];
    const doc = {
      documentMode: 11,
      readyState: "complete",
      body: {
        appendChild(el: { id?: string; innerHTML?: string }) {
          appended.push(el);
        },
      },
      getElementById() {
        return null;
      },
      createElement() {
        return { id: "", innerHTML: "", style: { cssText: "" } };
      },
    };
    const sandbox = {
      window: {} as Record<string, unknown>,
      document: doc,
      navigator: { userAgent: "Mozilla/5.0 (Windows NT 6.1; WOW64; Trident/7.0; rv:11.0) like Gecko" },
    };
    sandbox.window = sandbox;

    vm.runInNewContext(BROWSER_COMPAT_SCRIPT, sandbox);

    assert.equal(appended.length, 1);
    assert.equal(appended[0].id, "cc-compat-wall");
    assert.match(appended[0].innerHTML ?? "", /极速模式/);
    assert.match(appended[0].innerHTML ?? "", /Windows 7/);
  });

  it("installs missing ES2021-ES2023 polyfills on legacy Safari/Chrome without touching modern ones", () => {
    const ctx = vm.createContext({
      document: { documentMode: undefined, readyState: "complete" },
      navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/15.0 Safari/605.1.15" },
      CSS: { supports: () => true },
      fetch: () => Promise.resolve(),
      crypto: {
        getRandomValues: (arr: Uint8Array) => {
          for (let i = 0; i < arr.length; i++) arr[i] = (i * 17 + 3) & 0xff;
          return arr;
        },
      },
      setTimeout,
    });
    vm.runInContext(
      `
      window = this;
      delete Array.prototype.at;
      delete String.prototype.at;
      delete Array.prototype.findLast;
      delete Array.prototype.findLastIndex;
      delete Array.prototype.toSorted;
      delete Array.prototype.toReversed;
      delete Array.prototype.toSpliced;
      delete Object.hasOwn;
      delete String.prototype.replaceAll;
      structuredClone = undefined;
    `,
      ctx,
    );

    vm.runInContext(BROWSER_COMPAT_SCRIPT, ctx);

    const res = vm.runInContext(
      `({
        arrAt: [10, 20, 30].at(-1),
        strAt: "abc".at(-1),
        findLast: [1, 2, 3, 2].findLast(function (x) { return x === 2; }),
        findLastIdx: [1, 2, 3, 2].findLastIndex(function (x) { return x === 2; }),
        sorted: [3, 1, 2].toSorted(),
        reversed: [1, 2, 3].toReversed(),
        spliced: [1, 2, 3].toSpliced(1, 1, 9),
        hasOwn: Object.hasOwn({ a: 1 }, "a") && !Object.hasOwn({ a: 1 }, "toString"),
        replaceAll: "a-b-c".replaceAll("-", "_"),
        cloned: structuredClone({ x: [1, 2] }),
        uuid: crypto.randomUUID(),
      })`,
      ctx,
    );

    assert.equal(res.arrAt, 30);
    assert.equal(res.strAt, "c");
    assert.equal(res.findLast, 2);
    assert.equal(res.findLastIdx, 3);
    assert.deepEqual([...res.sorted], [1, 2, 3]);
    assert.deepEqual([...res.reversed], [3, 2, 1]);
    assert.deepEqual([...res.spliced], [1, 9, 3]);
    assert.equal(res.hasOwn, true);
    assert.equal(res.replaceAll, "a_b_c");
    assert.deepEqual(JSON.parse(JSON.stringify(res.cloned)), { x: [1, 2] });
    assert.match(res.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("timezoneOffsetMinutes fallback (Safari 14.1-15.3 compatibility)", () => {
  it("computes accurate offsets including half-hour zones natively and under RangeError fallback", () => {
    const sample = new Date("2026-01-15T12:00:00Z");
    assert.equal(timezoneOffsetMinutes("Asia/Shanghai", sample), 480);
    assert.equal(timezoneOffsetMinutes("Asia/Kolkata", sample), 330);
    assert.equal(timezoneOffsetMinutes("UTC", sample), 0);
    assert.equal(timezoneDiffHours("Asia/Shanghai", "UTC", sample), 8);

    // 模拟 Safari 14.1–15.3 对 timeZoneName: "longOffset" 抛 RangeError
    const OrigDTF = Intl.DateTimeFormat;
    const MockDTF = function (this: unknown, locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
      if (options?.timeZoneName === "longOffset") {
        throw new RangeError("Value longOffset out of range");
      }
      return new OrigDTF(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;

    Intl.DateTimeFormat = MockDTF;
    try {
      assert.equal(timezoneOffsetMinutes("Asia/Shanghai", sample), 480);
      assert.equal(timezoneOffsetMinutes("Asia/Kolkata", sample), 330);
      assert.equal(timezoneOffsetMinutes("America/New_York", sample), -300);
      assert.equal(timezoneDiffHours("Asia/Kolkata", "Asia/Shanghai", sample), -2.5);
    } finally {
      Intl.DateTimeFormat = OrigDTF;
    }
  });
});
