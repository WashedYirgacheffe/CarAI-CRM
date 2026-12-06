/**
 * 首屏浏览器兼容性检测 + 按需轻量 Runtime Polyfill（严格纯 ES5 语法，保证 IE11 / 旧 Safari 不报语法错）。
 *
 * 1. 现代浏览器（Chrome 111+ / Safari 16.4+ / Firefox 115+）：
 *    所有特性检测均瞬间跳过，零性能开销、零行为改动。
 * 2. 旧版现代内核（Win7 Chrome 109 / Edge 109 / macOS 10.15~12 Safari 14.1~16.3）：
 *    按需补齐 Array.at / findLastIndex / toSorted / toReversed / Object.hasOwn /
 *    structuredClone / AbortSignal.timeout / crypto.randomUUID，避免运行时白屏。
 * 3. IE11 或缺失 Promise/fetch/Proxy/CSS变量的超老浏览器：
 *    直接渲染纯内联样式的中文引导页（引导切换双核极速模式、升级浏览器或下载旧版 macOS 桌面客户端）。
 */

export const BROWSER_COMPAT_SCRIPT = `(function () {
  var w = window;
  var d = document;
  var ua = (navigator && navigator.userAgent) || "";

  // 1) 检测真 IE 或缺少现代 Web 基础能力的极旧浏览器
  var isIE = !!d.documentMode || /MSIE |Trident\\//i.test(ua);
  var missingCore =
    typeof Promise === "undefined" ||
    typeof fetch === "undefined" ||
    typeof Proxy === "undefined" ||
    typeof Symbol === "undefined" ||
    !w.CSS ||
    typeof w.CSS.supports !== "function" ||
    !w.CSS.supports("color", "var(--a)");

  if (isIE || missingCore) {
    var renderOverlay = function () {
      if (d.getElementById("cc-compat-wall")) return;
      var root = d.body || d.documentElement;
      if (!root) return;
      var isMac = /Macintosh|Mac OS X/i.test(ua);
      var box = d.createElement("div");
      box.id = "cc-compat-wall";
      box.style.cssText =
        "position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483647;background:#fbfbfa;color:#151514;" +
        "font-family:-apple-system,BlinkMacSystemFont,'Microsoft YaHei','PingFang SC',sans-serif;" +
        "overflow:auto;padding:40px 20px;box-sizing:border-box;text-align:left;";

      var macBtns = isMac
        ? '<a href="/api/desktop/download?arch=x64-legacy" style="display:inline-block;margin:0 10px 10px 0;padding:10px 18px;border-radius:999px;background:#0063d1;color:#fff;text-decoration:none;font-size:14px;font-weight:600;">下载 macOS 10.15-12 兼容版 (Intel)</a>' +
          '<a href="/api/desktop/download?arch=arm64-legacy" style="display:inline-block;margin:0 10px 10px 0;padding:10px 18px;border-radius:999px;background:#e8f1fd;color:#0063d1;text-decoration:none;font-size:14px;font-weight:600;">下载 macOS 10.15-12 兼容版 (M 芯片)</a>'
        : "";

      box.innerHTML =
        '<div style="max-width:620px;margin:32px auto;background:#ffffff;border:1px solid #e5e5e0;border-radius:16px;padding:32px;box-shadow:0 12px 32px rgba(0,0,0,0.08);">' +
        '<div style="font-size:13px;font-weight:600;color:#0063d1;margin-bottom:8px;">车车外贸 CRM · 浏览器兼容提示</div>' +
        '<h1 style="margin:0 0 12px;font-size:22px;line-height:1.35;color:#151514;">当前浏览器内核版本过低，无法正常显示页面</h1>' +
        '<p style="margin:0 0 18px;font-size:14px;line-height:1.7;color:#5c5c58;">' +
        '您当前使用的是 IE 兼容内核或过旧的浏览器版本。为保证 AI 助理、报价单据与多渠道沟通正常使用，请按以下方式快速处理：</p>' +
        '<ol style="margin:0 0 22px;padding-left:20px;font-size:14px;line-height:1.85;color:#2a2a28;">' +
        '<li><strong>360 / QQ / 搜狗 / 猎豹等双核浏览器：</strong>点击地址栏右侧的「e」图标，切换为 <strong>极速模式（闪电图标）</strong> 后刷新页面即可。</li>' +
        '<li><strong>Windows 7 用户：</strong>请使用 <strong>Chrome 109 / Edge 109 / 360 极速浏览器</strong> 访问网页版（已做专项兼容优化）。</li>' +
        '<li><strong>旧版 macOS（10.15 – 12）用户：</strong>可直接下载安装下方「macOS 10.15–12 兼容版桌面客户端」，自带现代内核，无需升级系统。</li>' +
        "</ol>" +
        '<div style="margin-bottom:14px;">' +
        macBtns +
        '<a href="https://www.google.cn/chrome/" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin:0 10px 10px 0;padding:10px 18px;border-radius:999px;background:#151514;color:#fff;text-decoration:none;font-size:14px;font-weight:600;">下载 Chrome 浏览器</a>' +
        '<a href="https://www.microsoft.com/zh-cn/edge/download" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin:0 10px 10px 0;padding:10px 18px;border-radius:999px;background:#f3f3f0;color:#151514;text-decoration:none;font-size:14px;font-weight:600;">下载 Edge 浏览器</a>' +
        "</div>" +
        '<a href="javascript:void(0)" id="cc-compat-dismiss" style="font-size:12px;color:#82827d;text-decoration:underline;">仍要尝试继续访问</a>' +
        "</div>";

      root.appendChild(box);
      var btn = d.getElementById("cc-compat-dismiss");
      if (btn) {
        btn.onclick = function () {
          if (box.parentNode) box.parentNode.removeChild(box);
        };
      }
    };

    if (d.readyState === "loading") {
      if (d.addEventListener) d.addEventListener("DOMContentLoaded", renderOverlay);
      else w.attachEvent && w.attachEvent("onload", renderOverlay);
    } else {
      renderOverlay();
    }
    return;
  }

  // 2) 针对 Chrome 90-109 / Safari 14.1-16.3 的按需轻量 Polyfill（现代浏览器全部跳过）
  if (!Array.prototype.at) {
    Object.defineProperty(Array.prototype, "at", {
      value: function (n) {
        var len = this.length >>> 0;
        var k = Math.trunc ? Math.trunc(Number(n) || 0) : parseInt(n, 10) || 0;
        if (k < 0) k += len;
        if (k < 0 || k >= len) return undefined;
        return this[k];
      },
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }

  if (!String.prototype.at) {
    Object.defineProperty(String.prototype, "at", {
      value: function (n) {
        var s = String(this);
        var len = s.length;
        var k = Math.trunc ? Math.trunc(Number(n) || 0) : parseInt(n, 10) || 0;
        if (k < 0) k += len;
        if (k < 0 || k >= len) return undefined;
        return s.charAt(k);
      },
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }

  if (!Array.prototype.findLast) {
    Object.defineProperty(Array.prototype, "findLast", {
      value: function (fn, thisArg) {
        var len = this.length >>> 0;
        for (var i = len - 1; i >= 0; i--) {
          if (fn.call(thisArg, this[i], i, this)) return this[i];
        }
        return undefined;
      },
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }

  if (!Array.prototype.findLastIndex) {
    Object.defineProperty(Array.prototype, "findLastIndex", {
      value: function (fn, thisArg) {
        var len = this.length >>> 0;
        for (var i = len - 1; i >= 0; i--) {
          if (fn.call(thisArg, this[i], i, this)) return i;
        }
        return -1;
      },
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }

  if (!Array.prototype.toSorted) {
    Object.defineProperty(Array.prototype, "toSorted", {
      value: function (compareFn) {
        return Array.prototype.slice.call(this).sort(compareFn);
      },
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }

  if (!Array.prototype.toReversed) {
    Object.defineProperty(Array.prototype, "toReversed", {
      value: function () {
        return Array.prototype.slice.call(this).reverse();
      },
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }

  if (!Array.prototype.toSpliced) {
    Object.defineProperty(Array.prototype, "toSpliced", {
      value: function () {
        var copy = Array.prototype.slice.call(this);
        Array.prototype.splice.apply(copy, arguments);
        return copy;
      },
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }

  if (!Object.hasOwn) {
    Object.hasOwn = function (obj, prop) {
      return Object.prototype.hasOwnProperty.call(obj, prop);
    };
  }

  if (!String.prototype.replaceAll) {
    Object.defineProperty(String.prototype, "replaceAll", {
      value: function (search, replacement) {
        var s = String(this);
        if (search instanceof RegExp) {
          if (!search.global) throw new TypeError("replaceAll called with non-global RegExp");
          return s.replace(search, replacement);
        }
        return s.split(String(search)).join(String(replacement));
      },
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }

  if (typeof w.structuredClone !== "function") {
    w.structuredClone = function (val) {
      if (val === undefined) return undefined;
      return JSON.parse(JSON.stringify(val));
    };
  }

  if (typeof w.AbortSignal === "function" && typeof w.AbortSignal.timeout !== "function" && typeof w.AbortController === "function") {
    w.AbortSignal.timeout = function (ms) {
      var ctrl = new w.AbortController();
      setTimeout(function () {
        var err;
        try {
          err = new DOMException("The operation timed out.", "TimeoutError");
        } catch (e) {
          err = new Error("The operation timed out.");
          err.name = "TimeoutError";
        }
        ctrl.abort(err);
      }, ms);
      return ctrl.signal;
    };
  }

  if (w.crypto && typeof w.crypto.randomUUID !== "function" && typeof w.crypto.getRandomValues === "function") {
    w.crypto.randomUUID = function () {
      var bytes = new Uint8Array(16);
      w.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      var hex = [];
      for (var i = 0; i < 16; i++) {
        hex.push((bytes[i] + 0x100).toString(16).slice(1));
      }
      return hex.slice(0, 4).join("") + "-" + hex.slice(4, 6).join("") + "-" + hex.slice(6, 8).join("") + "-" + hex.slice(8, 10).join("") + "-" + hex.slice(10, 16).join("");
    };
  }
})();`;
