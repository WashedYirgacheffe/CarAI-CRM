#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MAC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$MAC_DIR/../.." && pwd)"
APP_NAME="车车微信AI副驾"
BIN_NAME="CheCheWeChatCopilot"
BUNDLE_ID="com.caraicrm.wechat-copilot"
VERSION="0.3.0"

BUILD_CONFIG="release"
OPEN_AFTER=0
INSTALL_TO_APPS=0

for arg in "$@"; do
  case "$arg" in
    --debug) BUILD_CONFIG="debug" ;;
    --open) OPEN_AFTER=1 ;;
    --install) INSTALL_TO_APPS=1 ;;
  esac
done

cd "$MAC_DIR"
echo "▶ Building $BIN_NAME ($BUILD_CONFIG)..."
swift build -c "$BUILD_CONFIG" --product "$BIN_NAME"

BIN_PATH="$MAC_DIR/.build/$BUILD_CONFIG/$BIN_NAME"
if [[ ! -f "$BIN_PATH" ]]; then
  echo "✖ Build succeeded but binary not found at $BIN_PATH"
  exit 1
fi

APP_DIR="$MAC_DIR/dist/$APP_NAME.app"
CONTENTS="$APP_DIR/Contents"
MACOS_DIR="$CONTENTS/MacOS"
RES_DIR="$CONTENTS/Resources"

rm -rf "$APP_DIR"
mkdir -p "$MACOS_DIR" "$RES_DIR"
cp "$BIN_PATH" "$MACOS_DIR/$BIN_NAME"
chmod +x "$MACOS_DIR/$BIN_NAME"

# 直接复用车车外贸 CRM 官方图标素材（public/brand/icon-512.png & desktop/build/icon.icns）
BRAND_PNG="$REPO_ROOT/public/brand/icon-512.png"
DESKTOP_ICNS="$REPO_ROOT/desktop/build/icon.icns"

if [[ -f "$BRAND_PNG" ]]; then
  cp "$BRAND_PNG" "$RES_DIR/carai-mark.png"
fi

if [[ -f "$DESKTOP_ICNS" ]]; then
  echo "▶ Copying official CarAI AppIcon.icns..."
  cp "$DESKTOP_ICNS" "$RES_DIR/AppIcon.icns"
elif [[ -f "$SCRIPT_DIR/make-icon.swift" ]]; then
  echo "▶ Generating AppIcon.icns..."
  swift "$SCRIPT_DIR/make-icon.swift" "$RES_DIR/AppIcon.icns"
fi

cat > "$CONTENTS/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>$BIN_NAME</string>
  <key>CFBundleIdentifier</key>
  <string>$BUNDLE_ID</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>$APP_NAME</string>
  <key>CFBundleDisplayName</key>
  <string>$APP_NAME</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>$VERSION</string>
  <key>CFBundleVersion</key>
  <string>3</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSScreenCaptureUsageDescription</key>
  <string>车车微信 AI 副驾需要屏幕录制权限以只读识别微信聊天窗口的实时上下文（仅在本地 OCR，不上传截图）。</string>
  <key>NSAccessibilityUsageDescription</key>
  <string>车车微信 AI 副驾需要辅助功能权限以跟随微信窗口贴边停靠，并将你选中的 AI 回复一键填入微信输入框。</string>
</dict>
</plist>
EOF

echo "▶ Signing $APP_DIR..."
codesign --force --deep --sign - "$APP_DIR"

TARGET_APP="$APP_DIR"
if [[ "$INSTALL_TO_APPS" -eq 1 ]]; then
  echo "▶ Installing to /Applications/$APP_NAME.app..."
  pkill -x "$BIN_NAME" 2>/dev/null || true
  sleep 0.3
  rm -rf "/Applications/$APP_NAME.app"
  cp -R "$APP_DIR" "/Applications/$APP_NAME.app"
  TARGET_APP="/Applications/$APP_NAME.app"
fi

echo "✔ Ready: $TARGET_APP"

if [[ "$OPEN_AFTER" -eq 1 ]]; then
  pkill -x "$BIN_NAME" 2>/dev/null || true
  sleep 0.25
  open "$TARGET_APP"
fi
