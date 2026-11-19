import type { Inbox, Interest } from "@reply-guy/facts";

// The worker's commands, as the dashboard calls them: POST /api/<command> with the props as JSON,
// signed in by the session cookie. A 401 sends you to the sign-in page and back.

export type Pending = Inbox["pending"][number];
export type OpenAnswer = Inbox["answers"][number];

/** The inbox's three lists (to reply, maybe, filtered), and how many posts are still being judged. */
export type InboxResult = Inbox & { judging: number };

export interface Account {
  handle: string;
  since: string;
  lastRead: string | null;
  lastPull: {
    finishedAt: string | null;
    failed: number;
    reasons: string[];
  } | null;
  posts: number;
  postsPerDay: number | null;
  relevant: number;
  /** Your replies to the account in the last 30 days, and how many it answered. */
  replies?: { count: number; answered: number };
  /**
   * What it cost over the last 7 days (or since the watch began): reading it on X (estimated),
   * judging its posts (as billed), a day on average and per relevant post.
   */
  cost?: {
    days: number;
    x: number;
    model: number;
    relevant: number;
    perDay: number;
    perRelevant: number | null;
  };
}

/** What is left to spend on X and the AI Gateway, and what each dropped by since the day before. */
export interface CreditsState {
  x: {
    total: number;
    prepaid: number;
    free: number;
    freeExpires: string | null;
  } | null;
  ai: { balance: number; used: number } | null;
  readAt: string;
  problems: string[];
  yesterday: { x: number | null; ai: number | null } | null;
}

export interface Job {
  id: string;
  trigger: string;
  startedAt: string;
  finishedAt: string | null;
  outcome: {
    runs: number;
    changed: number;
    failed: number;
    cost: number;
    reasons: string[];
    capped: number;
  };
}

/** What the triage judges with: its skill revision, and the cut-off in use. */
export interface TriageState {
  skill: string;
  cutoff: number | null;
  /** The cut-off was tuned from your judgements (and you did not keep your own). */
  tuned: boolean;
  why: string | null;
}

export interface StatusResult {
  watching: Account[];
  /** Reading your own posts and mentions on X, over the last 7 days. */
  yourPosts?: { x: number; perDay: number };
  credits?: CreditsState | null;
  interest: Interest | null;
  triage: TriageState;
  /** How many browsers get notifications. */
  notifications: { browsers: number };
  recentJobs: Job[];
}

export class CommandError extends Error {
  readonly problems: string[];
  constructor(message: string, problems: string[]) {
    super(message);
    this.problems = problems;
  }
}

export function signIn(): never {
  const next = location.pathname + location.search;
  location.assign(`/sign-in?next=${encodeURIComponent(next)}`);
  throw new CommandError("Signing in", []);
}

type MockCall = (command: string, props: object) => Promise<unknown>;
let mock: MockCall | null = null;

/** Development only: the dev panel answers commands from mock data instead of the worker. */
export function setMock(m: MockCall | null): void {
  mock = m;
}

export async function call<T>(command: string, props: object = {}): Promise<T> {
  if (import.meta.env.DEV && mock) return (await mock(command, props)) as T;
  const res = await fetch(`/api/${command}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(props),
    credentials: "same-origin",
  });
  if (res.status === 401) signIn();
  const body = (await res.json().catch(() => null)) as
    | (T & { error?: string; problems?: string[] })
    | null;
  if (!res.ok || body === null)
    throw new CommandError(
      body?.error ?? `${command} failed (${res.status})`,
      body?.problems ?? [],
    );
  return body;
}

export async function signOut(): Promise<void> {
  await fetch("/api/auth/sign-out", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
    credentials: "same-origin",
  });
  location.assign("/sign-in?next=/");
}
