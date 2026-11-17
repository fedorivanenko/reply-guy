import { isOf, kindId, newFact } from "@kbs/core";
import {
  interestKind,
  ME,
  outcomeKind,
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
  version: 2,
  label: "Say what is worth replying to",
  description:
    'Sets who you are, the topics you reply about, what to skip, and how sure triage must be. Takes {"me"?: "who you are", "topics"?: ["…"], "skip"?: ["…"], "threshold"?: 0.6}.',
  input: z.object({
    me: z.string().trim().max(500).default(""),
    topics: z.array(z.string().trim().min(1)).default([]),
    skip: z.array(z.string().trim().min(1)).default([]),
    threshold: z.number().min(0).max(1).default(0.6),
  }),
  produces: [kindId(interestKind)],
  source: () => "interest|me",
  mode: "inline",
  run: async ({ input, now }) => ({
    ok: true,
    facts: [newFact(interestKind, ME, input, now)],
  }),
});

/** Records what you did with a pending post, which takes it out of the inbox. */
export const outcomeRecord = define({
  name: "outcome.record",
  version: 1,
  label: "Mark a post replied or skipped",
  description:
    'Takes {"postId": "…", "action": "replied" | "skipped"}; the post leaves the inbox.',
  input: z.object({
    postId: z.string().min(1),
    action: z.enum(["replied", "skipped"]),
  }),
  produces: [kindId(outcomeKind)],
  source: ({ postId }) => `outcome|${postId}`,
  mode: "inline",
  run: async ({ input, now }) => ({
    ok: true,
    facts: [newFact(outcomeKind, input.postId, { action: input.action }, now)],
  }),
});
