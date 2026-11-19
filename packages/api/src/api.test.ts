import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TEST_NOW, testEngine } from "@kbs/testing";
import { registry, type Services, type XPost } from "@reply-guy/producers";
import { handleJson, handleMcp } from "./index.ts";

// Both surfaces over the real engine (in-memory), with X and the model faked. The clock starts an
// hour before TEST_NOW, when the watch begins; the faked posts come after it.

const at = (minutes: number) =>
  new Date(Date.parse(TEST_NOW) - minutes * 60_000).toISOString();

/** What alice has posted so far; tests post after the watch begins. */
const posted: XPost[] = [];
const POSTS: XPost[] = [
  {
    id: "101",
    text: "my take on evals",
    type: "original",
    author: null,
    entities: null,
    media: [],
    quoted: null,
    metrics: null,
    inReplyToId: null,
    createdAt: at(30),
  },
  {
    id: "102",
    text: "lunch",
    type: "original",
    author: null,
    entities: null,
    media: [],
    quoted: null,
    metrics: null,
    inReplyToId: null,
    createdAt: at(20),
  },
];

const services: Services = {
  x: {
    findAccount: async (handle) =>
      handle === "nobody"
        ? { ok: true, value: null }
        : { ok: true, value: { accountId: "42", handle: "alice" } },
    profile: async () => ({ ok: true, value: null }),
    recentPosts: async () => ({ ok: true, value: posted }),
  },
  me: {
    posts: async () => ({ ok: true, value: { accountId: "1", posts: [] } }),
    mentions: async () => ({ ok: true, value: { accountId: "1", posts: [] } }),
  },
  credits: {
    x: async () => ({
      ok: true,
      value: { total: 10, prepaid: 10, free: 0, freeExpires: null },
    }),
    ai: async () => ({ ok: true, value: { balance: 5, used: 1 } }),
  },
  triage: {
    fingerprint: ({ post, interest }) =>
      `${post.id}|${post.text}|${interest.me}|${interest.topics.join(",")}`,
    judge: async ({ post, interest }) => {
      const hit = interest.topics.some((t) => post.text.includes(t));
      return {
        ok: true,
        probability: hit ? 0.9 : 0.1,
        kind: hit ? "give_view" : null,
        skill: "test-skill",
        answers: null,
        cost: null,
      };
    },
  },
};

