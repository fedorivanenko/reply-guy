import { defineKind, digestOf } from "@kbs/core";
import { skillActiveKind } from "@kbs/skill";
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
  version: 3,
  label: "What makes a post worth replying to",
  value: z.object({
    /** Who you are and what you build, in a line or two: what triage judges posts for. */
    me: z.string(),
    /** What you reply about; optional: anything that is not noise is worth considering. */
    topics: z.array(z.string().min(1)),
    skip: z.array(z.string().min(1)),
    /**
     * The probability a post needs to be to reply, 0 to 1: where the triage's cut-off starts. The
     * triage then tunes it from your judgements, unless you keep it (pinThreshold).
     */
    threshold: z.number().min(0).max(1),
    pinThreshold: z.boolean(),
  }),
  freshness: "never",
  digest: digestOf,
});

/**
 * What you did with a post, from props. Keyed by post id. Keeps what the triage said of it then, so
 * a reply still counts as a yes for its calibration after the post leaves the window.
 */
export const outcomeKind = defineKind({
  name: "outcome",
  version: 2,
  label: "What you did with a post",
  value: z.object({
    action: z.enum(["replied", "skipped"]),
    verdict: z
      .object({ score: z.number().min(0).max(1), skill: z.string() })
      .nullable(),
  }),
  freshness: "never",
  digest: digestOf,
});

const postType = z.enum(["original", "reply", "quote"]);
const count = z.number().int().min(0);

/** Who wrote a post, as X shows them: display name, avatar, verified badge. */
export const postAuthor = z.object({
  name: z.string().nullable(),
  avatar: z.string().url().nullable(),
  verified: z.boolean(),
});

/** Where the text has links, @mentions and #hashtags, in code points, as X counts them. */
export const postEntities = z.object({
  urls: z.array(
    z.object({
      start: count,
      end: count,
      url: z.string(),
      expanded_url: z.string().nullable(),
      display_url: z.string().nullable(),
    }),
  ),
  mentions: z.array(
    z.object({ start: count, end: count, username: z.string() }),
  ),
  hashtags: z.array(z.object({ start: count, end: count, tag: z.string() })),
});

/** A photo, or a video's or GIF's still. */
export const postMedia = z.object({
  type: z.string(),
  url: z.string().url(),
  width: count.nullable(),
  height: count.nullable(),
  alt: z.string().nullable(),
});

/** The post a quote quotes; `ownPost` when the author quotes themselves. */
export const quotedPost = z.object({
  id: z.string().nullable(),
  author: z.string(),
  ownPost: z.boolean(),
  text: z.string(),
  name: z.string().nullable(),
  avatar: z.string().url().nullable(),
  verified: z.boolean(),
  createdAt: isoDate.nullable(),
  entities: postEntities.nullable(),
  media: z.array(postMedia),
});

/** As X counted them when the post was read; null where X gave none. */
export const postMetrics = z.object({
  replies: count,
  reposts: count.nullable(),
  likes: count,
  views: count.nullable(),
});

export type PostAuthor = z.output<typeof postAuthor>;
export type PostEntities = z.output<typeof postEntities>;
export type PostMedia = z.output<typeof postMedia>;
export type QuotedPost = z.output<typeof quotedPost>;
export type PostMetrics = z.output<typeof postMetrics>;

/**
 * One post, as X gave it, with what it takes to show it as X does. Keyed by post id. A post read
 * before post@3 has no author, entities or media, and its quote and counts lack the new fields:
 * whatever reads one must cope.
 */
export const postKind = defineKind({
  name: "post",
  version: 3,
  label: "A post from a watched account",
  value: z.object({
    id: z.string().min(1),
    accountId: z.string().min(1),
    handle: z.string().min(1),
    url: z.string().url(),
    text: z.string(),
    type: postType,
    author: postAuthor.nullable(),
    entities: postEntities.nullable(),
    media: z.array(postMedia),
    quoted: quotedPost.nullable(),
    inReplyToId: z.string().nullable(),
    metrics: postMetrics.nullable(),
    createdAt: isoDate,
  }),
  freshness: "never",
  // A post does not change; its id and text are all that can tell two apart.
  digest: (v) => digestOf([v.id, v.text]),
});

