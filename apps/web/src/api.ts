import type { Inbox, Interest } from "@reply-guy/facts";
import type { XAuthor, XEntities, XMedia, XPostView } from "./x/PostCard.tsx";

// The worker's commands, as the dashboard calls them: POST /api/<command> with the props as JSON,
// signed in by the session cookie. A 401 sends you to the sign-in page and back.

/**
 * How X shows a post: author, media, links, counts, the quoted post. Optional: the worker does not
 * send them yet (they come with the richer post fact); the dev panel's mock data does.
 */
export interface PostDetails {
  author?: XAuthor;
  media?: XMedia[];
  entities?: XEntities;
  metrics?: XPostView["metrics"];
  quoted?: XPostView["quoted"];
}

export type Pending = Inbox["pending"][number] & PostDetails;

export interface InboxResult {
  pending: Pending[];
  judging: number;
  /** Just under your threshold, and judged not worth it: not sent by the worker yet. */
  maybe?: Pending[];
  filtered?: Pending[];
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
