"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Bell, BellOff, Check, CheckCheck, ChevronRight, LoaderCircle, Send, Trash2 } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/crm/empty-state";
import { StatusBadge } from "@/components/crm/bits";
import { runAction } from "@/hooks/use-action-form";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/crm";
import { notificationTypeMeta } from "@/lib/notifications";
import {
  disableBrowserPush,
  enableBrowserPush,
  getBrowserPushStatus,
  showBrowserNotification,
  type BrowserPushStatus,
} from "@/lib/browser-push";
import {
  clearReadNotificationsAction,
  deleteNotificationAction,
  markAllNotificationsReadAction,
  markNotificationReadAction,
} from "./actions";

export type NotificationRow = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: string | null;
  pushedAt: string | null;
  createdAt: string;
};

export function BrowserPushBanner() {
  const router = useRouter();
  const [status, setStatus] = useState<BrowserPushStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);

  const refresh = () => {
    void getBrowserPushStatus().then(setStatus);
  };

  useEffect(() => {
    refresh();
  }, []);

  async function onEnable() {
    setBusy(true);
    try {
      const r = await enableBrowserPush();
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
      refresh();
    } finally {
      setBusy(false);
    }
  }

  async function onDisable() {
    setBusy(true);
    try {
      const r = await disableBrowserPush();
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
      refresh();
    } finally {
      setBusy(false);
    }
  }

  async function onTest() {
    setTesting(true);
    try {
      const res = await fetch("/api/notifications/test", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        pushed?: number;
        total?: number;
        notificationId?: string | null;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "发送测试通知失败");
        return;
      }
      if ((data.pushed ?? 0) > 0) {
        toast.success(`已向 ${data.pushed} 台设备发送浏览器后台推送通知`);
      } else {
        // 如果尚未订阅 Web Push，但有本地通知权限，直接用浏览器通知 API 弹一条
        await showBrowserNotification({
          title: "测试通知：浏览器通知已连通",
          body: "已写入通知历史；在线上安全连接下关闭页面后也能继续收到后台推送。",
          link: "/notifications",
          tag: data.notificationId ? `crm-notif-${data.notificationId}` : "crm-test",
        });
        toast.success("已写入通知历史并触发浏览器通知");
      }
      router.refresh();
    } finally {
      setTesting(false);
    }
  }

  if (!status) {
    return (
      <section className="surface mb-4 flex items-center justify-between gap-3 px-4 py-3.5 text-sm text-muted-foreground">
        <span className="flex items-center gap-2">
          <LoaderCircle className="size-4" /> 正在检测浏览器通知状态…
        </span>
      </section>
    );
  }

  const isDenied = status.permission === "denied";
  const isPushReady = status.permission === "granted" && status.subscribed;
  const isLocalOnly = status.permission === "granted" && !status.subscribed;

  return (
    <section className="surface mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 md:px-5">
      <div className="flex min-w-0 items-start gap-3">
        <span
          className={cn(
            "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl",
            isPushReady
              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              : isDenied
                ? "bg-destructive/10 text-destructive"
                : "bg-brand-soft text-brand-ink",
          )}
        >
          {isDenied ? <BellOff className="size-4" /> : <Bell className="size-4" />}
        </span>
        <div className="min-w-0 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">
              {!status.supported
                ? "当前浏览器不支持系统通知"
                : isPushReady
                  ? "浏览器后台推送已开启"
                  : isLocalOnly
                    ? "已开启页面通知"
                    : isDenied
                      ? "浏览器通知权限已被拦截"
                      : "开启浏览器后台推送"}
            </p>
            {isPushReady && (
              <span className="text-xs text-muted-foreground tabular-nums">已连接 {Math.max(1, status.deviceCount)} 台设备</span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {!status.supported
              ? "请使用最新版 Chrome、Edge 或 Safari 访问。"
              : isPushReady
                ? "客户回复、到点提醒和审批结果会直接推送到系统通知栏，关闭页面也能收到。"
                : isDenied
                  ? "请在浏览器地址栏网站设置中将「通知」改为「允许」后刷新。"
                  : !status.secureContext
                    ? "当前仅支持打开页面时弹窗提醒，上线后会自动支持关闭页面后的后台推送。"
                    : "开启后，关闭页面也能第一时间收到客户回复与到点提醒。"}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {status.supported && !isPushReady && !isDenied && (
          <Button size="sm" onClick={onEnable} disabled={busy}>
            {busy ? <LoaderCircle className="size-4" /> : <Bell className="size-4" />}
            {isLocalOnly ? "启用后台推送" : "开启浏览器通知"}
          </Button>
        )}
        {status.supported && status.permission === "granted" && (
          <Button size="sm" variant="outline" onClick={onTest} disabled={testing}>
            {testing ? <LoaderCircle className="size-4" /> : <Send className="size-4" />}
            发送测试通知
          </Button>
        )}
        {isPushReady && (
          <Button size="sm" variant="ghost" onClick={onDisable} disabled={busy}>
            关闭当前设备推送
          </Button>
        )}
      </div>
    </section>
  );
}

export function NotificationHeaderActions({ hasUnread, hasRead }: { hasUnread: boolean; hasRead: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={pending || !hasUnread}
        onClick={() =>
          start(async () => {
            await runAction(markAllNotificationsReadAction());
            router.refresh();
          })
        }
      >
        <CheckCheck className="size-4" /> 全部标为已读
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={pending || !hasRead}
        onClick={() =>
          start(async () => {
            await runAction(clearReadNotificationsAction());
            router.refresh();
          })
        }
      >
        <Trash2 className="size-4" /> 清理已读
      </Button>
    </div>
  );
}

export function NotificationHistoryList({ rows, tz }: { rows: NotificationRow[]; tz: string }) {
  const router = useRouter();
  const [pendingId, setPendingId] = useState<string | null>(null);

  if (!rows.length) {
    return (
      <EmptyState icon={Bell} className="py-12">
        当前筛选下暂无通知记录
      </EmptyState>
    );
  }

  async function markRead(id: string) {
    setPendingId(id);
    try {
      await markNotificationReadAction(id);
      router.refresh();
    } finally {
      setPendingId(null);
    }
  }

  async function remove(id: string) {
    setPendingId(id);
    try {
      await runAction(deleteNotificationAction(id));
      router.refresh();
    } finally {
      setPendingId(null);
    }
  }

  return (
    <ul className="divide-y divide-border/70">
      {rows.map((n) => {
        const meta = notificationTypeMeta(n.type);
        const unread = !n.readAt;
        const href = n.link || "/todo";
        return (
          <li
            key={n.id}
            onClick={(e) => {
              if ((e.target as HTMLElement | null)?.closest("a, button")) return;
              if (window.getSelection()?.toString()) return;
              if (unread) void markNotificationReadAction(n.id);
              router.push(href);
            }}
            className={cn(
              "group flex cursor-pointer items-start gap-3 px-4 py-3.5 transition-colors hover:bg-muted/40 md:px-5",
              unread && "bg-primary/[0.03]",
            )}
          >
            <span
              className={cn(
                "mt-2 size-2 shrink-0 rounded-full",
                unread ? (n.type === "sequence_activated" ? "bg-emerald-500" : "bg-primary") : "bg-transparent",
              )}
              aria-label={unread ? "未读" : "已读"}
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge name={meta.label} color={meta.color} />
                <Link
                  href={href}
                  onClick={() => {
                    if (unread) void markNotificationReadAction(n.id);
                  }}
                  className={cn("text-sm font-medium hover:text-primary", unread ? "text-foreground" : "text-foreground/75")}
                >
                  {n.title}
                </Link>
              </div>
              {n.body && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{n.body}</p>}
              <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground tabular-nums">
                <span>{formatDateTime(n.createdAt, tz)}</span>
                {n.pushedAt && <span className="text-emerald-700 dark:text-emerald-400">已推送到浏览器</span>}
                {n.readAt && <span>已读</span>}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {unread && (
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={pendingId === n.id}
                  onClick={() => markRead(n.id)}
                  title="标为已读"
                  aria-label="标为已读"
                >
                  <Check className="size-3.5" />
                </Button>
              )}
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={pendingId === n.id}
                onClick={() => remove(n.id)}
                title="删除记录"
                aria-label="删除记录"
              >
                <Trash2 className="size-3.5" />
              </Button>
              <ChevronRight
                aria-hidden
                className="ml-0.5 size-4 text-muted-foreground/45 transition-all group-hover:translate-x-0.5 group-hover:text-foreground"
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
