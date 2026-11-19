import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type Fetch,
  myMentionsReader,
  myPostsReader,
  xCredits,
  xReader,
} from "./index.ts";

// The reader against canned X API v2 answers: what it asks for, and what it makes of the answer.

interface Call {
  path: string;
  params: Record<string, string>;
  auth: string | undefined;
}

function fakeX(
  answers: {
    status: number;
    body?: unknown;
    headers?: Record<string, string>;
  }[],
) {
  const calls: Call[] = [];
  const fetch: Fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({
      path: u.pathname,
      params: Object.fromEntries(u.searchParams),
      auth: init.headers.authorization,
    });
    const a = answers.shift();
    if (!a) throw new Error(`no answer left for ${url}`);
    return {
      status: a.status,
      headers: {
        get: (name: string) => a.headers?.[name.toLowerCase()] ?? null,
      },
      json: async () => a.body,
    };
  };
  const reader = xReader({ bearerToken: "t0k", fetch, now: () => 1_000 });
  return { reader, calls };
}

const query = {
  accountId: "42",
  sinceId: null,
  startTime: "2026-01-01T00:00:00.000Z",
  max: 100,
};

describe("profile", () => {
  it("reads an account's handle, name, avatar and check by id", async () => {
    const { reader, calls } = fakeX([
      {
        status: 200,
        body: {
          data: {
            id: "42",
            username: "alice",
            name: "Alice",
            profile_image_url: "https://pbs.twimg.com/a_normal.jpg",
            verified: false,
            verified_type: "blue",
          },
        },
      },
    ]);
    assert.deepEqual(await reader.profile("42"), {
      ok: true,
      value: {
        handle: "alice",
        name: "Alice",
        avatar: "https://pbs.twimg.com/a_bigger.jpg",
        verified: true,
      },
    });
    assert.equal(calls[0]?.path, "/2/users/42");
    assert.equal(
      calls[0]?.params["user.fields"],
      "username,name,profile_image_url,verified,verified_type",
    );
  });

  it("is null for an account X no longer has", async () => {
    const { reader } = fakeX([{ status: 404 }]);
    assert.deepEqual(await reader.profile("42"), { ok: true, value: null });
  });
});

describe("findAccount", () => {
  it("finds an account by handle, with or without @", async () => {
    const { reader, calls } = fakeX([
      {
        status: 200,
        body: { data: { id: "42", username: "Alice", name: "A" } },
      },
    ]);
    assert.deepEqual(await reader.findAccount("@alice"), {
      ok: true,
      value: { accountId: "42", handle: "Alice" },
    });
    assert.equal(calls[0]?.path, "/2/users/by/username/alice");
    assert.equal(calls[0]?.auth, "Bearer t0k");
  });

  it("answers null when no account has the handle", async () => {
    const { reader } = fakeX([
      { status: 200, body: { errors: [{ title: "Not Found Error" }] } },
    ]);
    assert.deepEqual(await reader.findAccount("nobody"), {
      ok: true,
      value: null,
    });
  });
});

