"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Bot, Check, Copy, ShieldCheck, Trash2, TriangleAlert } from "@/components/icons";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CliPromptDialog, type CliPromptMemberOption } from "@/components/crm/cli-prompt-dialog";
import { runAction } from "@/hooks/use-action-form";
import { formatDateTime } from "@/lib/crm";
import { buildCarcrmAgentPrompt, formatDataScopeLabel } from "@/lib/carcrm-skill";
import { revokeApiTokenAction, toggleTenantCliAction, type CreatedApiTokenPayload } from "./actions";

export type ApiTokenRow = {
  id: string;
  name: string;
  prefix: string;
  ownerId: string;
  ownerName: string;
  ownerRoleName: string;
  readonly: boolean;
  allowOutward: boolean;
  allowDelete: boolean;
  expiresAt: string | null;
  expired: boolean;
  lastUsedAt: string | null;
  lastIp: string | null;
  revokedAt: string | null;
  createdAt: string;
};

function CopyBox({ code, label, highlight }: { code: string; label?: string; highlight?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      toast.success(label ? `已复制${label}` : "已复制");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("复制失败，请手动选中复制");
    }
  };
  return (
    <div
      className={
        highlight
          ? "group relative rounded-xl bg-brand-soft/45 p-3.5 pr-12 font-sans text-xs leading-relaxed text-foreground"
          : "group relative rounded-xl bg-muted/50 p-3 pr-11 font-mono text-xs leading-relaxed text-foreground"
      }
    >
      <pre className="overflow-x-auto whitespace-pre-wrap break-all font-inherit">{code}</pre>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        onClick={() => void copy()}
        aria-label="复制"
        className="absolute top-2 right-2"
      >
        {copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
      </Button>
    </div>
  );
}

