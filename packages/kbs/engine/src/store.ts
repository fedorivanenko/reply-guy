import type { EffectIntent, FactIn, FactRef } from "@kbs/core";
import type { JobRow } from "./triggers.ts";

// The store port. The event log is the truth; every other table is a projection of it, written in the
// same commit as the events it comes from (see log.ts) and rebuilt from the log when its version
// changes. Reads are async and may run anywhere. Writes go through one atomic commit per decision,
// guarded by the space's head: a commit lands only if no other commit to the space landed since the
// head was read. The engine never holds a transaction.

/** A current fact, as the engine reads it. */
export interface CurrentFact extends FactIn {
  source: string;
  digest: string;
}

/** What the engine remembers about one source: how to run it again, and what it waits for. */
export interface SourceRow {
  source: string;
  producer: string;
  input: unknown;
  /** What its last run read: its declared reads and every ref it reported missing in this round. */
  reads: FactRef[];
  /** Refs it reported missing that are not settled yet: built, or given up on. */
  awaiting: FactRef[];
  /** Every ref it reported missing since its last answer; handed to it as `named`. */
  named: FactRef[];
  /** Runs in a row that ended in "missing". */
  rounds: number;
  lastAttemptAt: string | null;
  lastOkAt: string | null;
  lastReason: string | null;
}

export type StepState = "queued" | "running" | "done" | "failed";

/** Why a run happened: asked for, built because something needed it, or run again after a change. */
export type StepWhy = "requested" | "needed" | "dependent";

/** A queued producer run, or an effect to deliver. */
export interface StepRow {
  id: string;
  /** The job that queued it. */
  jobId: string | null;
  source: string;
  producer: string;
  input: unknown;
  why: StepWhy;
  /** How many hops from the trigger: what the job's depth cap counts. */
  depth: number;
  /** Set for an effect: what to deliver. */
  effect: EffectIntent | null;
  state: StepState;
  /** Attempts taken so far. */
  attempt: number;
  /** Not before this. */
  dueAt: string;
  /** When it was last handed to the sink; recovery sends again what no worker took. */
  sentAt: string | null;
  /** A running step whose lease passed has lost its worker. */
  leaseUntil: string | null;
  reason: string | null;
}

/** A fact to make current. */
export interface FactWrite {
  id: string;
  /** The run that recorded it. */
  observation: string;
  kind: string;
  kindName: string;
  key: string;
  source: string;
  value: unknown;
  at: string;
  digest: string;
}

/** A projection write: what one event sets in the tables derived from the log. */
export type ProjectionWrite =
  | { t: "job"; row: JobRow }
  | { t: "fact"; fact: FactWrite }
  /** The key has no current fact any more: its source's last run no longer returned it. */
  | { t: "uncurrent"; kindName: string; key: string }
  | { t: "source"; row: SourceRow }
  | { t: "step"; row: StepRow }
  /** Records that an effect was asked for; a second write of the same id is dropped. */
  | { t: "effect"; id: string; source: string; name: string }
  /** The projections' version: they were written by code that reads the log this way. */
  | { t: "version"; version: number };

/** A commit's writes, in order: each event, then the projection writes it sets. */
export type Write =
  | { t: "event"; type: string; payload: unknown; jobId?: string | null }
  | ProjectionWrite;

/** One stored event's projection writes, for a rebuild. */
export interface Replay {
  seq: number;
  at: string;
  writes: ProjectionWrite[];
}

export interface StoredEvent {
  seq: number;
  jobId: string | null;
  at: string;
  type: string;
  payload: unknown;
}

export interface Store {
  /** The space's last event seq; 0 for a space with none. */
  head(spaceId: string): Promise<number>;
  /** Every space that has an event. */
  spaces(): Promise<string[]>;
  /** The version of the code that wrote a space's projections; null before its first commit. */
  projectionVersion(spaceId: string): Promise<number | null>;
  /** The current facts that answer these refs (EVERY: all of a kind). */
  current(spaceId: string, refs: FactRef[]): Promise<CurrentFact[]>;
  /** The current facts a source recorded. */
  currentBySource(spaceId: string, source: string): Promise<CurrentFact[]>;
  /** Current facts of a kind recorded before a time: candidates for refreshing. */
  currentOlderThan(
    kindName: string,
    before: string,
  ): Promise<{ spaceId: string; source: string; kind: string; key: string }[]>;
  source(spaceId: string, source: string): Promise<SourceRow | null>;
  sources(spaceId: string): Promise<SourceRow[]>;
  step(stepId: string): Promise<(StepRow & { spaceId: string }) | null>;
  /** A source's steps in these states. */
  stepsOf(
    spaceId: string,
    source: string,
    states: StepState[],
  ): Promise<StepRow[]>;
  /** Queued steps due by `now`, and running steps whose lease passed, across spaces. */
  overdue(now: string): Promise<(StepRow & { spaceId: string })[]>;
  effectExists(spaceId: string, id: string): Promise<boolean>;
  job(spaceId: string, jobId: string): Promise<JobRow | null>;
  /** A space's jobs, newest first. */
  jobs(spaceId: string, limit: number): Promise<JobRow[]>;
  /** A space's steps in these states. */
  stepsIn(spaceId: string, states: StepState[]): Promise<StepRow[]>;
  /** A job's steps in these states. */
  stepsOfJob(
    spaceId: string,
    jobId: string,
    states: StepState[],
  ): Promise<StepRow[]>;
  events(spaceId: string, afterSeq?: number): Promise<StoredEvent[]>;
  /**
   * Applies every write at once, its events numbered from expectedHead + 1, or none of them.
   * Returns false when the head moved: another commit landed first, so the caller reloads.
   */
  commit(
    spaceId: string,
    expectedHead: number,
    at: string,
    writes: Write[],
  ): Promise<boolean>;
  /**
   * Throws away a space's projections and writes them again from the log, all at once: appends
   * `event` at expectedHead + 1 (the guard, as in commit), deletes every projection row of the space,
   * applies each replayed event's writes at its own seq and time, then `after`. False when the head
   * moved.
   */
  rebuild(
    spaceId: string,
    expectedHead: number,
    at: string,
    event: { type: string; payload: unknown },
    replay: Replay[],
    after: ProjectionWrite[],
  ): Promise<boolean>;
}

/** Where queued steps go to be run: a queue, or the test kit's inline runner. */
export interface StepSink {
  send(
    ref: { spaceId: string; stepId: string },
    options?: { delaySeconds?: number },
  ): Promise<void>;
}

export interface Clock {
  now(): string;
}

export const systemClock: Clock = { now: () => new Date().toISOString() };
