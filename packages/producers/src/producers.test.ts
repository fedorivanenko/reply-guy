import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { factIn, factsOf, runProducer, TEST_NOW } from "@kbs/testing";
import {
  type Inbox,
  type Interest,
  inboxKind,
  interestKind,
  KINDS,
  labelKind,
  ME,
  outcomeKind,
  type Post,
  postKind,
  skillActiveKind,
  timelineKind,
  type Verdict,
  verdictKind,
  type Watch,
  watchKind,
} from "@reply-guy/facts";
import {
  inbox,
  interestSet,
  labelRecord,
  newerId,
  outcomeRecord,
  postTriage,
  registry,
  type Services,
  timelineRead,
  watchSet,
  type XPost,
  type XQuoted,
  type XRead,
} from "./index.ts";

// --- fakes -----------------------------------------------------------------------------------

interface Calls {
  recentPosts: {
    accountId: string;
    sinceId: string | null;
    startTime: string;
  }[];
  judge: string[];
}

function fakeServices(
  opts: {
    account?: XRead<{ accountId: string; handle: string } | null>;
    posts?: XRead<XPost[]>;
    score?: number;
    kind?: "give_view" | "ask_craft" | "share_story" | "show_up" | null;
    failed?: string;
  } = {},
): { services: Services; calls: Calls } {
  const calls: Calls = { recentPosts: [], judge: [] };
  return {
    calls,
    services: {
      x: {
        findAccount: async () =>
          opts.account ?? {
            ok: true,
            value: { accountId: "42", handle: "alice" },
          },
        recentPosts: async (q) => {
          calls.recentPosts.push({
            accountId: q.accountId,
            sinceId: q.sinceId,
            startTime: q.startTime,
          });
          return opts.posts ?? { ok: true, value: [] };
        },
      },
      triage: {
        judge: async ({ post, skill }) => {
          calls.judge.push(post.id);
          if (opts.failed)
            return {
              ok: false,
              reason: opts.failed,
              later: false,
              retryAfterSeconds: null,
            };
          return {
            ok: true,
            probability: opts.score ?? 0.9,
            kind: opts.kind === undefined ? "ask_craft" : opts.kind,
            skill: skill ? `promoted:${skill.rev}` : "test-skill",
            answers: { raw: true },
            cost: 0.0001,
          };
        },
      },
    },
  };
}

const hoursAgo = (h: number) =>
  new Date(Date.parse(TEST_NOW) - h * 3600_000).toISOString();

const watch = (over: Partial<Watch> = {}): Watch => ({
  accountId: "42",
  handle: "alice",
  note: null,
  since: hoursAgo(100),
  ...over,
});

const xPost = (id: string, h: number, over: Partial<XPost> = {}): XPost => ({
  id,
  text: `post ${id}`,
  type: "original",
  author: null,
  entities: null,
  media: [],
  quoted: null,
  inReplyToId: null,
  metrics: { replies: 1, reposts: 0, likes: 2, views: 30 },
  createdAt: hoursAgo(h),
  ...over,
});

const post = (id: string, h: number): Post => ({
  id,
  accountId: "42",
  handle: "alice",
  url: `https://x.com/alice/status/${id}`,
  text: `post ${id}`,
  type: "original",
  author: null,
  entities: null,
  media: [],
  quoted: null,
  inReplyToId: null,
  metrics: { replies: 1, reposts: 0, likes: 2, views: 30 },
  createdAt: hoursAgo(h),
});

const quoted = (author: string, text: string): XQuoted => ({
  id: `q-${author}`,
  author,
  text,
  name: null,
  avatar: null,
  verified: false,
  createdAt: null,
  entities: null,
  media: [],
});

const interest: Interest = {
  me: "",
  topics: ["evals"],
  skip: [],
  threshold: 0.6,
};

const valuesOf = (
  result: Awaited<ReturnType<typeof runProducer>>,
  kind: { name: string },
) =>
  factsOf(result)
    .filter((f) => f.kind.startsWith(`${kind.name}@`))
    .map((f) => f.value);

