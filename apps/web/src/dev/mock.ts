import type { Interest } from "@reply-guy/facts";
import {
  type Account,
  CommandError,
  type InboxResult,
  type Job,
  type Pending,
  type StatusResult,
  type TriageState,
} from "../api.ts";
import { bucketOf, type Entry, testingBatch, WHY } from "./sample.ts";

// Development only: a small in-memory backend the dev panel puts in place of the worker. Each
// scenario builds a world; commands read and change it, so the dashboard's buttons work as they
// would against the worker. Nothing here reaches a production build.

export const SCENARIOS = {
  batch: "Testing batch (your 20)",
  empty: "New user (empty)",
  busy: "Busy (pulling, judging)",
  problems: "Problems (X refused, failed jobs)",
} as const;
export type Scenario = keyof typeof SCENARIOS;

export interface DevSettings {
  mode: "live" | "mock";
  scenario: Scenario;
  delayMs: number;
  failNext: boolean;
}

interface World {
  browsers: number;
  accounts: Account[];
  interest: Interest | null;
  triage: TriageState;
  jobs: Job[];
  entries: Entry[];
  judging: number;
}

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

let jobSeq = 0;
function job(trigger: string, minutes = 0, reasons: string[] = []): Job {
  return {
    id: `mock-${++jobSeq}`,
    trigger,
    startedAt: ago(minutes),
    finishedAt: ago(Math.max(0, minutes - 0.1)),
    outcome: {
      runs: 1,
      changed: reasons.length ? 0 : 1,
      failed: reasons.length,
      cost: 0,
      reasons,
      capped: 0,
    },
  };
}

function account(handle: string, extra: Partial<Account> = {}): Account {
  return {
    handle,
    since: ago(60 * 30),
    lastRead: ago(12),
    lastPull: { finishedAt: ago(12), failed: 0, reasons: [] },
    posts: 9,
    postsPerDay: 4.5,
    relevant: 3,
    ...extra,
  };
}

/** Made-up posts by made-up accounts, for the scenarios that are not the testing batch. */
function fictional(): Entry[] {
  const posts: [string, string, number, string | null, number][] = [
    [
      "ada_builds",
      "Spent the weekend writing a tiny query planner for our event log.\nIt now rebuilds projections 8× faster. Writing it up if anyone's curious.",
      0.94,
      "ask_craft",
      120,
    ],
    [
      "lin_dev",
      'Hot take: most "agent frameworks" are just retries with extra steps.',
      0.87,
      "give_view",
      300,
    ],
    [
      "mo_codes",
      "Ten years since my first open-source PR. Still remember being terrified to press submit.",
      0.81,
      "share_story",
      540,
    ],
    [
      "ada_builds",
      "First meetup of the local devtools group is tonight, 20 people signed up!",
      0.72,
      "show_up",
      900,
    ],
    [
      "mo_codes",
      "New logo for the side project, thoughts?",
      0.51,
      "ask_craft",
      200,
    ],
    [
      "lin_dev",
      "Our office internet has been down for two hours. Again.",
      0.12,
      null,
      60,
    ],
  ];
  return posts.map(([handle, text, score, kind, minutes], i) => {
    const bucket = bucketOf(score, 0.6);
    const k = bucket === "pending" ? kind : null;
    const postId = `900000000000000000${i}`;
    return {
      bucket,
      post: {
        postId,
        handle,
        url: `https://x.com/${handle}/status/${postId}`,
        text,
        createdAt: ago(minutes),
        score,
        kind: k as Pending["kind"],
        why: k ? (WHY[k] ?? "") : "Not worth replying to.",
        picked: false,
        author: {
          name: handle.replace("_", " "),
          avatar: null,
          verified: false,
        },
        entities: null,
        media: [],
        quoted: null,
        metrics: {
          replies: 3 + i,
          reposts: i,
          likes: 40 * (i + 1),
          views: 900 * (i + 1),
        },
      },
    };
  });
}

const INTEREST: Interest = {
  me: "I build developer tools and small games.",
  topics: [],
  skip: ["crypto"],
  threshold: 0.6,
  pinThreshold: false,
};

const UNTUNED: TriageState = {
  skill: "post.triage@2/rev3",
  cutoff: 0.6,
  tuned: false,
  why: null,
};

