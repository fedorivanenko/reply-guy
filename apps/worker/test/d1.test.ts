import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import { d1Store } from "@kbs/cloudflare";
import { Engine, input, invalidate } from "@kbs/engine";
import { createSchema } from "@kbs/store-kysely";
import { MemorySink, TEST_NOW, TEST_USER, TestClock } from "@kbs/testing";
import type { Inbox } from "@reply-guy/facts";
import { registry, type Services } from "@reply-guy/producers";
import { getPlatformProxy } from "wrangler";

// kbs on a real (local) D1, through the worker's own binding: our dialect for reads, batch() for
// commits. The X reader and the model are fakes; this checks the storage, not them.

let env: { DB: D1Database };
let dispose: () => Promise<void>;

before(async () => {
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath: "wrangler.jsonc",
    persist: false,
  });
  env = proxy.env;
  dispose = proxy.dispose;
  await createSchema(d1Store(env.DB).kysely);
});

after(() => dispose());

const at = (minutes: number) =>
  new Date(Date.parse(TEST_NOW) - minutes * 60_000).toISOString();

const services: Services = {
  x: {
    findAccount: async () => ({
      ok: true,
      value: { accountId: "42", handle: "alice" },
    }),
    profile: async () => ({ ok: true, value: null }),
    recentPosts: async () => ({
      ok: true,
      value: [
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
      ],
    }),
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

describe("kbs on D1", () => {
  it("runs reply-guy end to end", async () => {
    const { store } = d1Store(env.DB);
    // The watch begins an hour before the posts are read; both posts come after it.
    const clock = new TestClock(at(60));
    const sink = new MemorySink(clock);
    let n = 0;
    const engine = new Engine({
      registry,
      store,
      sink,
      clock,
      services,
      newId: () => `d1-${++n}`,
    });

    await engine.trigger(
      "u1",
      input("interest.set", { topics: ["evals"] }, TEST_USER),
    );
    await engine.trigger(
      "u1",
      input("watch.set", { handle: "alice" }, TEST_USER),
    );
    const drain = async () => {
      while (sink.sent.length > 0) {
        const next = sink.sent.shift() as { stepId: string };
        await engine.runStep(next.stepId);
      }
    };
    await drain();
    clock.advance(60 * 60);
    const { jobId } = await engine.trigger(
      "u1",
      invalidate([{ kind: "timeline", key: "42" }], "pull", TEST_USER),
    );
    await drain();

    const [inbox] = await engine.facts("u1", "inbox", "me");
    assert.deepEqual(
      (inbox?.value as Inbox).pending.map((p) => p.postId),
      ["101"],
    );
    assert.ok((await engine.job("u1", jobId))?.finishedAt);
  });

  it("refuses a stale commit as a whole", async () => {
    const { store } = d1Store(env.DB);
    const head = await store.head("u2");
    const fact = (key: string) => ({
      t: "fact" as const,
      fact: {
        id: `f-${key}`,
        observation: "o",
        kind: "x@1",
        kindName: "x",
        key,
        source: "s",
        value: 1,
        at: TEST_NOW,
        digest: "d",
      },
    });
    assert.equal(
      await store.commit("u2", head, TEST_NOW, [
        { t: "event", type: "A", payload: null },
        fact("a"),
      ]),
      true,
    );
    assert.equal(
      await store.commit("u2", head, TEST_NOW, [
        { t: "event", type: "B", payload: null },
        fact("b"),
      ]),
      false,
    );
    const facts = await store.current("u2", [{ kind: "x", key: "*" }]);
    assert.deepEqual(
      facts.map((f) => f.key),
      ["a"],
    );
  });
});