/**
 * A watched account's profile as X shows it: handle, display name, avatar, check. Keyed by account id.
 * Read about once a week, not with every post: X bills a user object per read.
 */
export const profileKind = defineKind({
  name: "profile",
  version: 1,
  label: "A watched account's profile",
  value: z.object({
    accountId: z.string().min(1),
    handle: z.string().min(1),
    name: z.string().nullable(),
    avatar: z.string().url().nullable(),
    verified: z.boolean(),
    /** When X was asked: read again a week later. */
    readAt: isoDate,
  }),
  freshness: "never",
  digest: (v) => digestOf([v.handle, v.name, v.avatar, v.verified]),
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

/** How long your replies, and their counts, are kept. */
export const MY_REPLIES_DAYS = 30;
/** For how many days after a reply its counts are read, once per UTC day. */
export const REACTION_DAYS = 3;

/**
 * Where reading your own posts on X stands: your X account, the newest post read, and the UTC day
 * whose counts were last read. Keyed ME.
 */
export const mineKind = defineKind({
  name: "mine",
  version: 1,
  label: "Your own posts on X, as last read",
  value: z.object({
    accountId: z.string().min(1),
    newestId: z.string().nullable(),
    /** "2026-11-18": the UTC day of the last read that took every reply's counts. */
    countsDay: z.string().nullable(),
  }),
  freshness: "never",
  // Only the cursor's position moves anything.
  digest: (v) => digestOf([v.accountId, v.newestId, v.countsDay]),
});

/** One of your replies on X, found by reading your posts. Keyed by your reply's post id. */
export const myReplyKind = defineKind({
  name: "reply",
  version: 1,
  label: "One of your replies on X",
  value: z.object({
    replyId: z.string().min(1),
    /** The post you answered. */
    toPostId: z.string().min(1),
    /** Its author's X account id. */
    toAccountId: z.string().nullable(),
    conversationId: z.string().nullable(),
    text: z.string(),
    createdAt: isoDate,
  }),
  freshness: "never",
  digest: (v) => digestOf([v.replyId, v.toPostId]),
});

/** One day's counts on a reply of yours, as X showed them. */
export const reactionCounts = z.object({
  /** The UTC day they were read: "2026-11-18". */
  day: z.string(),
  likes: count,
  replies: count,
  reposts: count.nullable(),
  views: count.nullable(),
});

/**
 * How a reply of yours landed: its counts, once per UTC day for REACTION_DAYS after you replied,
 * the first taken when the reply was found. Keyed by your reply's post id.
 */
export const reactionKind = defineKind({
  name: "reaction",
  version: 1,
  label: "How one of your replies landed",
  value: z.object({
    replyId: z.string().min(1),
    days: z.array(reactionCounts),
  }),
  freshness: "never",
  digest: digestOf,
});

/** Where reading your mentions on X stands: your X account and the newest mention read. Keyed ME. */
export const mentionsKind = defineKind({
  name: "mentions",
  version: 1,
  label: "Your mentions on X, as last read",
  value: z.object({
    accountId: z.string().min(1),
    newestId: z.string().nullable(),
  }),
  freshness: "never",
  digest: (v) => digestOf([v.accountId, v.newestId]),
});

/**
 * A reply to one of your posts, found among your mentions: who wrote it and what it answers. Kept
 * MY_REPLIES_DAYS. Keyed by its post id.
 */
export const mentionKind = defineKind({
  name: "mention",
  version: 1,
  label: "A reply to one of your posts",
  value: z.object({
    mentionId: z.string().min(1),
    authorId: z.string().nullable(),
    /** Your post it answers. */
    toPostId: z.string().min(1),
    text: z.string(),
    createdAt: isoDate,
  }),
  freshness: "never",
  digest: (v) => digestOf([v.mentionId, v.toPostId]),
});

/**
 * The author you replied to, answering your reply. Keyed by the answer's post id: one reply may be
 * answered more than once.
 */
export const answerKind = defineKind({
  name: "answer",
  version: 1,
  label: "An answer to one of your replies, by the author you replied to",
  value: z.object({
    answerId: z.string().min(1),
    /** Your reply it answers. */
    replyId: z.string().min(1),
    authorId: z.string().min(1),
    text: z.string(),
    createdAt: isoDate,
  }),
  freshness: "never",
  digest: (v) => digestOf([v.answerId, v.replyId]),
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
  version: 3,
  label: "Whether a post is worth replying to",
  value: z.object({
    relevant: z.boolean(),
    /** How likely the post is worth replying to, 0 to 1: the triage's probability. */
    score: z.number().min(0).max(1),
    /** The reply that would fit; null when the post is not relevant. */
    kind: replyKind.nullable(),
    /** The reply the triage named, kept whatever the cut-off: a new cut-off can make it the kind. */
    suggested: replyKind.nullable(),
    why: z.string(),
    /** Which skill judged it, and its raw answers: kept to re-tune the cut-off without asking again. */
    skill: z.string(),
    answers: z.unknown(),
    /**
     * A fingerprint of what the triage was asked (the post, your interest, the skill's wording):
     * the same fingerprint again means the same answer, so a new cut-off alone asks nothing.
     */
    asked: z.string().nullable(),
    /** What asking cost (USD), as the triage reported it; null when reused or unreported. */
    cost: z.number().nullable().optional(),
  }),
  freshness: "never",
  // A nudged score does not change the inbox; the decision, its rank and the kind do. A new
  // question does too, so what asking it cost is counted.
  digest: (v) =>
    digestOf([v.relevant, Math.round(v.score * 20), v.kind, v.asked]),
});

/** Why a post was not for you: a fixed list, so the triage's learning can count them. */
export const NOT_FOR_ME_REASONS = [
  "complaint",
  "joke",
  "shout_out",
  "just_a_link",
  "off_topic",
  "other",
] as const;
export const notForMeReason = z.enum(NOT_FOR_ME_REASONS);
export type NotForMeReason = z.output<typeof notForMeReason>;

/**
 * Your judgement of a post, from props: worth answering or not for you, and why not. Keyed by post
 * id. It keeps what the post was and what the triage said of it when you judged, so it still
 * teaches the triage after the post has left the window.
 */
export const labelKind = defineKind({
  name: "label",
  version: 1,
  label: "Your judgement of a post",
  value: z.object({
    worth: z.boolean(),
    reason: notForMeReason.nullable(),
    post: z.object({
      handle: z.string().min(1),
      url: z.string().url(),
      type: postType,
      text: z.string(),
      quoted: z
        .object({ author: z.string(), ownPost: z.boolean(), text: z.string() })
        .nullable(),
      metrics: postMetrics.nullable(),
      createdAt: isoDate,
    }),
    /** What the triage said when you judged; null when it had not judged the post. */
    verdict: z
      .object({
        relevant: z.boolean(),
        score: z.number().min(0).max(1),
        kind: replyKind.nullable(),
        skill: z.string(),
      })
      .nullable(),
  }),
  freshness: "never",
  digest: (v) => digestOf([v.worth, v.reason]),
});

/** A post in the inbox: what it takes to show it as X does, and the triage's judgement of it. */
const inboxPost = z.object({
  postId: z.string().min(1),
  handle: z.string().min(1),
  url: z.string().url(),
  text: z.string(),
  createdAt: isoDate,
  author: postAuthor.nullable(),
  entities: postEntities.nullable(),
  media: z.array(postMedia),
  quoted: quotedPost.nullable(),
  metrics: postMetrics.nullable(),
  score: z.number().min(0).max(1),
  kind: replyKind.nullable(),
  why: z.string(),
  /** You marked it worth answering: it is to reply whatever the triage said. */
  picked: z.boolean(),
});
export type InboxPost = z.output<typeof inboxPost>;

/**
 * An answer to one of your replies, waiting for you: the author's answer, your reply, and the post
 * you replied to when it was read (a watched account's).
 */
const inboxAnswer = z.object({
  answerId: z.string().min(1),
  url: z.string().url(),
  /** Its author's handle; null when their profile was never read (not a watched account). */
  handle: z.string().nullable(),
  author: postAuthor.nullable(),
  text: z.string(),
  createdAt: isoDate,
  reply: z.object({ replyId: z.string().min(1), text: z.string() }),
  post: z
    .object({
      postId: z.string().min(1),
      text: z.string(),
      url: z.string().url(),
    })
    .nullable(),
});
export type InboxAnswer = z.output<typeof inboxAnswer>;

/** How far under your threshold a post is "maybe" rather than filtered out. */
export const MAYBE_BELOW = 0.15;

/**
 * The posts of the window you have not replied to or skipped, in three lists, best first: to reply
 * (at or above your threshold), maybe (up to MAYBE_BELOW under it), and filtered (the rest); and the
 * answers to your replies still open. Keyed ME.
 */
export const inboxKind = defineKind({
  name: "inbox",
  version: 5,
  label: "Posts waiting for a reply",
  value: z.object({
    pending: z.array(inboxPost),
    maybe: z.array(inboxPost),
    filtered: z.array(inboxPost),
    /** Answers to your replies you have not replied to or skipped, newest first. */
    answers: z.array(inboxAnswer),
  }),
  freshness: "never",
  digest: (v) =>
    digestOf([
      ...[v.pending, v.maybe, v.filtered].map((list) =>
        list.map((p) => [p.postId, p.score, p.kind, p.why, p.picked]),
      ),
      v.answers.map((a) => [a.answerId, a.handle]),
    ]),
});

/**
 * A browser that asked for notifications, from props. Keyed by a digest of its push endpoint: one
 * per browser, as many as you turn notifications on in.
 */
export const pushSubscriptionKind = defineKind({
  name: "push.subscription",
  version: 1,
  label: "A browser that gets notifications",
  value: z.object({
    endpoint: z.string().url(),
    keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
    since: isoDate,
  }),
  freshness: "never",
  digest: (v) => digestOf([v.endpoint, v.keys]),
});

/** The open posts already announced, so each is announced once. Keyed ME. */
export const notifiedKind = defineKind({
  name: "notified",
  version: 1,
  label: "Posts already announced",
  value: z.object({ postIds: z.array(z.string()) }),
  freshness: "never",
  digest: digestOf,
});

export type PushSubscription = z.output<typeof pushSubscriptionKind.value>;
export type Notified = z.output<typeof notifiedKind.value>;
export type Watch = z.output<typeof watchKind.value>;
export type Interest = z.output<typeof interestKind.value>;
export type Outcome = z.output<typeof outcomeKind.value>;
export type Label = z.output<typeof labelKind.value>;
export type Post = z.output<typeof postKind.value>;
export type Timeline = z.output<typeof timelineKind.value>;
export type Profile = z.output<typeof profileKind.value>;
export type Mine = z.output<typeof mineKind.value>;
export type MyReply = z.output<typeof myReplyKind.value>;
export type Reaction = z.output<typeof reactionKind.value>;
export type Mentions = z.output<typeof mentionsKind.value>;
export type Mention = z.output<typeof mentionKind.value>;
export type Answer = z.output<typeof answerKind.value>;
export type ReactionCounts = z.output<typeof reactionCounts>;
export type Verdict = z.output<typeof verdictKind.value>;
export type Inbox = z.output<typeof inboxKind.value>;

/** How many days of spending are kept: the window cost is reported over. */
export const SPEND_DAYS = 7;

/** What X charges per resource read (USD), as its pricing page lists them. */
export const X_PRICE = {
  /** A post, or a quoted post that comes with it. */
  post: 0.005,
  /** A user object: a profile. */
  user: 0.01,
  /** A post read as its owner, on /2/users/{you}/…, by the owner of the X app. */
  owned: 0.001,
} as const;

/** One UTC day of reads from X: what came back, and what it costs at X_PRICE. */
const usageDay = z.object({
  /** "2026-11-19" */
  day: z.string(),
  posts: count,
  users: count,
  usd: z.number().min(0),
});

/**
 * What one read from X has cost, per UTC day, for the last SPEND_DAYS: an estimate from what X
 * returned, at X_PRICE (X bills a resource once a UTC day, so re-reads may cost less). Keyed by
 * the watched account's id, or "mine" / "mentions" for your own posts and your mentions.
 */
export const usageKind = defineKind({
  name: "usage",
  version: 1,
  label: "What reading X has cost",
  value: z.object({ days: z.array(usageDay) }),
  freshness: "never",
  digest: (v) => digestOf(v.days.map((d) => [d.day, d.posts, d.users])),
});

/** One UTC day of a watched account's judgements: how many, how many relevant, what they cost. */
const judgingDay = z.object({
  day: z.string(),
  judged: count,
  relevant: count,
  usd: z.number().min(0),
});

/**
 * What judging a watched account's posts has cost, per UTC day, for the last SPEND_DAYS, as the
 * triage reported it. Kept apart from the verdicts, which leave with their posts after
 * WINDOW_HOURS. Keyed by the account's id.
 */
export const judgingKind = defineKind({
  name: "judging",
  version: 1,
  label: "What judging an account's posts has cost",
  value: z.object({
    days: z.array(judgingDay),
    /** The judgements already counted ("<postId>|<asked>"), while their verdicts are still there. */
    counted: z.array(z.string()),
    /** The posts already counted as relevant, while their verdicts are still there. */
    relevantCounted: z.array(z.string()),
  }),
  freshness: "never",
  digest: (v) => digestOf(v.days.map((d) => [d.day, d.judged, d.relevant])),
});

/** A balance as one service reports it, in USD. */
const xCredits = z.object({
  /** What can be spent: prepaid plus free, never under 0. */
  total: z.number(),
  prepaid: z.number(),
  free: z.number(),
  /** When the soonest free grant runs out; null when none does. */
  freeExpires: isoDate.nullable(),
});
const aiCredits = z.object({ balance: z.number(), used: z.number() });

/**
 * What is left to spend on X and on the AI Gateway, as last read (each pull), and the first balance
 * of each UTC day for the last SPEND_DAYS: what was spent from one day to the next (less any top-up).
 * A balance that could not be read is null, with the reason. Keyed ME.
 */
export const creditsKind = defineKind({
  name: "credits",
  version: 1,
  label: "What is left to spend",
  value: z.object({
    x: xCredits.nullable(),
    ai: aiCredits.nullable(),
    problems: z.array(z.string()),
    readAt: isoDate,
    days: z.array(
      z.object({
        day: z.string(),
        x: z.number().nullable(),
        ai: z.number().nullable(),
      }),
    ),
  }),
  freshness: "never",
  digest: (v) =>
    digestOf([v.x?.total ?? null, v.ai?.balance ?? null, v.problems]),
});

export type XCredits = z.output<typeof xCredits>;
export type AiCredits = z.output<typeof aiCredits>;
export type Usage = z.output<typeof usageKind.value>;
export type UsageDay = z.output<typeof usageDay>;
export type Judging = z.output<typeof judgingKind.value>;
export type Credits = z.output<typeof creditsKind.value>;

export const KINDS = [
  watchKind,
  interestKind,
  outcomeKind,
  labelKind,
  postKind,
  timelineKind,
  profileKind,
  verdictKind,
  inboxKind,
  skillActiveKind,
  pushSubscriptionKind,
  notifiedKind,
  mineKind,
  myReplyKind,
  reactionKind,
  mentionsKind,
  mentionKind,
  answerKind,
  usageKind,
  judgingKind,
  creditsKind,
];
