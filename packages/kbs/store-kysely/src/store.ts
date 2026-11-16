import { EVERY, type FactRef } from "@kbs/core";
import type {
  CurrentFact,
  JobRow,
  SourceRow,
  StepRow,
  StepState,
  Store,
  StoredEvent,
  Write,
} from "@kbs/engine";
import type { CompiledQuery, Kysely, Selectable } from "kysely";
import type {
  CurrentTable,
  JobsTable,
  KbsDatabase,
  SourcesTable,
  StepsTable,
} from "./schema.ts";

// The Store on Kysely: reads are ordinary queries; a commit is a list of compiled queries handed to
// `atomic`, which the platform runs all at once or not at all (D1's batch(), BEGIN/COMMIT elsewhere).
// The first queries insert the commit's events at head + 1 and on: if another commit took that seq,
// the primary key refuses it and nothing applies.

/** Runs every query or none. Throws when any fails. */
export type Atomic = (queries: CompiledQuery[]) => Promise<void>;

const json = (v: unknown) => JSON.stringify(v ?? null);
const parse = <T>(s: string | null): T =>
  (s === null ? null : JSON.parse(s)) as T;

const toCurrent = (r: Selectable<CurrentTable>): CurrentFact => ({
  id: r.fact_id,
  kind: r.kind,
  key: r.key,
  value: parse(r.value),
  at: r.at,
  source: r.source,
  digest: r.digest,
});

const toSource = (r: Selectable<SourcesTable>): SourceRow => ({
  source: r.source,
  producer: r.producer,
  input: parse(r.input),
  reads: parse(r.reads),
  awaiting: parse(r.awaiting),
  named: parse(r.named),
  rounds: r.rounds,
  lastAttemptAt: r.last_attempt_at,
  lastOkAt: r.last_ok_at,
  lastReason: r.last_reason,
});

const toStep = (r: Selectable<StepsTable>): StepRow & { spaceId: string } => ({
  spaceId: r.space_id,
  id: r.id,
  jobId: r.job_id,
  source: r.source,
  producer: r.producer,
  input: parse(r.input),
  effect: parse(r.effect),
  state: r.state as StepState,
  attempt: r.attempt,
  dueAt: r.due_at,
  sentAt: r.sent_at,
  leaseUntil: r.lease_until,
  reason: r.reason,
});

const toJob = (r: Selectable<JobsTable>): JobRow => ({
  id: r.id,
  trigger: parse(r.trigger),
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  outcome: parse(r.outcome),
});

export class KyselyStore implements Store {
  private readonly db: Kysely<KbsDatabase>;
  private readonly atomic: Atomic;

  constructor(db: Kysely<KbsDatabase>, atomic: Atomic) {
    this.db = db;
    this.atomic = atomic;
  }

  async head(spaceId: string): Promise<number> {
    const row = await this.db
      .selectFrom("kbs_events")
      .select((eb) => eb.fn.max("seq").as("head"))
      .where("space_id", "=", spaceId)
      .executeTakeFirst();
    return Number(row?.head ?? 0);
  }

  async spaces(): Promise<string[]> {
    const rows = await this.db
      .selectFrom("kbs_events")
      .select("space_id")
      .distinct()
      .execute();
    return rows.map((r) => r.space_id);
  }

  async current(spaceId: string, refs: FactRef[]): Promise<CurrentFact[]> {
    if (refs.length === 0) return [];
    const whole = new Set(
      refs.filter((r) => r.key === EVERY).map((r) => r.kind),
    );
    const keys = new Map<string, string[]>();
    for (const r of refs) {
      if (r.key === EVERY || whole.has(r.kind)) continue;
      keys.set(r.kind, [...(keys.get(r.kind) ?? []), r.key]);
    }
    const rows = await this.db
      .selectFrom("kbs_current")
      .selectAll()
      .where("space_id", "=", spaceId)
      .where((eb) =>
        eb.or([
          ...[...whole].map((k) => eb("kind_name", "=", k)),
          ...[...keys].map(([k, ks]) =>
            eb.and([eb("kind_name", "=", k), eb("key", "in", ks)]),
          ),
        ]),
      )
      .execute();
    return rows.map(toCurrent);
  }

  async currentBySource(
    spaceId: string,
    source: string,
  ): Promise<CurrentFact[]> {
    const rows = await this.db
      .selectFrom("kbs_current")
      .selectAll()
      .where("space_id", "=", spaceId)
      .where("source", "=", source)
      .execute();
    return rows.map(toCurrent);
  }

