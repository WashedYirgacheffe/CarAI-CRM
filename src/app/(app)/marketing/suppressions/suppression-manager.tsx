"use client";

import { useState, useTransition } from "react";
import { CircleAlert, Plus, Search, Trash2 } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/crm/bits";
import { runAction } from "@/hooks/use-action-form";
import { formatDateTime } from "@/lib/crm";
import { addSuppressionAction, removeSuppressionAction } from "../actions";

export type SuppressionItem = {
  id: string;
  email: string;
  reason: string;
  createdAt: string;
};

const REASON_META: Record<string, { label: string; color: "amber" | "rose" | "slate" }> = {
  unsubscribe: { label: "客户退订", color: "amber" },
  bounce: { label: "投递退信", color: "rose" },
  manual: { label: "手动屏蔽", color: "slate" },
};

const FILTER_TABS = [
  { key: "all", label: "全部" },
  { key: "bounce", label: "投递退信" },
  { key: "unsubscribe", label: "客户退订" },
  { key: "manual", label: "手动屏蔽" },
] as const;

export function SuppressionManager({ rows, tz }: { rows: SuppressionItem[]; tz: string }) {
  const [query, setQuery] = useState("");
  const [reasonFilter, setReasonFilter] = useState<(typeof FILTER_TABS)[number]["key"]>("all");
  const [newEmail, setNewEmail] = useState("");
  const [pending, start] = useTransition();

  const q = query.trim().toLowerCase();
  const filtered = rows.filter((r) => {
    if (reasonFilter !== "all" && r.reason !== reasonFilter) return false;
    if (q && !r.email.toLowerCase().includes(q)) return false;
    return true;
  });

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const email = newEmail.trim();
    if (!email) return;
    start(async () => {
      const r = await runAction(addSuppressionAction(email, "manual"));
      if (r.ok) setNewEmail("");
    });
  };

  const handleRemove = (row: SuppressionItem) => {
    start(async () => {
      await runAction(removeSuppressionAction(row.id));
    });
  };

  return (
    <div className="space-y-4">
      <section className="surface p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索黑名单邮箱…"
                className="pl-8"
              />
            </div>
            <div className="flex flex-wrap gap-1 rounded-lg bg-muted p-1 text-xs">
              {FILTER_TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setReasonFilter(t.key)}
                  className={
                    reasonFilter === t.key
                      ? "rounded-md bg-background px-2.5 py-1 font-medium text-foreground shadow-xs"
                      : "rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground"
                  }
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <form onSubmit={handleAdd} className="flex w-full items-center gap-2 lg:w-auto">
            <Input
              type="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="输入要屏蔽的邮箱地址"
              className="min-w-0 flex-1 lg:w-64"
              required
            />
            <Button type="submit" size="sm" disabled={pending || !newEmail.trim()}>
              <Plus /> 加入黑名单
            </Button>
          </form>
        </div>
      </section>

      <section className="surface overflow-hidden">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-14 text-center text-sm text-muted-foreground">
            <CircleAlert className="size-5 opacity-50" />
            <p>{rows.length === 0 ? "当前企业还没有退订或退信屏蔽的邮箱" : "没有符合筛选条件的黑名单记录"}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">邮箱地址</TableHead>
                  <TableHead>屏蔽原因</TableHead>
                  <TableHead>加入时间</TableHead>
                  <TableHead className="pr-5 text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((row) => {
                  const meta = REASON_META[row.reason] ?? { label: row.reason, color: "slate" as const };
                  return (
                    <TableRow key={row.id}>
                      <TableCell className="pl-5 font-medium">{row.email}</TableCell>
                      <TableCell>
                        <StatusBadge name={meta.label} color={meta.color} />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground tabular-nums">
                        {formatDateTime(row.createdAt, tz)}
                      </TableCell>
                      <TableCell className="pr-5 text-right">
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={pending}
                          onClick={() => handleRemove(row)}
                          className="text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 className="size-3.5" /> 移除解封
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </div>
  );
}
