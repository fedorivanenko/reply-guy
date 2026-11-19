import { EVERY, isOf, kindId, newFact, ref } from "@kbs/core";
import {
  type Answer,
  answerKind,
  ME,
  type Mention,
  type Mentions,
  MY_REPLIES_DAYS,
  mentionKind,
  mentionsKind,
  myReplyKind,
  profileKind,
  pushSubscriptionKind,
  type Usage,
  usageKind,
  X_PRICE,
} from "@reply-guy/facts";
import { z } from "zod";
import type { NotifyPayload } from "./push.ts";
import { define, whenXFailed } from "./services.ts";
import { addUsage } from "./spend.ts";
import { newerId } from "./timeline.ts";

const DAY = 86_400_000;
/** An answer newer than this is announced; an older one, found late, is only recorded. */
export const ANNOUNCE_HOURS = 24;

/**
 * Reads your mentions on X, as you, and records the replies to your posts among them (kept
 * MY_REPLIES_DAYS). Every run asks only for what is new (since_id), which X does not bill when there
 * is nothing; the first goes back MY_REPLIES_DAYS. Plain mentions, and replies to someone else, are
 * read (and billed) but not recorded.
 */
export const mentionsRead = define({
  name: "x.mentions.read",
  version: 2,
  label: "Read the replies to your posts on X",
  description: `Reads your mentions on X, as you, and records the replies to your posts among them (kept ${MY_REPLIES_DAYS} days).`,
  input: z.object({}),
  produces: [kindId(mentionsKind), kindId(mentionKind), kindId(usageKind)],
  source: () => "mentions|me",
  mode: "queued",
  async run({ spaceId, previous, services, now }) {
    const cursor = previous.find((f) => isOf(f, mentionsKind))?.value as
      | Mentions
      | undefined;
    const read = await services.me.mentions({
      spaceId,
      sinceId: cursor?.newestId ?? null,
      startTime: new Date(
        Date.parse(now) - MY_REPLIES_DAYS * DAY,
      ).toISOString(),
    });
    if (!read.ok) return whenXFailed(read);
    const me = read.value.accountId;

    const mentions = new Map(
      previous
        .filter((f) => isOf(f, mentionKind))
        .map((f) => [f.key, f.value as Mention]),
    );
    let newestId = cursor?.accountId === me ? cursor.newestId : null;
    for (const p of read.value.posts) {
      newestId = newerId(newestId, p.id);
      // A reply to one of your posts; not your own, not a reply to someone else.
      if (!p.inReplyToId || p.inReplyToAccountId !== me || p.authorId === me)
        continue;
      mentions.set(p.id, {
        mentionId: p.id,
        authorId: p.authorId,
        toPostId: p.inReplyToId,
        text: p.text,
        createdAt: p.createdAt,
      });
    }
    const kept = [...mentions.values()].filter(
      (m) => Date.parse(now) - Date.parse(m.createdAt) < MY_REPLIES_DAYS * DAY,
    );
    return {
      ok: true,
      facts: [
        newFact(mentionsKind, ME, { accountId: me, newestId }, now),
        newFact(
          usageKind,
          "mentions",
          addUsage(
            previous.find((f) => isOf(f, usageKind))?.value as
              | Usage
              | undefined,
            now,
            {
              posts: read.value.posts.length,
              users: 0,
              usd: read.value.posts.length * X_PRICE.owned,
            },
          ),
          now,
        ),
        ...kept.map((m) => newFact(mentionKind, m.mentionId, m, m.createdAt)),
      ],
    };
  },
});

/**
 * Finds the answers to your replies: a reply to your reply, by the author you replied to. Standing:
 * runs whenever your replies or the replies to your posts change, so it does not matter which of
 * the two reads came first. A new answer from the last ANNOUNCE_HOURS is announced to your
 * browsers, once (the effect is keyed by the answer).
 */
export const answerMatch = define({
  name: "answer.match",
  version: 1,
  label: "Find the answers to your replies",
  description:
    "Records each answer to one of your replies by the author you replied to, and announces a new one to your browsers.",
  input: z.object({}),
  produces: [kindId(answerKind)],
  source: () => "answers|me",
  reads: () => [
    ref(myReplyKind, EVERY),
    ref(mentionKind, EVERY),
    ref(profileKind, EVERY),
    ref(pushSubscriptionKind, EVERY),
  ],
  standing: true,
  mode: "inline",
  async run({ every, previous, now }) {
    const replies = new Map(
      every(myReplyKind).map((f) => [f.value.replyId, f.value]),
    );
    const answers: Answer[] = [];
    for (const { value: m } of every(mentionKind)) {
      const reply = replies.get(m.toPostId);
      if (!reply || !m.authorId || m.authorId !== reply.toAccountId) continue;
      answers.push({
        answerId: m.mentionId,
        replyId: reply.replyId,
        authorId: m.authorId,
        text: m.text,
        createdAt: m.createdAt,
      });
    }
    const facts = answers.map((a) =>
      newFact(answerKind, a.answerId, a, a.createdAt),
    );

    const known = new Set(
      previous.filter((f) => isOf(f, answerKind)).map((f) => f.key),
    );
    const subscriptions = every(pushSubscriptionKind).map((s) => ({
      endpoint: s.value.endpoint,
      keys: s.value.keys,
    }));
    const handles = new Map(
      every(profileKind).map((f) => [f.value.accountId, f.value.handle]),
    );
    const fresh = answers.filter(
      (a) =>
        !known.has(a.answerId) &&
        Date.parse(now) - Date.parse(a.createdAt) < ANNOUNCE_HOURS * 3600_000,
    );
    if (subscriptions.length === 0) return { ok: true, facts };
    return {
      ok: true,
      facts,
      effects: fresh.map((a) => ({
        name: "notify",
        deps: [a.answerId],
        payload: {
          subscriptions,
          message: announceAnswer(a, handles.get(a.authorId) ?? null),
        } satisfies NotifyPayload,
      })),
    };
  },
});

/** "@alice answered your reply" with the answer's start, opening it on X. */
export function announceAnswer(a: Answer, handle: string | null) {
  const text = a.text
    .replace(/^(@\w+\s+)+/, "")
    .replace(/\s+/g, " ")
    .trim();
  return {
    title: `${handle ? `@${handle}` : "The author"} answered your reply`,
    body: text.length > 120 ? `${text.slice(0, 120)}…` : text,
    url: `https://x.com/i/status/${a.answerId}`,
    tag: `reply-guy-answer-${a.answerId}`,
  };
}
