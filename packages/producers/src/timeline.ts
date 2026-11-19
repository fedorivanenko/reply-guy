import { isOf, kindId, newFact, ref } from "@kbs/core";
import {
  type Post,
  type Profile,
  postKind,
  profileKind,
  type Timeline,
  timelineKind,
  type Usage,
  usageKind,
  WINDOW_HOURS,
  watchKind,
  X_PRICE,
} from "@reply-guy/facts";
import { z } from "zod";
import { define, whenXFailed } from "./services.ts";
import { addUsage } from "./spend.ts";

/**
 * A post as post@3 has it, whatever version recorded it: one read before post@3 has no author,
 * entities or media, and its quote and counts lack the fields added then.
 */
export function upgradePost(p: Post): Post {
  const old = p as Partial<Post> & Post;
  const q = old.quoted as
    | (Partial<NonNullable<Post["quoted"]>> & {
        author: string;
        ownPost: boolean;
        text: string;
      })
    | null;
  const m = old.metrics as
    | (Partial<NonNullable<Post["metrics"]>> & {
        replies: number;
        likes: number;
      })
    | null;
  return {
    ...p,
    author: old.author ?? null,
    entities: old.entities ?? null,
    media: old.media ?? [],
    quoted: q && {
      id: q.id ?? null,
      author: q.author,
      ownPost: q.ownPost,
      text: q.text,
      name: q.name ?? null,
      avatar: q.avatar ?? null,
      verified: q.verified ?? false,
      createdAt: q.createdAt ?? null,
      entities: q.entities ?? null,
      media: q.media ?? [],
    },
    metrics: m && {
      replies: m.replies,
      reposts: m.reposts ?? null,
      likes: m.likes,
      views: m.views ?? null,
    },
  };
}

/** At most this many posts per read; a busier account is read again on its next tick. */
export const READ_MAX = 100;

/** How long a profile is kept before X is asked again. */
export const PROFILE_DAYS = 7;

/** The newer of two X post ids (numeric strings of any length), or null when both are. */
export function newerId(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  if (a.length !== b.length) return a.length > b.length ? a : b;
  return a > b ? a : b;
}

/**
 * Reads an account's new posts since the last read and records the account's timeline and each post
 * inside the window, and the account's profile, which it reads again once it is a week old: posts
 * come without their author (X bills a user object per read), and take name, avatar and check from
 * the profile. When the profile cannot be read, the last one is kept and the posts are recorded
 * anyway. A new run replaces its source as a whole, so it returns every post still inside
 * the window, the earlier ones taken from what it recorded last time: X is asked only for new ones.
 * The window never starts before the watch did: a new watch reads nothing from before it.
 */
export const timelineRead = define({
  name: "x.timeline.read",
  version: 5,
  label: "Read an account's new posts",
  description: `Reads a watched account's posts since the last read, and records its timeline and each post of the last ${WINDOW_HOURS}h since the watch began (reposts left out).`,
  input: z.object({ accountId: z.string().min(1) }),
  produces: [
    kindId(timelineKind),
    kindId(postKind),
    kindId(profileKind),
    kindId(usageKind),
  ],
  source: ({ accountId }) => `timeline|${accountId}`,
  reads: ({ accountId }) => [ref(watchKind, accountId)],
  mode: "queued",
  async run({ input, get, previous, services, now }) {
    const watch = get(watchKind, input.accountId);
    // No longer watched: nothing for the source, which removes its timeline and posts.
    if (!watch) return { ok: true, facts: [] };

    // The last WINDOW_HOURS, but nothing from before the watch began: no backfill.
    const windowStart = new Date(
      Math.max(
        Date.parse(now) - WINDOW_HOURS * 3600_000,
        Date.parse(watch.since),
      ),
    ).toISOString();
    const before = previous.find((f) => isOf(f, timelineKind))?.value as
      | Timeline
      | undefined;
    const kept = previous
      .filter((f) => isOf(f, postKind))
      .map((f) => upgradePost(f.value as Post));

    const lastProfile = previous.find((f) => isOf(f, profileKind))?.value as
      | Profile
      | undefined;
    let profile = lastProfile ?? null;
    let profileRead = false;
    if (
      !profile ||
      Date.parse(now) - Date.parse(profile.readAt) >= PROFILE_DAYS * 86_400_000
    ) {
      const got = await services.x.profile(input.accountId);
      profileRead = got.ok;
      if (got.ok && got.value)
        profile = { accountId: input.accountId, ...got.value, readAt: now };
    }
    const author = profile && {
      name: profile.name,
      avatar: profile.avatar,
      verified: profile.verified,
    };

    const read = await services.x.recentPosts({
      accountId: input.accountId,
      sinceId: before?.newestId ?? null,
      startTime: windowStart,
      max: READ_MAX,
    });
    if (!read.ok) return whenXFailed(read);

    const byId = new Map(kept.map((p) => [p.id, p]));
    let newestId = before?.newestId ?? null;
    for (const p of read.value) {
      newestId = newerId(newestId, p.id);
      if (p.type === "repost") continue;
      byId.set(p.id, {
        id: p.id,
        accountId: input.accountId,
        handle: watch.handle,
        url: `https://x.com/${watch.handle}/status/${p.id}`,
        text: p.text,
        type: p.type,
        author: author ?? p.author,
        entities: p.entities,
        media: p.media,
        quoted: p.quoted && {
          ...p.quoted,
          ownPost: p.quoted.author.toLowerCase() === watch.handle.toLowerCase(),
        },
        metrics: p.metrics,
        inReplyToId: p.inReplyToId,
        createdAt: p.createdAt,
      });
    }
    const posts = [...byId.values()]
      .filter((p) => Date.parse(p.createdAt) >= Date.parse(windowStart))
      .sort((a, b) => (newerId(a.id, b.id) === a.id ? -1 : 1));

    // What X bills for this read: each post it returned and each quoted post with it, the profile.
    const billed =
      read.value.length + read.value.filter((p) => p.quoted).length;
    const usage = addUsage(
      previous.find((f) => isOf(f, usageKind))?.value as Usage | undefined,
      now,
      {
        posts: billed,
        users: profileRead ? 1 : 0,
        usd: billed * X_PRICE.post + (profileRead ? X_PRICE.user : 0),
      },
    );
    const timeline: Timeline = {
      accountId: input.accountId,
      newestId,
      posts: posts.map((p) => ({ id: p.id, createdAt: p.createdAt })),
    };
    return {
      ok: true,
      facts: [
        newFact(timelineKind, input.accountId, timeline, now),
        newFact(usageKind, input.accountId, usage, now),
        ...(profile
          ? [newFact(profileKind, input.accountId, profile, profile.readAt)]
          : []),
        ...posts.map((p) => newFact(postKind, p.id, p, p.createdAt)),
      ],
    };
  },
});