// --- tests -----------------------------------------------------------------------------------

describe("registry", () => {
  it("holds the seven producers and builds timelines and verdicts", () => {
    assert.equal(registry.producers.size, 7);
    assert.equal(registry.builder("timeline")?.producer, "x.timeline.read");
    assert.equal(registry.builder("verdict")?.producer, "post.triage");
  });
});

describe("watch.set", () => {
  it("resolves the handle and starts the watch now", async () => {
    const { services } = fakeServices();
    const result = await runProducer(watchSet, {
      input: { handle: "@alice" },
      kinds: KINDS,
      services,
    });
    assert.deepEqual(valuesOf(result, watchKind), [
      { accountId: "42", handle: "alice", note: null, since: TEST_NOW },
    ]);
    assert.equal(
      watchSet.source(watchSet.input.parse({ handle: "@Alice" }), ""),
      "watch|alice",
    );
  });

  it("keeps when the watch started and its note when only props change", async () => {
    const { services } = fakeServices();
    const result = await runProducer(watchSet, {
      input: { handle: "alice" },
      kinds: KINDS,
      services,
      previous: [
        factIn(
          watchKind,
          "42",
          watch({ note: "ships evals", since: hoursAgo(5) }),
        ),
      ],
    });
    assert.deepEqual(valuesOf(result, watchKind), [
      watch({ note: "ships evals", since: hoursAgo(5) }),
    ]);
  });

  it("stops watching by returning nothing for its source", async () => {
    const result = await runProducer(watchSet, {
      input: { handle: "alice", watching: false },
      kinds: KINDS,
      services: fakeServices().services,
    });
    assert.deepEqual(factsOf(result), []);
  });

  it("gives up on an unknown handle, and waits when X rate-limits", async () => {
    const unknown = await runProducer(watchSet, {
      input: { handle: "nobody" },
      kinds: KINDS,
      services: fakeServices({ account: { ok: true, value: null } }).services,
    });
    assert.equal(unknown.ok, false);
    const limited = await runProducer(watchSet, {
      input: { handle: "alice" },
      kinds: KINDS,
      services: fakeServices({
        account: {
          ok: false,
          reason: "rate limited",
          later: true,
          retryAfterSeconds: 60,
        },
      }).services,
    });
    assert.deepEqual(limited, {
      ok: "later",
      reason: "rate limited",
      retryAfterSeconds: 60,
    });
  });
});

describe("interest.set and outcome.record", () => {
  it("fills in defaults", async () => {
    const result = await runProducer(interestSet, {
      input: { topics: ["evals"] },
      kinds: KINDS,
    });
    assert.deepEqual(valuesOf(result, interestKind), [interest]);
  });

  it("records an outcome keyed by the post", async () => {
    const result = await runProducer(outcomeRecord, {
      input: { postId: "7", action: "skipped" },
      kinds: KINDS,
    });
    assert.deepEqual(
      factsOf(result).map((f) => [f.key, f.value]),
      [["7", { action: "skipped" }]],
    );
  });
});

