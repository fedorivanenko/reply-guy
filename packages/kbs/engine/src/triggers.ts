import type { FactRef } from "@kbs/core";

// Events from outside start everything. Whatever their source (a person over MCP, the clock, a
// webhook), they come in as one of two triggers, and each starts a job: the record of everything
// it set off.

/** Who or what an event came from. */
export type Actor =
  | { kind: "user"; id: string }
  | { kind: "system"; id: string };

export type Trigger =
  /** Something hands in data or intent: a producer runs with these props. */
  | { type: "input"; producer: string; props: unknown; actor: Actor }
  /** Something says these facts may be out of date: their sources run again. */
  | { type: "invalidate"; refs: FactRef[]; reason: string; actor: Actor };

/** An input trigger. */
export const input = (
  producer: string,
  props: unknown,
  actor: Actor,
): Trigger => ({
  type: "input",
  producer,
  props,
  actor,
});

/** An invalidate trigger. */
export const invalidate = (
  refs: FactRef[],
  reason: string,
  actor: Actor,
): Trigger => ({
  type: "invalidate",
  refs,
  reason,
  actor,
});

/** The clock, as the actor of the sweep's invalidations. */
export const CLOCK: Actor = { kind: "system", id: "clock" };

/** What a job did, summed as it goes. */
export interface JobOutcome {
  /** Producer runs recorded. */
  runs: number;
  /** Facts that changed. */
  changed: number;
  /** Runs that failed. */
  failed: number;
  /** What its runs reported they cost. */
  cost: number;
  /** The last few failure reasons. */
  reasons: string[];
  /** Runs it did not make because a cap (depth, steps) was reached. */
  capped: number;
}

export interface JobRow {
  id: string;
  trigger: Trigger;
  startedAt: string;
  /** Set once none of its steps is queued or running. */
  finishedAt: string | null;
  outcome: JobOutcome;
}

export const emptyOutcome = (): JobOutcome => ({
  runs: 0,
  changed: 0,
  failed: 0,
  cost: 0,
  reasons: [],
  capped: 0,
});
