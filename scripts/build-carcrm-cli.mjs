// 把 carcrm CLI（packages/carcrm-cli/src/index.ts）打成零依赖单文件可执行程序：
// 1) packages/carcrm-cli/dist/carcrm.mjs（用于 npm 发布 / npx）
// 2) packages/carcrm-cli/SKILL.md（随 npm 包分发的 Agent 技能说明）
// 3) src/generated/carcrm-cli-bundle.ts（内嵌进 Next.js 服务端，供 /api/cli/bundle.mjs 免翻墙一键安装）
import { build } from "esbuild";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

const out = await build({
  entryPoints: [path.join(root, "packages/carcrm-cli/src/index.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  write: false,
  banner: { js: "#!/usr/bin/env node\n" },
  logLevel: "warning",
});

const code = out.outputFiles[0].text;
const distDir = path.join(root, "packages/carcrm-cli/dist");
mkdirSync(distDir, { recursive: true });
const distFile = path.join(distDir, "carcrm.mjs");
writeFileSync(distFile, code, "utf8");
try {
  chmodSync(distFile, 0o755);
} catch {}

// 同步生成随 npm 包分发的 SKILL.md（与服务端 /api/cli/skill.md 同源）
const skillOut = await build({
  entryPoints: [path.join(root, "src/lib/carcrm-skill.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  write: false,
  logLevel: "warning",
});
const skillMod = await import(`data:text/javascript;base64,${Buffer.from(skillOut.outputFiles[0].text).toString("base64")}`);
writeFileSync(path.join(root, "packages/carcrm-cli/SKILL.md"), skillMod.buildCarcrmSkillMd(), "utf8");

mkdirSync(path.join(root, "src/generated"), { recursive: true });
writeFileSync(
  path.join(root, "src/generated/carcrm-cli-bundle.ts"),
  `// 自动生成，勿改：scripts/build-carcrm-cli.mjs\nconst bundle: string = ${JSON.stringify(code)};\nexport default bundle;\n`,
  "utf8",
);

console.log(`carcrm CLI bundle: ${(code.length / 1024).toFixed(1)} KB`);