function build(scenario: Scenario): World {
  switch (scenario) {
    case "batch":
      return {
        // Shows a tuned triage (mock numbers): the Interest page's "tuned" state.
        triage: {
          skill: "post.triage@2/rev3.1",
          cutoff: 0.65,
          tuned: true,
          why: "Tuned from 24 judgements: 0.60 → 0.65, agreeing on 21 instead of 19.",
        },
        browsers: 0,
        accounts: [
          account("caidanwilliams", {
            posts: 20,
            postsPerDay: 1.4,
            relevant: 12,
            cost: {
              days: 2.1,
              x: 0.155,
              model: 0.021,
              relevant: 12,
              perDay: 0.0838,
              perRelevant: 0.0147,
            },
          }),
        ],
        interest: INTEREST,
        jobs: [job("pull", 12), job("watch.set caidanwilliams", 60 * 30)],
        entries: testingBatch(0.65),
        judging: 0,
      };
    case "empty":
      return {
        triage: UNTUNED,
        browsers: 0,
        accounts: [],
        interest: null,
        jobs: [],
        entries: [],
        judging: 0,
      };
    case "busy":
      return {
        triage: UNTUNED,
        browsers: 0,
        accounts: [
          account("ada_builds"),
          account("lin_dev"),
          account("mo_codes"),
        ],
        interest: INTEREST,
        jobs: [{ ...job("pull"), finishedAt: null }, job("pull", 40)],
        entries: fictional(),
        judging: 6,
      };
    case "problems":
      return {
        triage: UNTUNED,
        browsers: 0,
        accounts: [
          account("ada_builds", {
            lastPull: {
              finishedAt: ago(5),
              failed: 1,
              reasons: [
                "X wants payment: credits depleted. Add credits to the X developer account",
              ],
            },
          }),
          account("lin_dev", {
            lastPull: {
              finishedAt: ago(5),
              failed: 1,
              reasons: ["X rate limit reached"],
            },
          }),
        ],
        interest: INTEREST,
        jobs: [
          job("pull", 5, [
            "X wants payment: credits depleted. Add credits to the X developer account",
            "X rate limit reached",
          ]),
          job("post.triage", 20, ["No AI Gateway key: set AI_GATEWAY_API_KEY"]),
        ],
        entries: fictional().slice(0, 2),
        judging: 0,
      };
  }
}

const KEY = "reply-guy:dev";
const DEFAULTS: DevSettings = {
  mode: "mock",
  scenario: "batch",
  delayMs: 0,
  failNext: false,
};

export function loadSettings(): DevSettings {
  try {
    const saved = JSON.parse(
      localStorage.getItem(KEY) ?? "null",
    ) as Partial<DevSettings> | null;
    return { ...DEFAULTS, ...saved, failNext: false };
  } catch {
    return DEFAULTS;
  }
}

export function saveSettings(s: DevSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...s, failNext: false }));
  } catch {
    // Storage blocked: the settings last until the page reloads.
  }
}

