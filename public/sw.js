/* 车车外贸 CRM Service Worker：接收后台 Web Push 并在页面关闭时弹出系统通知 */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {
    title: "车车外贸 CRM 通知",
    body: "你有一条新的站内消息",
    link: "/notifications",
    tag: "crm-notification",
    id: null,
  };
  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  const options = {
    body: payload.body || undefined,
    icon: "/brand/icon-192.png",
    badge: "/brand/icon-192.png",
    tag: payload.tag || (payload.id ? `crm-notif-${payload.id}` : "crm-notification"),
    renotify: true,
    data: {
      url: payload.link || "/notifications",
      id: payload.id || null,
    },
  };

  event.waitUntil(self.registration.showNotification(payload.title || "车车外贸 CRM", options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const targetPath = typeof data.url === "string" && data.url ? data.url : "/notifications";
  const targetUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.startsWith(self.location.origin) && "focus" in client) {
          return client.focus().then((focused) => {
            if (focused && "navigate" in focused && focused.url !== targetUrl) {
              return focused.navigate(targetUrl).catch(() => focused);
            }
            return focused;
          });
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
