import {
  defineContract,
  type Skill,
  type SkillActive,
  skillId,
} from "@kbs/skill";
import { REPLY_KINDS } from "@reply-guy/facts";
import { z } from "zod";

// Triage as a kbs typed skill. The contract is code: what the triage model is given, the two
// decisions and their shapes. The skill is data: rev 3's wording, typed so that a revision (by
// calibration, by the learning loop, by hand) can reword anything and break nothing. Which model
// answers is tool-model's business. tool-model/skills/post.triage.md is its write-up and test record;
// rev 3 renders exactly the text Jev was asked before typed skills (tool-model/src/rev3.golden.ts).

const handle = z.string();

/** What Jev reads about one post: one JSON object, in this order. */
export const triageVars = z.object({
  me: z.string(),
  topics: z.array(z.string()),
  skip: z.array(z.string()),
  author: z.object({ handle }),
  post: z.object({
    type: z.enum(["original", "reply", "quote"]),
    text: z.string(),
  }),
  quoted: z
    .object({ author: handle, ownPost: z.boolean(), text: z.string() })
    .nullable(),
  metrics: z
    .object({
      replies: z.number(),
      likes: z.number(),
      views: z.number().nullable(),
    })
    .nullable(),
});
export type TriageVars = z.output<typeof triageVars>;

export const TRIAGE = defineContract({
  name: "post.triage",
  version: 2,
  vars: triageVars,
  decisions: {
    worth_replying: { type: "predicate" },
    kind: { type: "choice", choices: [...REPLY_KINDS, "none"] },
  },
  names: [
    "me",
    "topics",
    "skip",
    "author",
    "author.handle",
    "post",
    "post.type",
    "post.text",
    "quoted",
    "quoted.author",
    "quoted.ownPost",
    "quoted.text",
    "metrics",
    "metrics.replies",
    "metrics.likes",
    "metrics.views",
  ],
  cutoff: { min: 0.4, max: 0.85 },
  maxGuidance: 1500,
  maxRules: 30,
});

const noise = (id: string, text: string) => ({ id, text, group: "noise" });

/** rev 3: chosen after the blind tests on the 20 labelled posts (Jev agreed on 18 of 19 at 0.6). */
export const REV3: Skill = {
  contract: "post.triage@2",
  rev: "rev3",
  parent: "rev2",
  note: "Jev decisions; no relationship input; praise for work is not noise.",
  cutoff: 0.6,
  decisions: {
    worth_replying: {
      guidance:
        "Decide whether the user (described in `me`) should reply to this post on X. The user chose to watch its author.",
      rules: [
        noise("complaint", "a complaint aimed at a company"),
        noise("joke", "a joke or meme with nothing to answer"),
        noise("bare-link", "a bare link with no view of the author's own"),
        noise(
          "offhand-riff",
          "an offhand riff on news outside the user's field",
        ),
        noise(
          "shout-out",
          'a shout-out that leaves nothing to engage with: thanks to a team, "follow this person"',
        ),
        {
          id: "praise",
          text: "Praise for a piece of work is NOT noise: when the author is impressed by a tool, an idea or a technique (someone else's included), the work itself is a way in.",
          group: "read",
        },
        {
          id: "quotes",
          text: "Read a quote together with what it quotes; when the author quotes their own earlier post (`quoted.ownPost`), judge the two as one.",
          group: "read",
        },
        {
          id: "default-yes",
          text: "Anything that is not noise and that the author shares about their own work, their life in the field, their community, or a moment everyone is talking about is worth replying to, on topic or not. The user's `topics`, when given, make a post more worth it; their `skip` terms make it less.",
          group: "worth",
        },
      ],
      choices: null,
      layout:
        "{guidance}\n\nNot worth replying to (noise), whoever wrote it:\n{clauses:noise}\n\n{lines:read}\n\n{lines:worth}\n\nTrue when the post is worth replying to.",
    },
    kind: {
      guidance:
        "If the user replied, what kind of reply would fit this post best?",
      rules: [],
      choices: {
        give_view:
          "An opinion or idea, often in the user's field, where the user can add their own view or experience.",
        ask_craft:
          "A work in progress, a tool, a technique or a launch the user can ask about.",
        share_story:
          "A personal reflection the user can answer with their own story.",
        show_up:
          "A community event, a milestone or a shared moment worth showing up for.",
        none: "Nothing fits: the post is not worth replying to.",
      },
      layout: null,
    },
  },
  // Your 20 labelled posts are the anchor cases; their text stays out of the repo (skills/cases/).
  cases: [],
};

/** "post.triage@2/rev3": what a verdict judged by rev 3 records. */
export const SKILL_ID = skillId(REV3);

/** The producer whose skill this is: what kbs.skill.active is keyed by. */
export const TRIAGE_PRODUCER = "post.triage";

/**
 * The cut-off in use: the tuned revision's, or your threshold when you keep it, or when nothing has
 * been tuned yet (your threshold is where tuning starts).
 */
export function cutoffOf(
  interest: { threshold: number; pinThreshold?: boolean },
  active: SkillActive | undefined,
): number {
  if (interest.pinThreshold || !active) return interest.threshold;
  return active.skill.cutoff;
}

/** The revision whose wording the triage asks with: the promoted one, or rev 3. */
export const wordingIn = (active: SkillActive | undefined): Skill =>
  active?.skill ?? REV3;
