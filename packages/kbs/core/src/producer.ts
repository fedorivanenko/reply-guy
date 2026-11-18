import type { z } from "zod";
import type { FactIn, FactRef, NewFact } from "./fact.ts";
import type { FactKind } from "./kind.ts";

// A producer is shaped like a React component. Its props are its input; its dependencies are the
// facts it reads; it returns facts and, like useEffect, effect intents, which the engine commits with
// the facts and runs after the commit. A producer is pure: running it again must be safe. It may
// read the outside world through its services, never write to it; writing is an effect.
//
// An input (a person over MCP, a machine) never writes a fact itself: it runs a producer with props.

/** Something to do in the outside world once the facts are committed. */
export interface EffectIntent {
  /** The handler registered with the engine: "notify". */
  name: string;
  /** Its identity: the engine runs it once per distinct deps for a source, like useEffect's deps. */
  deps: string[];
  /** What the handler needs. */
  payload: unknown;
}

/** What a run returned. */
export type Produced =
  /**
   * Facts, and effects to run once they are committed. `evidence` names the outside record the
   * facts rest on (an X request id), so a fact can be traced past the run to what it saw.
   */
  | {
      ok: true;
      facts: NewFact[];
      effects?: EffectIntent[];
      cost?: number;
      evidence?: string;
    }
  /** An answer that saw nothing: the source's facts stay as they were, its attempt is recorded. */
  | { ok: false; reason: string }
  /** Facts it found it needs and was not given: the engine builds them, then runs it again. */
  | { ok: "missing"; missing: FactRef[] }
  /** Not now (rate limited, unavailable): the engine runs it again later. */
  | { ok: "later"; reason: string; retryAfterSeconds?: number };

export interface RunContext<I, S> {
  /** Its props, already checked against its input schema. */
  input: I;
  /** The space it runs in: for a service that acts as whoever the space belongs to. */
  spaceId: string;
  /** The current facts for what it reads, and for what it reported missing earlier in this job. */
  facts: FactIn[];
  /** The facts its own source recorded last time (an incremental read's cursor); empty on a first run. */
  previous: FactIn[];
  /** What it reported missing in earlier rounds of this job; one still absent could not be built. */
  named: FactRef[];
  /** 1 on the first attempt, then 2 and on when a run threw and is retried. */
  attempt: number;
  services: S;
  /** The observation this run will be recorded as. */
  observationId: string;
  /** When the run started. ISO 8601. */
  now: string;
  /** The current value of one fact it was given, typed by its kind; undefined if it was not given. */
  get<V>(kind: FactKind<V>, key: string): V | undefined;
  /** Every current fact of a kind it was given, with their keys. */
  every<V>(kind: FactKind<V>): { key: string; value: V; at: string }[];
}

export interface Producer<I = any, S = unknown> {
  /** "post.triage", "x.timeline.read". */
  name: string;
  /** A change of behaviour is a new version; an observation records name@version. */
  version: number;
  /** A few words for whoever chooses it. */
  label: string;
  /** What it does, what it takes, what it records. */
  description: string;
  /** Its props. */
  input: z.ZodType<I>;
  /** The kind ids it may return: "verdict@1". */
  produces: readonly string[];
  /** Its source key: what a new run replaces as a whole. */
  source(input: I, observationId: string): string;
  /** The facts it depends on, known before it runs. A ref keyed EVERY reads every fact of its kind. */
  reads?(input: I): FactRef[];
  /** Built whenever a fact it reads appears, without being asked for. Its input is empty. */
  standing?: boolean;
  /** Inline: in the engine's pass, for what is quick and calls nothing slow. Queued: on the step queue. */
  mode: "inline" | "queued";
  run(ctx: RunContext<I, S>): Promise<Produced>;
}

/** Declares a producer, its props type taken from its input schema. */
export const defineProducer = <Schema extends z.ZodType, S = unknown>(
  producer: Omit<Producer<z.output<Schema>, S>, "input"> & { input: Schema },
): Producer<z.output<Schema>, S> => producer as Producer<z.output<Schema>, S>;

/** A producer as an observation names it: "post.triage@1". */
export const producerId = (p: Pick<Producer, "name" | "version">): string =>
  `${p.name}@${p.version}`;
