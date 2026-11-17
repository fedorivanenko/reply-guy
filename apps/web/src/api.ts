import type { Inbox, Interest } from "@reply-guy/facts";

// The worker's commands, as the dashboard calls them: POST /api/<command> with the props as JSON,
// signed in by the session cookie. A 401 sends you to the sign-in page and back.

export type Pending = Inbox["pending"][number];

export interface InboxResult {
  pending: Pending[];
  judging: number;
}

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

export interface StatusResult {
  watching: Account[];
  interest: Interest | null;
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

export async function call<T>(command: string, props: object = {}): Promise<T> {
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
