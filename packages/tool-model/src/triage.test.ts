import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { revise } from "@kbs/skill";
import type { Interest, Post } from "@reply-guy/facts";
import { REV3, SKILL_ID, TRIAGE } from "@reply-guy/producers";
import {
  type Fetch,
  gatewayCredits,
  jevTriage,
  unconfiguredTriage,
} from "./index.ts";
import {
  GOLDEN_KIND,
  GOLDEN_KIND_CHOICES,
  GOLDEN_WORTH_REPLYING,
} from "./rev3.golden.ts";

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
  pinThreshold: false,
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
    const judged = await triage.judge({ post, interest, skill: null });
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
    }).triage.judge({ post, interest, skill: null });
    assert.equal(odd.ok && odd.kind, null);
    const empty = await fake({
      status: 200,
      body: { answers: [] },
    }).triage.judge({ post, interest, skill: null });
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
    }).triage.judge({ post, interest, skill: null });
    assert.equal(broke.ok === false && broke.later, false);
    const busy = await fake({
      status: 429,
      headers: { "retry-after": "30" },
    }).triage.judge({ post, interest, skill: null });
    assert.deepEqual(
      busy.ok === false && [busy.later, busy.retryAfterSeconds],
      [true, 30],
    );
  });

  it("without a key it says so, every time", async () => {
    const judged = await unconfiguredTriage("No AI Gateway key").judge({
      post,
      interest,
      skill: null,
    });
    assert.deepEqual(judged, {
      ok: false,
      reason: "No AI Gateway key",
      later: false,
      retryAfterSeconds: null,
    });
  });

  const ok = {
    status: 200,
    body: {
      answers: [
        { name: "worth_replying", type: "predicate", probability: 0.7 },
      ],
    },
  };

  it("sends rev 3 exactly as Jev was asked before typed skills", async () => {
    const { triage, sent } = fake(ok);
    await triage.judge({ post, interest, skill: null });
    assert.equal(
      JSON.stringify(sent[0]?.body.questions),
      JSON.stringify([
        {
          type: "predicate",
          name: "worth_replying",
          instructions: GOLDEN_WORTH_REPLYING,
        },
        {
          type: "choice",
          name: "kind",
          instructions: GOLDEN_KIND,
          choices: GOLDEN_KIND_CHOICES,
        },
      ]),
    );
  });

  it("asks with the promoted revision, and records it on the verdict", async () => {
    const { triage, sent } = fake(ok);
    const rev4 = revise(TRIAGE, REV3, {
      rev: "rev4",
      note: "hiring posts are noise",
      edits: [
        {
          op: "add",
          decision: "worth_replying",
          rule: { id: "hiring", text: "a job ad;", group: "noise" },
          before: "complaint",
        },
      ],
    });
    const judged = await triage.judge({ post, interest, skill: rev4 });
    const [worth] = sent[0]?.body.questions as { instructions: string }[];
    assert.match(
      worth?.instructions ?? "",
      /whoever wrote it:\n- a job ad;\n- a complaint/,
    );
    assert.equal(judged.ok && judged.skill, "post.triage@2/rev4");
  });

  it("refuses a revision that breaks the contract, and asks nothing", async () => {
    const { triage, sent } = fake(ok);
    const broken = structuredClone(REV3);
    broken.rev = "rev9";
    broken.cutoff = 0.99;
    const judged = await triage.judge({ post, interest, skill: broken });
    assert.deepEqual(judged, {
      ok: false,
      reason:
        "The active skill post.triage@2/rev9 breaks its contract: cut-off 0.99 is outside 0.4..0.85",
      later: false,
      retryAfterSeconds: null,
    });
    assert.equal(sent.length, 0);
  });

  it("fingerprints what it would ask: a new cut-off alone asks the same", () => {
    const { triage } = fake(ok);
    const base = { post, interest, skill: null };
    const rev31 = revise(TRIAGE, REV3, {
      rev: "rev3.1",
      note: "",
      edits: [{ op: "cutoff", value: 0.65 }],
    });
    const same = [
      triage.fingerprint({ ...base, skill: REV3 }),
      triage.fingerprint({ ...base, skill: rev31 }),
      triage.fingerprint({
        ...base,
        interest: { ...interest, threshold: 0.8, pinThreshold: true },
      }),
    ];
    assert.deepEqual(new Set(same).size, 1);
    const reworded = revise(TRIAGE, REV3, {
      rev: "rev4",
      note: "",
      edits: [
        {
          op: "reword",
          decision: "worth_replying",
          id: "joke",
          text: "a meme",
        },
      ],
    });
    const differ = [
      triage.fingerprint(base),
      triage.fingerprint({ ...base, skill: reworded }),
      triage.fingerprint({
        ...base,
        interest: { ...interest, me: "someone else" },
      }),
      triage.fingerprint({ ...base, post: { ...post, text: "edited" } }),
    ];
    assert.equal(new Set(differ).size, 4);
  });
});

describe("gatewayCredits", () => {
  it("reads the AI Gateway balance, sent as strings, with the key", async () => {
    const asked: string[] = [];
    const read = await gatewayCredits({
      apiKey: "k",
      fetch: async (url, init) => {
        asked.push(`${url} ${init.headers.authorization}`);
        return {
          status: 200,
          json: async () => ({ balance: "3.79", total_used: "2.11" }),
        };
      },
    })();
    assert.deepEqual(read, { ok: true, value: { balance: 3.79, used: 2.11 } });
    assert.deepEqual(asked, [
      "https://ai-gateway.vercel.sh/v1/credits Bearer k",
    ]);
  });

  it("says why when the gateway refuses", async () => {
    const read = await gatewayCredits({
      apiKey: "k",
      fetch: async () => ({ status: 403, json: async () => ({}) }),
    })();
    assert.deepEqual(read, {
      ok: false,
      reason: "AI Gateway answered 403",
      later: false,
      retryAfterSeconds: null,
    });
  });
});
