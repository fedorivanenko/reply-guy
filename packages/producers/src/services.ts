import { defineProducer, type Produced, type Producer } from "@kbs/core";
import type { Skill } from "@kbs/skill";
import type {
  AiCredits,
  Interest,
  Post,
  PostAuthor,
  PostEntities,
  PostMedia,
  ReplyKind,
  XCredits,
} from "@reply-guy/facts";
import type { z } from "zod";

// What producers may use of the outside world, as ports. tool-x and tool-model implement them; tests
// pass fakes. Producers only read through these, never write.

/** A read from X: what it returned, or why it did not, and whether asking again later may work. */
export type XRead<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      reason: string;
      later: boolean;
      retryAfterSeconds: number | null;
    };

export interface XPost {
  id: string;
  text: string;
  type: "original" | "reply" | "quote" | "repost";
  /** Who wrote it, as X shows them; null when X sent no author. */
  author: PostAuthor | null;
  entities: PostEntities | null;
  media: PostMedia[];
  /** The post it quotes, as X shows it. */
  quoted: XQuoted | null;
  inReplyToId: string | null;
  /** X's public counts when read; reposts and views may be missing. */
  metrics: {
    replies: number;
    reposts: number | null;
    likes: number;
    views: number | null;
  } | null;
  createdAt: string;
}

export interface XQuoted {
  id: string;
  /** Its author's handle; "" when X sent no author. */
  author: string;
  text: string;
  name: string | null;
  avatar: string | null;
  verified: boolean;
  createdAt: string | null;
  entities: PostEntities | null;
  media: PostMedia[];
}

export interface XReader {
  /** The account a handle names, or null when there is none. */
  findAccount(
    handle: string,
  ): Promise<XRead<{ accountId: string; handle: string } | null>>;
  /** An account's profile, or null when the account is gone. */
  profile(accountId: string): Promise<
    XRead<{
      handle: string;
      name: string | null;
      avatar: string | null;
      verified: boolean;
    } | null>
  >;
  /**
   * An account's posts after `sinceId` (all of them when null), none older than `startTime`. A post's
   * author is not asked for (the profile is read apart), so it is usually null; a quoted post's is.
   */
  recentPosts(query: {
    accountId: string;
    sinceId: string | null;
    startTime: string;
    max: number;
  }): Promise<XRead<XPost[]>>;
}

/** One of your own posts, as X gives it to you: enough to tell a reply, and its counts. */
export interface MyPost {
  id: string;
  /** Who wrote it; null when X sent no author id. */
  authorId: string | null;
  text: string;
  /** The post it answers; null when it is not a reply. */
  inReplyToId: string | null;
  inReplyToAccountId: string | null;
  conversationId: string | null;
  metrics: {
    replies: number;
    reposts: number | null;
    likes: number;
    views: number | null;
  } | null;
  createdAt: string;
}

/**
 * Your own posts, read as you: X bills a user's reads of their own posts at the owned rate when that
 * user owns the X app. The space says whose; a space whose user has not signed in with X fails.
 */
export interface MyX {
  posts(query: {
    spaceId: string;
    /** After this post id; null for all since startTime. */
    sinceId: string | null;
    startTime: string;
  }): Promise<XRead<{ accountId: string; posts: MyPost[] }>>;
  /** Posts mentioning you, replies to you among them, read as you, as `posts` is. */
  mentions(query: {
    spaceId: string;
    sinceId: string | null;
    startTime: string;
  }): Promise<XRead<{ accountId: string; posts: MyPost[] }>>;
}

/** The triage's judgement of one post: how likely it is worth replying to, and the reply that fits. */
export type Judged =
  | {
      ok: true;
      /** 0..1: how likely the post is worth replying to. */
      probability: number;
      /** The reply that would fit best; null when it named none. */
      kind: ReplyKind | null;
      /** Which skill judged it ("post.triage@2/rev3"). */
      skill: string;
      /** The raw answers, kept to re-tune the cut-off without asking again. */
      answers: unknown;
      cost: number | null;
    }
  | {
      ok: false;
      reason: string;
      later: boolean;
      retryAfterSeconds: number | null;
    };

/** Judges one post for you. tool-model implements it on Jev; tests pass fakes. */
export interface TriageQuery {
  post: Post;
  interest: Interest;
  /** The revision whose wording to ask with, or null for the one the triage ships with. */
  skill: Skill | null;
}

export interface Triage {
  judge(query: TriageQuery): Promise<Judged>;
  /**
   * What judge would ask, as a fingerprint: the same fingerprint means the same question, so its
   * answer can be reused. Leaves out the cut-off, which the triage is never asked about.
   */
  fingerprint(query: TriageQuery): string;
}

/** What is left to spend, as each service reports it. */
export interface Balances {
  x(): Promise<XRead<XCredits>>;
  ai(): Promise<XRead<AiCredits>>;
}

export interface Services {
  x: XReader;
  me: MyX;
  triage: Triage;
  credits: Balances;
}

/** defineProducer, with reply-guy's services. */
export const define = <Schema extends z.ZodType>(
  producer: Omit<Producer<z.output<Schema>, Services>, "input"> & {
    input: Schema;
  },
): Producer<z.output<Schema>, Services> =>
  defineProducer<Schema, Services>(producer);

/** What a run returns when a read from outside (X, the triage) failed: try later when told "not now", else give up. */
export const whenXFailed = (
  read: Extract<XRead<unknown>, { ok: false }>,
): Produced =>
  read.later
    ? {
        ok: "later",
        reason: read.reason,
        ...(read.retryAfterSeconds === null
          ? {}
          : { retryAfterSeconds: read.retryAfterSeconds }),
      }
    : { ok: false, reason: read.reason };
