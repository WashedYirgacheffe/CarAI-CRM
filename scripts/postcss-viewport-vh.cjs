/**
 * PostCSS 插件：为所有 svh / dvh / lvh（及 svw / dvw / lvw）声明自动前置标准 vh / vw 回退。
 * 现代浏览器（Safari 15.4+ / Chrome 108+）仍使用后面的动态视口单位，
 * 老版本 Safari 14.1–15.3 与旧 Chromium 自动采用前置 vh/vw，避免页面高度塌陷。
 */
const RE_DYNAMIC_VP = /(\d*\.?\d+)(?:svh|dvh|lvh|svw|dvw|lvw)\b/gi;

module.exports = function postcssViewportVhFallback() {
  return {
    postcssPlugin: "postcss-viewport-vh-fallback",
    Declaration(decl) {
      if (!decl.value || !RE_DYNAMIC_VP.test(decl.value)) return;
      RE_DYNAMIC_VP.lastIndex = 0;
      const fallbackValue = decl.value.replace(RE_DYNAMIC_VP, (m, num) => {
        const unit = m.slice(-2).toLowerCase(); // vh 或 vw
        return `${num}${unit}`;
      });
      if (fallbackValue === decl.value) return;
      const prev = decl.prev();
      if (prev && prev.type === "decl" && prev.prop === decl.prop && prev.value === fallbackValue) return;
      decl.cloneBefore({ value: fallbackValue });
    },
  };
};

module.exports.postcss = true;
