import {
  answers,
  EVERY,
  type FactKind,
  type FactRef,
  kindId,
  newFact,
  ref,
} from "@kbs/core";
import { skillActiveKind } from "@kbs/skill";
import {
  answerKind,
  type InboxAnswer,
  type InboxPost,
  inboxKind,
  interestKind,
  labelKind,
  MAYBE_BELOW,
  ME,
  myReplyKind,
  outcomeKind,
  postKind,
  profileKind,
  timelineKind,
  verdictKind,
  WINDOW_HOURS,
  watchKind,
} from "@reply-guy/facts";
import { z } from "zod";
import { define } from "./services.ts";
import { cutoffOf, TRIAGE_PRODUCER } from "./skill.ts";
import { upgradePost } from "./timeline.ts";

/**
 * The posts waiting for you. Standing: built whenever what it reads changes. It is also what drives
 * the build: it needs a timeline for every watched account and a verdict for every post inside the
 * window, and reports the ones it lacks as missing, so the engine builds them and runs it again.
 */
export const inbox = define({
  name: "inbox",
  version: 6,
  label: "Posts waiting for a reply",
  description: `Lists the posts of the last ${WINDOW_HOURS}h that you have not replied to, skipped or judged not for you, best first: the relevant ones and the ones you picked, the ones up to ${MAYBE_BELOW} under your threshold, and the rest. Also the answers to your replies you have not replied to or skipped.`,
  input: z.object({}),
  produces: [kindId(inboxKind)],
  source: () => "inbox|me",
  reads: () => [
    ref(watchKind, EVERY),
    ref(postKind, EVERY),
    ref(outcomeKind, EVERY),
    ref(labelKind, EVERY),
    ref(interestKind, ME),
    ref(skillActiveKind, TRIAGE_PRODUCER),
    ref(answerKind, EVERY),
    ref(myReplyKind, EVERY),
    ref(profileKind, EVERY),
  ],
  standing: true,
  mode: "inline",
  async run({ facts, every, get, named, now }) {
    // Asked for before and still absent: it could not be built (a post left the window, X refused).
    // Going on without it beats asking again forever.
    const givenUp = (r: FactRef) =>
      named.some((n) => n.kind === r.kind && n.key === r.key);
    const has = (r: FactRef) => facts.some((f) => answers(f, r));

    const windowStart = Date.parse(now) - WINDOW_HOURS * 3600_000;
    const posts = every(postKind).filter(
      (p) => Date.parse(p.value.createdAt) >= windowStart,
    );
    const labels = new Map(every(labelKind).map((l) => [l.key, l.value]));
    // Replied, skipped, or not for you: out of the inbox.
    const done = new Set([
      ...every(outcomeKind).map((o) => o.key),
      ...[...labels].filter(([, l]) => !l.worth).map(([key]) => key),
    ]);
    const picked = (key: string) => labels.get(key)?.worth === true;

    const missing = [
      ...every(watchKind).map((w) => ref(timelineKind, w.key)),
      ...posts
        .filter((p) => !done.has(p.key))
        .map((p) => ref(verdictKind, p.key)),
    ].filter((r) => !has(r) && !givenUp(r));
    if (missing.length > 0) return { ok: "missing", missing };

    // Maybe is measured from the cut-off in use: the tuned one, or your threshold.
    const interest = get(interestKind, ME);
    const threshold = interest
      ? cutoffOf(interest, get(skillActiveKind, TRIAGE_PRODUCER))
      : 1;
    const lists = {
      pending: [] as InboxPost[],
      maybe: [] as InboxPost[],
      filtered: [] as InboxPost[],
    };
    for (const { key, value } of posts) {
      if (done.has(key)) continue;
      const verdict = get(verdictKind, key);
      // You picked it: to reply, judged or not.
      if (!verdict && !picked(key)) continue;
      const post = upgradePost(value);
      const list =
        picked(key) || verdict?.relevant
          ? lists.pending
          : (verdict?.score ?? 0) >= threshold - MAYBE_BELOW
            ? lists.maybe
            : lists.filtered;
      list.push({
        postId: key,
        handle: post.handle,
        url: post.url,
        text: post.text,
        createdAt: post.createdAt,
        author: post.author,
        entities: post.entities,
        media: post.media,
        quoted: post.quoted,
        metrics: post.metrics,
        score: verdict?.score ?? 0,
        kind: verdict?.kind ?? null,
        why: picked(key) ? "You picked it." : (verdict?.why ?? ""),
        picked: picked(key),
      });
    }
    // What you picked first, then best first.
    for (const list of Object.values(lists))
      list.sort(
        (a, b) =>
          Number(b.picked) - Number(a.picked) ||
          b.score - a.score ||
          Date.parse(b.createdAt) - Date.parse(a.createdAt),
      );
    return {
      ok: true,
      facts: [
        newFact(
          inboxKind,
          ME,
          { ...lists, answers: openAnswers(every, done) },
          now,
        ),
      ],
    };
  },
});

/**
 * The answers to your replies still open, newest first: not once you reply to one (your reply on X
 * is found), or mark it replied or skipped.
 */
function openAnswers(
  every: <V>(kind: FactKind<V>) => { key: string; value: V }[],
  done: Set<string>,
): InboxAnswer[] {
  const replies = new Map(every(myReplyKind).map((r) => [r.key, r.value]));
  const answered = new Set([...replies.values()].map((r) => r.toPostId));
  const profiles = new Map(
    every(profileKind).map((p) => [p.value.accountId, p.value]),
  );
  const posts = new Map(every(postKind).map((p) => [p.key, p.value]));
  return every(answerKind)
    .map((f) => f.value)
    .filter((a) => !done.has(a.answerId) && !answered.has(a.answerId))
    .flatMap((a) => {
      const reply = replies.get(a.replyId);
      if (!reply) return [];
      const profile = profiles.get(a.authorId);
      const post = posts.get(reply.toPostId);
      return [
        {
          answerId: a.answerId,
          url: profile
            ? `https://x.com/${profile.handle}/status/${a.answerId}`
            : `https://x.com/i/status/${a.answerId}`,
          handle: profile?.handle ?? null,
          author: profile
            ? {
                name: profile.name,
                avatar: profile.avatar,
                verified: profile.verified,
              }
            : null,
          text: a.text,
          createdAt: a.createdAt,
          reply: { replyId: reply.replyId, text: reply.text },
          post: post
            ? { postId: post.id, text: post.text, url: post.url }
            : null,
        },
      ];
    })
    .sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt));
}
