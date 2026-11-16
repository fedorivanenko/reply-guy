import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { invalidate } from "@kbs/engine";
import { TEST_NOW, TEST_USER, testEngine } from "@kbs/testing";
import type { Inbox } from "@reply-guy/facts";
import { registry, type Services, type XPost } from "./index.ts";

// reply-guy end to end on the real engine (in-memory SQLite, steps drained by hand): watch an
// account, read it, judge its posts, list what is pending, answer, poll again.

const minutesAgo = (m: number) =>
  new Date(Date.parse(TEST_NOW) - m * 60_000).toISOString();

function world() {
  const timeline: XPost[] = [];
  const judged: string[] = [];
  const services: Services = {
    x: {
      findAccount: async () => ({
        ok: true,
        value: { accountId: "42", handle: "alice" },
      }),
      recentPosts: async ({ sinceId }) => ({
        ok: true,
        value: timeline.filter(
          (p) => sinceId === null || BigInt(p.id) > BigInt(sinceId),
        ),
      }),
    },
    triage: {
      judge: async ({ post, interest }) => {
        judged.push(post.id);
        const hit = interest.topics.some((t) => post.text.includes(t));
        return {
          score: hit ? 0.9 : 0.1,
          why: hit ? "on topic" : "off topic",
          cost: null,
        };
      },
    },
  };
  const post = (id: string, text: string, at: string): XPost => ({
    id,
    text,
    type: "original",
    quotedText: null,
    inReplyToId: null,
    createdAt: at,
  });
  return { services, timeline, judged, post };
}

describe("reply-guy on the engine", () => {
  it("watches, judges, lists, answers, and reads only what is new", async () => {
    const w = world();
    w.timeline.push(
      w.post("101", "my take on evals", minutesAgo(30)),
      w.post("102", "lunch", minutesAgo(20)),
    );
    const { engine, run, drain, clock } = await testEngine({
      registry,
      services: w.services,
    });
    const pending = async () =>
      (
        (await engine.facts("u1", "inbox", "me"))[0]?.value as Inbox | undefined
      )?.pending.map((p) => p.postId);

    await run("u1", "interest.set", { topics: ["evals"] });
    await run("u1", "watch.set", { handle: "@alice" });
    await drain();
    assert.deepEqual(await pending(), ["101"]);
    assert.deepEqual(w.judged.sort(), ["101", "102"]);

    await run("u1", "outcome.record", {
      postId: "101",
      action: "replied",
    });
    assert.deepEqual(await pending(), []);

    // Later you pull: the timeline is read again; only the new post is judged.
    w.timeline.push(w.post("103", "evals are hard", TEST_NOW));
    clock.advance(11 * 60);
    await engine.trigger(
      "u1",
      invalidate([{ kind: "timeline", key: "42" }], "pull", TEST_USER),
    );
    await drain();
    assert.deepEqual(await pending(), ["103"]);
    assert.deepEqual(w.judged.sort(), ["101", "102", "103"]);

    // The pull is a job of its own, with what it found.
    const [poll] = await engine.jobs("u1", 1);
    assert.deepEqual(poll?.trigger.actor, TEST_USER);
    assert.ok(poll?.finishedAt);
    assert.equal(poll?.outcome.failed, 0);
  });

  it("re-judges open posts when your interest changes", async () => {
    const w = world();
    w.timeline.push(
      w.post("101", "evals", minutesAgo(30)),
      w.post("102", "lunch", minutesAgo(20)),
    );
    const { engine, run, drain } = await testEngine({
      registry,
      services: w.services,
    });
    const pending = async () =>
      (
        (await engine.facts("u1", "inbox", "me"))[0]?.value as Inbox | undefined
      )?.pending.map((p) => p.postId);

    await run("u1", "interest.set", { topics: ["evals"] });
    await run("u1", "watch.set", { handle: "alice" });
    await drain();
    assert.deepEqual(await pending(), ["101"]);

    await run("u1", "interest.set", { topics: ["lunch"] });
    await drain();
    assert.deepEqual(await pending(), ["102"]);
  });

  it("keeps users apart", async () => {
    const w = world();
    w.timeline.push(w.post("101", "evals", minutesAgo(30)));
    const { engine, run, drain } = await testEngine({
      registry,
      services: w.services,
    });
    await run("u1", "interest.set", { topics: ["evals"] });
    await run("u1", "watch.set", { handle: "alice" });
    await drain();
    assert.equal((await engine.facts("u2", "inbox")).length, 0);
    assert.equal((await engine.facts("u1", "inbox")).length, 1);
  });
});
