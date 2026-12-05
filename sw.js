// EPOCH Team Management — service worker: shows push notifications on the phone/computer.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (_) { d = { body: event.data && event.data.text() }; }
  const scope = self.registration.scope;
  event.waitUntil((async () => {
    if (d.unread && self.navigator.setAppBadge) self.navigator.setAppBadge(d.unread).catch(() => {});
    await self.registration.showNotification(d.title || "EPOCH Team", {
      body: d.body || "",
      icon: scope + "images/icon-192.png",
      badge: scope + "images/badge-96.png",
      tag: d.id || undefined,
      data: { id: d.id || "", link: d.link || "" },
    });
    // Let an open app refresh its bell
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    wins.forEach((w) => w.postMessage({ type: "push" }));
  })());
});

// The phone replaced its push registration: make a new one and let the app save it
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const key = event.oldSubscription && event.oldSubscription.options && event.oldSubscription.options.applicationServerKey;
    if (key) { try { await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); } catch (_) {} }
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    wins.forEach((w) => w.postMessage({ type: "resync" }));
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { id, link } = event.notification.data || {};
  const scope = self.registration.scope;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const win = wins.find((w) => w.url.startsWith(scope));
    if (win) {
      await win.focus();
      win.postMessage({ type: "open", id, link });
    } else {
      await self.clients.openWindow(scope + (id ? `?n=${encodeURIComponent(id)}` : "") + (link || ""));
    }
  })());
});
