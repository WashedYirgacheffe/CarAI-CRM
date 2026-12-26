"use client";

/** 浏览器原生通知 + Service Worker 后台 Web Push 订阅管理（关闭页面也能收到通知） */

export type BrowserPushStatus = {
  supported: boolean;
  pushSupported: boolean;
  secureContext: boolean;
  permission: NotificationPermission | "unsupported";
  subscribed: boolean;
  deviceCount: number;
};

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function registerNotificationWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !window.isSecureContext) {
    return null;
  }
  try {
    const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    return await navigator.serviceWorker.ready.catch(() => reg);
  } catch {
    return null;
  }
}

export async function getBrowserPushStatus(): Promise<BrowserPushStatus> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return {
      supported: false,
      pushSupported: false,
      secureContext: false,
      permission: "unsupported",
      subscribed: false,
      deviceCount: 0,
    };
  }
  const secureContext = window.isSecureContext;
  const pushSupported = secureContext && "serviceWorker" in navigator && "PushManager" in window;
  const permission = Notification.permission;
  let subscribed = false;
  let deviceCount = 0;

  if (pushSupported) {
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      subscribed = !!sub;
    } catch {}
  }

  try {
    const r = await fetch("/api/notifications/push", { cache: "no-store" });
    if (r.ok) {
      const j = (await r.json()) as { count?: number };
      deviceCount = j.count ?? 0;
    }
  } catch {}

  return { supported: true, pushSupported, secureContext, permission, subscribed, deviceCount };
}

async function uploadSubscription(sub: PushSubscription): Promise<number> {
  const json = sub.toJSON();
  const r = await fetch("/api/notifications/push", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      endpoint: sub.endpoint,
      keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
    }),
  });
  if (!r.ok) throw new Error("保存浏览器推送订阅失败");
  const data = (await r.json()) as { count?: number };
  return data.count ?? 1;
}

const PUSH_OPT_OUT_KEY = "cc_push_disabled";

function isPushOptedOut(): boolean {
  try {
    return typeof window !== "undefined" && localStorage.getItem(PUSH_OPT_OUT_KEY) === "1";
  } catch {
    return false;
  }
}

function setPushOptOut(disabled: boolean) {
  try {
    if (typeof window === "undefined") return;
    if (disabled) localStorage.setItem(PUSH_OPT_OUT_KEY, "1");
    else localStorage.removeItem(PUSH_OPT_OUT_KEY);
  } catch {}
}

/** 主动申请浏览器通知权限并订阅 Web Push（后台推送） */
export async function enableBrowserPush(): Promise<{
  ok: boolean;
  mode?: "push" | "local";
  message: string;
  deviceCount?: number;
}> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return { ok: false, message: "当前浏览器不支持系统通知" };
  }
  setPushOptOut(false);
  let permission = Notification.permission;
  if (permission === "default") {
    permission = await Notification.requestPermission();
  }
  if (permission !== "granted") {
    return { ok: false, message: "浏览器通知权限未开启，请在地址栏左侧网站设置中允许通知" };
  }

  const pushSupported = window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window;
  if (!pushSupported) {
    return {
      ok: true,
      mode: "local",
      message: window.isSecureContext
        ? "已开启浏览器通知（当前浏览器不支持后台 Push，将在打开页面时弹窗提醒）"
        : "已开启浏览器通知（非 HTTPS 环境下仅支持页面打开时提醒；部署 HTTPS 后自动支持关闭页面后台推送）",
    };
  }

  try {
    const reg = await registerNotificationWorker();
    if (!reg) {
      return { ok: true, mode: "local", message: "已开启浏览器通知（Service Worker 注册失败，暂仅在页面打开时提醒）" };
    }
    const cfgRes = await fetch("/api/notifications/push", { cache: "no-store" });
    if (!cfgRes.ok) throw new Error("获取推送密钥失败");
    const { publicKey } = (await cfgRes.json()) as { publicKey: string };

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }
    const deviceCount = await uploadSubscription(sub);
    return {
      ok: true,
      mode: "push",
      deviceCount,
      message: "已开启浏览器后台推送！即使关闭 CRM 页面也能实时收到系统通知。",
    };
  } catch (e) {
    return {
      ok: true,
      mode: "local",
      message: `已开启页面内浏览器通知，但后台推送订阅未成功（${(e as Error).message || "浏览器推送服务暂不可达"}）`,
    };
  }
}

/** 取消当前浏览器的后台推送订阅（persistOptOut=true 记住用户手动关闭偏好，刷新页面不自动重连） */
export async function disableBrowserPush(opts: { persistOptOut?: boolean } = {}): Promise<{ ok: boolean; message: string }> {
  if (opts.persistOptOut !== false) setPushOptOut(true);
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return { ok: true, message: "已关闭" };
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      await fetch("/api/notifications/push", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      }).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    }
    return { ok: true, message: "已关闭当前浏览器的后台推送" };
  } catch {
    return { ok: false, message: "取消订阅失败，请重试" };
  }
}

let syncedOnce = false;
/** 如果用户已经授过浏览器通知权限且未手动关闭，静默同步一次 Service Worker 与 Web Push 订阅 */
export async function syncExistingPushSubscription() {
  if (syncedOnce || typeof window === "undefined" || !("Notification" in window)) return;
  if (isPushOptedOut()) return;
  if (Notification.permission !== "granted") return;
  if (!window.isSecureContext || !("serviceWorker" in navigator) || !("PushManager" in window)) return;
  syncedOnce = true;
  try {
    const reg = await registerNotificationWorker();
    if (!reg) return;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const cfgRes = await fetch("/api/notifications/push", { cache: "no-store" });
      if (!cfgRes.ok) return;
      const { publicKey } = (await cfgRes.json()) as { publicKey?: string };
      if (!publicKey) return;
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }
    if (sub) await uploadSubscription(sub);
  } catch {
    // 静默忽略，不影响页面主流程
  }
}

/** 前台兜底直接调用浏览器原生通知（与 Service Worker 后台推送共用相同 tag，避免重复弹窗） */
export async function showBrowserNotification(input: { title: string; body?: string | null; link?: string | null; tag: string }) {
  if (typeof window === "undefined" || !("Notification" in window) || Notification.permission !== "granted") return;
  const targetUrl = input.link || "/notifications";

  if (window.isSecureContext && "serviceWorker" in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      if (reg?.active) {
        await reg.showNotification(input.title, {
          body: input.body || undefined,
          icon: "/brand/icon-192.png",
          badge: "/brand/icon-192.png",
          tag: input.tag,
          data: { url: targetUrl },
        });
        return;
      }
    } catch {}
  }

  try {
    const n = new Notification(input.title, {
      body: input.body || undefined,
      icon: "/brand/icon-192.png",
      tag: input.tag,
    });
    n.onclick = () => {
      window.focus();
      window.location.assign(targetUrl);
      n.close();
    };
  } catch {}
}
