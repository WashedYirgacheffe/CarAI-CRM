# carcrm — 车车外贸 CRM CLI

车车外贸 CRM 官方命令行客户端，支持人类在终端高效操作，也专为 WorkBuddy、Claude Code、Codex、OpenClaw 等外部 AI Agent 设计（自带 `SKILL.md` 与结构化 JSON 输出）。

## 安装

### 方式一：一键免翻墙安装（国内推荐）
- macOS / Linux：
  ```bash
  curl -fsSL https://crm.caraicrm.com/api/cli/install.sh | sh
  ```
- Windows PowerShell：
  ```powershell
  irm https://crm.caraicrm.com/api/cli/install.ps1 | iex
  ```

### 方式二：NPM 安装
```bash
npm i -g carcrm
# 或免装运行：
npx carcrm --help
```

## 登录与开始使用

1. 打开车车外贸 CRM「设置 → CLI 与 Agent 接入」生成访问令牌（`cc_pat_...`）。
2. 在终端执行：
   ```bash
   carcrm login --url https://crm.caraicrm.com --token cc_pat_你的令牌
   carcrm me
   ```
3. 为外部 AI Agent 安装技能文档：
   ```bash
   carcrm skill --install
   ```

## 安全说明

涉及**对外发送邮件 / WhatsApp / 社媒回复 / 启动群发**与**删除客户 / 订单 / 线索 / 产品等数据**时，服务端强制要求二次确认（5 分钟有效 HMAC 签名令牌）：
- 人工在终端操作时自动展示预览并提示输入 `yes` 确认。
- 外部 Agent 调用时返回退出码 `4`、预览内容与 `confirmToken`，需经用户确认后带 `--confirm-token <token>` 重新执行。
