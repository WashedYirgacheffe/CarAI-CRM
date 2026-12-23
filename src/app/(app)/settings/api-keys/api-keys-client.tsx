"use client";

import { useState } from "react";
import { Check, Copy, Plus, ShieldCheck, Trash2, TriangleAlert } from "@/components/icons";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { runAction } from "@/hooks/use-action-form";
import { formatDateTime } from "@/lib/crm";
import { createApiTokenAction, revokeApiTokenAction, toggleTenantCliAction } from "./actions";

export type ApiTokenRow = {
  id: string;
  name: string;
  prefix: string;
  ownerId: string;
  ownerName: string;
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

function CopyBox({ code, label }: { code: string; label?: string }) {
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
    <div className="group relative rounded-xl border border-border/80 bg-muted/40 p-3 pr-11 font-mono text-xs leading-relaxed text-foreground">
      <pre className="overflow-x-auto whitespace-pre-wrap break-all">{code}</pre>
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
  isAdmin,
  currentUserId,
  tz,
  tokens,
}: {
  baseUrl: string;
  cliEnabled: boolean;
  isAdmin: boolean;
  currentUserId: string;
  tz: string;
  tokens: ApiTokenRow[];
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [freshToken, setFreshToken] = useState<{ raw: string; name: string } | null>(null);
  const [toggling, setToggling] = useState(false);

  const installUnix = `curl -fsSL ${baseUrl}/api/cli/install.sh | sh`;
  const installWin = `irm ${baseUrl}/api/cli/install.ps1 | iex`;
  const installNpm = `npm i -g carcrm\n# 或免安装直接运行：\nnpx carcrm --help`;
  const loginCmd = freshToken
    ? `carcrm login --url ${baseUrl} --token ${freshToken.raw}`
    : `carcrm login --url ${baseUrl} --token <你的访问令牌>`;
  const skillInstallCmd = `carcrm skill --install\n# 或直接给 WorkBuddy / Claude Code / GPT 投喂技能说明：\ncurl -fsSL ${baseUrl}/api/cli/skill.md`;

  return (
    <div className="space-y-5">
      {/* 企业级接入开关 */}
      {isAdmin && (
        <div className="surface flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 text-sm font-medium">
              <ShieldCheck className="size-4 text-brand" />
              企业 CLI / 外部 Agent 接入总开关
              <Badge variant={cliEnabled ? "default" : "secondary"}>{cliEnabled ? "已开启" : "已关闭"}</Badge>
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

      {/* 新创建的明文令牌展示（仅此一次） */}
      {freshToken && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50/70 p-4 space-y-3">
          <div className="flex items-start gap-2 text-sm font-medium text-amber-900">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            <div>
              <p>令牌「{freshToken.name}」已创建成功！请立即复制保存，刷新或关闭页面后将无法再次查看完整明文。</p>
            </div>
          </div>
          <div className="space-y-2">
            <p className="text-xs font-medium text-amber-900/80">1. 访问令牌（Token）</p>
            <CopyBox code={freshToken.raw} label="访问令牌" />
            <p className="text-xs font-medium text-amber-900/80">2. 一键登录 carcrm 命令</p>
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
            <h2 className="text-[15px] font-semibold">快速安装 carcrm 并接入外部 Agent</h2>
            <p className="text-xs text-muted-foreground">
              支持 WorkBuddy、Claude Code、Codex、OpenClaw 等命令行 Agent；国内环境推荐使用服务器直连一键安装脚本（免翻墙）。
            </p>
          </div>
          <Button size="sm" disabled={!cliEnabled} onClick={() => setCreateOpen(true)}>
            <Plus /> 新建访问令牌
          </Button>
        </div>

        <Tabs defaultValue="direct" className="w-full">
          <TabsList>
            <TabsTrigger value="direct">一键安装（免翻墙推荐）</TabsTrigger>
            <TabsTrigger value="npm">NPM 安装</TabsTrigger>
            <TabsTrigger value="agent">接入 WorkBuddy / Agent 技能</TabsTrigger>
          </TabsList>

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
              <CopyBox code={`export CARCRM_URL="${baseUrl}"\nexport CARCRM_TOKEN="<你的访问令牌>"\ncarcrm customers list --json`} label="环境变量配置" />
            </div>
          </TabsContent>

          <TabsContent value="agent" className="mt-3 space-y-3">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">
                一键导出 / 安装标准 SKILL.md，让 WorkBuddy、Claude Code、Codex、OpenClaw 自动学会所有 CRM 操作与二次确认流程：
              </p>
              <CopyBox code={skillInstallCmd} label="SKILL.md 安装命令" />
            </div>
            <div className="rounded-xl border border-border/70 bg-muted/25 p-3 text-xs text-muted-foreground space-y-1">
              <p className="font-medium text-foreground">安全机制说明（高风险操作强制二次确认）</p>
              <p>· 对外发送邮件、WhatsApp、社媒回复、启动群发，以及删除客户/订单/线索/产品等操作，服务端强制校验 5 分钟有效期的二次确认签名令牌。</p>
              <p>· 人工在终端操作时会交互式展示预览并要求输入 yes；外部 Agent 调用时会收到预览详情与 confirmToken，需向你汇报确认后再带 --confirm-token 执行。</p>
            </div>
          </TabsContent>
        </Tabs>
      </div>

      {/* 令牌管理表格 */}
      <div className="surface overflow-hidden">
        <div className="flex items-center justify-between border-b border-border/70 px-5 py-3">
          <h2 className="text-[15px] font-medium">
            访问令牌
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">· 共 {tokens.length} 个</span>
          </h2>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">名称 / 前缀</TableHead>
              {isAdmin && <TableHead>所属成员</TableHead>}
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
                <TableCell colSpan={isAdmin ? 7 : 6} className="h-28 text-center text-sm text-muted-foreground">
                  还没有创建访问令牌，点右上角「新建访问令牌」开始接入 carcrm。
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
                  {isAdmin && (
                    <TableCell className="text-sm">
                      {t.ownerName}
                      {t.ownerId === currentUserId && <span className="ml-1 text-xs text-muted-foreground">(我)</span>}
                    </TableCell>
                  )}
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      <Badge variant="outline">{t.readonly ? "仅只读" : "读写"}</Badge>
                      {t.allowOutward && <Badge variant="secondary">允许外发(二次确认)</Badge>}
                      {t.allowDelete && <Badge variant="secondary">允许删除(二次确认)</Badge>}
                    </div>
                  </TableCell>
                  <TableCell>
                    {t.revokedAt ? (
                      <Badge variant="outline">已吊销</Badge>
                    ) : expired ? (
                      <Badge variant="outline">已过期</Badge>
                    ) : (
                      <Badge variant="outline" className="border-emerald-600/30 text-emerald-700">
                        生效中
                      </Badge>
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

      {/* 新建令牌弹窗 */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md">
          {createOpen && (
            <CreateTokenForm
              onCreated={(raw, name) => {
                setCreateOpen(false);
                setFreshToken({ raw, name });
              }}
              onClose={() => setCreateOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CreateTokenForm({ onCreated, onClose }: { onCreated: (raw: string, name: string) => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const [preset, setPreset] = useState<"standard" | "full" | "readonly">("standard");
  const [expiresDays, setExpiresDays] = useState("90");
  const [allowOutward, setAllowOutward] = useState(true);
  const [allowDelete, setAllowDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const onPresetChange = (v: "standard" | "full" | "readonly") => {
    setPreset(v);
    if (v === "readonly") {
      setAllowOutward(false);
      setAllowDelete(false);
    } else if (v === "full") {
      setAllowOutward(true);
      setAllowDelete(true);
    } else {
      setAllowOutward(true);
      setAllowDelete(false);
    }
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await createApiTokenAction({
      name: name.trim(),
      preset,
      expiresDays: Number(expiresDays) || 0,
      allowOutward,
      allowDelete,
    });
    setBusy(false);
    if (r.ok && r.rawToken) {
      toast.success(r.message);
      onCreated(r.rawToken, r.tokenName ?? name.trim());
    } else {
      toast.error(r.message ?? "创建失败");
    }
  }

  return (
    <form onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>新建 CLI / Agent 访问令牌</DialogTitle>
        <DialogDescription>令牌权限不会超过你当前账号的角色权限；外发消息和删除数据始终需要二次确认。</DialogDescription>
      </DialogHeader>
      <FieldGroup className="gap-4 py-4">
        <Field>
          <FieldLabel htmlFor="tk-name">令牌名称</FieldLabel>
          <Input id="tk-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：WorkBuddy 办公电脑 / GPT 助理" required autoFocus />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="tk-preset">权限模板</FieldLabel>
            <NativeSelect id="tk-preset" value={preset} onChange={(e) => onPresetChange(e.target.value as "standard" | "full" | "readonly")}>
              <option value="standard">业务读写（含外发，禁删除）</option>
              <option value="full">全功能（含外发与删除）</option>
              <option value="readonly">仅只读查询与分析</option>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="tk-exp">有效期</FieldLabel>
            <NativeSelect id="tk-exp" value={expiresDays} onChange={(e) => setExpiresDays(e.target.value)}>
              <option value="30">30 天</option>
              <option value="90">90 天（推荐）</option>
              <option value="180">180 天</option>
              <option value="365">1 年</option>
              <option value="0">永不过期</option>
            </NativeSelect>
          </Field>
        </div>
        {preset !== "readonly" && (
          <div className="space-y-2 rounded-xl border border-border/70 bg-muted/25 p-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={allowOutward} onCheckedChange={(v) => setAllowOutward(v === true)} />
              允许对外发送（邮件 / WhatsApp / 社媒回复，强制二次确认）
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={allowDelete} onCheckedChange={(v) => setAllowDelete(v === true)} />
              允许删除操作（客户 / 订单 / 线索 / 产品等，强制二次确认）
            </label>
            <FieldDescription>取消勾选后，外部 Agent 即使带确认令牌也无法执行对应操作。</FieldDescription>
          </div>
        )}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          取消
        </Button>
        <Button type="submit" disabled={busy || !name.trim()}>
          {busy ? "创建中…" : "生成令牌"}
        </Button>
      </DialogFooter>
    </form>
  );
}
