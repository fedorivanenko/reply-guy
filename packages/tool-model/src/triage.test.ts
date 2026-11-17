import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Interest, Post } from "@reply-guy/facts";
import {
  type Fetch,
  jevTriage,
  SKILL_ID,
  unconfiguredTriage,
} from "./index.ts";

// Jev triage against canned AI Gateway answers: what it sends, and what it makes of the answer.

const post: Post = {
  id: "1",
  accountId: "42",
  handle: "alice",
  url: "https://x.com/alice/status/1",
  text: "shipping a renderer",
  type: "quote",
  // The display fields are here so the test shows they never reach Jev.
  author: { name: "Alice", avatar: null, verified: true },
  entities: null,
  media: [],
  quoted: {
    id: "0",
    author: "alice",
    ownPost: true,
    text: "earlier post",
    name: "Alice",
    avatar: null,
    verified: true,
    createdAt: null,
    entities: null,
    media: [],
  },
  inReplyToId: null,
  metrics: { replies: 1, reposts: 7, likes: 4, views: 90 },
  createdAt: "2026-01-01T00:00:00.000Z",
};
const interest: Interest = {
  me: "builds dev tools",
  topics: ["rendering"],
  skip: [],
  threshold: 0.6,
};

function fake(answer: {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}) {
  const sent: {
    url: string;
    body: Record<string, unknown>;
    auth: string | undefined;
  }[] = [];
  const fetch: Fetch = async (url, init) => {
    sent.push({
      url,
      body: JSON.parse(init.body),
      auth: init.headers.authorization,
    });
    return {
      status: answer.status,
      headers: {
        get: (n: string) => answer.headers?.[n.toLowerCase()] ?? null,
      },
      json: async () => answer.body,
      text: async () => JSON.stringify(answer.body ?? ""),
    };
  };
  return { triage: jevTriage({ apiKey: "k3y", fetch }), sent };
}

describe("jev triage", () => {
  it("asks Jev two questions about the post, sent as one JSON object", async () => {
    const { triage, sent } = fake({
      status: 200,
      body: {
        answers: [
          { name: "worth_replying", type: "predicate", probability: 0.83 },
          {
            name: "kind",
            type: "choice",
            choice: "ask_craft",
            confidence: 0.7,
          },
        ],
        provider_metadata: { gateway: { cost: "0.00004" } },
      },
    });
    const judged = await triage.judge({ post, interest });
    assert.equal(sent[0]?.auth, "Bearer k3y");
    assert.equal(sent[0]?.body.model, "typesafe-ai/jev-1.14.0");
    const questions = sent[0]?.body.questions as { name: string }[];
    assert.deepEqual(
      questions.map((q) => q.name),
      ["worth_replying", "kind"],
    );
    assert.deepEqual(JSON.parse(sent[0]?.body.input as string), {
      me: "builds dev tools",
      topics: ["rendering"],
      skip: [],
      author: { handle: "alice" },
      post: { type: "quote", text: "shipping a renderer" },
      quoted: { author: "alice", ownPost: true, text: "earlier post" },
      metrics: { replies: 1, likes: 4, views: 90 },
    });
    assert.equal(judged.ok, true);
    if (!judged.ok) return;
    assert.equal(judged.probability, 0.83);
    assert.equal(judged.kind, "ask_craft");
    assert.equal(judged.skill, SKILL_ID);
    assert.equal(judged.cost, 0.00004);
  });

  it("an unknown kind is none, and no probability is a failure to retry", async () => {
    const odd = await fake({
      status: 200,
      body: {
        answers: [
          { name: "worth_replying", probability: 0.2 },
          { name: "kind", choice: "none" },
        ],
      },
    }).triage.judge({ post, interest });
    assert.equal(odd.ok && odd.kind, null);
    const empty = await fake({
      status: 200,
      body: { answers: [] },
    }).triage.judge({ post, interest });
    assert.deepEqual(empty, {
      ok: false,
      reason: "Jev gave no answer to worth_replying",
      later: true,
      retryAfterSeconds: null,
    });
  });

  it("no credits or a refused key is not retried; an outage is", async () => {
    const broke = await fake({
      status: 402,
      body: { error: "no credits" },
    }).triage.judge({ post, interest });
    assert.equal(broke.ok === false && broke.later, false);
    const busy = await fake({
      status: 429,
      headers: { "retry-after": "30" },
    }).triage.judge({ post, interest });
    assert.deepEqual(
      busy.ok === false && [busy.later, busy.retryAfterSeconds],
      [true, 30],
    );
  });

  it("without a key it says so, every time", async () => {
    const judged = await unconfiguredTriage("No AI Gateway key").judge({
      post,
      interest,
    });
    assert.deepEqual(judged, {
      ok: false,
      reason: "No AI Gateway key",
      later: false,
      retryAfterSeconds: null,
    });
  });
});
