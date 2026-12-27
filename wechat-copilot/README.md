# 车车微信 AI 副驾（WeChat Copilot）

面向 **车车外贸 CRM** 的独立微信贴边 AI 副驾子项目（先期支持 **macOS 原生 Swift 版**，后续可扩展 Windows 端）。

在 Mac 微信窗口右侧自动磁吸一个轻量级悬浮侧栏：
- **零侵入、零封号风险**：不注入微信进程、不改动微信文件、不自动代发消息；
- **实时上下文感知（适配微信 Mac 4.x / 3.x）**：基于 `ScreenCaptureKit` 单窗口捕获 + 本地 `Apple Vision OCR` + 微信绿气泡像素色识别，自动区分客户/我方、合并多行气泡并过滤时间分隔条；
- **深度联动车车外贸 CRM**：自动按微信好友/备注名匹配 CRM 客户档案，实时结合近期报价单、订单、物流、AI 记忆与在售产品库（严格按账号权限过滤、绝不泄露成本价），一次给出 **3 条差异化回复建议（外文自动附带简体中文对照）**；
- **一键应用到聊天**：原生 `NSPanel(.nonactivatingPanel)` 不抢微信焦点，点击卡片（或 `⌘1 / ⌘2 / ⌘3`）自动聚焦微信输入框并粘贴，核对后直接回车发送。

---

## 目录结构

```text
wechat-copilot/
├── README.md
└── mac/                                   # macOS 原生 SwiftPM 工程（macOS 14+，零第三方依赖）
    ├── Package.swift
    ├── scripts/
    │   ├── build-app.sh                   # 构建并打包为 dist/车车微信AI副驾.app
    │   └── dev.sh                         # 调试构建并立即启动
    └── Sources/
        ├── CheCheWeChatCopilotCore/       # 核心纯逻辑（模型、OCR 气泡解析、贴边布局、双模式 AI 客户端、钥匙串）
        ├── CheCheWeChatCopilot/           # 窗口跟踪、ScreenCaptureKit+Vision、一键填入、SwiftUI 悬浮窗与菜单栏
        └── CheCheWeChatCopilotSelfTest/   # 零依赖核心逻辑自测程序（免装完整 Xcode 也可直接运行）
```

CRM 服务端配套接口位于主项目：
- `POST /api/wechat/copilot/suggest` — 基于聊天上下文与 CRM 客户/报价/订单/物流/产品库生成 3 条回复建议
- `POST /api/wechat/copilot/archive` — 将当前微信上下文一键归档同步至 CRM 微信会话

---

## 快速启动（macOS 14+）

### 1. 一键安装并启动（推荐）
在项目根目录运行：
```bash
pnpm copilot:mac
```
或直接双击 [启动车车微信AI副驾.command](file:///Users/kunluo/project/车车外贸CRM/wechat-copilot/启动车车微信AI副驾.command)。
脚本会自动编译并安装到 **`/Applications/车车微信AI副驾.app`**，以后可直接用 Spotlight (`⌘Space`) 搜索「车车微信AI副驾」启动，也可在菜单栏或设置中开启 **开机自动启动**。

### 2. 配置车车 CRM 连接
1. 打开车车外贸 CRM 网页端 → **设置 → CLI 与 Agent 接入** → 生成个人访问令牌（`cc_pat_...`）。
2. 点击插件右上角齿轮（或菜单栏 ✨ → 偏好设置）：
   - **CRM 地址**：填 `http://localhost:3000`（本地开发）或你的线上地址（如 `https://crm.caraicrm.com`）
   - **访问令牌**：粘贴 `cc_pat_...`（安全保存在 macOS Keychain 中）
   - 点击 **测试连接** 验证通过即可。
3. 如暂未连接 CRM，也可在设置中切换为 **直连大模型接口（OpenAI / DeepSeek 兼容）** 独立体验。

### 3. 授予 2 项 macOS 隐私权限
首次打开插件后，在顶部引导卡片点 **去授权**：
1. **屏幕录制与系统音频**：允许本地只读截取微信单窗进行 Apple Vision OCR（截图全程留在内存，绝不上传）。
2. **辅助功能（Accessibility）**：允许平滑跟随微信拖拽缩放，并在点击建议后自动聚焦微信输入框粘贴。

> 提示：即便暂未授予录屏权限，也可点击会话栏的「剪贴板图标」一键导入复制的微信聊天记录生成回复。

---

## 常用快捷键（聚焦悬浮窗时）

| 快捷键 | 动作 |
|---|---|
| `⌘1` / `⌘2` / `⌘3` | 一键将第 1 / 2 / 3 条 AI 建议填入微信输入框 |
| `⌘R` | 强制重新识别当前微信聊天并刷新 AI 建议 |
| 底部输入框 + `Enter` | 输入中文要点（如「MOQ 500，交期 15 天，可打样」），实时扩写成地道外贸回复 |

---

## 运行测试

```bash
# Swift 核心逻辑自测（仅需 Command Line Tools，无需完整 Xcode）
cd wechat-copilot/mac && swift run CheCheWeChatCopilotSelfTest

# CRM 服务端单元测试
cd ../.. && pnpm test
```
