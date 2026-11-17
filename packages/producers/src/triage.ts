import { kindId, newFact, ref } from "@kbs/core";
import {
  interestKind,
  ME,
  postKind,
  type ReplyKind,
  skillActiveKind,
  verdictKind,
} from "@reply-guy/facts";
import { z } from "zod";
import { define, whenXFailed } from "./services.ts";

/** How a verdict names the reply that fits. */
export const KIND_WHY: Record<ReplyKind, string> = {
  give_view: "Worth it: give your view.",
  ask_craft: "Worth it: ask about the craft.",
  share_story: "Worth it: share your own story.",
  show_up: "Worth it: show up for it.",
};

/**
 * Judges whether one post is worth replying to for you, with the triage (Jev): a probability and the
 * reply that would fit. Your threshold decides what is relevant. Runs again when your interest
 * changes, and when a new skill revision is promoted, since it reads both.
 */
export const postTriage = define({
  name: "post.triage",
  version: 2,
  label: "Judge a post",
  description:
    "Asks the triage whether one post is worth replying to for you, and what kind of reply would fit; records a verdict with the probability.",
  input: z.object({ postId: z.string().min(1) }),
  produces: [kindId(verdictKind)],
  source: ({ postId }) => `verdict|${postId}`,
  reads: ({ postId }) => [
    ref(postKind, postId),
    ref(interestKind, ME),
    ref(skillActiveKind, "post.triage"),
  ],
  mode: "queued",
  async run({ input, get, services, now }) {
    const post = get(postKind, input.postId);
    // The post left the window: its verdict goes too, so nothing keeps reading it.
    if (!post) return { ok: true, facts: [] };
    const interest = get(interestKind, ME);
    if (!interest)
      return {
        ok: false,
        reason: "No interest set yet: call set_interest first",
      };
    // The promoted revision, or none: the triage then uses the one it ships with.
    const skill = get(skillActiveKind, "post.triage")?.skill ?? null;
    const judged = await services.triage.judge({ post, interest, skill });
    if (!judged.ok) return whenXFailed(judged);

    const score = Math.min(1, Math.max(0, judged.probability));
    const relevant = score >= interest.threshold;
    const kind = relevant ? (judged.kind ?? "give_view") : null;
    return {
      ok: true,
      facts: [
        newFact(
          verdictKind,
          post.id,
          {
            relevant,
            score,
            kind,
            why: kind ? KIND_WHY[kind] : "Not worth replying to.",
            skill: judged.skill,
            answers: judged.answers,
          },
          now,
        ),
      ],
      ...(judged.cost === null ? {} : { cost: judged.cost }),
    };
  },
});
