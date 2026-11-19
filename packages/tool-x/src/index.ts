import type { PostEntities, PostMedia, XCredits } from "@reply-guy/facts";
import type { MyPost, XPost, XRead, XReader } from "@reply-guy/producers";

// The XReader port on X API v2, with an app-only bearer token. Reads only.
//
// - findAccount: GET /2/users/by/username/:handle
// - profile: GET /2/users/:id, the account's name, avatar and check: read about once a week
// - recentPosts: GET /2/users/:id/tweets, newest first, replies and reposts left out by X itself,
//   with what it takes to show a post as X does, in the same request: links, mentions and hashtags,
//   photos and video stills, the quoted post with its author and media, a long post's full text
//   through note_tweet, and X's public counts. Not the post's own author: X bills each user object
//   it returns, and the account's profile is read apart. Pages until it has `max` posts or X has no
//   more.
//
// X bills per post returned, so an empty read is free. A 429 is "not now": the run is retried when
// X's rate-limit window resets (x-rate-limit-reset). A refused token is not retried.

/** The part of fetch this reader uses, so it runs anywhere fetch does and tests pass a fake. */
export type Fetch = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface XReaderOptions {
  bearerToken: string;
  fetch?: Fetch;
  baseUrl?: string;
  /** Seconds since the epoch: how long until X's rate-limit window resets. */
  now?: () => number;
}

/** X allows 5 to 100 posts per page. */
const PAGE_MIN = 5;
const PAGE_MAX = 100;

interface XUser {
  id: string;
  username: string;
  name?: string;
  profile_image_url?: string;
  verified?: boolean;
  /** "blue", "business", "government" or "none": the check X shows today. */
  verified_type?: string;
}

interface XEntities {
  urls?: {
    start: number;
    end: number;
    url: string;
    expanded_url?: string;
    display_url?: string;
  }[];
  mentions?: { start: number; end: number; username: string }[];
  hashtags?: { start: number; end: number; tag: string }[];
}

interface XMediaItem {
  media_key: string;
  type: string;
  url?: string;
  preview_image_url?: string;
  width?: number;
  height?: number;
  alt_text?: string;
}

interface XTweet {
  id: string;
  text: string;
  created_at: string;
  author_id?: string;
  conversation_id?: string;
  in_reply_to_user_id?: string;
  note_tweet?: { text: string; entities?: XEntities };
  entities?: XEntities;
  attachments?: { media_keys?: string[] };
  public_metrics?: {
    reply_count?: number;
    retweet_count?: number;
    like_count?: number;
    impression_count?: number;
  };
  referenced_tweets?: {
    type: "quoted" | "replied_to" | "retweeted";
    id: string;
  }[];
}

interface XPage {
  data?: XTweet[];
  includes?: { tweets?: XTweet[]; users?: XUser[]; media?: XMediaItem[] };
  meta?: { next_token?: string; result_count?: number };
  errors?: { title?: string; detail?: string }[];
  /** A problem answer (RFC 7807), as X sends for 402 and other refusals. */
  title?: string;
  detail?: string;
}

type Failed = Extract<XRead<never>, { ok: false }>;

export function xReader(options: XReaderOptions): XReader {
  const get = getter(options);
  return readerOn((path, params) => get(path, params, options.bearerToken));
}

/**
 * What is left to spend on the X developer account that owns the app: GET /2/usage/credits with
 * the app's bearer token. Total is what can be spent (prepaid plus free, never under 0).
 */
export function xCredits(options: XReaderOptions) {
  const get = getter(options);
  return async (): Promise<XRead<XCredits>> => {
    const r = await get("/2/usage/credits", {}, options.bearerToken);
    if (!r.ok) return r;
    const d = (r.body as { data?: XCreditsBody } | null)?.data;
    if (!d || typeof d.total_balance !== "number")
      return failed("X sent no credit balance", true, null);
    return {
      ok: true,
      value: {
        total: d.total_balance,
        prepaid: d.prepaid_balance ?? 0,
        free: d.free_balance ?? 0,
        freeExpires:
          d.free_grants?.find((g) => g.expires_at)?.expires_at ?? null,
      },
    };
  };
}

