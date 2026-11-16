import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { timelineKind, verdictKind } from "./index.ts";

describe("digests", () => {
  it("a verdict re-worded or nudged is the same verdict", () => {
    const a = verdictKind.digest({
      relevant: true,
      score: 0.81,
      why: "asks about evals",
    });
    const b = verdictKind.digest({
      relevant: true,
      score: 0.8,
      why: "a question on evaluation",
    });
    assert.equal(a, b);
  });

  it("a verdict that flips is a change", () => {
    const a = verdictKind.digest({ relevant: true, score: 0.8, why: "" });
    const b = verdictKind.digest({ relevant: false, score: 0.8, why: "" });
    assert.notEqual(a, b);
  });

  it("a timeline is the same when its posts are, whatever the cursor", () => {
    const posts = [{ id: "2", createdAt: "2026-01-01T00:00:00Z" }];
    assert.equal(
      timelineKind.digest({ accountId: "a", newestId: "2", posts }),
      timelineKind.digest({ accountId: "a", newestId: "3", posts }),
    );
  });
});
