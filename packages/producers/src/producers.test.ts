import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { skillActiveKind } from "@kbs/skill";
import { factIn, factsOf, runProducer, TEST_NOW } from "@kbs/testing";
import {
  type AiCredits,
  answerKind,
  creditsKind,
  type Inbox,
  type Interest,
  inboxKind,
  interestKind,
  judgingKind,
  KINDS,
  labelKind,
  ME,
  type Mine,
  mentionKind,
  mentionsKind,
  mineKind,
  myReplyKind,
  notifiedKind,
  outcomeKind,
  type Post,
  type Profile,
  postKind,
  profileKind,
  pushSubscriptionKind,
  reactionKind,
  timelineKind,
  usageKind,
  type Verdict,
  verdictKind,
  type Watch,
  watchKind,
  type XCredits,
} from "@reply-guy/facts";
import {
  addUsage,
  announcement,
  answerMatch,
  creditsRead,
  inbox,
  interestSet,
  judgingTally,
  labelRecord,
  type MyPost,
  mentionsRead,
  mineRead,
  type NotifyPayload,
  newerId,
  outcomeRecord,
  postTriage,
  pushNotify,
  pushSubscribe,
  REV3,
  registry,
  type Services,
  skillCalibrate,
  subscriptionKey,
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
  profile: string[];
  mine: { spaceId: string; sinceId: string | null; startTime: string }[];
  mentions: { spaceId: string; sinceId: string | null; startTime: string }[];
}

