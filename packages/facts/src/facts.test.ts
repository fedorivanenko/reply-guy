import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { timelineKind, type Verdict, verdictKind } from "./index.ts";

describe("digests", () => {
  const verdict = (o: Partial<Verdict>): Verdict => ({
    relevant: true,
    score: 0.8,
    kind: "give_view",
    why: "",
    skill: "post.triage@2/rev3",
    answers: null,
    suggested: "give_view",
    asked: null,
    ...o,
  });

  it("a verdict re-worded, nudged or re-answered is the same verdict", () => {
    assert.equal(
      verdictKind.digest(verdict({ score: 0.81, why: "a", answers: { p: 1 } })),
      verdictKind.digest(verdict({ score: 0.8, why: "b", answers: { p: 2 } })),
    );
  });

  it("a verdict that flips, or changes its kind, is a change", () => {
    assert.notEqual(
      verdictKind.digest(verdict({})),
      verdictKind.digest(verdict({ relevant: false, kind: null })),
    );
    assert.notEqual(
      verdictKind.digest(verdict({})),
      verdictKind.digest(verdict({ kind: "ask_craft" })),
    );
  });

  it("a timeline is the same when its posts are, whatever the cursor", () => {
    const posts = [{ id: "2", createdAt: "2026-01-01T00:00:00Z" }];
    assert.equal(
      timelineKind.digest({ accountId: "a", newestId: "2", posts }),
      timelineKind.digest({ accountId: "a", newestId: "3", posts }),
    );
  });
});
