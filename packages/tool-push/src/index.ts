import { buildPushPayload } from "@block65/webcrypto-web-push";
import type { NotifyPayload } from "@reply-guy/producers";

// Web Push delivery of push.notify's effect, on @block65/webcrypto-web-push 2.0.0 (RFC 8291
// encryption, RFC 8292 VAPID; audited against RFC 8291's test vector before it was pinned). The
// library builds each request; this sends it. Runs anywhere fetch and WebCrypto do.

/** The part of fetch this uses, so tests pass a fake. */
export type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: Uint8Array },
) => Promise<{ status: number; text(): Promise<string> }>;

export interface Vapid {
  /** Uncompressed P-256 public key, base64url (what browsers subscribe with). */
  publicKey: string;
  /** The private key's d, base64url. */
  privateKey: string;
  /** How a push service can reach the sender: a URL or a mailto:. */
  subject: string;
}

export interface Sent {
  delivered: number;
  /** Subscriptions the push service says are gone (404, 410): drop them. */
  gone: string[];
  /** Other failures, by endpoint origin: worth a retry. */
  failed: string[];
}

/** How long a push service keeps a message for a browser that is offline or asleep. */
const TTL_SECONDS = 4 * 60 * 60;

export async function sendPush(
  payload: NotifyPayload,
  options: { vapid: Vapid; fetch?: Fetch },
): Promise<Sent> {
  const fetchFn = options.fetch ?? globalFetch();
  const sent: Sent = { delivered: 0, gone: [], failed: [] };
  for (const subscription of payload.subscriptions) {
    const request = await buildPushPayload(
      {
        data: payload.message,
        options: {
          ttl: TTL_SECONDS,
          urgency: "normal",
          // One topic: a newer announcement replaces one not yet delivered.
          topic: "inbox",
        },
      },
      { ...subscription, expirationTime: null },
      options.vapid,
    );
    let status: number;
    try {
      const res = await fetchFn(subscription.endpoint, {
        method: "POST",
        headers: request.headers,
        body: request.body,
      });
      status = res.status;
    } catch {
      status = 0;
    }
    if (status >= 200 && status < 300) sent.delivered++;
    else if (status === 404 || status === 410)
      sent.gone.push(subscription.endpoint);
    else sent.failed.push(`${originOf(subscription.endpoint)} (${status})`);
  }
  return sent;
}

/** "https://fcm.googleapis.com/fcm/send/abc" → "https://fcm.googleapis.com": no subscription id in logs. */
const originOf = (endpoint: string) =>
  /^[a-z]+:\/\/[^/]+/i.exec(endpoint)?.[0] ?? "unknown";

function globalFetch(): Fetch {
  const f = (globalThis as { fetch?: Fetch }).fetch;
  if (!f) throw new Error("No fetch here: pass one to sendPush");
  return f.bind(globalThis) as Fetch;
}
