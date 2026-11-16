import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Interest, Post } from "@reply-guy/facts";
import { keywordTriage, mentions } from "./index.ts";

const post = (text: string, quotedText: string | null = null): Post => ({
  id: "1",
  accountId: "42",
  handle: "alice",
  url: "https://x.com/alice/status/1",
  text,
  type: quotedText ? "quote" : "original",
  quotedText,
  inReplyToId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
});
const interest: Interest = {
  topics: ["evals", "AI agents"],
  skip: ["crypto"],
  threshold: 0.6,
};
const judge = (p: Post) => keywordTriage.judge({ post: p, interest });

describe("keyword triage", () => {
  it("scores a post that names a topic high, and says which", async () => {
    assert.deepEqual(await judge(post("My take on EVALS today")), {
      score: 0.9,
      why: "Mentions evals.",
      cost: null,
    });
  });

  it("reads the quoted text too", async () => {
    assert.equal((await judge(post("this", "ai agents are here"))).score, 0.9);
  });

  it("a skip term wins over a topic", async () => {
    assert.deepEqual(await judge(post("evals for crypto bots")), {
      score: 0.1,
      why: "Mentions crypto, which you skip.",
      cost: null,
    });
  });

  it("scores anything else low", async () => {
    assert.equal((await judge(post("lunch"))).score, 0.1);
  });

  it("matches whole words only", () => {
    assert.equal(mentions("retrievals", "evals"), false);
    assert.equal(mentions("evals, again", "evals"), true);
    assert.equal(mentions("C++ tips", "C++"), true);
  });
});
