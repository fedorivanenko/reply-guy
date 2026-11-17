import { isOf, kindId, newFact, ref } from "@kbs/core";
import {
  interestKind,
  type Label,
  labelKind,
  ME,
  notForMeReason,
  outcomeKind,
  postKind,
  verdictKind,
  type Watch,
  watchKind,
} from "@reply-guy/facts";
import { z } from "zod";
import { define, whenXFailed } from "./services.ts";

// The producers an input calls: you, over MCP or the API, pass props, and they return the fact.

const handle = z
  .string()
  .trim()
  .transform((h) => h.replace(/^@/, ""))
  .pipe(z.string().regex(/^[A-Za-z0-9_]{1,15}$/, "an X handle"));

/** Starts or stops watching an X account. Resolves the handle to its account id once, here. */
export const watchSet = define({
  name: "watch.set",
  version: 1,
  label: "Watch an X account",
  description:
    'Starts watching an X account, or stops with {"watching": false}. Takes {"handle": "@someone", "note"?: "why"}; recorded as a watch fact keyed by the account id.',
  input: z.object({
    handle,
    note: z.string().trim().max(500).optional(),
    watching: z.boolean().default(true),
  }),
  produces: [kindId(watchKind)],
  source: ({ handle }) => `watch|${handle.toLowerCase()}`,
  mode: "queued",
  async run({ input, previous, services, now }) {
    // Stopping returns nothing for the source, which removes the watch.
    if (!input.watching) return { ok: true, facts: [] };
    const found = await services.x.findAccount(input.handle);
    if (!found.ok) return whenXFailed(found);
    if (found.value === null)
      return { ok: false, reason: `No X account @${input.handle}` };
    const before = previous.find((f) => isOf(f, watchKind))?.value as
      | Watch
      | undefined;
    const value: Watch = {
      accountId: found.value.accountId,
      handle: found.value.handle,
      note: input.note ?? before?.note ?? null,
      // Changing the note keeps the watch's start, so nothing is read twice.
      since: before?.since ?? now,
    };
    return {
      ok: true,
      facts: [newFact(watchKind, value.accountId, value, now)],
    };
  },
});

/** Says what makes a post worth replying to. */
export const interestSet = define({
  name: "interest.set",
  version: 3,
  label: "Say what is worth replying to",
  description:
    'Sets who you are, the topics you reply about, what to skip, and how sure triage must be. Takes {"me"?: "who you are", "topics"?: ["…"], "skip"?: ["…"], "threshold"?: 0.6, "pinThreshold"?: false}. The triage tunes the threshold from your judgements unless pinThreshold keeps yours.',
  input: z.object({
    me: z.string().trim().max(500).default(""),
    topics: z.array(z.string().trim().min(1)).default([]),
    skip: z.array(z.string().trim().min(1)).default([]),
    threshold: z.number().min(0).max(1).default(0.6),
    pinThreshold: z.boolean().default(false),
  }),
  produces: [kindId(interestKind)],
  source: () => "interest|me",
  mode: "inline",
  run: async ({ input, now }) => ({
    ok: true,
    facts: [newFact(interestKind, ME, input, now)],
  }),
});

/**
 * Records what you did with a pending post, which takes it out of the inbox; null takes it back.
 * Keeps what the triage said of it, so a reply still counts for its calibration later.
 */
export const outcomeRecord = define({
  name: "outcome.record",
  version: 3,
  label: "Mark a post replied or skipped",
  description:
    'Takes {"postId": "…", "action": "replied" | "skipped" | null}; the post leaves the inbox, or with null comes back.',
  input: z.object({
    postId: z.string().min(1),
    action: z.enum(["replied", "skipped"]).nullable(),
  }),
  produces: [kindId(outcomeKind)],
  source: ({ postId }) => `outcome|${postId}`,
  reads: ({ postId }) => [ref(verdictKind, postId)],
  mode: "inline",
  async run({ input, get, now }) {
    // Nothing for the source removes the outcome: the post is open again.
    if (input.action === null) return { ok: true, facts: [] };
    const verdict = get(verdictKind, input.postId);
    return {
      ok: true,
      facts: [
        newFact(
          outcomeKind,
          input.postId,
          {
            action: input.action,
            verdict: verdict
              ? { score: verdict.score, skill: verdict.skill }
              : null,
          },
          now,
        ),
      ],
    };
  },
});

/**
 * Records your judgement of a post: worth answering (it moves to reply) or not for you (it leaves
 * the inbox), with an optional reason; null takes the judgement back. Keeps the post and the
 * triage's verdict as they were, so the judgement still teaches after the post leaves the window.
 */
export const labelRecord = define({
  name: "label.record",
  version: 1,
  label: "Judge a post worth answering, or not for you",
  description:
    'Takes {"postId": "…", "worth": true | false | null, "reason"?: "complaint" | "joke" | "shout_out" | "just_a_link" | "off_topic" | "other"}.',
  input: z.object({
    postId: z.string().min(1),
    worth: z.boolean().nullable(),
    reason: notForMeReason.optional(),
  }),
  produces: [kindId(labelKind)],
  source: ({ postId }) => `label|${postId}`,
  reads: ({ postId }) => [ref(postKind, postId), ref(verdictKind, postId)],
  mode: "inline",
  async run({ input, get, now }) {
    if (input.worth === null) return { ok: true, facts: [] };
    const post = get(postKind, input.postId);
    if (!post) return { ok: false, reason: `No post ${input.postId}` };
    const verdict = get(verdictKind, input.postId);
    const value: Label = {
      worth: input.worth,
      reason: input.worth ? null : (input.reason ?? null),
      post: {
        handle: post.handle,
        url: post.url,
        type: post.type,
        text: post.text,
        quoted: post.quoted && {
          author: post.quoted.author,
          ownPost: post.quoted.ownPost,
          text: post.quoted.text,
        },
        metrics: post.metrics && {
          replies: post.metrics.replies,
          reposts: post.metrics.reposts ?? null,
          likes: post.metrics.likes,
          views: post.metrics.views ?? null,
        },
        createdAt: post.createdAt,
      },
      verdict: verdict
        ? {
            relevant: verdict.relevant,
            score: verdict.score,
            kind: verdict.kind,
            skill: verdict.skill,
          }
        : null,
    };
    return { ok: true, facts: [newFact(labelKind, input.postId, value, now)] };
  },
});
