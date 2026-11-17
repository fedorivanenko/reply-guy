import { EVERY, fnv1a, isOf, kindId, newFact, ref } from "@kbs/core";
import {
  type Inbox,
  inboxKind,
  ME,
  type Notified,
  notifiedKind,
  pushSubscriptionKind,
} from "@reply-guy/facts";
import { z } from "zod";
import { define } from "./services.ts";

// Browser notifications. A browser subscribes (push.subscribe); whenever the inbox gains posts,
// push.notify asks for one `notify` effect announcing them all, which the app delivers by Web Push.
// Announcing is the effect, so the engine runs it once per set of new posts, after the commit.

/** The key a subscription is kept under: a digest of its endpoint. */
export const subscriptionKey = (endpoint: string) => fnv1a(endpoint);

/** Turns notifications on for a browser, or off with {"subscribed": false}. */
export const pushSubscribe = define({
  name: "push.subscribe",
  version: 1,
  label: "Turn notifications on or off for a browser",
  description:
    'Takes a browser\'s push subscription {"endpoint", "keys": {"p256dh", "auth"}}, or {"endpoint", "subscribed": false} to stop.',
  input: z.object({
    endpoint: z.string().url(),
    keys: z
      .object({ p256dh: z.string().min(1), auth: z.string().min(1) })
      .optional(),
    subscribed: z.boolean().default(true),
  }),
  produces: [kindId(pushSubscriptionKind)],
  source: ({ endpoint }) => `push|${subscriptionKey(endpoint)}`,
  mode: "inline",
  async run({ input, now }) {
    // Nothing for the source removes the subscription.
    if (!input.subscribed) return { ok: true, facts: [] };
    if (!input.keys)
      return { ok: false, reason: "A subscription needs its keys" };
    return {
      ok: true,
      facts: [
        newFact(
          pushSubscriptionKind,
          subscriptionKey(input.endpoint),
          { endpoint: input.endpoint, keys: input.keys, since: now },
          now,
        ),
      ],
    };
  },
});

/** At most this many announced ids are remembered; the inbox only holds 48 hours anyway. */
const REMEMBER = 1000;

export interface NotifyPayload {
  subscriptions: { endpoint: string; keys: { p256dh: string; auth: string } }[];
  message: { title: string; body: string; url: string; tag: string };
}

/** "5 new posts" and "2 to reply, 1 maybe, 2 filtered · @alice: Spent the weekend…". */
export function announcement(inbox: Inbox, fresh: Set<string>) {
  const lists = [
    ["to reply", inbox.pending],
    ["maybe", inbox.maybe ?? []],
    ["filtered", inbox.filtered ?? []],
  ] as const;
  const counts = lists
    .map(
      ([name, list]) =>
        [name, list.filter((p) => fresh.has(p.postId))] as const,
    )
    .filter(([, list]) => list.length > 0);
  const total = counts.reduce((n, [, list]) => n + list.length, 0);
  const top = inbox.pending.find((p) => fresh.has(p.postId));
  const excerpt = top
    ? ` · @${top.handle}: ${top.text.replace(/\s+/g, " ").slice(0, 90)}${top.text.length > 90 ? "…" : ""}`
    : "";
  return {
    title: `${total} new post${total === 1 ? "" : "s"}`,
    body: `${counts.map(([name, list]) => `${list.length} ${name}`).join(", ")}${excerpt}`,
    url: "/inbox",
    tag: "reply-guy-inbox",
  };
}

/**
 * Announces new posts. Standing: runs whenever the inbox or your browsers change. A post is new
 * when the inbox holds it and it was not announced before; all of a run's new posts go in one
 * notification. The first run only takes note of what is there: turning notifications on does not
 * announce the inbox you already have.
 */
export const pushNotify = define({
  name: "push.notify",
  version: 1,
  label: "Announce new posts",
  description:
    "Sends one browser notification for the posts newly in your inbox, to every browser you turned notifications on in.",
  input: z.object({}),
  produces: [kindId(notifiedKind)],
  source: () => "notify|me",
  reads: () => [ref(inboxKind, ME), ref(pushSubscriptionKind, EVERY)],
  standing: true,
  mode: "inline",
  async run({ get, every, previous, now }) {
    const inbox = get(inboxKind, ME);
    if (!inbox) return { ok: true, facts: [] };
    const open = [
      ...inbox.pending,
      ...(inbox.maybe ?? []),
      ...(inbox.filtered ?? []),
    ].map((p) => p.postId);
    const before = previous.find((f) => isOf(f, notifiedKind))?.value as
      | Notified
      | undefined;
    const seen = new Set(before?.postIds ?? []);
    const fresh = new Set(before ? open.filter((id) => !seen.has(id)) : []);
    const remembered = [
      ...open,
      ...(before?.postIds ?? []).filter((id) => !open.includes(id)),
    ].slice(0, REMEMBER);
    const facts = [newFact(notifiedKind, ME, { postIds: remembered }, now)];

    const subscriptions = every(pushSubscriptionKind).map((s) => ({
      endpoint: s.value.endpoint,
      keys: s.value.keys,
    }));
    if (fresh.size === 0 || subscriptions.length === 0)
      return { ok: true, facts };
    const payload: NotifyPayload = {
      subscriptions,
      message: announcement(inbox, fresh),
    };
    return {
      ok: true,
      facts,
      effects: [{ name: "notify", deps: [...fresh].sort(), payload }],
    };
  },
});