describe("x.timeline.read", () => {
  it("first read: asks from the window start, leaves reposts out, but moves the cursor past them", async () => {
    const { services, calls } = fakeServices({
      posts: {
        ok: true,
        value: [
          xPost("103", 1, { type: "repost" }),
          xPost("102", 2),
          xPost("101", 3),
        ],
      },
    });
    const result = await runProducer(timelineRead, {
      input: { accountId: "42" },
      kinds: KINDS,
      services,
      facts: [factIn(watchKind, "42", watch())],
    });
    assert.deepEqual(calls.recentPosts, [
      { accountId: "42", sinceId: null, startTime: hoursAgo(48) },
    ]);
    assert.deepEqual(valuesOf(result, timelineKind), [
      {
        accountId: "42",
        newestId: "103",
        posts: [
          { id: "102", createdAt: hoursAgo(2) },
          { id: "101", createdAt: hoursAgo(3) },
        ],
      },
    ]);
    assert.deepEqual(
      valuesOf(result, postKind).map((p) => (p as Post).url),
      ["https://x.com/alice/status/102", "https://x.com/alice/status/101"],
    );
  });

  it("a new watch reads nothing from before it began", async () => {
    const { services, calls } = fakeServices({
      posts: { ok: true, value: [xPost("102", 0.5), xPost("101", 2)] },
    });
    const result = await runProducer(timelineRead, {
      input: { accountId: "42" },
      kinds: KINDS,
      services,
      facts: [factIn(watchKind, "42", watch({ since: hoursAgo(1) }))],
    });
    assert.equal(calls.recentPosts[0]?.startTime, hoursAgo(1));
    assert.deepEqual(
      valuesOf(result, postKind).map((p) => (p as Post).id),
      ["102"],
    );
  });

  it("keeps the quoted post, marks a self-quote, and keeps X's counts", async () => {
    const { services } = fakeServices({
      posts: {
        ok: true,
        value: [
          xPost("102", 1, {
            type: "quote",
            quoted: quoted("Alice", "my earlier post"),
            metrics: { replies: 3, reposts: null, likes: 9, views: null },
          }),
          xPost("101", 2, {
            type: "quote",
            quoted: quoted("bob", "someone else"),
          }),
        ],
      },
    });
    const result = await runProducer(timelineRead, {
      input: { accountId: "42" },
      kinds: KINDS,
      services,
      facts: [factIn(watchKind, "42", watch())],
    });
    const posts = valuesOf(result, postKind) as Post[];
    assert.deepEqual(
      posts.map((p) => [
        p.id,
        p.quoted?.author,
        p.quoted?.ownPost,
        p.metrics?.views,
      ]),
      [
        ["102", "Alice", true, null],
        ["101", "bob", false, 30],
      ],
    );
    assert.deepEqual(posts[0]?.quoted, {
      ...quoted("Alice", "my earlier post"),
      ownPost: true,
    });
  });

  it("keeps what it takes to show a post as X does", async () => {
    const author = {
      name: "Alice A.",
      avatar: "https://pbs.twimg.com/a_bigger.jpg",
      verified: true,
    };
    const media = [
      {
        type: "photo",
        url: "https://pbs.twimg.com/m.jpg",
        width: 4,
        height: 3,
        alt: null,
      },
    ];
    const entities = {
      urls: [
        {
          start: 0,
          end: 5,
          url: "https://t.co/x",
          expanded_url: "https://example.com",
          display_url: "example.com",
        },
      ],
      mentions: [],
      hashtags: [{ start: 6, end: 10, tag: "evals" }],
    };
    const { services } = fakeServices({
      posts: {
        ok: true,
        value: [xPost("102", 1, { author, media, entities })],
      },
    });
    const result = await runProducer(timelineRead, {
      input: { accountId: "42" },
      kinds: KINDS,
      services,
      facts: [factIn(watchKind, "42", watch())],
    });
    const [p] = valuesOf(result, postKind) as Post[];
    assert.deepEqual(
      [p?.author, p?.media, p?.entities],
      [author, media, entities],
    );
  });

  it("re-records a post read before post@3 in the new shape", async () => {
    const { services } = fakeServices({ posts: { ok: true, value: [] } });
    const old = {
      id: "102",
      accountId: "42",
      handle: "alice",
      url: "https://x.com/alice/status/102",
      text: "post 102",
      type: "quote",
      quoted: { author: "bob", ownPost: false, text: "earlier" },
      inReplyToId: null,
      metrics: { replies: 1, likes: 2, views: 30 },
      createdAt: hoursAgo(2),
    } as unknown as Post;
    const result = await runProducer(timelineRead, {
      input: { accountId: "42" },
      kinds: KINDS,
      services,
      facts: [factIn(watchKind, "42", watch())],
      previous: [
        factIn(timelineKind, "42", {
          accountId: "42",
          newestId: "102",
          posts: [],
        }),
        factIn(postKind, "102", old),
      ],
    });
    assert.equal(result.ok, true);
    const [p] = valuesOf(result, postKind) as Post[];
    assert.deepEqual(
      [
        p?.author,
        p?.entities,
        p?.media,
        p?.metrics?.reposts,
        p?.quoted?.media,
        p?.quoted?.id,
      ],
      [null, null, [], null, [], null],
    );
  });

  it("next read: asks only after the cursor, keeps earlier posts, drops what left the window", async () => {
    const { services, calls } = fakeServices({
      posts: { ok: true, value: [xPost("104", 0.5)] },
    });
    const result = await runProducer(timelineRead, {
      input: { accountId: "42" },
      kinds: KINDS,
      services,
      facts: [factIn(watchKind, "42", watch())],
      previous: [
        factIn(timelineKind, "42", {
          accountId: "42",
          newestId: "103",
          posts: [],
        }),
        factIn(postKind, "102", post("102", 2)),
        factIn(postKind, "90", post("90", 49)),
      ],
    });
    assert.equal(calls.recentPosts[0]?.sinceId, "103");
    assert.deepEqual(
      valuesOf(result, postKind).map((p) => (p as Post).id),
      ["104", "102"],
    );
  });

  it("an account no longer watched clears its timeline", async () => {
    const result = await runProducer(timelineRead, {
      input: { accountId: "42" },
      kinds: KINDS,
      services: fakeServices().services,
      allowMissingReads: true,
    });
    assert.deepEqual(factsOf(result), []);
  });

  it("orders ids of any length", () => {
    assert.equal(newerId("999", "1000"), "1000");
    assert.equal(newerId(null, "5"), "5");
  });
});

