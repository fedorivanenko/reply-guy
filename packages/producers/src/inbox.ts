import { answers, EVERY, type FactRef, kindId, newFact, ref } from "@kbs/core";
import {
  inboxKind,
  ME,
  outcomeKind,
  type PendingPost,
  postKind,
  timelineKind,
  verdictKind,
  WINDOW_HOURS,
  watchKind,
} from "@reply-guy/facts";
import { z } from "zod";
import { define } from "./services.ts";

/**
 * The posts waiting for you. Standing: built whenever what it reads changes. It is also what drives
 * the build: it needs a timeline for every watched account and a verdict for every post inside the
 * window, and reports the ones it lacks as missing, so the engine builds them and runs it again.
 */
export const inbox = define({
  name: "inbox",
  version: 2,
  label: "Posts waiting for a reply",
  description: `Lists the posts of the last ${WINDOW_HOURS}h that are relevant and that you have not replied to or skipped, best first.`,
  input: z.object({}),
  produces: [kindId(inboxKind)],
  source: () => "inbox|me",
  reads: () => [
    ref(watchKind, EVERY),
    ref(postKind, EVERY),
    ref(outcomeKind, EVERY),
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
    const done = new Set(every(outcomeKind).map((o) => o.key));

    const missing = [
      ...every(watchKind).map((w) => ref(timelineKind, w.key)),
      ...posts
        .filter((p) => !done.has(p.key))
        .map((p) => ref(verdictKind, p.key)),
    ].filter((r) => !has(r) && !givenUp(r));
    if (missing.length > 0) return { ok: "missing", missing };

    const pending: PendingPost[] = [];
    for (const { key, value: post } of posts) {
      if (done.has(key)) continue;
      const verdict = get(verdictKind, key);
      if (!verdict?.relevant) continue;
      pending.push({
        postId: key,
        handle: post.handle,
        url: post.url,
        text: post.text,
        createdAt: post.createdAt,
        score: verdict.score,
        kind: verdict.kind,
        why: verdict.why,
      });
    }
    pending.sort(
      (a, b) =>
        b.score - a.score || Date.parse(b.createdAt) - Date.parse(a.createdAt),
    );
    return { ok: true, facts: [newFact(inboxKind, ME, { pending }, now)] };
  },
});
