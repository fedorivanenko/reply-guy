import { isOf, kindId, newFact } from "@kbs/core";
import {
  ME,
  type Mine,
  MY_REPLIES_DAYS,
  type MyReply,
  mineKind,
  myReplyKind,
  REACTION_DAYS,
  type Reaction,
  type ReactionCounts,
  reactionKind,
  type Usage,
  usageKind,
  X_PRICE,
} from "@reply-guy/facts";
import { z } from "zod";
import { define, whenXFailed } from "./services.ts";
import { addUsage } from "./spend.ts";
import { newerId } from "./timeline.ts";

/** The effect a newly found reply asks for: mark the post it answers as replied. */
export const REPLIED_EFFECT = "replied";
export interface RepliedPayload {
  postId: string;
}

const DAY = 86_400_000;
const utcDay = (iso: string) => iso.slice(0, 10);

/**
 * Reads your own posts on X, as you, and records your replies and how they land. Every run asks only
 * for what is new (since_id), which X does not bill when there is nothing; the first run of each UTC
 * day reads the last REACTION_DAYS again, for every recent reply's counts, at one owned read per post
 * (X bills a post once per UTC day). A reply's counts are taken whenever it is read: when it is found,
 * then once a day for REACTION_DAYS. A newly found reply also marks the post it answers as replied, as
 * the Replied button does, through the `replied` effect, so the button is optional.
 */
export const mineRead = define({
  name: "x.mine.read",
  version: 2,
  label: "Read your own replies on X",
  description: `Reads your own posts on X, as you: records your replies (kept ${MY_REPLIES_DAYS} days) and their counts, once per UTC day for ${REACTION_DAYS} days, and marks each post you answered as replied.`,
  input: z.object({}),
  produces: [
    kindId(mineKind),
    kindId(myReplyKind),
    kindId(reactionKind),
    kindId(usageKind),
  ],
  source: () => "mine|me",
  mode: "queued",
  async run({ spaceId, previous, services, now }) {
    const cursor = previous.find((f) => isOf(f, mineKind))?.value as
      | Mine
      | undefined;
    const today = utcDay(now);
    const counting = cursor?.countsDay !== today;
    const read = await services.me.posts({
      spaceId,
      // The day's first read takes every recent reply again, for its counts.
      sinceId: counting ? null : (cursor?.newestId ?? null),
      startTime: new Date(Date.parse(now) - REACTION_DAYS * DAY).toISOString(),
    });
    if (!read.ok) return whenXFailed(read);

    const replies = new Map(
      previous
        .filter((f) => isOf(f, myReplyKind))
        .map((f) => [f.key, f.value as MyReply]),
    );
    const reactions = new Map(
      previous
        .filter((f) => isOf(f, reactionKind))
        .map((f) => [f.key, f.value as Reaction]),
    );
    const found: MyReply[] = [];
    let newestId =
      cursor?.accountId === read.value.accountId ? cursor.newestId : null;

    for (const p of read.value.posts) {
      newestId = newerId(newestId, p.id);
      if (!p.inReplyToId) continue;
      if (!replies.has(p.id)) {
        const reply: MyReply = {
          replyId: p.id,
          toPostId: p.inReplyToId,
          toAccountId: p.inReplyToAccountId,
          conversationId: p.conversationId,
          text: p.text,
          createdAt: p.createdAt,
        };
        replies.set(p.id, reply);
        found.push(reply);
      }
      const age = Date.parse(now) - Date.parse(p.createdAt);
      if (p.metrics && age < REACTION_DAYS * DAY) {
        const counts: ReactionCounts = { day: today, ...p.metrics };
        const days = (reactions.get(p.id)?.days ?? []).filter(
          (d) => d.day !== today,
        );
        reactions.set(p.id, { replyId: p.id, days: [...days, counts] });
      }
    }

    // Kept MY_REPLIES_DAYS, with their counts.
    const kept = [...replies.values()].filter(
      (r) => Date.parse(now) - Date.parse(r.createdAt) < MY_REPLIES_DAYS * DAY,
    );
    const mine: Mine = {
      accountId: read.value.accountId,
      newestId,
      countsDay: counting ? today : (cursor?.countsDay ?? null),
    };
    return {
      ok: true,
      facts: [
        newFact(mineKind, ME, mine, now),
        newFact(
          usageKind,
          "mine",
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
        ...kept.map((r) => newFact(myReplyKind, r.replyId, r, r.createdAt)),
        ...kept.flatMap((r) => {
          const reaction = reactions.get(r.replyId);
          return reaction
            ? [newFact(reactionKind, r.replyId, reaction, now)]
            : [];
        }),
      ],
      effects: found.map((r) => ({
        name: REPLIED_EFFECT,
        deps: [r.replyId],
        payload: { postId: r.toPostId } satisfies RepliedPayload,
      })),
    };
  },
});
