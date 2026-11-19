// reply-guy's service worker: shows the notification a pull sends (one per pull with new posts),
// and opens the inbox when it is clicked. While a reply-guy tab is open and visible, it shows
// nothing: the inbox already says what is new. Plain JavaScript, served as is.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let message = { title: "New posts", body: "", url: "/inbox", tag: "reply-guy-inbox" };
      try {
        message = { ...message, ...event.data.json() };
      } catch {
        // No payload, or not JSON: a plain notice still helps.
      }
      const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (tabs.some((tab) => tab.visibilityState === "visible")) return;
      await self.registration.showNotification(message.title, {
        body: message.body,
        tag: message.tag,
        renotify: true,
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        data: { url: message.url },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? "/inbox", self.location.origin).href;
  event.waitUntil(
    (async () => {
      // Elsewhere (an answer on X): a window of its own.
      if (!url.startsWith(self.location.origin)) {
        await self.clients.openWindow(url);
        return;
      }
      const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = tabs.find((tab) => tab.url.startsWith(self.location.origin));
      if (open) {
        await open.focus();
        if ("navigate" in open) await open.navigate(url);
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
