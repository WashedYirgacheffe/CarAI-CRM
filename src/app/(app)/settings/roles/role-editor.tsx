"use client";

import Link from "next/link";
import { useState } from "react";
import { Bot, Lock, Plus, Trash2 } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { FieldErrors, FormMessage } from "@/components/form-bits";
import { CliPromptDialog, type CliPromptMemberOption } from "@/components/crm/cli-prompt-dialog";
import { runAction, useActionForm } from "@/hooks/use-action-form";
import { cn } from "@/lib/utils";
import { DATA_SCOPE_OPTIONS, PERMISSION_GROUPS } from "@/lib/permissions";
import { deleteRoleAction, saveRoleAction } from "../actions";

export type RoleRow = {
  id: string;
  name: string;
  description: string | null;
  systemKey: string | null;
  dataScope: string;
  permissions: string[];
  members: number;
  activeUsers: { id: string; name: string; email: string; isOwner: boolean }[];
};

const NEW = "__new__";

export function RoleEditor({
  roles,
  baseUrl,
  cliEnabled,
  canIssueForMembers,
  currentUserId,
  currentUserIsOwner,
}: {
  roles: RoleRow[];
  baseUrl: string;
  cliEnabled: boolean;
  canIssueForMembers: boolean;
  currentUserId: string;
  currentUserIsOwner: boolean;
}) {
  const [selectedId, setSelectedId] = useState(roles[0]?.id ?? NEW);
  const [promptMember, setPromptMember] = useState<CliPromptMemberOption | null>(null);
  const selected: RoleRow = roles.find((r) => r.id === selectedId) ?? {
    id: "",
    name: "",
    description: "",
    systemKey: null,
    dataScope: "SELF",
    permissions: [],
    members: 0,
    activeUsers: [],
  };

  return (
    <>
      <div className="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)]">
        <div className="space-y-2">
          <ul className="surface p-1">
            {roles.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(r.id)}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors",
                    r.id === selectedId ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-foreground/80 hover:bg-muted",
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    {r.name}
                    {r.systemKey === "admin" && <Lock className="size-3 text-muted-foreground" />}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">{r.members} 人</span>
                </button>
              </li>
            ))}
          </ul>
          <Button variant="outline" size="sm" className="w-full" onClick={() => setSelectedId(NEW)}>
            <Plus /> 新建角色
          </Button>
        </div>
        <RoleForm
          key={selectedId}
          role={selected}
          canIssueForMembers={canIssueForMembers}
          currentUserId={currentUserId}
          currentUserIsOwner={currentUserIsOwner}
          onPickPromptMember={setPromptMember}
          onCreated={() => setSelectedId(roles[0]?.id ?? NEW)}
        />
      </div>

      <CliPromptDialog
        open={!!promptMember}
        onOpenChange={(o) => !o && setPromptMember(null)}
        baseUrl={baseUrl}
        cliEnabled={cliEnabled}
        fixedMember={promptMember}
      />
    </>
  );
}