describe("recentPosts", () => {
  it("asks for originals and quotes only, from the start time, and maps each kind", async () => {
    const { reader, calls } = fakeX([
      {
        status: 200,
        body: {
          data: [
            {
              id: "103",
              text: "short",
              note_tweet: { text: "the whole long post" },
              created_at: "2026-01-01T03:00:00.000Z",
              public_metrics: {
                reply_count: 2,
                like_count: 5,
                impression_count: 300,
              },
            },
            {
              id: "102",
              text: "look at this",
              created_at: "2026-01-01T02:00:00.000Z",
              referenced_tweets: [{ type: "quoted", id: "9" }],
            },
          ],
          includes: {
            tweets: [
              {
                id: "9",
                text: "the quoted one",
                created_at: "x",
                author_id: "7",
              },
            ],
            users: [{ id: "7", username: "bob" }],
          },
          meta: { result_count: 2 },
        },
      },
    ]);
    const read = await reader.recentPosts(query);
    assert.deepEqual(calls[0]?.path, "/2/users/42/tweets");
    assert.deepEqual(calls[0]?.params, {
      max_results: "100",
      exclude: "replies,retweets",
      "tweet.fields":
        "created_at,referenced_tweets,note_tweet,public_metrics,author_id,entities,attachments",
      expansions:
        "attachments.media_keys,referenced_tweets.id,referenced_tweets.id.author_id,referenced_tweets.id.attachments.media_keys",
      "user.fields": "username,name,profile_image_url,verified,verified_type",
      "media.fields": "type,url,preview_image_url,width,height,alt_text",
      start_time: "2026-01-01T00:00:00.000Z",
    });
    assert.deepEqual(read, {
      ok: true,
      value: [
        {
          id: "103",
          text: "the whole long post",
          type: "original",
          author: null,
          entities: null,
          media: [],
          quoted: null,
          inReplyToId: null,
          metrics: { replies: 2, reposts: null, likes: 5, views: 300 },
          createdAt: "2026-01-01T03:00:00.000Z",
        },
        {
          id: "102",
          text: "look at this",
          type: "quote",
          author: null,
          entities: null,
          media: [],
          quoted: {
            id: "9",
            author: "bob",
            text: "the quoted one",
            name: null,
            avatar: null,
            verified: false,
            createdAt: null,
            entities: null,
            media: [],
          },
          inReplyToId: null,
          metrics: null,
          createdAt: "2026-01-01T02:00:00.000Z",
        },
      ],
    });
  });

  it("reads what it takes to show a post as X does: author, links, media, the quote's own", async () => {
    const { reader } = fakeX([
      {
        status: 200,
        body: {
          data: [
            {
              id: "102",
              text: "see https://t.co/a #evals https://t.co/m",
              author_id: "1",
              created_at: "2026-01-01T02:00:00.000Z",
              entities: {
                urls: [
                  {
                    start: 4,
                    end: 20,
                    url: "https://t.co/a",
                    expanded_url: "https://example.com/a",
                    display_url: "example.com/a",
                  },
                ],
                hashtags: [{ start: 21, end: 27, tag: "evals" }],
              },
              attachments: { media_keys: ["3_1", "missing"] },
              public_metrics: {
                reply_count: 1,
                retweet_count: 4,
                like_count: 9,
                impression_count: 50,
              },
              referenced_tweets: [{ type: "quoted", id: "9" }],
            },
          ],
          includes: {
            tweets: [
              {
                id: "9",
                text: "a long one",
                note_tweet: {
                  text: "a long one, whole",
                  entities: {
                    mentions: [{ start: 0, end: 4, username: "amy" }],
                  },
                },
                created_at: "2026-01-01T01:00:00.000Z",
                author_id: "7",
                attachments: { media_keys: ["7_2"] },
              },
            ],
            users: [
              {
                id: "1",
                username: "alice",
                name: "Alice",
                profile_image_url: "https://pbs.twimg.com/a_normal.jpg",
                verified: true,
              },
              {
                id: "7",
                username: "bob",
                name: "Bob",
                verified: false,
                verified_type: "blue",
              },
            ],
            media: [
              {
                media_key: "3_1",
                type: "photo",
                url: "https://pbs.twimg.com/p.jpg",
                width: 4,
                height: 3,
                alt_text: "a chart",
              },
              {
                media_key: "7_2",
                type: "video",
                preview_image_url: "https://pbs.twimg.com/v.jpg",
                width: 16,
                height: 9,
              },
            ],
          },
        },
      },
    ]);
    const read = await reader.recentPosts(query);
    assert.equal(read.ok, true);
    if (!read.ok) return;
    const [p] = read.value;
    assert.deepEqual(p?.author, {
      name: "Alice",
      avatar: "https://pbs.twimg.com/a_bigger.jpg",
      verified: true,
    });
    assert.deepEqual(p?.entities, {
      urls: [
        {
          start: 4,
          end: 20,
          url: "https://t.co/a",
          expanded_url: "https://example.com/a",
          display_url: "example.com/a",
        },
      ],
      mentions: [],
      hashtags: [{ start: 21, end: 27, tag: "evals" }],
    });
    assert.deepEqual(p?.media, [
      {
        type: "photo",
        url: "https://pbs.twimg.com/p.jpg",
        width: 4,
        height: 3,
        alt: "a chart",
      },
    ]);
    assert.deepEqual(p?.metrics, {
      replies: 1,
      reposts: 4,
      likes: 9,
      views: 50,
    });
    assert.deepEqual(p?.quoted, {
      id: "9",
      author: "bob",
      text: "a long one, whole",
      name: "Bob",
      avatar: null,
      verified: true,
      createdAt: "2026-01-01T01:00:00.000Z",
      entities: {
        urls: [],
        mentions: [{ start: 0, end: 4, username: "amy" }],
        hashtags: [],
      },
      media: [
        {
          type: "video",
          url: "https://pbs.twimg.com/v.jpg",
          width: 16,
          height: 9,
          alt: null,
        },
      ],
    });
  });

  it("reads after the cursor, and an empty read is empty", async () => {
    const { reader, calls } = fakeX([
      { status: 200, body: { meta: { result_count: 0 } } },
    ]);
    assert.deepEqual(await reader.recentPosts({ ...query, sinceId: "103" }), {
      ok: true,
      value: [],
    });
    assert.equal(calls[0]?.params.since_id, "103");
  });

  it("pages until it has max posts", async () => {
    const tweet = (id: string) => ({
      id,
      text: id,
      created_at: "2026-01-01T00:00:00.000Z",
    });
    const { reader, calls } = fakeX([
      {
        status: 200,
        body: { data: [tweet("3"), tweet("2")], meta: { next_token: "p2" } },
      },
      { status: 200, body: { data: [tweet("1")], meta: {} } },
    ]);
    const read = await reader.recentPosts({ ...query, max: 7 });
    assert.deepEqual(read.ok && read.value.map((p) => p.id), ["3", "2", "1"]);
    assert.equal(calls[0]?.params.max_results, "7");
    assert.equal(calls[1]?.params.pagination_token, "p2");
    assert.equal(calls[1]?.params.max_results, "5", "X takes no fewer than 5");
  });

  it("a rate limit is 'not now', until X's window resets", async () => {
    const { reader } = fakeX([
      { status: 429, headers: { "x-rate-limit-reset": "1090" } },
    ]);
    assert.deepEqual(await reader.recentPosts(query), {
      ok: false,
      reason: "X rate limit reached",
      later: true,
      retryAfterSeconds: 90,
    });
  });

  it("a refused token is not retried; X down is", async () => {
    const refused = fakeX([{ status: 401 }]);
    const down = fakeX([{ status: 503 }]);
    const r1 = await refused.reader.recentPosts(query);
    const r2 = await down.reader.recentPosts(query);
    assert.equal(r1.ok === false && r1.later, false);
    assert.equal(r2.ok === false && r2.later, true);
  });

  it("says plainly when X wants payment, and does not retry", async () => {
    const { reader } = fakeX([
      {
        status: 402,
        body: {
          title: "Payment Required",
          detail: "credits depleted",
          type: "https://api.x.com/2/problems/credits-depleted",
        },
      },
    ]);
    assert.deepEqual(await reader.recentPosts(query), {
      ok: false,
      reason:
        "X wants payment: credits depleted. Add credits to the X developer account",
      later: false,
      retryAfterSeconds: null,
    });
  });
});