async function setup() {
  posted.length = 0;
  const t = await testEngine({ registry, services, start: at(60) });
  /** An hour on, alice has posted. */
  const later = async () => {
    await t.drain();
    posted.push(...POSTS);
    t.clock.advance(60 * 60);
  };
  const ctx = { engine: t.engine, userId: "u1" };
  const call = async (name: string, body?: unknown) => {
    const res = await handleJson(
      new Request(`https://test/api/${name}`, {
        method: "POST",
        body: body === undefined ? "" : JSON.stringify(body),
      }),
      name,
      ctx,
    );
    return {
      status: res.status,
      body: (await res.json()) as Record<string, unknown>,
    };
  };
  let id = 0;
  const rpc = async (method: string, params: unknown = {}) => {
    const res = await handleMcp(
      new Request("https://test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      }),
      ctx,
    );
    return (await res.json()) as {
      result?: Record<string, unknown>;
      error?: unknown;
    };
  };
  return { ...t, call, rpc, later };
}

describe("JSON surface", () => {
  it("watch, judge, list, mark", async () => {
    const { call, later, drain } = await setup();
    assert.equal(
      (await call("set_interest", { topics: ["evals"] })).status,
      200,
    );
    const watched = await call("watch", { handle: "@alice" });
    assert.equal(watched.status, 200);
    assert.equal(typeof watched.body.jobId, "string");

    const before = await call("inbox");
    assert.deepEqual(before.body.pending, []);
    await later();
    const pulled = await call("pull");
    assert.deepEqual(pulled.body.accounts, ["alice"]);
    await drain();

    const inbox = await call("inbox");
    assert.deepEqual(
      (inbox.body.pending as { postId: string }[]).map((p) => p.postId),
      ["101"],
    );
    assert.deepEqual(inbox.body.maybe, []);
    assert.deepEqual(
      (inbox.body.filtered as { postId: string }[]).map((p) => p.postId),
      ["102"],
    );
    assert.equal(inbox.body.judging, 0);

    const job = await call("status", { jobId: watched.body.jobId });
    assert.ok((job.body.job as { finishedAt: string | null }).finishedAt);

    assert.equal(
      (await call("mark", { postId: "101", action: "replied" })).status,
      200,
    );
    assert.deepEqual((await call("inbox")).body.pending, []);

    // Undo brings it back; worth answering moves a filtered post to reply; not for me takes it out.
    const ids = async (list: "pending" | "maybe" | "filtered") =>
      ((await call("inbox")).body[list] as { postId: string }[]).map(
        (p) => p.postId,
      );
    assert.equal((await call("unmark", { postId: "101" })).status, 200);
    assert.deepEqual(await ids("pending"), ["101"]);
    await call("mark", { postId: "102", action: "worth_answering" });
    assert.deepEqual(await ids("pending"), ["102", "101"]);
    assert.deepEqual(await ids("filtered"), []);
    const picked = (await call("inbox")).body.pending as {
      postId: string;
      picked: boolean;
    }[];
    assert.deepEqual(
      picked.map((p) => [p.postId, p.picked]),
      [
        ["102", true],
        ["101", false],
      ],
    );
    await call("mark", { postId: "102", action: "not_for_me", reason: "joke" });
    assert.deepEqual(await ids("pending"), ["101"]);
    assert.deepEqual(await ids("filtered"), []);
    assert.equal(
      (
        await call("mark", {
          postId: "101",
          action: "not_for_me",
          reason: "nope",
        })
      ).status,
      400,
    );
    await call("mark", { postId: "101", action: "replied" });

    const status = await call("status");
    // A browser turns notifications on, then off.
    assert.deepEqual(status.body.notifications, { browsers: 0 });
    const sub = {
      endpoint: "https://push.example.net/s/abc",
      keys: { p256dh: "BPub", auth: "secret" },
    };
    assert.equal((await call("push_subscribe", sub)).status, 200);
    assert.deepEqual((await call("status")).body.notifications, {
      browsers: 1,
    });
    assert.equal(
      (await call("push_unsubscribe", { endpoint: sub.endpoint })).status,
      200,
    );
    assert.deepEqual((await call("status")).body.notifications, {
      browsers: 0,
    });
    assert.equal(
      (await call("push_subscribe", { endpoint: "not a url", keys: sub.keys }))
        .status,
      400,
    );
    // Nothing tuned yet: the triage asks with rev 3, at your threshold.
    assert.deepEqual(status.body.triage, {
      skill: "post.triage@2/rev3",
      cutoff: 0.6,
      tuned: false,
      why: null,
    });
    const [alice] = status.body.watching as {
      handle: string;
      posts: number;
      postsPerDay: number;
      relevant: number;
    }[];
    // Two posts in the hour since the watch began; one was relevant.
    assert.deepEqual(
      {
        handle: alice?.handle,
        posts: alice?.posts,
        postsPerDay: alice?.postsPerDay,
        relevant: alice?.relevant,
      },
      { handle: "alice", posts: 2, postsPerDay: 48, relevant: 1 },
    );
  });

  it("says what is wrong with props, from the command or from the producer behind it", async () => {
    const { call } = await setup();
    const missing = await call("mark", { postId: "101" });
    assert.equal(missing.status, 400);
    assert.match(String((missing.body.problems as string[])[0]), /action/);

    const badHandle = await call("watch", { handle: "not a handle!" });
    assert.equal(badHandle.status, 400);

    const notWatched = await call("pull", { handle: "bob" });
    assert.equal(notWatched.status, 400);
    assert.match(String((notWatched.body.problems as string[])[0]), /@bob/);
  });

  it("refuses an unknown command and a body that is not JSON", async () => {
    const { call } = await setup();
    assert.equal((await call("nope")).status, 404);
    const res = await handleJson(
      new Request("https://test/api/inbox", { method: "POST", body: "{" }),
      "inbox",
      { engine: (await setup()).engine, userId: "u1" },
    );
    assert.equal(res.status, 400);
  });
});

describe("MCP surface", () => {
  it("lists the same commands as tools", async () => {
    const { rpc } = await setup();
    const init = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    assert.ok(init.result, JSON.stringify(init));
    const tools = await rpc("tools/list");
    assert.deepEqual(
      (tools.result?.tools as { name: string }[]).map((t) => t.name),
      [
        "watch",
        "unwatch",
        "set_interest",
        "inbox",
        "mark",
        "unmark",
        "push_subscribe",
        "push_unsubscribe",
        "pull",
        "status",
      ],
    );
  });

  it("calls a tool: structured content is the JSON result, text is the summary", async () => {
    const { rpc, call, later, drain } = await setup();
    await call("set_interest", { topics: ["evals"] });
    await call("watch", { handle: "alice" });
    await later();
    await rpc("tools/call", { name: "pull", arguments: { handle: "@Alice" } });
    await drain();
    const res = await rpc("tools/call", { name: "inbox", arguments: {} });
    const result = res.result as {
      structuredContent: { pending: { postId: string }[] };
      content: { text: string }[];
    };
    assert.equal(result.structuredContent.pending[0]?.postId, "101");
    assert.match(result.content[0]?.text ?? "", /@alice \(0\.90\)/);
  });

  it("reports bad props as a tool error", async () => {
    const { rpc } = await setup();
    const res = await rpc("tools/call", {
      name: "mark",
      arguments: { postId: "1" },
    });
    assert.equal(
      (res.result as { isError?: boolean } | undefined)?.isError ??
        Boolean(res.error),
      true,
    );
  });
});