/** The mock backend for a scenario: answers the same commands as the worker. */
export function mockBackend(
  settings: () => DevSettings,
  consumeFail: () => void,
) {
  let world = build(settings().scenario);
  let built = settings().scenario;

  const of = (b: Entry["bucket"]) =>
    world.entries
      .filter((e) => e.bucket === b && !e.hidden)
      .map((e) => e.post)
      .sort(
        (a, b2) => Number(b2.picked) - Number(a.picked) || b2.score - a.score,
      );
  const entry = (postId: unknown) => {
    const e = world.entries.find((x) => x.post.postId === postId);
    if (!e) throw new CommandError(`No post ${String(postId)}`, []);
    return e;
  };

  const finishLater = () =>
    setTimeout(() => {
      world.judging = 0;
      for (const j of world.jobs) j.finishedAt ??= new Date().toISOString();
    }, 2500);

  // One answer to a reply of yours; marking it clears it, unmark brings it back.
  const answered = new Set<string>();
  const answer = (): InboxResult["answers"] =>
    answered.has("9001")
      ? []
      : [
          {
            answerId: "9001",
            url: "https://x.com/caidanwilliams/status/9001",
            handle: "caidanwilliams",
            author: { name: "Caidan", avatar: null, verified: true },
            text: "@you I'm not an expert on it but from what I understand it's just running simple primitives through QuickJS. An agents.md line fixed that though.",
            createdAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
            reply: {
              replyId: "8001",
              text: "@caidanwilliams I'm interested in how they verify those scripts before running",
            },
            post: {
              postId: "7001",
              text: "lol pi.dev has had this for at least a few months now",
              url: "https://x.com/caidanwilliams/status/7001",
            },
          },
        ];

  const commands: Record<string, (p: Record<string, unknown>) => unknown> = {
    inbox: (): InboxResult => ({
      pending: of("pending"),
      maybe: of("maybe"),
      filtered: of("filtered"),
      answers: answer(),
      judging: world.judging,
    }),
    status: (): StatusResult => ({
      watching: world.accounts,
      interest: world.interest,
      notifications: { browsers: world.browsers },
      triage: {
        ...world.triage,
        tuned: world.triage.tuned && !world.interest?.pinThreshold,
      },
      recentJobs: world.jobs,
      yourPosts: { x: 0.031, perDay: 0.0148 },
      credits: {
        x: { total: 18.42, prepaid: 0, free: 18.42, freeExpires: null },
        ai: { balance: 3.79, used: 2.11 },
        readAt: new Date(Date.now() - 4 * 60_000).toISOString(),
        problems: [],
        yesterday: { x: 0.41, ai: 0.06 },
      },
    }),
    mark: (p) => {
      if (p.postId === "9001") {
        answered.add("9001");
        world.jobs.unshift(job(`mark ${String(p.action)}`));
        return { jobId: world.jobs[0]?.id };
      }
      const e = entry(p.postId);
      if (p.action === "worth_answering") {
        e.was = e.bucket;
        e.bucket = "pending";
        e.post.picked = true;
        e.post.why = "You picked it.";
      } else e.hidden = true;
      world.jobs.unshift(
        job(
          `mark ${String(p.action)}${p.reason ? ` (${String(p.reason)})` : ""}`,
        ),
      );
      return { jobId: world.jobs[0]?.id };
    },
    // Notifications in mock mode: the browser really subscribes; the mock only counts it.
    push_subscribe: () => {
      world.browsers = 1;
      world.jobs.unshift(job("push.subscribe"));
      return { jobId: world.jobs[0]?.id };
    },
    push_unsubscribe: () => {
      world.browsers = 0;
      world.jobs.unshift(job("push.subscribe (off)"));
      return { jobId: world.jobs[0]?.id };
    },
    unmark: (p) => {
      if (p.postId === "9001") {
        answered.delete("9001");
        return { jobId: null };
      }
      const e = entry(p.postId);
      e.hidden = false;
      if (e.post.picked) {
        e.post.picked = false;
        e.bucket = e.was ?? e.bucket;
      }
      world.jobs.unshift(job("unmark"));
      return { jobId: world.jobs[0]?.id };
    },
    watch: (p) => {
      const handle = String(p.handle ?? "").replace(/^@/, "");
      if (!handle)
        throw new CommandError("Invalid props", ["handle: required"]);
      if (!world.accounts.some((a) => a.handle === handle))
        world.accounts.push(
          account(handle, {
            posts: 0,
            postsPerDay: null,
            relevant: 0,
            lastRead: null,
            lastPull: null,
          }),
        );
      world.jobs.unshift(job(`watch.set ${handle}`));
      return { jobId: world.jobs[0]?.id };
    },
    unwatch: (p) => {
      world.accounts = world.accounts.filter((a) => a.handle !== p.handle);
      world.entries = world.entries.filter((e) => e.post.handle !== p.handle);
      world.jobs.unshift(job(`watch.remove ${String(p.handle)}`));
      return { jobId: world.jobs[0]?.id };
    },
    set_interest: (p) => {
      world.interest = {
        ...(world.interest ?? INTEREST),
        ...(p as Partial<Interest>),
      };
      // The cut-off in use: yours when kept or untuned, else the tuned one.
      const t =
        world.interest.pinThreshold || !world.triage.tuned
          ? world.interest.threshold
          : (world.triage.cutoff ?? world.interest.threshold);
      for (const e of world.entries) e.bucket = bucketOf(e.post.score, t);
      world.jobs.unshift(job("interest.set"));
      return { jobId: world.jobs[0]?.id, interest: world.interest };
    },
    pull: () => {
      world.judging = 3;
      world.jobs.unshift({ ...job("pull"), finishedAt: null });
      finishLater();
      return {
        jobId: world.jobs[0]?.id,
        accounts: world.accounts.map((a) => a.handle),
      };
    },
  };

  return {
    reset() {
      world = build(settings().scenario);
      built = settings().scenario;
    },
    async call(command: string, props: object): Promise<unknown> {
      const s = settings();
      if (built !== s.scenario) this.reset();
      if (s.delayMs) await new Promise((r) => setTimeout(r, s.delayMs));
      if (s.failNext) {
        consumeFail();
        throw new CommandError(`${command} failed on purpose (dev panel)`, [
          "Fail the next command was on",
        ]);
      }
      const run = commands[command];
      if (!run) throw new CommandError(`No mock for ${command}`, []);
      // A copy, as if it came over the network: the views never hold the world itself.
      return structuredClone(run(props as Record<string, unknown>));
    },
  };
}
