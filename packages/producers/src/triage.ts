import { kindId, newFact, ref } from "@kbs/core";
import { interestKind, ME, postKind, verdictKind } from "@reply-guy/facts";
import { z } from "zod";
import { define } from "./services.ts";

/**
 * Asks the model whether one post is worth replying to, given what you care about. The model scores;
 * the threshold you set decides. Runs again when your interest changes, since it reads it.
 */
export const postTriage = define({
  name: "post.triage",
  version: 1,
  label: "Judge a post",
  description:
    "Scores one post against your interest with a cheap model, and records a verdict: relevant or not, the score, and why.",
  input: z.object({ postId: z.string().min(1) }),
  produces: [kindId(verdictKind)],
  source: ({ postId }) => `verdict|${postId}`,
  reads: ({ postId }) => [ref(postKind, postId), ref(interestKind, ME)],
  mode: "queued",
  async run({ input, get, services, now }) {
    const post = get(postKind, input.postId);
    // The post left the window: its verdict goes too, so nothing keeps reading it.
    if (!post) return { ok: true, facts: [] };
    const interest = get(interestKind, ME);
    if (!interest)
      return {
        ok: false,
        reason: "No interest set yet: call interest.set first",
      };

    const judged = await services.triage.judge({ post, interest });
    const score = Math.min(1, Math.max(0, judged.score));
    return {
      ok: true,
      facts: [
        newFact(
          verdictKind,
          post.id,
          { relevant: score >= interest.threshold, score, why: judged.why },
          now,
        ),
      ],
      ...(judged.cost === null ? {} : { cost: judged.cost }),
    };
  },
});