interface XCreditsBody {
  total_balance?: number;
  prepaid_balance?: number;
  free_balance?: number;
  free_grants?: { amount: number; expires_at?: string }[];
}

/** What an owned read asks for: the user's token and account, and where to start. */
export interface OwnedQuery {
  token: string;
  accountId: string;
  sinceId: string | null;
  startTime: string;
  max?: number;
}

/**
 * A user's own posts, read with their OAuth 2.0 token from Sign in with X: GET /2/users/:id/tweets
 * with replies (reposts left out), each with its counts and what it answers, and nothing expanded,
 * since X would bill every expanded post and user. Pages until X has no more, up to `max`.
 */
export function myPostsReader(options: Omit<XReaderOptions, "bearerToken">) {
  return ownedReader(options, "tweets", { exclude: "retweets" });
}

/**
 * Posts mentioning a user, replies to them among them, read with their token: GET
 * /2/users/:id/mentions, each with its author's id (a field: no user is expanded, or billed) and
 * what it answers. Pages until X has no more, up to `max`.
 */
export function myMentionsReader(options: Omit<XReaderOptions, "bearerToken">) {
  return ownedReader(options, "mentions", {});
}

/** GET /2/users/:id/<path> as that user: X bills it at the owned rate when the user owns the app. */
function ownedReader(
  options: Omit<XReaderOptions, "bearerToken">,
  path: "tweets" | "mentions",
  extra: Record<string, string>,
) {
  const get = getter({ ...options, bearerToken: "" });
  return async (query: OwnedQuery): Promise<XRead<MyPost[]>> => {
    const max = query.max ?? 500;
    const posts: MyPost[] = [];
    let token: string | undefined;
    do {
      const params: Record<string, string> = {
        max_results: String(PAGE_MAX),
        ...extra,
        "tweet.fields":
          "created_at,author_id,referenced_tweets,public_metrics,conversation_id,in_reply_to_user_id,note_tweet",
        start_time: query.startTime,
      };
      if (query.sinceId) params.since_id = query.sinceId;
      if (token) params.pagination_token = token;
      const r = await get(
        `/2/users/${encodeURIComponent(query.accountId)}/${path}`,
        params,
        query.token,
      );
      if (!r.ok) return r;
      const page = (r.body ?? {}) as XPage;
      for (const t of page.data ?? []) {
        const reply = t.referenced_tweets?.find((x) => x.type === "replied_to");
        posts.push({
          id: t.id,
          authorId: t.author_id ?? null,
          text: t.note_tweet?.text ?? t.text,
          inReplyToId: reply?.id ?? null,
          inReplyToAccountId: t.in_reply_to_user_id ?? null,
          conversationId: t.conversation_id ?? null,
          metrics: metricsOf(t),
          createdAt: t.created_at,
        });
      }
      token = page.meta?.next_token;
    } while (token && posts.length < max);
    return { ok: true, value: posts.slice(0, max) };
  };
}

type Get = (
  path: string,
  params: Record<string, string>,
) => Promise<{ ok: true; body: unknown } | Failed>;

