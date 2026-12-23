import { CARCRM_VERSION, resolveCliBaseUrl } from "@/lib/carcrm-skill";

export function GET(req: Request) {
  const baseUrl = resolveCliBaseUrl(req);
  const script = `#!/bin/sh
set -eu

BASE_URL="${baseUrl}"
VERSION="${CARCRM_VERSION}"

say() { printf '%s\\n' "$*"; }
err() { printf '错误：%s\\n' "$*" >&2; exit 1; }

if ! command -v node >/dev/null 2>&1; then
  err "未检测到 Node.js（需要 Node.js >= 18）。请先安装 Node.js：https://nodejs.org/ 或国内镜像 https://npmmirror.com/mirrors/node/"
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 18 ]; then
  err "当前 Node.js 版本过低（v$(node -v)），需要 Node.js >= 18。"
fi

if [ -n "\${CARCRM_INSTALL_DIR:-}" ]; then
  INSTALL_DIR="$CARCRM_INSTALL_DIR"
elif [ -d "/usr/local/bin" ] && [ -w "/usr/local/bin" ]; then
  INSTALL_DIR="/usr/local/bin"
else
  INSTALL_DIR="$HOME/.local/bin"
fi

mkdir -p "$INSTALL_DIR"
TMP_FILE="$(mktemp "\${TMPDIR:-/tmp}/carcrm.XXXXXX")"
trap 'rm -f "$TMP_FILE"' EXIT

say "正在从 $BASE_URL 下载 carcrm v$VERSION ..."
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$BASE_URL/api/cli/bundle.mjs" -o "$TMP_FILE"
elif command -v wget >/dev/null 2>&1; then
  wget -qO "$TMP_FILE" "$BASE_URL/api/cli/bundle.mjs"
else
  err "未找到 curl 或 wget，无法下载。"
fi

FIRST_LINE="$(head -n 1 "$TMP_FILE" 2>/dev/null || true)"
case "$FIRST_LINE" in
  "#!/usr/bin/env node"*) ;;
  *) err "下载内容校验失败，请确认 $BASE_URL 服务可正常访问。" ;;
esac

chmod 0755 "$TMP_FILE"
mv -f "$TMP_FILE" "$INSTALL_DIR/carcrm"
trap - EXIT

say ""
say "✓ carcrm 已安装到：$INSTALL_DIR/carcrm"
"$INSTALL_DIR/carcrm" --version || true

case ":\${PATH:-}:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    say ""
    say "提示：$INSTALL_DIR 尚未加入 PATH，请执行以下命令（建议写入 ~/.zshrc 或 ~/.bashrc）："
    say "  export PATH=\\"$INSTALL_DIR:\\$PATH\\""
    ;;
esac

say ""
say "下一步："
say "  1. 前往 $BASE_URL/settings/api-keys 创建访问令牌（cc_pat_...）"
say "  2. 登录认证：carcrm login --url $BASE_URL --token <cc_pat_...>"
say "  3. 安装 Agent 技能（WorkBuddy / Claude Code / Codex）：carcrm skill --install"
`;

  return new Response(script, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=60",
    },
  });
}
