import { defineProducer, type Produced, type Producer } from "@kbs/core";
import type { Interest, Post } from "@reply-guy/facts";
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
  quotedText: string | null;
  inReplyToId: string | null;
  createdAt: string;
}

export interface XReader {
  /** The account a handle names, or null when there is none. */
  findAccount(
    handle: string,
  ): Promise<XRead<{ accountId: string; handle: string } | null>>;
  /** An account's posts after `sinceId` (all of them when null), none older than `startTime`. */
  recentPosts(query: {
    accountId: string;
    sinceId: string | null;
    startTime: string;
    max: number;
  }): Promise<XRead<XPost[]>>;
}

/** The model's judgement of one post against what you care about. */
export interface Triage {
  judge(query: {
    post: Post;
    interest: Interest;
  }): Promise<{ score: number; why: string; cost: number | null }>;
}

export interface Services {
  x: XReader;
  triage: Triage;
}

/** defineProducer, with reply-guy's services. */
export const define = <Schema extends z.ZodType>(
  producer: Omit<Producer<z.output<Schema>, Services>, "input"> & {
    input: Schema;
  },
): Producer<z.output<Schema>, Services> =>
  defineProducer<Schema, Services>(producer);

/** What a run returns when an X read failed: try later when X said "not now", else give up. */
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
