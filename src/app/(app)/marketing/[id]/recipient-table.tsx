"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Eye, MousePointerClick } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/crm/bits";
import { runAction } from "@/hooks/use-action-form";
import { formatDateTime } from "@/lib/crm";
import { ENROLLMENT_STATUS } from "@/lib/sequences";
import { removeEnrollmentsAction, retryFailedEnrollmentsAction, stopEnrollmentsAction } from "../actions";

type Row = {
  id: string;
  email: string;
  name: string | null;
  company: string | null;
  country: string | null;
  customerId: string | null;
  status: string;
  step: number;
  sentCount: number;
  openedAt: string | null;
  nextAt: string | null;
  lastSentAt: string | null;
  error: string | null;
  lastMessageId: string | null;
  opens: number;
  clicks: number;
};

const TONE_COLOR = { primary: "blue", success: "emerald", muted: "slate", warning: "amber", danger: "rose" } as const;

export function RecipientTable({
  sequenceId,
  totalSteps,
  unopenedFallback,
  unopenedDelayDays,
  unopenedMaxSends,
  tz,
  rows,
}: {
  sequenceId: string;
  totalSteps: number;
  unopenedFallback: boolean;
  unopenedDelayDays: number;
  unopenedMaxSends: number;
  tz: string;
  rows: Row[];
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pending, start] = useTransition();
  const all = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const toggle = (id: string, v: boolean) =>
    setPicked((s) => {
      const n = new Set(s);
      if (v) n.add(id);
      else n.delete(id);
      return n;
    });
  const bulk = (fn: typeof stopEnrollmentsAction) =>
    start(async () => {
      const r = await runAction(fn(sequenceId, [...picked]));
      if (r.ok) setPicked(new Set());
    });

  if (!rows.length) return <p className="py-14 text-center text-sm text-muted-foreground">当前筛选下还没有收件人</p>;

  return (
    <>
      {picked.size > 0 && (
        <div className="flex items-center gap-2 border-b border-border/70 bg-primary/5 px-4 py-2 text-sm">
          已选 {picked.size} 位
          <Button size="xs" variant="outline" disabled={pending} onClick={() => bulk(stopEnrollmentsAction)}>
            停止发送
          </Button>
          {rows.some((r) => picked.has(r.id) && r.status === "FAILED") && (
            <Button size="xs" variant="outline" disabled={pending} onClick={() => bulk(retryFailedEnrollmentsAction)}>
              重试失败
            </Button>
          )}
          <Button size="xs" variant="ghost" disabled={pending} onClick={() => bulk(removeEnrollmentsAction)}>
            移出序列
          </Button>
        </div>
      )}
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10 pl-4">
                <Checkbox checked={all} onCheckedChange={(v) => setPicked(v ? new Set(rows.map((r) => r.id)) : new Set())} aria-label="全选" />
              </TableHead>
              <TableHead>收件人</TableHead>
              <TableHead>状态 / 节奏</TableHead>
              <TableHead>发送进度</TableHead>
              <TableHead>触达互动</TableHead>
              <TableHead>最近发送</TableHead>
              <TableHead>下一封</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const st = ENROLLMENT_STATUS[r.status];
              const inSlowMode = r.status === "ACTIVE" && unopenedFallback && r.sentCount > 0 && !r.openedAt;
              const isReached = r.sentCount > 0 && r.status !== "BOUNCED" && r.status !== "FAILED";
              return (
                <TableRow key={r.id}>
                  <TableCell className="pl-4">
                    <Checkbox checked={picked.has(r.id)} onCheckedChange={(v) => toggle(r.id, !!v)} aria-label={`选择 ${r.email}`} />
                  </TableCell>
                  <TableCell>
                    <div className="max-w-72 min-w-0">
                      <p className="truncate font-medium">
                        {r.customerId ? (
                          <Link href={`/customers/${r.customerId}`} className="hover:text-primary">
                            {r.company || r.name || r.email}
                          </Link>
                        ) : (
                          r.company || r.name || r.email
                        )}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">{[r.name, r.email, r.country].filter(Boolean).join(" · ")}</p>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5" title={r.error ?? undefined}>
                      <StatusBadge name={st?.label ?? r.status} color={TONE_COLOR[st?.tone ?? "muted"]} />
                      {inSlowMode && (
                        <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                          未打开·每{unopenedDelayDays}天 ({r.sentCount}/{unopenedMaxSends})
                        </span>
                      )}
                      {r.status === "ACTIVE" && r.openedAt && (
                        <span className="rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                          已打开·正常跟进
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="tabular-nums">
                    <span className="flex items-center gap-2">
                      {totalSteps <= 10 && (
                        <span className="flex gap-0.5">
                          {Array.from({ length: totalSteps }, (_, i) => (
                            <span
                              key={i}
                              className={i < Math.min(r.sentCount, totalSteps) ? "h-1.5 w-3 rounded-full bg-[var(--chart-1)]" : "h-1.5 w-3 rounded-full bg-muted"}
                            />
                          ))}
                        </span>
                      )}
                      <span className="text-xs text-muted-foreground">
                        已发 {r.sentCount} 封{!inSlowMode ? ` · 主题 ${Math.min(r.step, totalSteps)}/${totalSteps}` : ""}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell>
                    {r.lastMessageId ? (
                      <Link
                        href={`/mail?box=sent&id=${r.lastMessageId}`}
                        className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums hover:text-primary"
                      >
                        <span className="flex items-center gap-1" title={r.openedAt ? "已打开" : isReached ? "已送达未打开" : "未打开"}>
                          <Eye className={r.openedAt || r.opens ? "size-3.5 text-primary" : "size-3.5"} /> {r.opens}
                        </span>
                        <span className="flex items-center gap-1" title="点击次数（最近一封）">
                          <MousePointerClick className={r.clicks ? "size-3.5 text-primary" : "size-3.5"} /> {r.clicks}
                        </span>
                      </Link>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground tabular-nums">
                    {r.lastSentAt ? formatDateTime(r.lastSentAt, tz) : "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground tabular-nums">
                    {r.status === "ACTIVE" && r.nextAt ? formatDateTime(r.nextAt, tz) : "—"}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
