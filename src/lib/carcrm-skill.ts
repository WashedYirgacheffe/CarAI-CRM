/** 外部 Agent（WorkBuddy / Claude Code / Codex / OpenClaw / GPT 等）接入 carcrm CLI 的标准 SKILL.md */

export const CARCRM_VERSION = "1.0.0";

const DATA_SCOPE_LABEL: Record<string, string> = {
  ALL: "全公司数据",
  DEPARTMENT: "本部门及下级数据",
  DEPT_SUB: "本部门及下级数据",
  DEPT: "本部门数据",
  SELF: "仅本人数据",
};

export function formatDataScopeLabel(scope?: string | null): string {
  return (scope && DATA_SCOPE_LABEL[scope]) || "按角色数据范围";
}

export function formatTokenPolicyLabel(opts: { readonly?: boolean; allowOutward?: boolean; allowDelete?: boolean }): string {
  if (opts.readonly) return "仅只读查询与分析（禁止修改、外发与删除）";
  const parts = ["业务读写"];
  parts.push(opts.allowOutward ? "允许外发(需二次确认)" : "禁止对外发送");
  parts.push(opts.allowDelete ? "允许删除(需二次确认)" : "禁止删除数据");
  return parts.join(" · ");
}

export type CarcrmAgentPromptInput = {
  baseUrl: string;
  token: string;
  memberName?: string;
  memberEmail?: string;
  roleName?: string;
  dataScope?: string | null;
  readonly?: boolean;
  allowOutward?: boolean;
  allowDelete?: boolean;
};

/**
 * 生成“复制一句话给 AI 就能自动安装、登录、学会技能并连接好 carcrm CLI”的标准提示词。
 * 兼容 WorkBuddy、OpenClaw、Claude Code、Codex、Cursor、Antigravity 等各类外部 AI Agent（macOS / Linux / Windows）。
 */
