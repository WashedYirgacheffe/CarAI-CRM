#!/usr/bin/env bash
set -euo pipefail
# 双击即可一键安装/更新并启动「车车微信AI副驾.app」（自动装入 /Applications，后续可直接 Spotlight 搜索启动）
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_INSTALLED="/Applications/车车微信AI副驾.app"

if [[ -d "$APP_INSTALLED" && "${1:-}" != "--rebuild" ]]; then
  echo "▶ 正在启动 $APP_INSTALLED..."
  open "$APP_INSTALLED"
else
  "$SCRIPT_DIR/mac/scripts/build-app.sh" --install --open
fi