describe("myPostsReader", () => {
  it("reads your posts with your token: replies kept, reposts left out, nothing expanded", async () => {
    const calls: Call[] = [];
    const fetch: Fetch = async (url, init) => {
      const u = new URL(url);
      calls.push({
        path: u.pathname,
        params: Object.fromEntries(u.searchParams),
        auth: init.headers.authorization,
      });
      return {
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          data: [
            {
              id: "203",
              text: "@alice nice one",
              created_at: "2026-01-01T02:00:00.000Z",
              conversation_id: "102",
              in_reply_to_user_id: "42",
              referenced_tweets: [{ type: "replied_to", id: "102" }],
              public_metrics: {
                reply_count: 1,
                retweet_count: 0,
                like_count: 4,
                impression_count: 80,
              },
            },
          ],
        }),
      };
    };
    const read = await myPostsReader({ fetch })({
      token: "user-token",
      accountId: "1",
      sinceId: "200",
      startTime: "2025-12-29T00:00:00.000Z",
    });
    assert.equal(calls[0]?.path, "/2/users/1/tweets");
    assert.equal(calls[0]?.auth, "Bearer user-token");
    assert.equal(calls[0]?.params.exclude, "retweets");
    assert.equal(calls[0]?.params.since_id, "200");
    assert.equal(calls[0]?.params.expansions, undefined);
    assert.equal(calls[0]?.params["user.fields"], undefined);
    assert.deepEqual(read, {
      ok: true,
      value: [
        {
          id: "203",
          authorId: null,
          text: "@alice nice one",
          inReplyToId: "102",
          inReplyToAccountId: "42",
          conversationId: "102",
          metrics: { replies: 1, reposts: 0, likes: 4, views: 80 },
          createdAt: "2026-01-01T02:00:00.000Z",
        },
      ],
    });
  });
});

