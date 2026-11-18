import { call, type InboxResult } from "./api.ts";

// Browser notifications, from the dashboard's side, in two modes:
// - push: Web Push. The service worker (public/sw.js) shows what the server sends, even with no tab
//   open. On is the browser's permission, a push subscription made with the server's VAPID key
//   (/push-key), and push_subscribe so the server can send to it.
// - tab: for browsers that cannot receive push (Helium and other privacy browsers leave out the push
//   service). While a reply-guy tab is open, even hidden, it checks the inbox every minute and shows
//   the same notification itself, through the browser's local Notification API.
// Turning on tries push first and falls back to tab mode when the browser's push service fails.

export type PushState =
  /** This browser cannot show notifications at all. */
  | "unsupported"
  /** You said no to notifications for this site; only the browser's settings can undo it. */
  | "blocked"
  | "off"
  /** Web Push: notified even with no reply-guy tab open. */
  | "on"
  /** In-tab: notified while a reply-guy tab is open. */
  | "tab";

const TAB_MODE = "reply-guy:notify-tab";
const SEEN = "reply-guy:notify-seen";

const canNotify = () => "Notification" in window;
const canPush = () =>
  "serviceWorker" in navigator && "PushManager" in window && canNotify();

// Storage can be blocked: tab mode then lasts until the page reloads.
const memory = new Map<string, string>();
const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return memory.get(key) ?? null;
    }
  },
  set(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      if (value === null) memory.delete(key);
      else memory.set(key, value);
    }
  },
};

/** Registers the service worker; called once at start. */
export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch((e: unknown) => {
    console.warn("reply-guy: the service worker did not register", e);
  });
}

export async function pushState(): Promise<PushState> {
  if (!canNotify()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  if (Notification.permission !== "granted") return "off";
  if (store.get(TAB_MODE)) return "tab";
  if (!canPush()) return "off";
  const registration = await navigator.serviceWorker.ready;
  return (await registration.pushManager.getSubscription()) ? "on" : "off";
}

/**
 * Asks for permission, then tries Web Push; when this browser cannot push (no push support, or its
 * push service refuses), turns on in-tab notifications instead. Says which it got.
 */
export async function turnOn(): Promise<PushState> {
  if (!canNotify()) throw new Error("This browser cannot show notifications.");
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error("Notifications were not allowed.");
  try {
    await subscribe();
    store.set(TAB_MODE, null);
    return "on";
  } catch (e) {
    if (e instanceof ServerError) throw e;
    // The browser's own push service failed (Helium, or push switched off): notify from the tab.
    store.set(TAB_MODE, "1");
    return "tab";
  }
}

export async function turnOff(): Promise<void> {
  store.set(TAB_MODE, null);
  if (!canPush()) return;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return;
  await call("push_unsubscribe", { endpoint: subscription.endpoint });
  await subscription.unsubscribe();
}

/** A problem on reply-guy's side, not the browser's: no fallback hides it. */
class ServerError extends Error {}

async function subscribe(): Promise<void> {
  if (!canPush()) throw new Error("No Web Push in this browser");
  const res = await fetch("/push-key");
  if (!res.ok)
    throw new ServerError("Notifications are not set up on the server yet.");
  const { publicKey } = (await res.json()) as { publicKey: string };
  const registration = await navigator.serviceWorker.ready;
  // A subscription made with another key (keys changed) would never be delivered: start fresh.
  await (await registration.pushManager.getSubscription())?.unsubscribe();
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: fromBase64Url(publicKey),
  });
  const json = subscription.toJSON() as {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  };
  try {
    await call("push_subscribe", { endpoint: json.endpoint, keys: json.keys });
  } catch (e) {
    throw new ServerError(e instanceof Error ? e.message : String(e));
  }
}

// --- In-tab notifications ---

/** How often a reply-guy tab checks the inbox: about what a hidden tab's timers allow anyway. */
const EVERY_MS = 60_000;

/** "4 new posts" / "1 to reply, 1 maybe, 2 filtered · @alice: …", as push.notify writes it. */
export function announcement(inbox: InboxResult, fresh: Set<string>) {
  const lists = [
    ["to reply", inbox.pending],
    ["maybe", inbox.maybe ?? []],
    ["filtered", inbox.filtered ?? []],
  ] as const;
  const counts = lists
    .map(
      ([name, list]) =>
        [name, list.filter((p) => fresh.has(p.postId)).length] as const,
    )
    .filter(([, n]) => n > 0);
  const total = counts.reduce((n, [, c]) => n + c, 0);
  const top = inbox.pending.find((p) => fresh.has(p.postId));
  const text = top?.text.replace(/\s+/g, " ") ?? "";
  const excerpt = top
    ? ` · @${top.handle}: ${text.slice(0, 90)}${text.length > 90 ? "…" : ""}`
    : "";
  return {
    title: `${total} new post${total === 1 ? "" : "s"}`,
    body: `${counts.map(([name, n]) => `${n} ${name}`).join(", ")}${excerpt}`,
  };
}

/**
 * While this tab is open and tab mode is on, checks the inbox every minute. Posts that appeared
 * while the tab was hidden are announced in one notification; while it is visible, what is there
 * counts as seen. The first check only takes note. Returns a function that stops it.
 */
export function watchInTab(): () => void {
  let running = false;
  const check = async () => {
    if (running || !store.get(TAB_MODE)) return;
    if (Notification.permission !== "granted") return;
    running = true;
    try {
      const inbox = await call<InboxResult>("inbox");
      const open = [
        ...inbox.pending,
        ...(inbox.maybe ?? []),
        ...(inbox.filtered ?? []),
      ].map((p) => p.postId);
      const before = store.get(SEEN);
      const seen = new Set<string>(
        before ? (JSON.parse(before) as string[]) : [],
      );
      const fresh = new Set(open.filter((id) => !seen.has(id)));
      if (before && fresh.size > 0 && document.hidden) {
        const message = announcement(inbox, fresh);
        await show(message.title, message.body);
      }
      const remembered = [
        ...open,
        ...[...seen].filter((id) => !open.includes(id)),
      ];
      store.set(SEEN, JSON.stringify(remembered.slice(0, 1000)));
    } catch {
      // Signed out, offline, or the server busy: try again next minute.
    } finally {
      running = false;
    }
  };
  void check();
  const timer = setInterval(() => void check(), EVERY_MS);
  return () => clearInterval(timer);
}

/** Through the service worker when there is one (its click handler opens the inbox), else directly. */
async function show(title: string, body: string): Promise<void> {
  const options = {
    body,
    tag: "reply-guy-inbox",
    icon: "/icons/icon-192.png",
    data: { url: "/inbox" },
  };
  const registration =
    "serviceWorker" in navigator
      ? await navigator.serviceWorker.getRegistration()
      : undefined;
  if (registration) return registration.showNotification(title, options);
  const n = new Notification(title, options);
  n.onclick = () => {
    window.focus();
    location.assign("/inbox");
  };
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const base64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}