function getter(options: XReaderOptions) {
  const fetchFn = options.fetch ?? globalFetch();
  const base = options.baseUrl ?? "https://api.x.com";
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));

  return async function get(
    path: string,
    params: Record<string, string>,
    bearer: string,
  ): Promise<{ ok: true; body: unknown } | Failed> {
    const query = Object.entries(params)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
    let res: Awaited<ReturnType<Fetch>>;
    try {
      res = await fetchFn(`${base}${path}${query ? `?${query}` : ""}`, {
        headers: { authorization: `Bearer ${bearer}` },
      });
    } catch (e) {
      return failed(`X could not be reached: ${message(e)}`, true, null);
    }
    if (res.status === 429) {
      const reset = Number(res.headers.get("x-rate-limit-reset"));
      const wait = Number.isFinite(reset) && reset > 0 ? reset - now() : NaN;
      return failed(
        "X rate limit reached",
        true,
        Number.isFinite(wait) ? Math.max(1, Math.ceil(wait)) : null,
      );
    }
    if (res.status === 401 || res.status === 403)
      return failed(`X refused the token (${res.status})`, false, null);
    if (res.status === 402) {
      const refused = (await res.json().catch(() => null)) as XPage | null;
      return failed(
        `X wants payment: ${errorText(refused)}. Add credits to the X developer account`,
        false,
        null,
      );
    }
    if (res.status >= 500)
      return failed(`X is having trouble (${res.status})`, true, null);
    const body = await res.json().catch(() => null);
    if (res.status === 404) return { ok: true, body: null };
    if (res.status !== 200)
      return failed(
        `X answered ${res.status}: ${errorText(body as XPage | null)}`,
        false,
        null,
      );
    return { ok: true, body };
  };
}

function readerOn(get: Get): XReader {
  return {
    async findAccount(handle) {
      const name = handle.replace(/^@/, "");
      const r = await get(
        `/2/users/by/username/${encodeURIComponent(name)}`,
        {},
      );
      if (!r.ok) return r;
      const user = (r.body as { data?: XUser } | null)?.data;
      // X answers 200 with an error, not 404, when no account has the handle.
      return {
        ok: true,
        value: user ? { accountId: user.id, handle: user.username } : null,
      };
    },

    async profile(accountId) {
      const r = await get(`/2/users/${encodeURIComponent(accountId)}`, {
        "user.fields": "username,name,profile_image_url,verified,verified_type",
      });
      if (!r.ok) return r;
      const user = (r.body as { data?: XUser } | null)?.data;
      return {
        ok: true,
        value: user
          ? {
              handle: user.username,
              name: user.name ?? null,
              avatar: avatarOf(user),
              verified: checked(user),
            }
          : null,
      };
    },

    async recentPosts({ accountId, sinceId, startTime, max }) {
      const posts: XPost[] = [];
      let token: string | undefined;
      do {
        const params: Record<string, string> = {
          max_results: String(
            Math.min(PAGE_MAX, Math.max(PAGE_MIN, max - posts.length)),
          ),
          exclude: "replies,retweets",
          "tweet.fields":
            "created_at,referenced_tweets,note_tweet,public_metrics,author_id,entities,attachments",
          expansions:
            "attachments.media_keys,referenced_tweets.id,referenced_tweets.id.author_id,referenced_tweets.id.attachments.media_keys",
          "user.fields":
            "username,name,profile_image_url,verified,verified_type",
          "media.fields": "type,url,preview_image_url,width,height,alt_text",
          start_time: startTime,
        };
        if (sinceId) params.since_id = sinceId;
        if (token) params.pagination_token = token;
        const r = await get(
          `/2/users/${encodeURIComponent(accountId)}/tweets`,
          params,
        );
        if (!r.ok) return r;
        const page = (r.body ?? {}) as XPage;
        const included: Included = {
          tweets: new Map((page.includes?.tweets ?? []).map((t) => [t.id, t])),
          users: new Map((page.includes?.users ?? []).map((u) => [u.id, u])),
          media: new Map(
            (page.includes?.media ?? []).map((m) => [m.media_key, m]),
          ),
        };
        for (const t of page.data ?? []) posts.push(toPost(t, included));
        token = page.meta?.next_token;
      } while (token && posts.length < max);
      return { ok: true, value: posts.slice(0, max) };
    },
  };
}

interface Included {
  tweets: Map<string, XTweet>;
  users: Map<string, XUser>;
  media: Map<string, XMediaItem>;
}