describe("myMentionsReader", () => {
  it("reads your mentions with your token, each with its author's id, nothing expanded", async () => {
    const calls: Call[] = [];
    const fetch: Fetch = async (url, init) => {
      const u = new URL(url);
      calls.push({
        path: u.pathname,
        params: Object.fromEntries(u.searchParams),
        auth: init.headers.authorization,
      });
      return {
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          data: [
            {
              id: "301",
              text: "@me thanks",
              author_id: "42",
              created_at: "2026-01-01T03:00:00.000Z",
              conversation_id: "102",
              in_reply_to_user_id: "1",
              referenced_tweets: [{ type: "replied_to", id: "203" }],
            },
          ],
        }),
      };
    };
    const read = await myMentionsReader({ fetch })({
      token: "user-token",
      accountId: "1",
      sinceId: null,
      startTime: "2025-12-02T00:00:00.000Z",
    });
    assert.equal(calls[0]?.path, "/2/users/1/mentions");
    assert.equal(calls[0]?.auth, "Bearer user-token");
    assert.equal(calls[0]?.params.since_id, undefined);
    assert.equal(calls[0]?.params.exclude, undefined);
    assert.equal(calls[0]?.params.expansions, undefined);
    assert.match(calls[0]?.params["tweet.fields"] ?? "", /author_id/);
    assert.deepEqual(read, {
      ok: true,
      value: [
        {
          id: "301",
          authorId: "42",
          text: "@me thanks",
          inReplyToId: "203",
          inReplyToAccountId: "1",
          conversationId: "102",
          metrics: null,
          createdAt: "2026-01-01T03:00:00.000Z",
        },
      ],
    });
  });
});

describe("xCredits", () => {
  it("reads the balance left with the app's token, and the soonest free grant's expiry", async () => {
    const calls: Call[] = [];
    const fetch: Fetch = async (url, init) => {
      const u = new URL(url);
      calls.push({
        path: u.pathname,
        params: Object.fromEntries(u.searchParams),
        auth: init.headers.authorization,
      });
      return {
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          data: {
            total_balance: 18.4,
            prepaid_balance: -1.6,
            free_balance: 20,
            free_grants: [{ amount: 20, expires_at: "2027-01-01T00:00:00Z" }],
          },
        }),
      };
    };
    const read = await xCredits({ bearerToken: "app", fetch })();
    assert.deepEqual(read, {
      ok: true,
      value: {
        total: 18.4,
        prepaid: -1.6,
        free: 20,
        freeExpires: "2027-01-01T00:00:00Z",
      },
    });
    assert.deepEqual(calls, [
      { path: "/2/usage/credits", params: {}, auth: "Bearer app" },
    ]);
  });
});
