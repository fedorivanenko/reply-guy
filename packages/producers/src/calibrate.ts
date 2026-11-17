import { EVERY, isOf, kindId, newFact, ref } from "@kbs/core";
import {
  calibrate,
  calibratedRev,
  type Judgement,
  revise,
  skillActiveKind,
} from "@kbs/skill";
import { interestKind, labelKind, ME, outcomeKind } from "@reply-guy/facts";
import { z } from "zod";
import { define } from "./services.ts";
import { REV3, TRIAGE, TRIAGE_PRODUCER } from "./skill.ts";

/**
 * The triage tunes its own cut-off. Standing: it looks again whenever you judge a post. Your
 * judgements are the probability the triage gave each post and what you said: Not for me is a no,
 * Worth answering and Replied are yeses; Skip says nothing. When they agree better with another
 * cut-off, it promotes a revision with only that changed (rev3 → rev3.1), within the guards of
 * @kbs/skill's calibrate: enough judgements of each answer, 0.40 to 0.85, a step of 0.05 at most, a
 * miss counting double. No model is asked: the probabilities are already known. Keeping your
 * threshold (pinThreshold) stops it, and drops what it tuned.
 */
export const skillCalibrate = define({
  name: "skill.calibrate",
  version: 1,
  label: "Tune the triage's cut-off",
  description:
    "Tunes the triage's cut-off from your judgements (Not for me, Worth answering, Replied) and the probabilities the triage gave those posts; promotes a revision with only the cut-off changed.",
  input: z.object({}),
  produces: [kindId(skillActiveKind)],
  source: () => `calibrate|${TRIAGE_PRODUCER}`,
  reads: () => [
    ref(labelKind, EVERY),
    ref(outcomeKind, EVERY),
    ref(interestKind, ME),
    ref(skillActiveKind, TRIAGE_PRODUCER),
  ],
  standing: true,
  mode: "inline",
  async run({ every, get, previous, now }) {
    const interest = get(interestKind, ME);
    // Nothing to start from, or you keep your own threshold: nothing tuned.
    if (!interest || interest.pinThreshold) return { ok: true, facts: [] };

    const active = get(skillActiveKind, TRIAGE_PRODUCER);
    const current = active?.skill ?? { ...REV3, cutoff: interest.threshold };
    const judgements: Judgement[] = [
      ...every(labelKind).flatMap((l) =>
        l.value.verdict
          ? [
              {
                probability: l.value.verdict.score,
                expected: l.value.worth,
                skill: l.value.verdict.skill,
              },
            ]
          : [],
      ),
      ...every(outcomeKind).flatMap((o) => {
        // An outcome recorded before outcome@2 kept no verdict.
        const v = (
          o.value as { verdict?: { score: number; skill: string } | null }
        ).verdict;
        return o.value.action === "replied" && v
          ? [{ probability: v.score, expected: true, skill: v.skill }]
          : [];
      }),
    ];

    const found = calibrate(current, judgements);
    if (!found.moved)
      // Nothing better: what it tuned before stands.
      return {
        ok: true,
        facts: previous.filter((f) => isOf(f, skillActiveKind)),
      };
    const next = revise(TRIAGE, current, {
      rev: calibratedRev(current.rev),
      note: found.why,
      edits: [{ op: "cutoff", value: found.cutoff }],
    });
    return {
      ok: true,
      facts: [
        newFact(
          skillActiveKind,
          TRIAGE_PRODUCER,
          { skill: next, why: found.why },
          now,
        ),
      ],
    };
  },
});
