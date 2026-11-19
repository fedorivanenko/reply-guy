import { isOf, kindId, newFact, ref } from "@kbs/core";
import { skillActiveKind, skillId } from "@kbs/skill";
import {
  interestKind,
  ME,
  postKind,
  type ReplyKind,
  type Verdict,
  verdictKind,
} from "@reply-guy/facts";
import { z } from "zod";
import { define, whenXFailed } from "./services.ts";
import { cutoffOf, TRIAGE_PRODUCER, wordingIn } from "./skill.ts";

/** How a verdict names the reply that fits. */
export const KIND_WHY: Record<ReplyKind, string> = {
  give_view: "Worth it: give your view.",
  ask_craft: "Worth it: ask about the craft.",
  share_story: "Worth it: share your own story.",
  show_up: "Worth it: show up for it.",
};

/**
 * Judges whether one post is worth replying to for you, with the triage (Jev): a probability and the
 * reply that would fit. The cut-off in use decides what is relevant: the triage's tuned one, or
 * your threshold. Runs again when your interest or the skill in use changes, since it reads both;
 * when what the triage would be asked is unchanged (only the cut-off moved), it reuses the answer
 * it has and asks nothing.
 */
export const postTriage = define({
  name: "post.triage",
  version: 3,
  label: "Judge a post",
  description:
    "Asks the triage whether one post is worth replying to for you, and what kind of reply would fit; records a verdict with the probability.",
  input: z.object({ postId: z.string().min(1) }),
  produces: [kindId(verdictKind)],
  source: ({ postId }) => `verdict|${postId}`,
  reads: ({ postId }) => [
    ref(postKind, postId),
    ref(interestKind, ME),
    ref(skillActiveKind, TRIAGE_PRODUCER),
  ],
  mode: "queued",
  async run({ input, get, previous, services, now }) {
    const post = get(postKind, input.postId);
    // The post left the window: its verdict goes too, so nothing keeps reading it.
    if (!post) return { ok: true, facts: [] };
    const interest = get(interestKind, ME);
    if (!interest)
      return {
        ok: false,
        reason: "No interest set yet: call set_interest first",
      };
    const active = get(skillActiveKind, TRIAGE_PRODUCER);
    const query = { post, interest, skill: active?.skill ?? null };
    const asked = services.triage.fingerprint(query);
    const before = previous.find((f) => isOf(f, verdictKind))?.value as
      | (Verdict & { asked?: string | null; suggested?: ReplyKind | null })
      | undefined;

    // Asked the same before: only the cut-off can have moved. Reuse the answer.
    let answer: {
      score: number;
      suggested: ReplyKind | null;
      answers: unknown;
      cost: number | null;
    };
    if (before && before.asked === asked) {
      answer = {
        score: before.score,
        suggested: before.suggested ?? null,
        answers: before.answers,
        cost: null,
      };
    } else {
      const judged = await services.triage.judge(query);
      if (!judged.ok) return whenXFailed(judged);
      answer = {
        score: Math.min(1, Math.max(0, judged.probability)),
        suggested: judged.kind,
        answers: judged.answers,
        cost: judged.cost,
      };
    }

    const relevant = answer.score >= cutoffOf(interest, active);
    const kind = relevant ? (answer.suggested ?? "give_view") : null;
    const value: Verdict = {
      relevant,
      score: answer.score,
      kind,
      suggested: answer.suggested,
      why: kind ? KIND_WHY[kind] : "Not worth replying to.",
      skill: skillId(wordingIn(active)),
      answers: answer.answers,
      asked,
      cost: answer.cost,
    };
    return {
      ok: true,
      facts: [newFact(verdictKind, post.id, value, now)],
      ...(answer.cost === null ? {} : { cost: answer.cost }),
    };
  },
});