describe("post.triage", () => {
  const facts = [
    factIn(postKind, "102", post("102", 2)),
    factIn(interestKind, ME, interest),
  ];

  it("is relevant when the probability reaches your threshold, with the kind of reply", async () => {
    const result = await runProducer(postTriage, {
      input: { postId: "102" },
      kinds: KINDS,
      facts,
      // No skill promoted: the triage uses the one it ships with.
      allowMissingReads: true,
      services: fakeServices({ score: 0.6 }).services,
    });
    assert.deepEqual(valuesOf(result, verdictKind), [
      {
        relevant: true,
        score: 0.6,
        kind: "ask_craft",
        why: "Worth it: ask about the craft.",
        skill: "test-skill",
        answers: { raw: true },
      },
    ]);
    assert.equal(result.ok === true && result.cost, 0.0001);
  });

  it("is not relevant below it, drops the kind, and clamps a wild probability", async () => {
    const low = await runProducer(postTriage, {
      input: { postId: "102" },
      kinds: KINDS,
      facts,
      // No skill promoted: the triage uses the one it ships with.
      allowMissingReads: true,
      services: fakeServices({ score: -3 }).services,
    });
    assert.deepEqual(valuesOf(low, verdictKind), [
      {
        relevant: false,
        score: 0,
        kind: null,
        why: "Not worth replying to.",
        skill: "test-skill",
        answers: { raw: true },
      },
    ]);
  });

  it("says why when the triage cannot judge, and does not retry a refusal", async () => {
    const result = await runProducer(postTriage, {
      input: { postId: "102" },
      kinds: KINDS,
      facts,
      // No skill promoted: the triage uses the one it ships with.
      allowMissingReads: true,
      services: fakeServices({ failed: "No AI Gateway key" }).services,
    });
    assert.deepEqual(result, { ok: false, reason: "No AI Gateway key" });
  });

  it("does not call the model before you set an interest", async () => {
    const { services, calls } = fakeServices();
    const result = await runProducer(postTriage, {
      input: { postId: "102" },
      kinds: KINDS,
      facts: [factIn(postKind, "102", post("102", 2))],
      services,
      allowMissingReads: true,
    });
    assert.equal(result.ok, false);
    assert.deepEqual(calls.judge, []);
  });

  it("judges with the promoted skill revision when there is one", async () => {
    const result = await runProducer(postTriage, {
      input: { postId: "102" },
      kinds: KINDS,
      facts: [
        ...facts,
        factIn(skillActiveKind, "post.triage", {
          skill: {
            contract: "post.triage@2",
            rev: "rev4",
            parent: "rev3",
            note: "",
            cutoff: 0.6,
            decisions: {},
            cases: [],
          },
          why: "won by 3 points",
        }),
      ],
      services: fakeServices({ score: 0.9 }).services,
    });
    const [verdict] = valuesOf(result, verdictKind) as Verdict[];
    assert.equal(verdict?.skill, "promoted:rev4");
  });
});

