import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Fetch, xReader } from "./index.ts";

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
        "created_at,referenced_tweets,note_tweet,public_metrics,author_id",
      expansions: "referenced_tweets.id,referenced_tweets.id.author_id",
      "user.fields": "username",
      start_time: "2026-01-01T00:00:00.000Z",
    });
    assert.deepEqual(read, {
      ok: true,
      value: [
        {
          id: "103",
          text: "the whole long post",
          type: "original",
          quoted: null,
          inReplyToId: null,
          metrics: { replies: 2, likes: 5, views: 300 },
          createdAt: "2026-01-01T03:00:00.000Z",
        },
        {
          id: "102",
          text: "look at this",
          type: "quote",
          quoted: { author: "bob", text: "the quoted one" },
          inReplyToId: null,
          metrics: null,
          createdAt: "2026-01-01T02:00:00.000Z",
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
