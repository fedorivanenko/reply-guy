import { type FactIn, type FactRef, isOf } from "./fact.ts";
import type { FactKind } from "./kind.ts";
import type { RunContext } from "./producer.ts";

/** What a run is given; the engine and the test kit both build its context from this. */
export interface ContextInit<I, S> {
  input: I;
  spaceId: string;
  facts: FactIn[];
  previous?: FactIn[];
  named?: FactRef[];
  attempt?: number;
  services: S;
  observationId: string;
  now: string;
}

/** A run's context, with typed reads over the facts it was given. */
export function makeContext<I, S>(init: ContextInit<I, S>): RunContext<I, S> {
  const { facts } = init;
  return {
    input: init.input,
    spaceId: init.spaceId,
    facts,
    previous: init.previous ?? [],
    named: init.named ?? [],
    attempt: init.attempt ?? 1,
    services: init.services,
    observationId: init.observationId,
    now: init.now,
    get<V>(kind: FactKind<V>, key: string): V | undefined {
      const fact = facts.find((f) => isOf(f, kind) && f.key === key);
      return fact === undefined ? undefined : (fact.value as V);
    },
    every<V>(kind: FactKind<V>) {
      return facts
        .filter((f) => isOf(f, kind))
        .map((f) => ({ key: f.key, value: f.value as V, at: f.at }));
    },
  };
}
