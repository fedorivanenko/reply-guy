import { MAYBE_BELOW } from "@reply-guy/facts";
import type { Pending } from "../api.ts";
import type { XEntities, XMedia, XPostView } from "../x/PostCard.tsx";

// Development only: the local testing batch as inbox entries, with Jev's answers from the live run
// on 2026-11-17. The posts come from the gitignored cases files; nothing here reaches a production
// build (the dev panel that imports it is loaded only behind import.meta.env.DEV).

interface Case {
  n: number | null;
  id: string;
  label: { reply: boolean } | null;
  x?: Omit<XPostView, "id">;
}

const files = import.meta.glob<{ cases?: Case[] }>(
  "../../../../packages/tool-model/skills/cases/*.json",
  { eager: true, import: "default" },
);

const JEV: Record<number, [number, string | null]> = {
  1: [0.49, "ask_craft"],
  2: [0.82, "show_up"],
  3: [0.35, null],
  4: [0.91, "ask_craft"],
  5: [0.53, "show_up"],
  6: [0.94, "ask_craft"],
  7: [0.29, null],
  8: [0.14, null],
  9: [0.94, "ask_craft"],
  10: [0.75, "give_view"],
  11: [0.15, null],
  12: [0.17, null],
  13: [0.7, "give_view"],
  14: [0.88, "give_view"],
  15: [0.74, "give_view"],
  16: [0.52, "ask_craft"],
  17: [0.86, "give_view"],
  18: [0.93, "ask_craft"],
  19: [0.78, "ask_craft"],
  20: [0.9, "ask_craft"],
};

export const WHY: Record<string, string> = {
  give_view: "Worth it: give your view.",
  ask_craft: "Worth it: ask about the craft.",
  share_story: "Worth it: share your story.",
  show_up: "Worth it: show up.",
};

export type Bucket = "pending" | "maybe" | "filtered";
export interface Entry {
  bucket: Bucket;
  post: Pending;
  /** Replied, skipped or not for you: out of the inbox until undone. */
  hidden?: boolean;
  /** Where it was before you picked it. */
  was?: Bucket;
}

/** Where a probability lands, at a threshold: to reply, maybe (within MAYBE_BELOW under it), or filtered. */
export const bucketOf = (p: number, threshold: number): Bucket =>
  p >= threshold
    ? "pending"
    : p >= threshold - MAYBE_BELOW
      ? "maybe"
      : "filtered";

export function testingBatch(threshold: number): Entry[] {
  return Object.values(files)
    .flatMap((f) => f.cases ?? [])
    .flatMap((c) => {
      const jev = c.n === null ? undefined : JEV[c.n];
      if (!jev || !c.x) return [];
      const [score, kind] = jev;
      const bucket = bucketOf(score, threshold);
      const k = bucket === "pending" ? (kind ?? "give_view") : null;
      const handle = c.x.author.username ?? "unknown";
      const m = c.x.metrics;
      const q = c.x.quoted;
      const entities = (e: XEntities | undefined): Pending["entities"] => ({
        urls: (e?.urls ?? []).map((u) => ({
          start: u.start,
          end: u.end,
          url: u.url,
          expanded_url: u.expanded_url ?? null,
          display_url: u.display_url ?? null,
        })),
        mentions: e?.mentions ?? [],
        hashtags: e?.hashtags ?? [],
      });
      const media = (list: XMedia[]): Pending["media"] =>
        list.flatMap((x) => (x.url ? [{ ...x, url: x.url }] : []));
      const post: Pending = {
        postId: c.id,
        handle,
        url: `https://x.com/${handle}/status/${c.id}`,
        text: c.x.text,
        createdAt: c.x.createdAt,
        author: {
          name: c.x.author.name,
          avatar: c.x.author.avatar,
          verified: c.x.author.verified,
        },
        entities: entities(c.x.entities),
        media: media(c.x.media),
        quoted: q
          ? {
              id: q.id ?? null,
              author: q.author.username ?? "",
              ownPost: q.author.username === handle,
              text: q.text,
              name: q.author.name,
              avatar: q.author.avatar,
              verified: q.author.verified,
              createdAt: q.createdAt,
              entities: entities(q.entities),
              media: media(q.media),
            }
          : null,
        metrics: m && {
          replies: m.reply_count ?? 0,
          reposts: m.retweet_count ?? null,
          likes: m.like_count ?? 0,
          views: m.impression_count ?? null,
        },
        score,
        kind: k as Pending["kind"],
        why: k ? (WHY[k] ?? "") : "Not worth replying to.",
        picked: false,
      };
      return [{ bucket, post }];
    });
}
