import path from "node:path";

/** @type {import('postcss-load-config').Config} */
const config = {
  plugins: {
    "@tailwindcss/postcss": {},
    // 将 @layer 转换为等价选择器优先级规则，使 Safari 14.1–15.3 / Chrome < 99 完整解析全部 Tailwind 样式
    "@csstools/postcss-cascade-layers": {},
    // 为 svh / dvh / lvh 自动前置 vh 回退，现代浏览器仍使用动态视口单位
    [path.resolve(process.cwd(), "scripts/postcss-viewport-vh.cjs")]: {},
  },
};

export default config;