function fakeServices(
  opts: {
    account?: XRead<{ accountId: string; handle: string } | null>;
    mine?: XRead<{ accountId: string; posts: MyPost[] }>;
    mentions?: XRead<{ accountId: string; posts: MyPost[] }>;
    profile?: XRead<{
      handle: string;
      name: string | null;
      avatar: string | null;
      verified: boolean;
    } | null>;
    posts?: XRead<XPost[]>;
    score?: number;
    kind?: "give_view" | "ask_craft" | "share_story" | "show_up" | null;
    failed?: string;
    xCredits?: XRead<XCredits>;
    aiCredits?: XRead<AiCredits>;
  } = {},
): { services: Services; calls: Calls } {
  const calls: Calls = {
    recentPosts: [],
    judge: [],
    profile: [],
    mine: [],
    mentions: [],
  };
  return {
    calls,
    services: {
      x: {
        findAccount: async () =>
          opts.account ?? {
            ok: true,
            value: { accountId: "42", handle: "alice" },
          },
        profile: async (accountId) => {
          calls.profile.push(accountId);
          return opts.profile ?? { ok: true, value: null };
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
      me: {
        posts: async (q) => {
          calls.mine.push(q);
          return (
            opts.mine ?? { ok: true, value: { accountId: "1", posts: [] } }
          );
        },
        mentions: async (q) => {
          calls.mentions.push(q);
          return (
            opts.mentions ?? {
              ok: true,
              value: { accountId: "1", posts: [] },
            }
          );
        },
      },
      triage: {
        fingerprint: ({ post, interest, skill }) =>
          `${post.id}|${post.text}|${interest.me}|${skill?.rev ?? "seed"}`,
        judge: async ({ post, skill }) => {
          calls.judge.push(skill ? `${post.id}@${skill.rev}` : post.id);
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
      credits: {
        x: async () =>
          opts.xCredits ?? {
            ok: true,
            value: { total: 18.4, prepaid: 0, free: 18.4, freeExpires: null },
          },
        ai: async () =>
          opts.aiCredits ?? { ok: true, value: { balance: 3.79, used: 2.11 } },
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
  pinThreshold: false,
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
  it("holds the producers and builds timelines, verdicts, your own posts and credits", () => {
    assert.equal(registry.producers.size, 15);
    assert.equal(registry.builder("credits")?.producer, "credits.read");
    assert.equal(registry.builder("timeline")?.producer, "x.timeline.read");
    assert.equal(registry.builder("verdict")?.producer, "post.triage");
    assert.equal(registry.builder("mine")?.producer, "x.mine.read");
    assert.equal(registry.builder("mentions")?.producer, "x.mentions.read");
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
      // No verdict: an outcome keeps none.
      allowMissingReads: true,
      input: { postId: "7", action: "skipped" },
      kinds: KINDS,
    });
    assert.deepEqual(
      factsOf(result).map((f) => [f.key, f.value]),
      [["7", { action: "skipped", verdict: null }]],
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

  it("reads the profile once, puts it on the posts, and records it", async () => {
    const { services, calls } = fakeServices({
      profile: {
        ok: true,
        value: {
          handle: "alice",
          name: "Alice",
          avatar: "https://pbs.twimg.com/a_bigger.jpg",
          verified: true,
        },
      },
      posts: { ok: true, value: [xPost("102", 1, { author: null })] },
    });
    const result = await runProducer(timelineRead, {
      input: { accountId: "42" },
      kinds: KINDS,
      services,
      facts: [factIn(watchKind, "42", watch())],
    });
    assert.deepEqual(calls.profile, ["42"]);
    const [p] = valuesOf(result, postKind) as Post[];
    assert.deepEqual(p?.author, {
      name: "Alice",
      avatar: "https://pbs.twimg.com/a_bigger.jpg",
      verified: true,
    });
    assert.deepEqual(valuesOf(result, profileKind), [
      {
        accountId: "42",
        handle: "alice",
        name: "Alice",
        avatar: "https://pbs.twimg.com/a_bigger.jpg",
        verified: true,
        readAt: TEST_NOW,
      },
    ]);
  });

  it("keeps a profile under a week old without asking X, and reads it again after a week", async () => {
    const kept = (days: number): Profile => ({
      accountId: "42",
      handle: "alice",
      name: "Old name",
      avatar: null,
      verified: false,
      readAt: hoursAgo(days * 24),
    });
    const fresh = {
      ok: true as const,
      value: {
        handle: "alice",
        name: "New name",
        avatar: null,
        verified: false,
      },
    };
    for (const [days, asked, name] of [
      [6, 0, "Old name"],
      [7, 1, "New name"],
    ] as const) {
      const { services, calls } = fakeServices({
        profile: fresh,
        posts: { ok: true, value: [xPost("102", 1, { author: null })] },
      });
      const result = await runProducer(timelineRead, {
        input: { accountId: "42" },
        kinds: KINDS,
        services,
        facts: [factIn(watchKind, "42", watch())],
        previous: [factIn(profileKind, "42", kept(days))],
      });
      assert.equal(calls.profile.length, asked, `${days} days`);
      const [p] = valuesOf(result, postKind) as Post[];
      assert.equal(p?.author?.name, name);
      assert.equal((valuesOf(result, profileKind)[0] as Profile).name, name);
    }
  });

  it("records the posts when the profile cannot be read, keeping the last one", async () => {
    const { services } = fakeServices({
      profile: {
        ok: false,
        reason: "X rate limit reached",
        later: true,
        retryAfterSeconds: 60,
      },
      posts: { ok: true, value: [xPost("102", 1)] },
    });
    const old: Profile = {
      accountId: "42",
      handle: "alice",
      name: "Alice",
      avatar: null,
      verified: false,
      readAt: hoursAgo(24 * 8),
    };
    const result = await runProducer(timelineRead, {
      input: { accountId: "42" },
      kinds: KINDS,
      services,
      facts: [factIn(watchKind, "42", watch())],
      previous: [factIn(profileKind, "42", old)],
    });
    assert.equal(result.ok, true);
    assert.deepEqual(valuesOf(result, profileKind), [old]);
    assert.equal((valuesOf(result, postKind)[0] as Post).author?.name, "Alice");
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
  // No skill promoted: the triage asks with the one it ships with, at your threshold.
  const plain = { kinds: KINDS, facts, allowMissingReads: true };
  const active = (rev: string, cutoff: number) =>
    factIn(skillActiveKind, "post.triage", {
      skill: { ...REV3, rev, cutoff },
      why: "test",
    });

  it("is relevant when the probability reaches your threshold, with the kind of reply", async () => {
    const result = await runProducer(postTriage, {
      ...plain,
      input: { postId: "102" },
      services: fakeServices({ score: 0.6 }).services,
    });
    assert.deepEqual(valuesOf(result, verdictKind), [
      {
        relevant: true,
        score: 0.6,
        kind: "ask_craft",
        suggested: "ask_craft",
        why: "Worth it: ask about the craft.",
        skill: "post.triage@2/rev3",
        answers: { raw: true },
        asked: "102|post 102||seed",
        cost: 0.0001,
      },
    ]);
    assert.equal(result.ok === true && result.cost, 0.0001);
  });

  it("is not relevant below it, drops the kind but keeps the suggestion, and clamps a wild probability", async () => {
    const low = await runProducer(postTriage, {
      ...plain,
      input: { postId: "102" },
      services: fakeServices({ score: -3 }).services,
    });
    const [v] = valuesOf(low, verdictKind) as Verdict[];
    assert.deepEqual(
      [v?.relevant, v?.score, v?.kind, v?.suggested, v?.why],
      [false, 0, null, "ask_craft", "Not worth replying to."],
    );
  });

  it("says why when the triage cannot judge, and does not retry a refusal", async () => {
    const result = await runProducer(postTriage, {
      ...plain,
      input: { postId: "102" },
      services: fakeServices({ failed: "No AI Gateway key" }).services,
    });
    assert.deepEqual(result, { ok: false, reason: "No AI Gateway key" });
  });

  it("asks with the promoted wording, and decides at its tuned cut-off", async () => {
    const { services, calls } = fakeServices({ score: 0.62 });
    const result = await runProducer(postTriage, {
      input: { postId: "102" },
      kinds: KINDS,
      facts: [...facts, active("rev3.1", 0.65)],
      services,
    });
    const [v] = valuesOf(result, verdictKind) as Verdict[];
    assert.deepEqual(calls.judge, ["102@rev3.1"]);
    assert.deepEqual([v?.skill, v?.relevant], ["post.triage@2/rev3.1", false]);
  });

  it("keeps to your threshold when you keep it, whatever was tuned", async () => {
    const result = await runProducer(postTriage, {
      input: { postId: "102" },
      kinds: KINDS,
      facts: [
        factIn(postKind, "102", post("102", 2)),
        factIn(interestKind, ME, { ...interest, pinThreshold: true }),
        active("rev3.1", 0.65),
      ],
      services: fakeServices({ score: 0.62 }).services,
    });
    assert.equal(
      (valuesOf(result, verdictKind) as Verdict[])[0]?.relevant,
      true,
    );
  });

  it("asks nothing again when only the cut-off moved: it reuses the answer", async () => {
    const { services, calls } = fakeServices({ score: 0.62 });
    const before: Verdict = {
      relevant: true,
      score: 0.62,
      kind: "ask_craft",
      suggested: "ask_craft",
      why: "Worth it: ask about the craft.",
      skill: "post.triage@2/rev3",
      answers: { raw: true },
      // The same question: the fake fingerprints the post, your me and the wording's revision.
      asked: "102|post 102||rev3.1",
    };
    const result = await runProducer(postTriage, {
      input: { postId: "102" },
      kinds: KINDS,
      facts: [...facts, active("rev3.1", 0.65)],
      previous: [factIn(verdictKind, "102", before)],
      services,
    });
    const [v] = valuesOf(result, verdictKind) as Verdict[];
    assert.deepEqual(calls.judge, [], "the triage was not asked");
    assert.deepEqual(
      [
        v?.score,
        v?.relevant,
        v?.kind,
        v?.skill,
        result.ok === true && result.cost,
      ],
      [0.62, false, null, "post.triage@2/rev3.1", null],
    );
    // A different question is asked again.
    const again = fakeServices({ score: 0.62 });
    await runProducer(postTriage, {
      input: { postId: "102" },
      kinds: KINDS,
      facts: [
        factIn(postKind, "102", post("102", 2)),
        factIn(interestKind, ME, { ...interest, me: "someone new" }),
        active("rev3.1", 0.65),
      ],
      previous: [factIn(verdictKind, "102", before)],
      services: again.services,
    });
    assert.deepEqual(again.calls.judge, ["102@rev3.1"]);
  });
});

describe("inbox", () => {
  const verdict = (relevant: boolean, score: number): Verdict => ({
    relevant,
    score,
    kind: relevant ? "give_view" : null,
    suggested: "give_view",
    asked: null,
    why: `why ${score}`,
    skill: "test-skill",
    answers: null,
  });

  it("asks for a timeline per watch and a verdict per open post", async () => {
    const result = await runProducer(inbox, {
      input: {},
      kinds: KINDS,
      // No skill promoted: the cut-off is your threshold.
      allowMissingReads: true,
      facts: [
        factIn(watchKind, "42", watch()),
        factIn(interestKind, ME, interest),
        factIn(postKind, "101", post("101", 3)),
        factIn(postKind, "102", post("102", 2)),
        factIn(outcomeKind, "101", { action: "replied", verdict: null }),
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
      // No skill promoted: the cut-off is your threshold.
      allowMissingReads: true,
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
        factIn(outcomeKind, "104", { action: "skipped", verdict: null }),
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
      // No skill promoted: the cut-off is your threshold.
      allowMissingReads: true,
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
      { pending: [], maybe: [], filtered: [], answers: [] },
    ]);
  });

  it("splits what is not relevant into maybe (up to 0.15 under the threshold) and filtered", async () => {
    const result = await runProducer(inbox, {
      input: {},
      kinds: KINDS,
      // No skill promoted: the cut-off is your threshold.
      allowMissingReads: true,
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
      // No skill promoted: the cut-off is your threshold.
      allowMissingReads: true,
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
      suggested: "give_view",
      why: "w",
      skill: "test-skill",
      answers: { a: 1 },
      asked: null,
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

describe("skill.calibrate", () => {
  /** n judgements of one kind, each its own post: labels or replied outcomes. */
  const labels = (
    worth: boolean,
    scores: number[],
    skill = "post.triage@2/rev3",
  ) =>
    scores.map((score, i) =>
      factIn(labelKind, `${worth ? "y" : "n"}${score}-${i}`, {
        ...label(worth),
        verdict: { relevant: score >= 0.6, score, kind: null, skill },
      }),
    );
  const replied = (scores: number[]) =>
    scores.map((score, i) =>
      factIn(outcomeKind, `r${score}-${i}`, {
        action: "replied",
        verdict: { score, skill: "post.triage@2/rev3" },
      }),
    );
  // Clear yeses and noes, far from the cut-off: they make up the minimum without pulling.
  const clear = [
    ...replied(Array(10).fill(0.95)),
    ...labels(false, Array(10).fill(0.05)),
  ];
  const run = (facts: ReturnType<typeof factIn>[], pin = false) =>
    runProducer(skillCalibrate, {
      input: {},
      kinds: KINDS,
      facts: [
        factIn(interestKind, ME, { ...interest, pinThreshold: pin }),
        ...facts,
      ],
      allowMissingReads: true,
    });

  it("tunes nothing until it has enough judgements", async () => {
    const result = await run(labels(false, [0.62, 0.64]));
    assert.deepEqual(
      [result.ok, valuesOf(result, skillActiveKind)],
      [true, []],
    );
  });

  it("promotes rev3.1 with only the cut-off moved, a step toward where your judgements agree", async () => {
    const result = await run([
      ...clear,
      ...labels(false, [0.62, 0.64, 0.66, 0.68, 0.7]),
      ...labels(true, [0.75, 0.8]),
    ]);
    const [active] = valuesOf(result, skillActiveKind) as {
      skill: typeof REV3;
      why: string;
    }[];
    assert.deepEqual(
      [active?.skill.rev, active?.skill.parent, active?.skill.cutoff],
      ["rev3.1", "rev3", 0.65],
    );
    assert.deepEqual(
      active?.skill.decisions,
      REV3.decisions,
      "the wording is untouched",
    );
    assert.match(active?.why ?? "", /^Tuned from 27 judgements: 0.60 → 0.65/);
  });

  it("starts from your threshold, and stops when you keep it", async () => {
    const js = [...clear, ...labels(false, [0.72, 0.74, 0.76, 0.78, 0.8])];
    const from = await runProducer(skillCalibrate, {
      input: {},
      kinds: KINDS,
      facts: [factIn(interestKind, ME, { ...interest, threshold: 0.7 }), ...js],
      allowMissingReads: true,
    });
    const [tuned] = valuesOf(from, skillActiveKind) as { skill: typeof REV3 }[];
    assert.equal(tuned?.skill.cutoff, 0.75);
    const pinned = await run(js, true);
    assert.deepEqual(valuesOf(pinned, skillActiveKind), []);
  });

  it("leaves out judgements made under other wording", async () => {
    const result = await run([
      ...clear.slice(0, 10),
      ...labels(false, Array(10).fill(0.05), "post.triage@2/rev2"),
      ...labels(false, [0.62, 0.64, 0.66, 0.68, 0.7]),
    ]);
    assert.deepEqual(
      valuesOf(result, skillActiveKind),
      [],
      "only 15 under rev3's wording",
    );
  });
});

describe("outcome.record", () => {
  it("keeps what the triage said of the post, for calibration later", async () => {
    const v: Verdict = {
      relevant: true,
      score: 0.7,
      kind: "give_view",
      suggested: "give_view",
      why: "w",
      skill: "post.triage@2/rev3",
      answers: null,
      asked: null,
    };
    const result = await runProducer(outcomeRecord, {
      input: { postId: "101", action: "replied" },
      kinds: KINDS,
      facts: [factIn(verdictKind, "101", v)],
    });
    assert.deepEqual(valuesOf(result, outcomeKind), [
      {
        action: "replied",
        verdict: { score: 0.7, skill: "post.triage@2/rev3" },
      },
    ]);
  });
});

describe("push.subscribe and push.notify", () => {
  const sub = {
    endpoint: "https://push.example.net/s/abc",
    keys: { p256dh: "BPub", auth: "secret" },
  };
  const entry = (postId: string, text = `post ${postId}`) => ({
    postId,
    handle: "alice",
    url: `https://x.com/alice/status/${postId}`,
    text,
    createdAt: hoursAgo(1),
    author: null,
    entities: null,
    media: [],
    quoted: null,
    metrics: null,
    score: 0.9,
    kind: "give_view" as const,
    why: "",
    picked: false,
  });
  const inboxOf = (
    pending: string[],
    maybe: string[] = [],
    filtered: string[] = [],
  ) => ({
    pending: pending.map((id) => entry(id)),
    maybe: maybe.map((id) => entry(id)),
    filtered: filtered.map((id) => entry(id)),
    answers: [],
  });
  const notify = (
    inbox: ReturnType<typeof inboxOf>,
    seen: string[] | null,
    subs = [sub],
  ) =>
    runProducer(pushNotify, {
      input: {},
      kinds: KINDS,
      facts: [
        factIn(inboxKind, ME, inbox),
        ...subs.map((s) =>
          factIn(pushSubscriptionKind, subscriptionKey(s.endpoint), {
            ...s,
            since: hoursAgo(1),
          }),
        ),
      ],
      previous: seen ? [factIn(notifiedKind, ME, { postIds: seen })] : [],
      allowMissingReads: true,
    });

  it("keeps a browser's subscription under its endpoint, and drops it on unsubscribe", async () => {
    const on = await runProducer(pushSubscribe, { input: sub, kinds: KINDS });
    assert.deepEqual(
      factsOf(on).map((f) => [
        f.key,
        (f.value as { endpoint: string }).endpoint,
      ]),
      [[subscriptionKey(sub.endpoint), sub.endpoint]],
    );
    const off = await runProducer(pushSubscribe, {
      input: { endpoint: sub.endpoint, subscribed: false },
      kinds: KINDS,
    });
    assert.deepEqual(factsOf(off), []);
  });

  it("only takes note on its first run: turning notifications on announces nothing old", async () => {
    const result = await notify(inboxOf(["1", "2"]), null);
    assert.equal(result.ok === true && result.effects.length, 0);
    assert.deepEqual(valuesOf(result, notifiedKind), [{ postIds: ["1", "2"] }]);
  });

  it("announces all new posts in one notification, once", async () => {
    const result = await notify(inboxOf(["1", "3"], ["4"], ["5", "6"]), [
      "1",
      "2",
    ]);
    assert.ok(result.ok === true);
    if (result.ok !== true) return;
    const [effect] = result.effects;
    assert.deepEqual(effect?.deps, ["3", "4", "5", "6"]);
    assert.deepEqual((effect?.payload as NotifyPayload).message, {
      title: "4 new posts",
      body: "1 to reply, 1 maybe, 2 filtered · @alice: post 3",
      url: "/inbox",
      tag: "reply-guy-inbox",
    });
    assert.deepEqual((effect?.payload as NotifyPayload).subscriptions, [sub]);
    // Seen now: the next run with nothing new announces nothing.
    const [seen] = valuesOf(result, notifiedKind) as { postIds: string[] }[];
    const again = await notify(
      inboxOf(["1", "3"], ["4"], ["5", "6"]),
      seen?.postIds ?? [],
    );
    assert.equal(again.ok === true && again.effects.length, 0);
  });

  it("sends nothing with no browser to send to, but still takes note", async () => {
    const result = await notify(inboxOf(["1", "3"]), ["1"], []);
    assert.equal(result.ok === true && result.effects.length, 0);
    assert.deepEqual(valuesOf(result, notifiedKind), [{ postIds: ["1", "3"] }]);
  });

  it("shortens a long post in the announcement", () => {
    const long = "word ".repeat(40);
    const message = announcement(
      { pending: [entry("9", long)], maybe: [], filtered: [], answers: [] },
      new Set(["9"]),
    );
    assert.equal(message.title, "1 new post");
    assert.ok(message.body.endsWith("…") && message.body.length < 140);
  });
});

// --- your own posts ---------------------------------------------------------------------------

const myPost = (
  id: string,
  hours: number,
  extra: Partial<MyPost> = {},
): MyPost => ({
  id,
  authorId: "1",
  text: `my post ${id}`,
  inReplyToId: null,
  inReplyToAccountId: null,
  conversationId: null,
  metrics: { replies: 0, reposts: 0, likes: 1, views: 10 },
  createdAt: hoursAgo(hours),
  ...extra,
});

describe("x.mine.read", () => {
  it("first read: takes the last 3 days as you, records your replies and their counts, and marks what they answer", async () => {
    const { services, calls } = fakeServices({
      mine: {
        ok: true,
        value: {
          accountId: "1",
          posts: [
            myPost("203", 1, {
              inReplyToId: "102",
              inReplyToAccountId: "42",
              conversationId: "102",
              metrics: { replies: 1, reposts: 0, likes: 4, views: 80 },
            }),
            myPost("202", 2),
          ],
        },
      },
    });
    const result = await runProducer(mineRead, {
      input: {},
      kinds: KINDS,
      services,
      spaceId: "user:u1",
    });
    assert.deepEqual(calls.mine, [
      { spaceId: "user:u1", sinceId: null, startTime: hoursAgo(72) },
    ]);
    assert.deepEqual(valuesOf(result, mineKind), [
      { accountId: "1", newestId: "203", countsDay: TEST_NOW.slice(0, 10) },
    ]);
    assert.deepEqual(valuesOf(result, myReplyKind), [
      {
        replyId: "203",
        toPostId: "102",
        toAccountId: "42",
        conversationId: "102",
        text: "my post 203",
        createdAt: hoursAgo(1),
      },
    ]);
    assert.deepEqual(valuesOf(result, reactionKind), [
      {
        replyId: "203",
        days: [
          {
            day: TEST_NOW.slice(0, 10),
            replies: 1,
            reposts: 0,
            likes: 4,
            views: 80,
          },
        ],
      },
    ]);
    assert.ok(result.ok === true);
    assert.deepEqual(result.effects, [
      { name: "replied", deps: ["203"], payload: { postId: "102" } },
    ]);
  });

  it("later the same UTC day: asks only for what is new, and marks only new replies", async () => {
    const today = TEST_NOW.slice(0, 10);
    const { services, calls } = fakeServices({
      mine: { ok: true, value: { accountId: "1", posts: [] } },
    });
    const cursor: Mine = { accountId: "1", newestId: "203", countsDay: today };
    const result = await runProducer(mineRead, {
      input: {},
      kinds: KINDS,
      services,
      previous: [
        factIn(mineKind, ME, cursor),
        factIn(myReplyKind, "203", {
          replyId: "203",
          toPostId: "102",
          toAccountId: "42",
          conversationId: "102",
          text: "my post 203",
          createdAt: hoursAgo(1),
        }),
      ],
    });
    assert.equal(calls.mine[0]?.sinceId, "203");
    assert.deepEqual(valuesOf(result, mineKind), [cursor]);
    assert.equal(valuesOf(result, myReplyKind).length, 1);
    assert.ok(result.ok === true);
    assert.deepEqual(result.effects, []);
  });

  it("the next UTC day: reads the 3 days again and adds a day of counts, none for a reply older than 3 days", async () => {
    const { services, calls } = fakeServices({
      mine: {
        ok: true,
        value: {
          accountId: "1",
          posts: [
            myPost("203", 20, {
              inReplyToId: "102",
              metrics: { replies: 2, reposts: 1, likes: 9, views: 300 },
            }),
            myPost("150", 80, { inReplyToId: "90" }),
          ],
        },
      },
    });
    const reply = (id: string, to: string, hours: number) =>
      factIn(myReplyKind, id, {
        replyId: id,
        toPostId: to,
        toAccountId: null,
        conversationId: null,
        text: "",
        createdAt: hoursAgo(hours),
      });
    const result = await runProducer(mineRead, {
      input: {},
      kinds: KINDS,
      services,
      previous: [
        factIn(mineKind, ME, {
          accountId: "1",
          newestId: "203",
          countsDay: "2025-12-31",
        }),
        reply("203", "102", 20),
        reply("150", "90", 80),
        factIn(reactionKind, "203", {
          replyId: "203",
          days: [
            { day: "2025-12-31", replies: 1, reposts: 0, likes: 4, views: 80 },
          ],
        }),
      ],
    });
    assert.equal(calls.mine[0]?.sinceId, null);
    const reactions = valuesOf(result, reactionKind);
    assert.deepEqual(reactions, [
      {
        replyId: "203",
        days: [
          { day: "2025-12-31", replies: 1, reposts: 0, likes: 4, views: 80 },
          { day: "2026-01-01", replies: 2, reposts: 1, likes: 9, views: 300 },
        ],
      },
    ]);
    assert.equal(valuesOf(result, myReplyKind).length, 2);
  });

  it("forgets replies older than 30 days", async () => {
    const { services } = fakeServices();
    const result = await runProducer(mineRead, {
      input: {},
      kinds: KINDS,
      services,
      previous: [
        factIn(myReplyKind, "100", {
          replyId: "100",
          toPostId: "9",
          toAccountId: null,
          conversationId: null,
          text: "",
          createdAt: hoursAgo(31 * 24),
        }),
      ],
    });
    assert.deepEqual(valuesOf(result, myReplyKind), []);
  });

  it("says why when you have not signed in with X", async () => {
    const { services } = fakeServices({
      mine: {
        ok: false,
        reason: "No X account: sign in with X",
        later: false,
        retryAfterSeconds: null,
      },
    });
    const result = await runProducer(mineRead, {
      input: {},
      kinds: KINDS,
      services,
    });
    assert.deepEqual(result, {
      ok: false,
      reason: "No X account: sign in with X",
    });
  });
});

describe("x.mentions.read", () => {
  it("first read: goes back 30 days as you and keeps only replies to your posts by others", async () => {
    const { services, calls } = fakeServices({
      mentions: {
        ok: true,
        value: {
          accountId: "1",
          posts: [
            // Caidan answers your reply 203.
            myPost("301", 1, {
              authorId: "42",
              inReplyToId: "203",
              inReplyToAccountId: "1",
              text: "@me thanks",
            }),
            // A plain mention: no reply.
            myPost("300", 2, { authorId: "7" }),
            // A reply to someone else that mentions you.
            myPost("299", 3, {
              authorId: "7",
              inReplyToId: "88",
              inReplyToAccountId: "9",
            }),
          ],
        },
      },
    });
    const result = await runProducer(mentionsRead, {
      input: {},
      kinds: KINDS,
      services,
      spaceId: "user:u1",
    });
    assert.deepEqual(calls.mentions, [
      { spaceId: "user:u1", sinceId: null, startTime: hoursAgo(30 * 24) },
    ]);
    assert.deepEqual(valuesOf(result, mentionsKind), [
      { accountId: "1", newestId: "301" },
    ]);
    assert.deepEqual(valuesOf(result, mentionKind), [
      {
        mentionId: "301",
        authorId: "42",
        toPostId: "203",
        text: "@me thanks",
        createdAt: hoursAgo(1),
      },
    ]);
  });

  it("then asks only for what is new, keeping what it found", async () => {
    const { services, calls } = fakeServices();
    const mention = {
      mentionId: "301",
      authorId: "42",
      toPostId: "203",
      text: "",
      createdAt: hoursAgo(1),
    };
    const result = await runProducer(mentionsRead, {
      input: {},
      kinds: KINDS,
      services,
      previous: [
        factIn(mentionsKind, ME, { accountId: "1", newestId: "301" }),
        factIn(mentionKind, "301", mention),
      ],
    });
    assert.equal(calls.mentions[0]?.sinceId, "301");
    assert.deepEqual(valuesOf(result, mentionKind), [mention]);
  });
});

describe("answer.match", () => {
  const reply = factIn(myReplyKind, "203", {
    replyId: "203",
    toPostId: "102",
    toAccountId: "42",
    conversationId: "102",
    text: "my reply",
    createdAt: hoursAgo(3),
  });
  const mention = (id: string, authorId: string, hours = 1) =>
    factIn(mentionKind, id, {
      mentionId: id,
      authorId,
      toPostId: "203",
      text: "@me @you it runs through QuickJS",
      createdAt: hoursAgo(hours),
    });
  const sub = factIn(pushSubscriptionKind, "s1", {
    endpoint: "https://push.example/s1",
    keys: { p256dh: "p", auth: "a" },
    since: hoursAgo(50),
  });
  const caidan = factIn(profileKind, "42", {
    accountId: "42",
    handle: "caidan",
    name: null,
    avatar: null,
    verified: false,
    readAt: hoursAgo(5),
  });

  it("records an answer by the author you replied to, not by anyone else, and announces it", async () => {
    const result = await runProducer(answerMatch, {
      input: {},
      kinds: KINDS,
      facts: [reply, mention("301", "42"), mention("302", "7"), sub, caidan],
    });
    assert.deepEqual(valuesOf(result, answerKind), [
      {
        answerId: "301",
        replyId: "203",
        authorId: "42",
        text: "@me @you it runs through QuickJS",
        createdAt: hoursAgo(1),
      },
    ]);
    assert.ok(result.ok === true);
    assert.deepEqual(result.effects, [
      {
        name: "notify",
        deps: ["301"],
        payload: {
          subscriptions: [
            {
              endpoint: "https://push.example/s1",
              keys: { p256dh: "p", auth: "a" },
            },
          ],
          message: {
            title: "@caidan answered your reply",
            body: "it runs through QuickJS",
            url: "https://x.com/i/status/301",
            tag: "reply-guy-answer-301",
          },
        },
      },
    ]);
  });

  it("announces an answer once, and not one found more than a day late", async () => {
    const known = await runProducer(answerMatch, {
      input: {},
      kinds: KINDS,
      facts: [reply, mention("301", "42"), sub],
      previous: [
        factIn(answerKind, "301", {
          answerId: "301",
          replyId: "203",
          authorId: "42",
          text: "",
          createdAt: hoursAgo(1),
        }),
      ],
    });
    assert.ok(known.ok === true);
    assert.deepEqual(known.effects, []);
    const late = await runProducer(answerMatch, {
      input: {},
      kinds: KINDS,
      facts: [reply, mention("301", "42", 30), sub],
    });
    assert.equal(valuesOf(late, answerKind).length, 1);
    assert.ok(late.ok === true);
    assert.deepEqual(late.effects, []);
  });

  it("waits for your reply: a mention of a reply not yet read is no answer yet", async () => {
    const result = await runProducer(answerMatch, {
      input: {},
      kinds: KINDS,
      facts: [mention("301", "42")],
    });
    assert.deepEqual(valuesOf(result, answerKind), []);
  });
});

describe("spending", () => {
  it("adds a read to today, and forgets days older than a week", () => {
    const before = {
      days: [
        { day: "2025-12-20", posts: 9, users: 0, usd: 0.045 },
        { day: TEST_NOW.slice(0, 10), posts: 2, users: 0, usd: 0.01 },
      ],
    };
    assert.deepEqual(
      addUsage(before, TEST_NOW, { posts: 3, users: 1, usd: 0.025 }).days,
      [{ day: TEST_NOW.slice(0, 10), posts: 5, users: 1, usd: 0.035 }],
    );
  });

  it("x.timeline.read counts each post, quote and profile X bills", async () => {
    const quoted = {
      id: "900",
      author: "bob",
      text: "q",
      name: null,
      avatar: null,
      verified: false,
      createdAt: null,
      entities: null,
      media: [],
    };
    const post = (id: string, q = false): XPost => ({
      id,
      text: `post ${id}`,
      type: q ? "quote" : "original",
      author: null,
      entities: null,
      media: [],
      quoted: q ? quoted : null,
      inReplyToId: null,
      metrics: null,
      createdAt: hoursAgo(1),
    });
    const result = await runProducer(timelineRead, {
      input: { accountId: "42" },
      kinds: KINDS,
      facts: [factIn(watchKind, "42", watch())],
      services: fakeServices({
        posts: { ok: true, value: [post("101"), post("102", true)] },
        profile: {
          ok: true,
          value: { handle: "alice", name: null, avatar: null, verified: false },
        },
      }).services,
    });
    assert.deepEqual(valuesOf(result, usageKind), [
      {
        days: [{ day: TEST_NOW.slice(0, 10), posts: 3, users: 1, usd: 0.025 }],
      },
    ]);
  });

  const post = (id: string, accountId: string) =>
    factIn(postKind, id, {
      id,
      accountId,
      handle: accountId === "42" ? "alice" : "bob",
      url: `https://x.com/a/status/${id}`,
      text: id,
      type: "original" as const,
      author: null,
      entities: null,
      media: [],
      quoted: null,
      inReplyToId: null,
      metrics: null,
      createdAt: hoursAgo(1),
    });
  const verdict = (
    id: string,
    relevant: boolean,
    asked: string,
    cost: number | null,
  ) =>
    factIn(verdictKind, id, {
      relevant,
      score: relevant ? 0.9 : 0.1,
      kind: relevant ? ("give_view" as const) : null,
      suggested: null,
      why: "",
      skill: "s",
      answers: null,
      asked,
      cost,
    });

  it("judging.tally counts each judgement once per account, and each relevant post once", async () => {
    const facts = [
      post("101", "42"),
      post("102", "42"),
      post("201", "7"),
      verdict("101", true, "a", 0.002),
      verdict("102", false, "a", 0.002),
      verdict("201", false, "a", null),
    ];
    const first = await runProducer(judgingTally, {
      input: {},
      kinds: KINDS,
      facts,
    });
    const day = TEST_NOW.slice(0, 10);
    assert.deepEqual(valuesOf(first, judgingKind), [
      {
        days: [{ day, judged: 2, relevant: 1, usd: 0.004 }],
        counted: ["101|a", "102|a"],
        relevantCounted: ["101"],
      },
      {
        days: [{ day, judged: 1, relevant: 0, usd: 0 }],
        counted: ["201|a"],
        relevantCounted: [],
      },
    ]);

    // Run again with 102 asked anew (now relevant), and 101 gone with its post.
    const again = await runProducer(judgingTally, {
      input: {},
      kinds: KINDS,
      facts: [post("102", "42"), verdict("102", true, "b", 0.003)],
      previous: factsOf(first).filter((f) => f.key === "42"),
    });
    assert.deepEqual(valuesOf(again, judgingKind), [
      {
        days: [{ day, judged: 3, relevant: 2, usd: 0.007 }],
        counted: ["102|b"],
        relevantCounted: ["102"],
      },
    ]);
  });

  it("credits.read keeps what is left and each day's first balance, and says what it could not read", async () => {
    const yesterday = new Date(Date.parse(TEST_NOW) - 86_400_000)
      .toISOString()
      .slice(0, 10);
    const result = await runProducer(creditsRead, {
      input: {},
      kinds: KINDS,
      previous: [
        factIn(creditsKind, ME, {
          x: null,
          ai: null,
          problems: [],
          readAt: hoursAgo(20),
          days: [{ day: yesterday, x: 19, ai: 4 }],
        }),
      ],
      services: fakeServices({
        aiCredits: {
          ok: false,
          reason: "AI Gateway answered 403",
          later: false,
          retryAfterSeconds: null,
        },
      }).services,
    });
    assert.deepEqual(valuesOf(result, creditsKind), [
      {
        x: { total: 18.4, prepaid: 0, free: 18.4, freeExpires: null },
        ai: null,
        problems: ["AI Gateway: AI Gateway answered 403"],
        readAt: TEST_NOW,
        days: [
          { day: yesterday, x: 19, ai: 4 },
          { day: TEST_NOW.slice(0, 10), x: 18.4, ai: null },
        ],
      },
    ]);
  });
});