export function ApiKeysClient({
  baseUrl,
  cliEnabled,
  canToggleCli,
  canManageAll,
  currentUserId,
  tz,
  assignableMembers,
  tokens,
}: {
  baseUrl: string;
  cliEnabled: boolean;
  canToggleCli: boolean;
  canManageAll: boolean;
  currentUserId: string;
  tz: string;
  assignableMembers: CliPromptMemberOption[];
  tokens: ApiTokenRow[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawGuide = searchParams.get("guide");
  const guideTab = rawGuide === "direct" || rawGuide === "npm" || rawGuide === "agent" ? rawGuide : "prompt";
  const setGuideTab = (nextGuide: string) => {
    const next = new URLSearchParams(searchParams.toString());
    if (nextGuide === "prompt") next.delete("guide");
    else next.set("guide", nextGuide);
    const qs = next.toString();
    router.replace(qs ? `/settings/api-keys?${qs}` : "/settings/api-keys", { scroll: false });
  };
  const [createOpen, setCreateOpen] = useState(false);
  const [freshToken, setFreshToken] = useState<CreatedApiTokenPayload | null>(null);
  const [toggling, setToggling] = useState(false);

  const installUnix = `curl -fsSL ${baseUrl}/api/cli/install.sh | sh`;
  const installWin = `irm ${baseUrl}/api/cli/install.ps1 | iex`;
  const installNpm = `npm i -g carcrm\n# 或免安装直接运行：\nnpx carcrm --help`;
  const loginCmd = freshToken
    ? `carcrm login --url ${baseUrl} --token ${freshToken.rawToken}`
    : `carcrm login --url ${baseUrl} --token <你的访问令牌>`;
  const skillInstallCmd = `carcrm skill --install\n# 或直接给 WorkBuddy / Claude Code / GPT 投喂技能说明：\ncurl -fsSL ${baseUrl}/api/cli/skill.md`;

  const freshPrompt = freshToken
    ? buildCarcrmAgentPrompt({
        baseUrl,
        token: freshToken.rawToken,
        memberName: freshToken.memberName,
        memberEmail: freshToken.memberEmail,
        roleName: freshToken.roleName,
        dataScope: freshToken.dataScope,
        readonly: freshToken.readonly,
        allowOutward: freshToken.allowOutward,
        allowDelete: freshToken.allowDelete,
      })
    : null;

  const samplePrompt = buildCarcrmAgentPrompt({
    baseUrl,
    token: "<点右上角「生成 AI 一键接入提示词」自动填入专属令牌>",
    memberName: assignableMembers.find((m) => m.id === currentUserId)?.name,
    roleName: assignableMembers.find((m) => m.id === currentUserId)?.roleName,
    dataScope: assignableMembers.find((m) => m.id === currentUserId)?.dataScope,
    allowOutward: true,
    allowDelete: false,
  });

  return (
    <div className="space-y-5">
      {/* 企业级接入开关 */}
      {canToggleCli && (
        <div className="surface flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 text-sm font-medium">
              <ShieldCheck className="size-4 text-brand" />
              企业 CLI / 外部 Agent 接入
              {!cliEnabled && <Badge variant="secondary">已关闭</Badge>}
            </div>
            <p className="text-xs text-muted-foreground">
              所有 CLI 操作均继承成员原有角色权限与数据范围，写入操作日志，且外发消息与删除操作强制二次确认。
            </p>
          </div>
          <Button
            type="button"
            variant={cliEnabled ? "outline" : "default"}
            size="sm"
            disabled={toggling}
            onClick={async () => {
              setToggling(true);
              await runAction(toggleTenantCliAction(!cliEnabled));
              setToggling(false);
            }}
          >
            {cliEnabled ? "暂停企业 CLI 接入" : "开启企业 CLI 接入"}
          </Button>
        </div>
      )}

      {/* 新创建的一句话提示词与明文令牌展示（仅此一次） */}
      {freshToken && freshPrompt && (
        <div className="space-y-3 rounded-2xl border border-amber-300 bg-amber-50/70 p-4 dark:border-amber-900 dark:bg-amber-950/40">
          <div className="flex items-start gap-2 text-sm font-medium text-amber-900 dark:text-amber-200">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            <div>
              <p>
                已为「{freshToken.memberName}（{freshToken.roleName}，{formatDataScopeLabel(freshToken.dataScope)}）」生成令牌「{freshToken.tokenName}」，刷新页面后无法再次查看完整明文。
              </p>
            </div>
          </div>
          <div className="space-y-2">
            <p className="text-xs font-medium text-amber-950 dark:text-amber-100">直接复制下面这段话发给 AI，即可自动安装并登录 carcrm</p>
            <CopyBox code={freshPrompt} label="AI 一键接入提示词" highlight />
            <p className="text-xs font-medium text-amber-900/80 dark:text-amber-200/80">手动终端登录命令（可选）</p>
            <CopyBox code={loginCmd} label="登录命令" />
          </div>
          <div className="flex justify-end">
            <Button size="xs" variant="outline" onClick={() => setFreshToken(null)}>
              我已保存，关闭提示
            </Button>
          </div>
        </div>
      )}

      {/* 快速安装与外部 Agent 接入指引 */}
      <div className="surface p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold">一键接入外部 AI（WorkBuddy / OpenClaw / Claude Code / Codex / GPT）</h2>
            <p className="text-xs text-muted-foreground">
              {canManageAll
                ? "选择任意已分配好角色的成员，点击右侧按钮即可生成并复制一句话提示词发给对方或客户，粘贴给 AI 自动完成连接。"
                : "点击右侧按钮生成你的专属接入提示词，直接发给你的 AI 助手即可自动完成安装与登录。"}
            </p>
          </div>
          <Button size="sm" disabled={!cliEnabled} onClick={() => setCreateOpen(true)}>
            <Bot className="size-4" /> 生成 AI 一键接入提示词
          </Button>
        </div>

        <Tabs value={guideTab} onValueChange={setGuideTab} className="w-full">
          <TabsList>
            <TabsTrigger value="prompt">一句话发给 AI</TabsTrigger>
            <TabsTrigger value="direct">脚本一键安装</TabsTrigger>
            <TabsTrigger value="npm">NPM 安装</TabsTrigger>
            <TabsTrigger value="agent">SKILL.md 与安全规则</TabsTrigger>
          </TabsList>

          <TabsContent value="prompt" className="mt-3 space-y-3">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">提示词预览（点击右上角生成后会自动填入专属令牌与所选成员角色）：</p>
              <CopyBox code={samplePrompt} label="示例提示词" />
            </div>
          </TabsContent>

          <TabsContent value="direct" className="mt-3 space-y-3">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">macOS / Linux 终端执行（需 Node.js 18+）：</p>
              <CopyBox code={installUnix} label="macOS/Linux 安装命令" />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Windows PowerShell 执行（需 Node.js 18+）：</p>
              <CopyBox code={installWin} label="Windows 安装命令" />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">安装后登录验证：</p>
              <CopyBox code={`${loginCmd}\ncarcrm me`} label="登录验证命令" />
            </div>
          </TabsContent>

          <TabsContent value="npm" className="mt-3 space-y-3">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">通过 NPM 全局安装或免装执行：</p>
              <CopyBox code={installNpm} label="NPM 安装命令" />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">也可通过环境变量免配置文件运行（适合云端 Agent / CI）：</p>
              <CopyBox
                code={`export CARCRM_URL="${baseUrl}"\nexport CARCRM_TOKEN="<你的访问令牌>"\ncarcrm customers list --json`}
                label="环境变量配置"
              />
            </div>
          </TabsContent>

          <TabsContent value="agent" className="mt-3 space-y-3">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">
                一键导出 / 安装标准 SKILL.md，让 WorkBuddy、Claude Code、Codex、OpenClaw 自动学会所有 CRM 操作与二次确认流程：
              </p>
              <CopyBox code={skillInstallCmd} label="SKILL.md 安装命令" />
            </div>
            <div className="space-y-1.5 rounded-xl bg-muted/40 p-3 text-xs text-muted-foreground">
              <p className="font-medium text-foreground">安全机制说明（高风险操作强制二次确认）</p>
              <ul className="list-disc space-y-1 pl-4">
                <li>对外发送邮件、WhatsApp、社媒回复、启动群发，以及删除客户、订单、线索、产品等操作，服务端强制校验 5 分钟有效期的二次确认签名令牌。</li>
                <li>人工在终端操作时会展示预览并要求确认；外部 Agent 调用时会收到预览详情与 confirmToken，需向你汇报确认后再带 --confirm-token 执行。</li>
              </ul>
            </div>
          </TabsContent>
        </Tabs>
      </div>

      {/* 令牌管理表格 */}
      <div className="surface overflow-hidden">
        <div className="flex items-center justify-between border-b border-border/70 px-5 py-3">
          <h2 className="flex items-baseline gap-2 text-[15px] font-medium">
            访问令牌
            <span className="text-xs font-normal text-muted-foreground tabular-nums">共 {tokens.length} 个</span>
          </h2>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">名称 / 前缀</TableHead>
              {canManageAll && <TableHead>所属成员与角色</TableHead>}
              <TableHead>权限策略</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>最近使用</TableHead>
              <TableHead>过期时间</TableHead>
              <TableHead className="w-20" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {tokens.length === 0 && (
              <TableRow>
                <TableCell colSpan={canManageAll ? 7 : 6} className="h-28 text-center text-sm text-muted-foreground">
                  还没有创建访问令牌，点右上角「生成 AI 一键接入提示词」即可开始使用。
                </TableCell>
              </TableRow>
            )}
            {tokens.map((t) => {
              const expired = t.expired;
              const active = !t.revokedAt && !expired;
              return (
                <TableRow key={t.id} className={active ? "" : "opacity-60"}>
                  <TableCell className="pl-5">
                    <div className="font-medium">{t.name}</div>
                    <div className="font-mono text-xs text-muted-foreground">{t.prefix}…</div>
                  </TableCell>
                  {canManageAll && (
                    <TableCell className="text-sm">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>{t.ownerName}</span>
                        <span className="text-xs text-muted-foreground">{t.ownerRoleName}</span>
                        {t.ownerId === currentUserId && <span className="text-xs text-muted-foreground">（我）</span>}
                      </div>
                    </TableCell>
                  )}
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      {t.readonly ? <Badge variant="outline">仅只读</Badge> : <span className="text-muted-foreground">读写</span>}
                      {t.allowOutward && <Badge variant="secondary">允许外发</Badge>}
                      {t.allowDelete && <Badge variant="secondary">允许删除</Badge>}
                    </div>
                  </TableCell>
                  <TableCell>
                    {t.revokedAt ? (
                      <Badge variant="outline">已吊销</Badge>
                    ) : expired ? (
                      <Badge variant="outline">已过期</Badge>
                    ) : (
                      <span className="text-xs text-muted-foreground">生效中</span>
                    )}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground tabular-nums">
                    {t.lastUsedAt ? (
                      <>
                        <div>{formatDateTime(t.lastUsedAt, tz)}</div>
                        {t.lastIp && <div>{t.lastIp}</div>}
                      </>
                    ) : (
                      "未使用"
                    )}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground tabular-nums">
                    {t.expiresAt ? formatDateTime(t.expiresAt, tz).slice(0, 10) : "永不过期"}
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    {active && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        onClick={() => void runAction(revokeApiTokenAction(t.id))}
                      >
                        <Trash2 className="size-3.5" /> 吊销
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {/* 生成 AI 一键接入提示词弹窗 */}
      <CliPromptDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        baseUrl={baseUrl}
        cliEnabled={cliEnabled}
        members={assignableMembers}
        defaultMemberId={currentUserId}
        onCreated={(payload) => setFreshToken(payload)}
      />
    </div>
  );
}
