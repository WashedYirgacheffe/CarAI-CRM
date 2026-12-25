"use client";

import { useState } from "react";
import { Bot, Check, Copy, ShieldCheck, TriangleAlert } from "@/components/icons";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { FieldHelp } from "@/components/form-bits";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/native-select";
import { buildCarcrmAgentPrompt, formatDataScopeLabel, formatTokenPolicyLabel } from "@/lib/carcrm-skill";
import { createApiTokenAction, type CreatedApiTokenPayload } from "@/app/(app)/settings/api-keys/actions";

export type CliPromptMemberOption = {
  id: string;
  name: string;
  email: string;
  roleName: string;
  dataScope: string;
  isOwner?: boolean;
};

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function CliPromptDialog({
  open,
  onOpenChange,
  baseUrl,
  cliEnabled,
  fixedMember,
  members,
  defaultMemberId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  baseUrl: string;
  cliEnabled: boolean;
  /** 固定目标成员（从成员管理或角色权限点进来时使用） */
  fixedMember?: CliPromptMemberOption | null;
  /** 可选成员列表（管理员在 CLI 接入页可选择给谁签发） */
  members?: CliPromptMemberOption[];
  defaultMemberId?: string;
  onCreated?: (payload: CreatedApiTokenPayload) => void;
}) {
  const initialKey = fixedMember?.id ?? defaultMemberId ?? members?.[0]?.id ?? "self";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        {open && (
          <CliPromptDialogBody
            key={initialKey}
            baseUrl={baseUrl}
            cliEnabled={cliEnabled}
            fixedMember={fixedMember}
            members={members}
            defaultMemberId={defaultMemberId}
            onClose={() => onOpenChange(false)}
            onCreated={onCreated}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CliPromptDialogBody({
  baseUrl,
  cliEnabled,
  fixedMember,
  members,
  defaultMemberId,
  onClose,
  onCreated,
}: {
  baseUrl: string;
  cliEnabled: boolean;
  fixedMember?: CliPromptMemberOption | null;
  members?: CliPromptMemberOption[];
  defaultMemberId?: string;
  onClose: () => void;
  onCreated?: (payload: CreatedApiTokenPayload) => void;
}) {
  const selectable = !fixedMember && members && members.length > 1;
  const initialMember =
    fixedMember ??
    members?.find((m) => m.id === defaultMemberId) ??
    members?.[0] ??
    null;

  const [targetUserId, setTargetUserId] = useState(initialMember?.id ?? "");
  const selectedMember = fixedMember ?? members?.find((m) => m.id === targetUserId) ?? initialMember;

  const defaultNameFor = (m: CliPromptMemberOption | null) => (m ? `${m.name} · AI 助手` : "我的 AI 助手");
  const [name, setName] = useState(defaultNameFor(initialMember));
  const [nameTouched, setNameTouched] = useState(false);
  const [preset, setPreset] = useState<"standard" | "full" | "readonly">("standard");
  const [expiresDays, setExpiresDays] = useState("90");
  const [allowOutward, setAllowOutward] = useState(true);
  const [allowDelete, setAllowDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedApiTokenPayload | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const onMemberChange = (nextId: string) => {
    setTargetUserId(nextId);
    if (!nameTouched) {
      const m = members?.find((x) => x.id === nextId) ?? null;
      setName(defaultNameFor(m));
    }
  };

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
    if (!cliEnabled) {
      toast.error("企业 CLI 接入开关已关闭，请先在「设置 → CLI 与 Agent 接入」开启");
      return;
    }
    setBusy(true);
    const res = await createApiTokenAction({
      name: name.trim() || defaultNameFor(selectedMember),
      preset,
      expiresDays: Number(expiresDays) || 0,
      allowOutward,
      allowDelete,
      targetUserId: selectedMember?.id || undefined,
    });
    setBusy(false);

    if (!res.ok || !res.rawToken) {
      toast.error(res.message ?? "生成失败");
      return;
    }

    const payload: CreatedApiTokenPayload = {
      rawToken: res.rawToken,
      tokenName: res.tokenName ?? name.trim(),
      memberId: res.memberId ?? selectedMember?.id ?? "",
      memberName: res.memberName ?? selectedMember?.name ?? "",
      memberEmail: res.memberEmail ?? selectedMember?.email ?? "",
      roleName: res.roleName ?? selectedMember?.roleName ?? "",
      dataScope: res.dataScope ?? selectedMember?.dataScope ?? "SELF",
      readonly: res.readonly ?? preset === "readonly",
      allowOutward: res.allowOutward ?? allowOutward,
      allowDelete: res.allowDelete ?? allowDelete,
    };

    const promptText = buildCarcrmAgentPrompt({
      baseUrl,
      token: payload.rawToken,
      memberName: payload.memberName,
      memberEmail: payload.memberEmail,
      roleName: payload.roleName,
      dataScope: payload.dataScope,
      readonly: payload.readonly,
      allowOutward: payload.allowOutward,
      allowDelete: payload.allowDelete,
    });

    const copied = await copyText(promptText);
    setCreated(payload);
    setCopiedPrompt(copied);
    onCreated?.(payload);
    if (copied) {
      toast.success("已生成令牌并复制 AI 接入提示词，直接粘贴给 AI 即可连接");
    } else {
      toast.success("令牌已生成，请点击下方按钮复制提示词发给 AI");
    }
  }

  if (created) {
    const promptText = buildCarcrmAgentPrompt({
      baseUrl,
      token: created.rawToken,
      memberName: created.memberName,
      memberEmail: created.memberEmail,
      roleName: created.roleName,
      dataScope: created.dataScope,
      readonly: created.readonly,
      allowOutward: created.allowOutward,
      allowDelete: created.allowDelete,
    });
    const loginCmd = `carcrm login --url ${baseUrl} --token ${created.rawToken}`;

    return (
      <div className="space-y-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bot className="size-4 text-brand" />
            AI 一键接入提示词已生成
          </DialogTitle>
          <DialogDescription>
            将下方整段话直接发给 WorkBuddy、OpenClaw、Claude Code、Codex 或其他 AI 助手，AI 会自动安装 carcrm、登录授权并验证连通。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/70 bg-muted/30 px-3 py-2 text-xs">
          <span className="font-medium text-foreground">{created.memberName}</span>
          <Badge variant="secondary">{created.roleName}</Badge>
          <Badge variant="outline">{formatDataScopeLabel(created.dataScope)}</Badge>
          <span className="text-muted-foreground">· {formatTokenPolicyLabel(created)}</span>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">发给 AI 的一句话提示词</span>
            <Button
              type="button"
              size="xs"
              onClick={async () => {
                const ok = await copyText(promptText);
                if (ok) {
                  setCopiedPrompt(true);
                  toast.success("已复制 AI 接入提示词");
                  setTimeout(() => setCopiedPrompt(false), 2000);
                } else {
                  toast.error("复制失败，请手动选中复制");
                }
              }}
            >
              {copiedPrompt ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copiedPrompt ? "已复制提示词" : "一键复制提示词"}
            </Button>
          </div>
          <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-all rounded-xl border border-brand/30 bg-brand/5 p-3 font-sans text-xs leading-relaxed text-foreground select-all">
            {promptText}
          </pre>
        </div>

        <div className="flex items-start gap-2 rounded-xl border border-amber-300/80 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>内含专属访问令牌（明文仅展示一次），请勿公开发布；如需收回权限，随时可在「设置 → CLI 与 Agent 接入」一键吊销。</span>
        </div>

        <details className="rounded-xl border border-border/70 bg-muted/20 px-3 py-2 text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
            查看明文令牌与手动登录命令
          </summary>
          <div className="mt-2 space-y-2">
            <div className="flex items-center justify-between gap-2 rounded-lg bg-background p-2 font-mono text-[11px] border">
              <span className="truncate select-all">{loginCmd}</span>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="复制登录命令"
                onClick={async () => {
                  if (await copyText(loginCmd)) {
                    setCopiedCmd(true);
                    toast.success("已复制登录命令");
                    setTimeout(() => setCopiedCmd(false), 1800);
                  }
                }}
              >
                {copiedCmd ? <Check className="size-3 text-emerald-600" /> : <Copy className="size-3" />}
              </Button>
            </div>
          </div>
        </details>

        <DialogFooter>
          <Button type="button" onClick={onClose}>
            完成
          </Button>
        </DialogFooter>
      </div>
    );
  }

  return (
    <form onSubmit={submit}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <Bot className="size-4 text-brand" />
          生成 AI 一键接入提示词
        </DialogTitle>
        <DialogDescription>
          按所选成员已分配的角色权限签发专属访问令牌，并自动组装成一句提示词；客户或员工复制发给 AI 即可自动安装并连通 carcrm CLI。
        </DialogDescription>
      </DialogHeader>

      {!cliEnabled && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50/70 p-3 text-xs text-amber-900">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span>企业 CLI / Agent 接入总开关当前处于关闭状态，请先前往「设置 → CLI 与 Agent 接入」开启后再生成。</span>
        </div>
      )}

      <FieldGroup className="gap-4 py-4">
        {selectable ? (
          <Field>
            <FieldLabel htmlFor="cli-target-member">授权成员（继承其已分配的角色权限）</FieldLabel>
            <NativeSelect id="cli-target-member" value={targetUserId} onChange={(e) => onMemberChange(e.target.value)}>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · {m.roleName}（{formatDataScopeLabel(m.dataScope)}）
                </option>
              ))}
            </NativeSelect>
          </Field>
        ) : (
          selectedMember && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-muted/30 px-3.5 py-2.5">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  <span>{selectedMember.name}</span>
                  <Badge variant="secondary">{selectedMember.roleName}</Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {selectedMember.email} · {formatDataScopeLabel(selectedMember.dataScope)}
                </p>
              </div>
              <ShieldCheck className="size-4 text-brand" />
            </div>
          )
        )}

        <Field>
          <FieldLabel htmlFor="cli-tk-name">令牌备注名</FieldLabel>
          <Input
            id="cli-tk-name"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(true);
            }}
            placeholder="如：张三 · WorkBuddy 办公电脑"
            required
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="cli-tk-preset">权限模板</FieldLabel>
            <NativeSelect
              id="cli-tk-preset"
              value={preset}
              onChange={(e) => onPresetChange(e.target.value as "standard" | "full" | "readonly")}
            >
              <option value="standard">业务读写（含外发，禁删除）</option>
              <option value="full">全功能（含外发与删除）</option>
              <option value="readonly">仅只读查询与分析</option>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="cli-tk-exp">有效期</FieldLabel>
            <NativeSelect id="cli-tk-exp" value={expiresDays} onChange={(e) => setExpiresDays(e.target.value)}>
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
              <span>允许删除操作（强制二次确认）</span>
              <FieldHelp text="AI 的操作范围始终不会超出该成员已分配的角色权限与数据范围。" />
            </label>
          </div>
        )}
      </FieldGroup>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          取消
        </Button>
        <Button type="submit" disabled={busy || !cliEnabled || !name.trim()}>
          <Copy className="size-3.5" />
          {busy ? "生成中…" : "生成并复制 AI 接入提示词"}
        </Button>
      </DialogFooter>
    </form>
  );
}