export function buildCarcrmAgentPrompt(input: CarcrmAgentPromptInput): string {
  const url = input.baseUrl.replace(/\/+$/, "");
  const identityParts = [
    input.memberName ? `账号：${input.memberName}${input.memberEmail ? `（${input.memberEmail}）` : ""}` : "",
    input.roleName ? `角色：${input.roleName}` : "",
    input.dataScope ? `数据范围：${formatDataScopeLabel(input.dataScope)}` : "",
    `令牌策略：${formatTokenPolicyLabel(input)}`,
  ].filter(Boolean);

  return [
    `请帮我连接「车车外贸 CRM」（${url}）的 carcrm 命令行工具，并按顺序自动完成以下 4 步（根据我当前电脑系统选择对应命令）：`,
    `1. 安装 carcrm（需 Node.js 18+）：macOS/Linux 执行 \`curl -fsSL ${url}/api/cli/install.sh | sh\`；Windows PowerShell 执行 \`irm ${url}/api/cli/install.ps1 | iex\`（若安装后 PATH 未立即生效，可直接用 \`~/.local/bin/carcrm\` 或 \`%LOCALAPPDATA%\\carcrm\\carcrm.cmd\`）。`,
    `2. 登录授权：执行 \`carcrm login --url ${url} --token ${input.token}\`。`,
    `3. 安装并学习全部技能：执行 \`carcrm skill --install\`，并阅读生成的 SKILL.md（或读取 ${url}/api/cli/skill.md）了解全平台命令用法。`,
    `4. 验证连通：执行 \`carcrm me --json\` 和 \`carcrm context --json\`，然后向我汇报我的登录账号、角色权限与当前业务概况。`,
    identityParts.length ? `【本次分配身份】${identityParts.join("；")}。` : "",
    `【安全红线】对外发送邮件 / WhatsApp / 社媒私信回复、启动群发以及任何删除操作（客户、订单、线索、产品等）必须严格遵守 carcrm 服务端二次确认流程：先展示预览内容并等我明确同意后，才可使用 --confirm-token 执行，绝不可自行跳过确认。`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function resolveCliBaseUrl(req: { headers: { get(name: string): string | null }; url?: string }): string {
  const fromEnv = typeof process !== "undefined" ? process.env.APP_URL?.trim().replace(/\/+$/, "") : "";
  if (fromEnv && /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i.test(fromEnv)) return fromEnv;
  const rawProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() || "https";
  const proto = rawProto === "http" ? "http" : "https";
  const rawHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || req.headers.get("host")?.trim() || "";
  // 严格白名单校验域名与端口，防止 Host 头注入命令到 install.sh / install.ps1
  if (rawHost && /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(rawHost)) {
    return `${proto}://${rawHost}`.replace(/\/+$/, "");
  }
  if (req.url) {
    try {
      const u = new URL(req.url);
      if ((u.protocol === "http:" || u.protocol === "https:") && /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(u.host)) {
        return u.origin;
      }
    } catch {}
  }
  return "https://crm.caraicrm.com";
}

export function buildCarcrmSkillMd(baseUrl = "https://crm.caraicrm.com") {
  return `---
name: carcrm
description: 使用 carcrm CLI 全面操作「车车外贸 CRM」：管理客户（含 S/A/B/C/D 评级、头像上传、公海领取/转移）、线索询盘（入池条件配置、批量管理、转客户）、商机、报价单、销售订单、出运物流、回款、产品库、日程待办、邮件、WhatsApp、社媒私信、客户文件、外贸单据、审批、业绩统计与 AI 记忆。高风险操作（对外发送消息与删除数据）强制执行二次确认流程。
---

# 车车外贸 CRM — carcrm CLI 技能指南

你可以通过本地命令行 \`carcrm\`（非交互终端自动输出结构化 JSON，也可显式加 \`--json\`）管理车车外贸 CRM 的全部业务功能。

## 1. 环境检查与登录

首先验证 CLI 是否可用与当前登录身份：

\`\`\`bash
carcrm me --json
\`\`\`

如果未安装，可让用户按环境执行一键免翻墙安装（需 Node.js 18+）：
- macOS / Linux：\`curl -fsSL ${baseUrl}/api/cli/install.sh | sh\`
- Windows PowerShell：\`irm ${baseUrl}/api/cli/install.ps1 | iex\`
- NPM：\`npm i -g carcrm\`（或 \`npx carcrm\`）

如果未登录，请引导用户前往 CRM 网页端「设置 → CLI 与 Agent 接入」（\`${baseUrl}/settings/api-keys\`）生成访问令牌（\`cc_pat_...\`），然后执行：

\`\`\`bash
carcrm login --url ${baseUrl} --token <cc_pat_...>
\`\`\`

也支持环境变量：\`CARCRM_URL\` 和 \`CARCRM_TOKEN\`。

---

## 2. 铁律：高风险操作强制二次确认（绝不可绕过）

以下两类操作在服务端强制启用 **HMAC 签名二次确认**：
1. **对外发送**：发邮件（\`mail send\`）、发 WhatsApp（\`wa send\` / \`wa send-quote\` / \`wa send-product\` / \`wa send-form\` / \`wa send-file\`）、回复社媒私信（\`inbox reply\`）、启动或向进行中的营销序列加人（\`marketing status --active true\` / \`marketing enroll\`）。
2. **不可逆删除**：删除客户、联系人、线索（含批量删除）、商机、报价单、订单、产品、日程、文件。

**标准二步执行协议（Agent 必须严格遵守）：**
1. **第一步（获取预演与 confirmToken）**：先不带 \`--confirm-token\` 执行命令。服务端不会执行操作，而是返回退出码 \`4\` 和 JSON：
   \`{ "ok": false, "needsConfirmation": true, "risk": "outward"|"danger", "preview": { "title": "...", "fields": [...] }, "confirmToken": "cc_cfm_..." }\`
2. **第二步（向人类汇报并等待明确确认）**：把 \`preview.title\` 和关键内容（收件人、主题、正文或将被删除的实体）清晰展示给用户，询问「确认执行吗？」。
3. **第三步（经用户确认后执行）**：用户同意后，使用**完全相同的参数**加上 \`--confirm-token <cc_cfm_...>\` 重新执行即可生效（\`confirmToken\` 5 分钟内有效，且与参数绑定，不可篡改）。

对任何普通写操作，也可主动加 \`--dry-run\` 先预览变更内容。

---

## 3. 常用命令速查（覆盖全平台）

### 账号、全局字典与综合搜索
\`\`\`bash
carcrm me --json                              # 当前用户、角色、权限、令牌安全策略
carcrm context --json                         # 企业配置、客户状态/分组、商机阶段、成员名单、入池规则摘要
carcrm search "Acme" --json                   # 跨客户、联系人、同事、WhatsApp 会话搜索
carcrm capabilities --json                    # 查看服务端开放的全部 query 与 action 列表
\`\`\`

### 客户、SABCD 等级、头像与公海
\`\`\`bash
carcrm customers list --query "auto" --grade A --country US --limit 20 --json
carcrm customers list --in-pool --json        # 查看公海客户
carcrm customers get <customerId> --json      # 客户完整档案、联系人、跟进、报价、邮件、WhatsApp
carcrm customers duplicates --name "Acme" --email "a@acme.com" --json
carcrm customers create --name "Acme Motors" --country US --grade A --contact-name "John" --contact-email "john@acme.com" --remark "展会名片" --json
carcrm customers update <customerId> --website "https://acme.com" --star 4 --add-tags "VIP,汽配" --json
carcrm customers grade <customerId> --grade S --star 5 --json
carcrm customers avatar <customerId> --file ./logo.png --json   # 上传本地多格式图片设为客户头像
carcrm customers avatar <customerId> --preset sky --json        # 使用预设头像风格
carcrm customers followup <customerId> --method WHATSAPP --content "已发报价单，对方下周确认" --json
carcrm customers claim <id1,id2> --json                         # 从公海领取客户
carcrm customers transfer <id1,id2> --to "张三" --json          # 转移客户
carcrm customers release <id1,id2> --reason "长期无回复" --json  # 放入公海
carcrm customers research --customer-id <customerId> --json     # 触发 AI 穿透背调
carcrm customers delete <customerId> --json                     # 删除客户（需二次确认）
carcrm contacts save --customer-id <cid> --name "Alice" --email "a@b.com" --whatsapp "+123456" --primary --json
carcrm contacts delete <contactId> --json                       # 删除联系人（需二次确认）
\`\`\`

### 线索 / 询盘（含入池条件与批量管理）
\`\`\`bash
carcrm leads list --status NEW --unassigned --days 7 --json
carcrm leads create --company "Nordic Parts" --contact "Erik" --email "erik@nordic.se" --country SE --source "展会" --inquiry "Need 500pcs FOB" --json
carcrm leads update <leadId> --products "刹车片" --country DE --json
carcrm leads status <leadId> --status CONTACTED --json
carcrm leads convert <leadId> --customer-name "Nordic Parts AB" --with-opportunity --amount 12000 --currency USD --json
carcrm leads claim <id1,id2> --json                             # 批量领取待分配线索
carcrm leads assign <id1,id2> --to "李四" --json                # 批量分配
carcrm leads unassign <id1,id2> --json                          # 批量退回待分配池
carcrm leads batch-status <id1,id2> --status INVALID --reason "广告推销" --json
carcrm leads batch-convert <id1,id2> --with-opportunity --json  # 批量转客户
carcrm leads batch-meta <id1,id2> --source "官网询盘" --country US --json
carcrm leads batch-delete <id1,id2> --json                      # 批量删除（需二次确认）
carcrm leads rules --json                                       # 查看当前线索入池范围与条件
carcrm leads rules-set --mail-enabled true --exclude-free-mail true --mail-intents "inquiry,quotation" --include-keywords "quote,MOQ" --exclude-keywords "spam,unsubscribe" --json
carcrm leads rescan --days 14 --json                            # 按当前规则补扫近 14 天邮件
\`\`\`

### 商机、报价单、订单、物流、回款与产品
\`\`\`bash
carcrm opps list --stage open --json
carcrm opps create --customer-id <cid> --name "2026 Q2 采购" --amount 50000 --currency USD --stage "初步接洽" --json
carcrm opps move <oppId> --stage "方案报价" --json
carcrm quotes list --customer-id <cid> --json
carcrm quotes get <quotationId> --json
carcrm quotes create --customer-id <cid> --currency USD --trade-term FOB --port Ningbo --items '[{"productId":"<pid>","quantity":100}]' --json
carcrm quotes status <quotationId> --status SENT --json
carcrm orders list --unpaid --json
carcrm orders get <orderId> --json
carcrm orders status <orderId> --status PRODUCING --json
carcrm payments list --order-id <oid> --json
carcrm payments add --order-id <oid> --amount 15000 --received-at 2026-12-23 --method "T/T" --json
carcrm shipments list --order-id <oid> --json
carcrm shipments save --order-id <oid> --mode sea --bl-no "MSCU123456" --etd 2026-12-28 --eta 2027-01-20 --json
carcrm shipments status <shipmentId> --status DEPARTED --note "已开船" --json
carcrm products list --query "灯" --json
carcrm products create --sku "LED-001" --name "车灯总成" --price 45 --currency USD --unit pcs --moq 50 --json
carcrm products update <productId> --price 42 --json
\`\`\`

### 邮件、WhatsApp、社媒私信、营销、日程、文件、单据、审批、统计与记忆
\`\`\`bash
carcrm mail list --unread --days 7 --json
carcrm mail read <mailId> --json
carcrm mail send --to "buyer@acme.com" --subject "Quotation" --text "Hello..." --json   # 需二次确认
carcrm mail done <mailId> --json
carcrm wa chats --unread --json
carcrm wa read <chatId> --limit 30 --json
carcrm wa send <chatId> --text "Hi John, quotation attached." --json                    # 需二次确认
carcrm wa send-quote <chatId> --quotation-id <qid> --json                               # 需二次确认
carcrm wa send-product <chatId> --product-id <pid> --with-price --json                  # 需二次确认
carcrm inbox list --unread --json
carcrm inbox reply <threadId> --text "Thanks for reaching out!" --translate --json      # 需二次确认
carcrm marketing list --json
carcrm tasks list --when today --json
carcrm tasks create --title "跟进 Acme 样品反馈" --when tomorrow --customer-id <cid> --json
carcrm tasks done <taskId> --json
carcrm tasks snooze <taskId> --preset next_monday --json
carcrm files list --customer-id <cid> --json
carcrm files upload ./PI.pdf --customer-id <cid> --category PI --json
carcrm files read --file-id <fid> --json
carcrm docs list --json
carcrm approvals list --status PENDING --json
carcrm approvals review <approvalId> --approve true --note "同意" --json
carcrm metrics query --metric deal_amount --by owner --range month --json
carcrm metrics team --range month --json
carcrm memory list --query "付款" --json
carcrm memory add --kind fact --scope customer --customer-id <cid> --title "只接受 30% 定金 + 见提单复印件付尾款" --json
carcrm profile avatar --file ./me.jpg --json
\`\`\`

### 批量顺序执行与万能调用
- 批量任务（如一次添加多位名片客户）：\`carcrm batch --file batch.json --json\`（JSON 数组元素格式 \`{ "action": "create_customer", "params": {...} }\`）。
- 任意能力直调：\`carcrm query <queryName> --json-params '{...}'\` / \`carcrm action <actionKind> --json-params '{...}'\`。

## 4. 推荐 Agent 工作流
1. **接手前先摸底**：先跑 \`carcrm context --json\` 掌握企业自定义的状态名、分组名、商机阶段和成员名单，避免填错枚举值。
2. **建客户前先查重**：先 \`carcrm customers duplicates\` 或 \`carcrm search\`，避免撞单；建档后建议根据客户体量调用 \`carcrm customers grade\` 评定 S/A/B/C/D。
3. **退出码含义**：\`0\` 成功、\`2\` 参数或业务校验错误、\`3\` 鉴权/权限不足、\`4\` 高风险操作等待二次确认（读取 \`confirmToken\`）、\`5\` 网络或服务器异常。
`;
}
