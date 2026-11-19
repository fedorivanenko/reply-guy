import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { invalidate } from "@kbs/engine";
import { TEST_NOW, TEST_USER, testEngine } from "@kbs/testing";
import type { Inbox } from "@reply-guy/facts";
import { registry, type Services, type XPost } from "./index.ts";

// reply-guy end to end on the real engine (in-memory SQLite, steps drained by hand): watch an
// account, pull, judge its posts, list what is pending, answer, pull again. The clock starts at
// TEST_NOW, when the watch begins; a watch reads nothing from before it.

const minutes = (m: number) =>
  new Date(Date.parse(TEST_NOW) + m * 60_000).toISOString();

function world() {
  const timeline: XPost[] = [];
  const judged: string[] = [];
  const services: Services = {
    x: {
      findAccount: async () => ({
        ok: true,
        value: { accountId: "42", handle: "alice" },
      }),
      profile: async () => ({ ok: true, value: null }),
      recentPosts: async ({ sinceId }) => ({
        ok: true,
        value: timeline.filter(
          (p) => sinceId === null || BigInt(p.id) > BigInt(sinceId),
        ),
      }),
    },
    me: {
      posts: async () => ({ ok: true, value: { accountId: "1", posts: [] } }),
      mentions: async () => ({
        ok: true,
        value: { accountId: "1", posts: [] },
      }),
    },
    triage: {
      fingerprint: ({ post, interest }) =>
        `${post.id}|${post.text}|${interest.me}|${interest.topics.join(",")}`,
      judge: async ({ post, interest }) => {
        judged.push(post.id);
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
  const post = (id: string, text: string, at: string): XPost => ({
    id,
    text,
    type: "original",
    author: null,
    entities: null,
    media: [],
    quoted: null,
    metrics: null,
    inReplyToId: null,
    createdAt: at,
  });
  return { services, timeline, judged, post };
}

describe("reply-guy on the engine", () => {
  async function start() {
    const w = world();
    // Posted before the watch begins: never read.
    w.timeline.push(
      w.post("90", "old evals thread", minutes(-30)),
      w.post("91", "old lunch", minutes(-20)),
    );
    const t = await testEngine({ registry, services: w.services });
    const pending = async (space = "u1") =>
      (
        (await t.engine.facts(space, "inbox", "me"))[0]?.value as
          | Inbox
          | undefined
      )?.pending.map((p) => p.postId) ?? [];
    const pull = async (space = "u1") => {
      await t.engine.trigger(
        space,
        invalidate([{ kind: "timeline", key: "42" }], "pull", TEST_USER),
      );
      await t.drain();
    };
    return { ...t, w, pending, pull };
  }

  it("watches, judges, lists, answers, and reads only what is new", async () => {
    const { run, drain, clock, w, pending, pull, engine } = await start();
    await run("u1", "interest.set", { topics: ["evals"] });
    await run("u1", "watch.set", { handle: "@alice" });
    await drain();
    assert.deepEqual(await pending(), [], "nothing from before the watch");
    assert.deepEqual(w.judged, []);

    w.timeline.push(
      w.post("101", "my take on evals", minutes(10)),
      w.post("102", "lunch", minutes(20)),
    );
    clock.advance(30 * 60);
    await pull();
    assert.deepEqual(await pending(), ["101"]);
    assert.deepEqual(w.judged.sort(), ["101", "102"]);

    await run("u1", "outcome.record", {
      postId: "101",
      action: "replied",
    });
    assert.deepEqual(await pending(), []);

    // You pull again: only the new post is judged.
    w.timeline.push(w.post("103", "evals are hard", minutes(40)));
    clock.advance(15 * 60);
    await pull();
    assert.deepEqual(await pending(), ["103"]);
    assert.deepEqual(w.judged.sort(), ["101", "102", "103"]);

    // The pull is a job of its own, with what it found.
    const [poll] = await engine.jobs("u1", 1);
    assert.deepEqual(poll?.trigger.actor, TEST_USER);
    assert.ok(poll?.finishedAt);
    assert.equal(poll?.outcome.failed, 0);
  });

  it("re-judges open posts when your interest changes", async () => {
    const { run, drain, clock, w, pending, pull } = await start();
    await run("u1", "interest.set", { topics: ["evals"] });
    await run("u1", "watch.set", { handle: "alice" });
    await drain();
    w.timeline.push(
      w.post("101", "evals", minutes(10)),
      w.post("102", "lunch", minutes(20)),
    );
    clock.advance(30 * 60);
    await pull();
    assert.deepEqual(await pending(), ["101"]);

    await run("u1", "interest.set", { topics: ["lunch"] });
    await drain();
    assert.deepEqual(await pending(), ["102"]);
  });

  it("keeps users apart", async () => {
    const { run, drain, clock, w, pull, engine } = await start();
    await run("u1", "interest.set", { topics: ["evals"] });
    await run("u1", "watch.set", { handle: "alice" });
    await drain();
    w.timeline.push(w.post("101", "evals", minutes(10)));
    clock.advance(30 * 60);
    await pull();
    assert.equal((await engine.facts("u2", "inbox")).length, 0);
    assert.equal((await engine.facts("u1", "inbox")).length, 1);
  });
});