/** Whether X shows a check by the name: the legacy flag, or any verified_type but "none". */
const checked = (u: XUser | undefined) =>
  (u?.verified ?? false) ||
  (u?.verified_type !== undefined && u.verified_type !== "none");

/** X's small avatar is 48px; "_bigger" is the 73px one, sharp at 40px on a dense screen. */
const avatarOf = (u: XUser | undefined) =>
  u?.profile_image_url?.replace("_normal.", "_bigger.") ?? null;

function entitiesOf(t: XTweet): PostEntities | null {
  const e = t.note_tweet ? t.note_tweet.entities : t.entities;
  if (!e) return null;
  return {
    urls: (e.urls ?? []).map((u) => ({
      start: u.start,
      end: u.end,
      url: u.url,
      expanded_url: u.expanded_url ?? null,
      display_url: u.display_url ?? null,
    })),
    mentions: (e.mentions ?? []).map((m) => ({
      start: m.start,
      end: m.end,
      username: m.username,
    })),
    hashtags: (e.hashtags ?? []).map((h) => ({
      start: h.start,
      end: h.end,
      tag: h.tag,
    })),
  };
}

function mediaOf(t: XTweet, media: Map<string, XMediaItem>): PostMedia[] {
  return (t.attachments?.media_keys ?? []).flatMap((k) => {
    const m = media.get(k);
    const url = m?.url ?? m?.preview_image_url;
    if (!m || !url) return [];
    return [
      {
        type: m.type,
        url,
        width: m.width ?? null,
        height: m.height ?? null,
        alt: m.alt_text ?? null,
      },
    ];
  });
}

function toPost(t: XTweet, inc: Included): XPost {
  const refs = t.referenced_tweets ?? [];
  const quote = refs.find((r) => r.type === "quoted");
  const reply = refs.find((r) => r.type === "replied_to");
  const repost = refs.find((r) => r.type === "retweeted");
  const q = quote ? inc.tweets.get(quote.id) : undefined;
  const author = t.author_id ? inc.users.get(t.author_id) : undefined;
  const qAuthor = q?.author_id ? inc.users.get(q.author_id) : undefined;
  return {
    id: t.id,
    text: t.note_tweet?.text ?? t.text,
    type: repost ? "repost" : reply ? "reply" : quote ? "quote" : "original",
    author: author
      ? {
          name: author.name ?? null,
          avatar: avatarOf(author),
          verified: checked(author),
        }
      : null,
    entities: entitiesOf(t),
    media: mediaOf(t, inc.media),
    quoted: q
      ? {
          id: q.id,
          author: qAuthor?.username ?? "",
          text: q.note_tweet?.text ?? q.text,
          name: qAuthor?.name ?? null,
          avatar: avatarOf(qAuthor),
          verified: checked(qAuthor),
          createdAt:
            q.created_at && !Number.isNaN(Date.parse(q.created_at))
              ? q.created_at
              : null,
          entities: entitiesOf(q),
          media: mediaOf(q, inc.media),
        }
      : null,
    inReplyToId: reply?.id ?? null,
    metrics: metricsOf(t),
    createdAt: t.created_at,
  };
}

function metricsOf(t: XTweet) {
  return t.public_metrics
    ? {
        replies: t.public_metrics.reply_count ?? 0,
        reposts: t.public_metrics.retweet_count ?? null,
        likes: t.public_metrics.like_count ?? 0,
        views: t.public_metrics.impression_count ?? null,
      }
    : null;
}

const failed = (
  reason: string,
  later: boolean,
  retryAfterSeconds: number | null,
): Failed => ({ ok: false, reason, later, retryAfterSeconds });

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const errorText = (body: XPage | null) =>
  body?.errors?.map((e) => e.detail ?? e.title).join("; ") ??
  body?.detail ??
  body?.title ??
  "no detail";

function globalFetch(): Fetch {
  const f = (globalThis as { fetch?: Fetch }).fetch;
  if (!f) throw new Error("No fetch here: pass one to xReader");
  return f.bind(globalThis) as Fetch;
}