function RoleForm({
  role,
  canIssueForMembers,
  currentUserId,
  currentUserIsOwner,
  onPickPromptMember,
  onCreated,
}: {
  role: RoleRow;
  canIssueForMembers: boolean;
  currentUserId: string;
  currentUserIsOwner: boolean;
  onPickPromptMember: (m: CliPromptMemberOption) => void;
  onCreated: () => void;
}) {
  const isNew = !role.id;
  const locked = role.systemKey === "admin";
  const [state, action, pending] = useActionForm(saveRoleAction, isNew ? onCreated : undefined);
  const [perms, setPerms] = useState<Set<string>>(new Set(role.permissions));

  const toggle = (key: string, on: boolean) =>
    setPerms((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const issuableUsers = role.activeUsers.filter((u) => {
    if (u.id === currentUserId) return true;
    if (!canIssueForMembers) return false;
    if (u.isOwner && !currentUserIsOwner) return false;
    return true;
  });

  return (
    <form onSubmit={action} className="surface">
      {role.id && <input type="hidden" name="id" value={role.id} />}
      {[...perms].map((p) => (
        <input key={p} type="hidden" name="permissions" value={p} />
      ))}
      <fieldset disabled={locked} className="contents">
        <div className="space-y-4 border-b p-5">
          <div className="flex items-center gap-2">
            <h2 className="font-medium">{isNew ? "新建角色" : role.name}</h2>
            {role.systemKey && <Badge variant="secondary">内置</Badge>}
            {locked && <span className="text-xs text-muted-foreground">管理员拥有全部权限，不可修改</span>}
          </div>
          <FormMessage state={state} />
          <FieldGroup className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="r-name">角色名称</FieldLabel>
              <Input id="r-name" name="name" defaultValue={role.name} required />
              <FieldErrors state={state} name="name" />
            </Field>
            <Field>
              <FieldLabel htmlFor="r-desc">说明</FieldLabel>
              <Input id="r-desc" name="description" defaultValue={role.description ?? ""} />
            </Field>
          </FieldGroup>
        </div>

        <div className="border-b p-5">
          <p className="mb-3 text-sm font-medium">数据范围</p>
          <div className="grid gap-2 sm:grid-cols-3">
            {DATA_SCOPE_OPTIONS.map((o) => (
              <label
                key={o.value}
                className="flex cursor-pointer gap-2 rounded-lg border p-3 text-sm has-checked:border-primary/50 has-checked:bg-primary/5"
              >
                <input type="radio" name="dataScope" value={o.value} defaultChecked={role.dataScope === o.value} className="mt-0.5 accent-primary" />
                <span>
                  <span className="font-medium">{o.label}</span>
                  <span className="block text-xs text-muted-foreground">{o.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </div>

        <div className="p-5">
          <p className="mb-3 text-sm font-medium">功能权限</p>
          <div className="space-y-4">
            {PERMISSION_GROUPS.map((g) => {
              const all = g.items.every((i) => perms.has(i.key));
              return (
                <div key={g.key} className="grid gap-2 sm:grid-cols-[120px_minmax(0,1fr)]">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox checked={all} onCheckedChange={(v) => g.items.forEach((i) => toggle(i.key, v === true))} />
                    {g.label}
                  </label>
                  <div className="flex flex-wrap gap-x-5 gap-y-2">
                    {g.items.map((i) => (
                      <label key={i.key} className="flex items-center gap-2 text-sm text-foreground/80">
                        <Checkbox checked={perms.has(i.key)} onCheckedChange={(v) => toggle(i.key, v === true)} />
                        {i.label}
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </fieldset>

      {!isNew && (
        <div className="border-t bg-muted/20 px-5 py-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm font-medium">
              <Bot className="size-4 text-brand" />
              按「{role.name}」角色生成 AI 一键接入提示词
            </div>
            <Link href="/settings/members" className="text-xs text-brand hover:underline">
              去成员管理分配成员 →
            </Link>
          </div>
          {issuableUsers.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {issuableUsers.map((u) => (
                <Button
                  key={u.id}
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    onPickPromptMember({
                      id: u.id,
                      name: u.name,
                      email: u.email,
                      roleName: role.name,
                      dataScope: role.dataScope,
                      isOwner: u.isOwner,
                    })
                  }
                >
                  <Bot className="size-3.5" />
                  {u.name} · 复制 AI 接入提示词
                </Button>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              当前角色暂无可签发的在用成员。先在「成员管理」把成员分配为「{role.name}」，即可在这里或成员列表一键复制发给 AI 的接入提示词。
            </p>
          )}
        </div>
      )}

      {!locked && (
        <div className="flex items-center gap-2 border-t p-4">
          <Button type="submit" disabled={pending}>
            {pending ? "保存中…" : "保存"}
          </Button>
          {!isNew && !role.systemKey && (
            <Button
              type="button"
              variant="ghost"
              className="ml-auto text-destructive"
              onClick={() => {
                if (confirm(`确定删除角色「${role.name}」？`)) runAction(deleteRoleAction(role.id));
              }}
            >
              <Trash2 /> 删除角色
            </Button>
          )}
        </div>
      )}
    </form>
  );
}
