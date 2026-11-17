import { defineKind, digestOf } from "@kbs/core";
import { z } from "zod";

// reply-guy's fact kinds: what one user's space holds. Every one is returned by a producer; the ones
// marked "from props" come from a producer you call over MCP or the API.

/** How long a post stays worth replying to, and how far a new watch reaches back. */
export const WINDOW_HOURS = 48;

/** The only key of kinds a space has one of. */
export const ME = "me";

const isoDate = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), "an ISO 8601 date");

/** An X account you watch, from props. Keyed by its account id. */
export const watchKind = defineKind({
  name: "watch",
  version: 1,
  label: "An X account you watch",
  value: z.object({
    accountId: z.string().min(1),
    handle: z.string().min(1),
    note: z.string().nullable(),
    /** When you started watching it. */
    since: isoDate,
  }),
  freshness: "never",
  digest: digestOf,
});

/** What makes a post worth replying to for you, from props. Keyed ME. */
export const interestKind = defineKind({
  name: "interest",
  version: 2,
  label: "What makes a post worth replying to",
  value: z.object({
    /** Who you are and what you build, in a line or two: what triage judges posts for. */
    me: z.string(),
    /** What you reply about; optional: anything that is not noise is worth considering. */
    topics: z.array(z.string().min(1)),
    skip: z.array(z.string().min(1)),
    /** The probability a post needs to be pending, 0 to 1. */
    threshold: z.number().min(0).max(1),
  }),
  freshness: "never",
  digest: digestOf,
});

/** What you did with a post, from props. Keyed by post id. */
export const outcomeKind = defineKind({
  name: "outcome",
  version: 1,
  label: "What you did with a post",
  value: z.object({ action: z.enum(["replied", "skipped"]) }),
  freshness: "never",
  digest: digestOf,
});

const postType = z.enum(["original", "reply", "quote"]);

/** One post, as X gave it. Keyed by post id. */
export const postKind = defineKind({
  name: "post",
  version: 2,
  label: "A post from a watched account",
  value: z.object({
    id: z.string().min(1),
    accountId: z.string().min(1),
    handle: z.string().min(1),
    url: z.string().url(),
    text: z.string(),
    type: postType,
    /** The post it quotes, for a quote; `ownPost` when the author quotes themselves. */
    quoted: z
      .object({ author: z.string(), ownPost: z.boolean(), text: z.string() })
      .nullable(),
    inReplyToId: z.string().nullable(),
    /** As X counted them when the post was read; null when X gave none. */
    metrics: z
      .object({
        replies: z.number().int().min(0),
        likes: z.number().int().min(0),
        views: z.number().int().min(0).nullable(),
      })
      .nullable(),
    createdAt: isoDate,
  }),
  freshness: "never",
  // A post does not change; its id and text are all that can tell two apart.
  digest: (v) => digestOf([v.id, v.text]),
});

/** An account's recent posts, as last read. Keyed by account id. */
export const timelineKind = defineKind({
  name: "timeline",
  version: 1,
  label: "An account's recent posts",
  value: z.object({
    accountId: z.string().min(1),
    /** The newest post id read: the next read starts after it. */
    newestId: z.string().nullable(),
    /** The posts inside the window, newest first. */
    posts: z.array(z.object({ id: z.string().min(1), createdAt: isoDate })),
  }),
  // Read again only when you pull: nothing in reply-guy runs on a timer.
  freshness: "never",
  // Only which posts are there matters: an unchanged list stops everything built on it.
  digest: (v) => digestOf(v.posts.map((p) => p.id)),
});

/** The kind of reply that would fit a post. */
export const REPLY_KINDS = [
  "give_view",
  "ask_craft",
  "share_story",
  "show_up",
] as const;
export const replyKind = z.enum(REPLY_KINDS);
export type ReplyKind = z.output<typeof replyKind>;

/** Whether a post is worth replying to for you, and what kind of reply. Keyed by post id. */
export const verdictKind = defineKind({
  name: "verdict",
  version: 2,
  label: "Whether a post is worth replying to",
  value: z.object({
    relevant: z.boolean(),
    /** How likely the post is worth replying to, 0 to 1: the triage's probability. */
    score: z.number().min(0).max(1),
    /** The reply that would fit; null when the post is not relevant. */
    kind: replyKind.nullable(),
    why: z.string(),
    /** Which skill judged it, and its raw answers: kept to re-tune the cut-off without asking again. */
    skill: z.string(),
    answers: z.unknown(),
  }),
  freshness: "never",
  // A nudged score does not change the inbox; the decision, its rank and the kind do.
  digest: (v) => digestOf([v.relevant, Math.round(v.score * 20), v.kind]),
});

const pendingPost = z.object({
  postId: z.string().min(1),
  handle: z.string().min(1),
  url: z.string().url(),
  text: z.string(),
  createdAt: isoDate,
  score: z.number().min(0).max(1),
  kind: replyKind.nullable(),
  why: z.string(),
});
export type PendingPost = z.output<typeof pendingPost>;

/** The posts waiting for you, best first. Keyed ME. */
export const inboxKind = defineKind({
  name: "inbox",
  version: 2,
  label: "Posts waiting for a reply",
  value: z.object({ pending: z.array(pendingPost) }),
  freshness: "never",
  digest: (v) =>
    digestOf(v.pending.map((p) => [p.postId, p.score, p.kind, p.why])),
});

export type Watch = z.output<typeof watchKind.value>;
export type Interest = z.output<typeof interestKind.value>;
export type Outcome = z.output<typeof outcomeKind.value>;
export type Post = z.output<typeof postKind.value>;
export type Timeline = z.output<typeof timelineKind.value>;
export type Verdict = z.output<typeof verdictKind.value>;
export type Inbox = z.output<typeof inboxKind.value>;

export const KINDS = [
  watchKind,
  interestKind,
  outcomeKind,
  postKind,
  timelineKind,
  verdictKind,
  inboxKind,
];