  async currentOlderThan(
    kindName: string,
    before: string,
  ): Promise<{ spaceId: string; source: string; kind: string; key: string }[]> {
    const rows = await this.db
      .selectFrom("kbs_current")
      .select(["space_id", "source", "kind_name", "key"])
      .where("kind_name", "=", kindName)
      .where("at", "<", before)
      .execute();
    return rows.map((r) => ({
      spaceId: r.space_id,
      source: r.source,
      kind: r.kind_name,
      key: r.key,
    }));
  }

  async source(spaceId: string, source: string): Promise<SourceRow | null> {
    const row = await this.db
      .selectFrom("kbs_sources")
      .selectAll()
      .where("space_id", "=", spaceId)
      .where("source", "=", source)
      .executeTakeFirst();
    return row ? toSource(row) : null;
  }

  async sources(spaceId: string): Promise<SourceRow[]> {
    const rows = await this.db
      .selectFrom("kbs_sources")
      .selectAll()
      .where("space_id", "=", spaceId)
      .execute();
    return rows.map(toSource);
  }

  async step(stepId: string): Promise<(StepRow & { spaceId: string }) | null> {
    const row = await this.db
      .selectFrom("kbs_steps")
      .selectAll()
      .where("id", "=", stepId)
      .executeTakeFirst();
    return row ? toStep(row) : null;
  }

  async stepsOf(
    spaceId: string,
    source: string,
    states: StepState[],
  ): Promise<StepRow[]> {
    const rows = await this.db
      .selectFrom("kbs_steps")
      .selectAll()
      .where("space_id", "=", spaceId)
      .where("source", "=", source)
      .where("state", "in", states)
      .execute();
    return rows.map(toStep);
  }

  async overdue(now: string): Promise<(StepRow & { spaceId: string })[]> {
    const rows = await this.db
      .selectFrom("kbs_steps")
      .selectAll()
      .where((eb) =>
        eb.or([
          eb.and([eb("state", "=", "queued"), eb("due_at", "<=", now)]),
          eb.and([eb("state", "=", "running"), eb("lease_until", "<", now)]),
        ]),
      )
      .execute();
    return rows.map(toStep);
  }

  async effectExists(spaceId: string, id: string): Promise<boolean> {
    const row = await this.db
      .selectFrom("kbs_effects")
      .select("id")
      .where("space_id", "=", spaceId)
      .where("id", "=", id)
      .executeTakeFirst();
    return row !== undefined;
  }

  async job(spaceId: string, jobId: string): Promise<JobRow | null> {
    const row = await this.db
      .selectFrom("kbs_jobs")
      .selectAll()
      .where("space_id", "=", spaceId)
      .where("id", "=", jobId)
      .executeTakeFirst();
    return row ? toJob(row) : null;
  }

  async jobs(spaceId: string, limit: number): Promise<JobRow[]> {
    const rows = await this.db
      .selectFrom("kbs_jobs")
      .selectAll()
      .where("space_id", "=", spaceId)
      .orderBy("started_at", "desc")
      .orderBy("id", "desc")
      .limit(limit)
      .execute();
    return rows.map(toJob);
  }

  async stepsIn(spaceId: string, states: StepState[]): Promise<StepRow[]> {
    const rows = await this.db
      .selectFrom("kbs_steps")
      .selectAll()
      .where("space_id", "=", spaceId)
      .where("state", "in", states)
      .execute();
    return rows.map(toStep);
  }

  async stepsOfJob(
    spaceId: string,
    jobId: string,
    states: StepState[],
  ): Promise<StepRow[]> {
    const rows = await this.db
      .selectFrom("kbs_steps")
      .selectAll()
      .where("space_id", "=", spaceId)
      .where("job_id", "=", jobId)
      .where("state", "in", states)
      .execute();
    return rows.map(toStep);
  }

  async events(spaceId: string, afterSeq = 0): Promise<StoredEvent[]> {
    const rows = await this.db
      .selectFrom("kbs_events")
      .selectAll()
      .where("space_id", "=", spaceId)
      .where("seq", ">", afterSeq)
      .orderBy("seq")
      .execute();
    return rows.map((r) => ({
      seq: Number(r.seq),
      jobId: r.job_id,
      at: r.at,
      type: r.type,
      payload: parse(r.payload),
    }));
  }