describe("inbox", () => {
  const verdict = (relevant: boolean, score: number): Verdict => ({
    relevant,
    score,
    kind: relevant ? "give_view" : null,
    why: `why ${score}`,
    skill: "test-skill",
    answers: null,
  });

  it("asks for a timeline per watch and a verdict per open post", async () => {
    const result = await runProducer(inbox, {
      input: {},
      kinds: KINDS,
      facts: [
        factIn(watchKind, "42", watch()),
        factIn(interestKind, ME, interest),
        factIn(postKind, "101", post("101", 3)),
        factIn(postKind, "102", post("102", 2)),
        factIn(outcomeKind, "101", { action: "replied" }),
      ],
    });
    assert.deepEqual(result, {
      ok: "missing",
      missing: [
        { kind: "timeline", key: "42" },
        { kind: "verdict", key: "102" },
      ],
    });
  });

  it("lists relevant posts with no outcome, best first", async () => {
    const result = await runProducer(inbox, {
      input: {},
      kinds: KINDS,
      facts: [
        factIn(watchKind, "42", watch()),
        factIn(interestKind, ME, interest),
        factIn(timelineKind, "42", {
          accountId: "42",
          newestId: "104",
          posts: [],
        }),
        factIn(postKind, "101", post("101", 3)),
        factIn(postKind, "102", post("102", 2)),
        factIn(postKind, "103", post("103", 1)),
        factIn(postKind, "104", post("104", 1)),
        factIn(verdictKind, "101", verdict(true, 0.7)),
        factIn(verdictKind, "102", verdict(true, 0.9)),
        factIn(verdictKind, "103", verdict(false, 0.2)),
        factIn(outcomeKind, "104", { action: "skipped" }),
      ],
    });
    const [value] = valuesOf(result, inboxKind) as {
      pending: { postId: string }[];
    }[];
    assert.deepEqual(
      value?.pending.map((p) => p.postId),
      ["102", "101"],
    );
  });

  it("goes on without a verdict that could not be built", async () => {
    const result = await runProducer(inbox, {
      input: {},
      kinds: KINDS,
      facts: [
        factIn(watchKind, "42", watch()),
        factIn(interestKind, ME, interest),
        factIn(timelineKind, "42", {
          accountId: "42",
          newestId: "102",
          posts: [],
        }),
        factIn(postKind, "102", post("102", 2)),
      ],
      named: [{ kind: "verdict", key: "102" }],
    });
    assert.deepEqual(valuesOf(result, inboxKind), [
      { pending: [], maybe: [], filtered: [] },
    ]);
  });

  it("splits what is not relevant into maybe (up to 0.15 under the threshold) and filtered", async () => {
    const result = await runProducer(inbox, {
      input: {},
      kinds: KINDS,
      facts: [
        factIn(watchKind, "42", watch()),
        factIn(interestKind, ME, interest),
        factIn(timelineKind, "42", {
          accountId: "42",
          newestId: "104",
          posts: [],
        }),
        factIn(interestKind, ME, interest),
        factIn(postKind, "101", post("101", 3)),
        factIn(postKind, "102", post("102", 2)),
        factIn(postKind, "103", post("103", 1)),
        factIn(postKind, "104", post("104", 1)),
        factIn(verdictKind, "101", verdict(true, 0.7)),
        factIn(verdictKind, "102", verdict(false, 0.5)),
        factIn(verdictKind, "103", verdict(false, 0.45)),
        factIn(verdictKind, "104", verdict(false, 0.3)),
      ],
    });
    const [value] = valuesOf(result, inboxKind) as Inbox[];
    assert.deepEqual(
      [value?.pending, value?.maybe, value?.filtered].map((l) =>
        l?.map((p) => p.postId),
      ),
      [["101"], ["102", "103"], ["104"]],
    );
    assert.deepEqual(value?.pending[0]?.metrics, post("101", 3).metrics);
  });

  it("leaves out what is not for you; puts what you picked first, to reply", async () => {
    const result = await runProducer(inbox, {
      input: {},
      kinds: KINDS,
      facts: [
        factIn(watchKind, "42", watch()),
        factIn(interestKind, ME, interest),
        factIn(timelineKind, "42", {
          accountId: "42",
          newestId: "103",
          posts: [],
        }),
        factIn(postKind, "101", post("101", 3)),
        factIn(postKind, "102", post("102", 2)),
        factIn(postKind, "103", post("103", 1)),
        factIn(verdictKind, "101", verdict(true, 0.9)),
        factIn(verdictKind, "102", verdict(true, 0.8)),
        factIn(verdictKind, "103", verdict(false, 0.1)),
        factIn(labelKind, "102", label(false)),
        factIn(labelKind, "103", label(true)),
      ],
    });
    const [value] = valuesOf(result, inboxKind) as Inbox[];
    assert.deepEqual(
      value?.pending.map((p) => [p.postId, p.picked]),
      [
        ["103", true],
        ["101", false],
      ],
    );
    assert.deepEqual([value?.maybe, value?.filtered], [[], []]);
  });
});

