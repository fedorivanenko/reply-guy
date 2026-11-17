import { call } from "./api.ts";

// Browser notifications, from the dashboard's side: the service worker (public/sw.js) shows them;
// this turns them on or off for this browser. On is: the browser's permission, a push subscription
// made with the server's VAPID key (/push-key), and push_subscribe so the server can send to it.

export type PushState =
  /** This browser cannot (on iPhone: until reply-guy is added to the home screen). */
  | "unsupported"
  /** You said no to notifications for this site; only the browser's settings can undo it. */
  | "blocked"
  | "off"
  | "on";

const supported = () =>
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

/** Registers the service worker; called once at start. */
export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch((e: unknown) => {
    console.warn("reply-guy: the service worker did not register", e);
  });
}

export async function pushState(): Promise<PushState> {
  if (!supported()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  return subscription && Notification.permission === "granted" ? "on" : "off";
}

/** Asks for permission, subscribes with the server's key, and tells the server. */
export async function turnOn(): Promise<void> {
  if (!supported()) throw new Error("This browser cannot show notifications.");
  const res = await fetch("/push-key");
  if (!res.ok)
    throw new Error("Notifications are not set up on the server yet.");
  const { publicKey } = (await res.json()) as { publicKey: string };
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error("Notifications were not allowed.");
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
  await call("push_subscribe", { endpoint: json.endpoint, keys: json.keys });
}

export async function turnOff(): Promise<void> {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return;
  await call("push_unsubscribe", { endpoint: subscription.endpoint });
  await subscription.unsubscribe();
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const base64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}