  async commit(
    spaceId: string,
    expectedHead: number,
    at: string,
    writes: Write[],
  ): Promise<boolean> {
    const queries: CompiledQuery[] = [];
    let seq = expectedHead;
    // Events first: the first insert is the guard.
    for (const w of writes) {
      if (w.t !== "event") continue;
      seq += 1;
      queries.push(
        this.db
          .insertInto("kbs_events")
          .values({
            space_id: spaceId,
            seq,
            job_id: w.jobId ?? null,
            at,
            type: w.type,
            payload: json(w.payload),
          })
          .compile(),
      );
    }
    if (seq === expectedHead)
      throw new Error("A commit needs at least one event");

    for (const w of writes) {
      switch (w.t) {
        case "event":
          break;
        case "fact": {
          const f = w.fact;
          queries.push(
            this.db
              .insertInto("kbs_facts")
              .values({
                id: f.id,
                space_id: spaceId,
                seq,
                kind: f.kind,
                kind_name: f.kindName,
                key: f.key,
                source: f.source,
                value: json(f.value),
                at: f.at,
                digest: f.digest,
              })
              .compile(),
          );
          const current = {
            kind: f.kind,
            fact_id: f.id,
            source: f.source,
            value: json(f.value),
            at: f.at,
            digest: f.digest,
          };
          queries.push(
            this.db
              .insertInto("kbs_current")
              .values({
                space_id: spaceId,
                kind_name: f.kindName,
                key: f.key,
                ...current,
              })
              .onConflict((oc) =>
                oc
                  .columns(["space_id", "kind_name", "key"])
                  .doUpdateSet(current),
              )
              .compile(),
          );
          break;
        }
        case "uncurrent":
          queries.push(
            this.db
              .deleteFrom("kbs_current")
              .where("space_id", "=", spaceId)
              .where("kind_name", "=", w.kindName)
              .where("key", "=", w.key)
              .compile(),
          );
          break;
        case "source": {
          const r = w.row;
          const row = {
            producer: r.producer,
            input: json(r.input),
            reads: json(r.reads),
            awaiting: json(r.awaiting),
            named: json(r.named),
            rounds: r.rounds,
            last_attempt_at: r.lastAttemptAt,
            last_ok_at: r.lastOkAt,
            last_reason: r.lastReason,
          };
          queries.push(
            this.db
              .insertInto("kbs_sources")
              .values({ space_id: spaceId, source: r.source, ...row })
              .onConflict((oc) =>
                oc.columns(["space_id", "source"]).doUpdateSet(row),
              )
              .compile(),
          );
          break;
        }
        case "step": {
          const r = w.row;
          const row = {
            job_id: r.jobId,
            source: r.source,
            producer: r.producer,
            input: json(r.input),
            effect: r.effect === null ? null : json(r.effect),
            state: r.state,
            attempt: r.attempt,
            due_at: r.dueAt,
            sent_at: r.sentAt,
            lease_until: r.leaseUntil,
            reason: r.reason,
          };
          queries.push(
            this.db
              .insertInto("kbs_steps")
              .values({ id: r.id, space_id: spaceId, ...row })
              .onConflict((oc) => oc.column("id").doUpdateSet(row))
              .compile(),
          );
          break;
        }
        case "effect":
          queries.push(
            this.db
              .insertInto("kbs_effects")
              .values({
                space_id: spaceId,
                id: w.id,
                source: w.source,
                name: w.name,
                at,
              })
              .onConflict((oc) => oc.columns(["space_id", "id"]).doNothing())
              .compile(),
          );
          break;
        case "job": {
          const r = w.row;
          const row = {
            trigger: json(r.trigger),
            started_at: r.startedAt,
            finished_at: r.finishedAt,
            outcome: json(r.outcome),
          };
          queries.push(
            this.db
              .insertInto("kbs_jobs")
              .values({ space_id: spaceId, id: r.id, ...row })
              .onConflict((oc) =>
                oc.columns(["space_id", "id"]).doUpdateSet(row),
              )
              .compile(),
          );
          break;
        }
      }
    }

    try {
      await this.atomic(queries);
      return true;
    } catch (e) {
      // Lost the race: someone else's commit holds the seq. Anything else is a real failure.
      if ((await this.head(spaceId)) !== expectedHead) return false;
      throw e;
    }
  }
}
