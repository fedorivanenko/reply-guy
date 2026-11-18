import {
  answers,
  type CheckedProduced,
  checkProduced,
  EVERY,
  type FactIn,
  type FactKind,
  type FactRef,
  kindId,
  makeContext,
  type Producer,
  parseInput,
} from "@kbs/core";

// The test kit: run one producer like a component under test. Give it props and facts, get back
// what it returned, checked exactly as the engine checks it. No store, no queue, no clock.

/** The time every test run starts at unless it says otherwise. */
export const TEST_NOW = "2026-01-01T00:00:00.000Z";
/** The space a producer runs in under runProducer, unless the test says. */
export const TEST_SPACE = "user:test";

let nextId = 0;

/** A fact as a producer would be given it. */
export function factIn<V>(
  kind: FactKind<V>,
  key: string,
  value: V,
  at: string = TEST_NOW,
): FactIn {
  nextId += 1;
  return { id: `test-fact-${nextId}`, kind: kindId(kind), key, value, at };
}

export interface RunOptions<S> {
  /** Its props, unchecked: they go through its input schema first. */
  input: unknown;
  /** Every kind the run may return (and the facts it is given are of). */
  kinds: FactKind<any>[];
  /** The current facts it reads. */
  facts?: FactIn[];
  /** What its own source recorded last time. */
  previous?: FactIn[];
  named?: FactRef[];
  services?: S;
  now?: string;
  attempt?: number;
  /** The space it runs in; TEST_SPACE when not given. */
  spaceId?: string;
  /**
   * Run even if a fact it declares it reads was not given. Off by default: the engine never runs a
   * producer with a declared read absent (it builds it first), so a test should not either.
   */
  allowMissingReads?: boolean;
}

export class TestSetupError extends Error {
  override name = "TestSetupError";
}

/** Runs a producer on the given facts and returns what it produced, checked as the engine would. */
export async function runProducer<I, S>(
  producer: Producer<I, S>,
  options: RunOptions<S>,
): Promise<CheckedProduced> {
  const input = parseInput(producer, options.input);
  const facts = options.facts ?? [];

  if (!options.allowMissingReads) {
    const absent = (producer.reads?.(input) ?? []).filter(
      (r) => r.key !== EVERY && !facts.some((f) => answers(f, r)),
    );
    if (absent.length > 0) {
      throw new TestSetupError(
        `${producer.name} reads ${absent.map((r) => `${r.kind}:${r.key}`).join(", ")}, which the test did not give. ` +
          "Give the facts, or set allowMissingReads to test what it does without them.",
      );
    }
  }

  const byId = new Map(options.kinds.map((k) => [kindId(k), k as FactKind]));
  const ctx = makeContext<I, S>({
    input,
    spaceId: options.spaceId ?? TEST_SPACE,
    facts,
    previous: options.previous ?? [],
    named: options.named ?? [],
    attempt: options.attempt ?? 1,
    services: options.services as S,
    observationId: "test-observation",
    now: options.now ?? TEST_NOW,
  });
  return checkProduced(producer, await producer.run(ctx), (id) => byId.get(id));
}

/** The facts of a run that succeeded; fails loudly with what it returned otherwise. */
export function factsOf(result: CheckedProduced) {
  if (result.ok !== true)
    throw new Error(`Expected facts, got ${JSON.stringify(result)}`);
  return result.facts;
}

export {
  MemorySink,
  sqliteMemory,
  TEST_USER,
  TestClock,
  type TestEngineOptions,
  testEngine,
} from "./engine.ts";
