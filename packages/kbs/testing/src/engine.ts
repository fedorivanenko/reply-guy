import { DatabaseSync } from "node:sqlite";
import type { Registry } from "@kbs/core";
import {
  type Actor,
  type Clock,
  type EffectHandler,
  Engine,
  input,
  type Limits,
  type StepSink,
} from "@kbs/engine";
import { createSchema, type KbsDatabase, KyselyStore } from "@kbs/store-kysely";
import { type CompiledQuery, Kysely, SqliteDialect } from "kysely";
import { TEST_NOW } from "./index.ts";

// The engine on an in-memory SQLite database (node:sqlite), with a clock the test moves and a sink
// that only remembers what was sent: a test decides when queued steps run, with drain().

/** A Kysely instance on an in-memory node:sqlite database, and its atomic runner. */
export function sqliteMemory() {
  const raw = new DatabaseSync(":memory:");
  const bind = (params: ReadonlyArray<unknown>) =>
    params as (string | number | null)[];
  const db = new Kysely<KbsDatabase>({
    dialect: new SqliteDialect({
      database: {
        close: () => raw.close(),
        prepare: (sql) => {
          const stmt = raw.prepare(sql);
          return {
            reader: stmt.columns().length > 0,
            all: (p) => stmt.all(...bind(p)),
            run: (p) => stmt.run(...bind(p)),
            iterate: (p) => stmt.iterate(...bind(p)),
          };
        },
      },
    }),
  });
  const atomic = async (queries: CompiledQuery[]) => {
    raw.exec("BEGIN");
    try {
      for (const q of queries) raw.prepare(q.sql).run(...bind(q.parameters));
      raw.exec("COMMIT");
    } catch (e) {
      raw.exec("ROLLBACK");
      throw e;
    }
  };
  return { db, atomic };
}

/** The person tests act as. */
export const TEST_USER: Actor = { kind: "user", id: "test-user" };

/** A clock that stands still until the test moves it. */
export class TestClock implements Clock {
  private at: number;
  constructor(start: string = TEST_NOW) {
    this.at = Date.parse(start);
  }
  now(): string {
    return new Date(this.at).toISOString();
  }
  advance(seconds: number): void {
    this.at += seconds * 1000;
  }
}

/** A sink that keeps what was sent, and when it may be taken, for drain() to run. */
export class MemorySink implements StepSink {
  readonly sent: { spaceId: string; stepId: string; deliverAt: number }[] = [];
  private readonly clock: Clock;
  constructor(clock: Clock) {
    this.clock = clock;
  }
  async send(
    ref: { spaceId: string; stepId: string },
    options?: { delaySeconds?: number },
  ): Promise<void> {
    this.sent.push({
      ...ref,
      deliverAt:
        Date.parse(this.clock.now()) + (options?.delaySeconds ?? 0) * 1000,
    });
  }
}

export interface TestEngineOptions<S> {
  registry: Registry<S>;
  services: S;
  effects?: Record<string, EffectHandler<S>>;
  limits?: Partial<Limits>;
  start?: string;
}

/** An engine on a fresh in-memory store, with ids that count up so runs are repeatable. */
export async function testEngine<S>(options: TestEngineOptions<S>) {
  const { db, atomic } = sqliteMemory();
  await createSchema(db);
  const store = new KyselyStore(db, atomic);
  const clock = new TestClock(options.start);
  const sink = new MemorySink(clock);
  let n = 0;
  const engine = new Engine<S>({
    registry: options.registry,
    store,
    sink,
    clock,
    services: options.services,
    newId: () => `id-${++n}`,
    ...(options.effects ? { effects: options.effects } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
  });

  /** Runs every step whose delivery time has come, and every one those send, until none is left. */
  async function drain(max = 1000): Promise<number> {
    let ran = 0;
    for (;;) {
      const now = Date.parse(clock.now());
      const i = sink.sent.findIndex((m) => m.deliverAt <= now);
      if (i < 0) return ran;
      if (++ran > max) throw new Error(`drain ran over ${max} steps`);
      const [next] = sink.sent.splice(i, 1);
      await engine.runStep((next as { stepId: string }).stepId);
    }
  }

  /** An input from a test user: what a person calling a producer does. */
  const run = (
    spaceId: string,
    producer: string,
    props: unknown,
    actor: Actor = TEST_USER,
  ) => engine.trigger(spaceId, input(producer, props, actor));

  return { engine, store, sink, clock, db, drain, run };
}