const label = (worth: boolean) => ({
  worth,
  reason: null,
  post: {
    handle: "alice",
    url: "https://x.com/alice/status/1",
    type: "original" as const,
    text: "t",
    quoted: null,
    metrics: null,
    createdAt: hoursAgo(1),
  },
  verdict: null,
});

describe("label.record", () => {
  it("keeps the post and the verdict as they were when you judged", async () => {
    const v: Verdict = {
      relevant: true,
      score: 0.8,
      kind: "give_view",
      why: "w",
      skill: "test-skill",
      answers: { a: 1 },
    };
    const result = await runProducer(labelRecord, {
      input: { postId: "101", worth: false, reason: "joke" },
      kinds: KINDS,
      facts: [
        factIn(postKind, "101", post("101", 3)),
        factIn(verdictKind, "101", v),
      ],
    });
    assert.deepEqual(valuesOf(result, labelKind), [
      {
        worth: false,
        reason: "joke",
        post: {
          handle: "alice",
          url: "https://x.com/alice/status/101",
          type: "original",
          text: "post 101",
          quoted: null,
          metrics: { replies: 1, reposts: 0, likes: 2, views: 30 },
          createdAt: hoursAgo(3),
        },
        verdict: {
          relevant: true,
          score: 0.8,
          kind: "give_view",
          skill: "test-skill",
        },
      },
    ]);
  });

  it("worth answering has no reason; null takes the judgement back", async () => {
    const worth = await runProducer(labelRecord, {
      input: { postId: "101", worth: true, reason: "joke" },
      kinds: KINDS,
      facts: [factIn(postKind, "101", post("101", 3))],
      allowMissingReads: true,
    });
    const [l] = valuesOf(worth, labelKind) as {
      reason: string | null;
      verdict: unknown;
    }[];
    assert.deepEqual([l?.reason, l?.verdict], [null, null]);
    const back = await runProducer(labelRecord, {
      input: { postId: "101", worth: null },
      kinds: KINDS,
      facts: [],
      allowMissingReads: true,
    });
    assert.deepEqual([back.ok, valuesOf(back, labelKind)], [true, []]);
  });
});
