import { EVERY, type FactRef } from "@kbs/core";
import type {
  CurrentFact,
  JobRow,
  ProjectionWrite,
  Replay,
  SourceRow,
  StepRow,
  StepState,
  StepWhy,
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
// The first query inserts the commit's first event at head + 1: if another commit took that seq, the
// primary key refuses it and nothing applies. Each event is followed by the projection writes it sets.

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
  why: r.why as StepWhy,
  depth: r.depth,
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

  async projectionVersion(spaceId: string): Promise<number | null> {
    const row = await this.db
      .selectFrom("kbs_spaces")
      .select("projection_version")
      .where("space_id", "=", spaceId)
      .executeTakeFirst();
    return row ? Number(row.projection_version) : null;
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
    if (writes[0]?.t !== "event")
      throw new Error("A commit starts with an event: it is the guard");
    const queries: CompiledQuery[] = [];
    let seq = expectedHead;
    for (const w of writes) {
      if (w.t === "event") {
        seq += 1;
        queries.push(this.eventQuery(spaceId, seq, at, w, w.jobId ?? null));
      } else queries.push(...this.projection(spaceId, seq, at, w));
    }
    return this.run(spaceId, expectedHead, queries);
  }

  async rebuild(
    spaceId: string,
    expectedHead: number,
    at: string,
    event: { type: string; payload: unknown },
    replay: Replay[],
    after: ProjectionWrite[],
  ): Promise<boolean> {
    const seq = expectedHead + 1;
    const queries: CompiledQuery[] = [
      this.eventQuery(spaceId, seq, at, event, null),
      ...(
        [
          "kbs_facts",
          "kbs_current",
          "kbs_sources",
          "kbs_steps",
          "kbs_effects",
          "kbs_jobs",
          "kbs_spaces",
        ] as const
      ).map((t) =>
        this.db.deleteFrom(t).where("space_id", "=", spaceId).compile(),
      ),
    ];
    for (const r of replay)
      for (const w of r.writes)
        queries.push(...this.projection(spaceId, r.seq, r.at, w));
    for (const w of after)
      queries.push(...this.projection(spaceId, seq, at, w));
    return this.run(spaceId, expectedHead, queries);
  }

  private async run(
    spaceId: string,
    expectedHead: number,
    queries: CompiledQuery[],
  ): Promise<boolean> {
    try {
      await this.atomic(queries);
      return true;
    } catch (e) {
      // Lost the race: someone else's commit holds the seq. Anything else is a real failure.
      if ((await this.head(spaceId)) !== expectedHead) return false;
      throw e;
    }
  }

  private eventQuery(
    spaceId: string,
    seq: number,
    at: string,
    e: { type: string; payload: unknown },
    jobId: string | null,
  ): CompiledQuery {
    return this.db
      .insertInto("kbs_events")
      .values({
        space_id: spaceId,
        seq,
        job_id: jobId,
        at,
        type: e.type,
        payload: json(e.payload),
      })
      .compile();
  }

  /** The queries one projection write needs, for the event at `seq`. */
  private projection(
    spaceId: string,
    seq: number,
    at: string,
    w: ProjectionWrite,
  ): CompiledQuery[] {
    switch (w.t) {
      case "fact": {
        const f = w.fact;
        const current = {
          kind: f.kind,
          fact_id: f.id,
          source: f.source,
          value: json(f.value),
          at: f.at,
          digest: f.digest,
        };
        return [
          this.db
            .insertInto("kbs_facts")
            .values({
              id: f.id,
              space_id: spaceId,
              seq,
              observation_id: f.observation,
              kind: f.kind,
              kind_name: f.kindName,
              key: f.key,
              source: f.source,
              value: json(f.value),
              at: f.at,
              digest: f.digest,
            })
            .compile(),
          this.db
            .insertInto("kbs_current")
            .values({
              space_id: spaceId,
              kind_name: f.kindName,
              key: f.key,
              ...current,
            })
            .onConflict((oc) =>
              oc.columns(["space_id", "kind_name", "key"]).doUpdateSet(current),
            )
            .compile(),
        ];
      }
      case "uncurrent":
        return [
          this.db
            .deleteFrom("kbs_current")
            .where("space_id", "=", spaceId)
            .where("kind_name", "=", w.kindName)
            .where("key", "=", w.key)
            .compile(),
        ];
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
        return [
          this.db
            .insertInto("kbs_sources")
            .values({ space_id: spaceId, source: r.source, ...row })
            .onConflict((oc) =>
              oc.columns(["space_id", "source"]).doUpdateSet(row),
            )
            .compile(),
        ];
      }
      case "step": {
        const r = w.row;
        const row = {
          job_id: r.jobId,
          source: r.source,
          producer: r.producer,
          input: json(r.input),
          why: r.why,
          depth: r.depth,
          effect: r.effect === null ? null : json(r.effect),
          state: r.state,
          attempt: r.attempt,
          due_at: r.dueAt,
          sent_at: r.sentAt,
          lease_until: r.leaseUntil,
          reason: r.reason,
        };
        return [
          this.db
            .insertInto("kbs_steps")
            .values({ id: r.id, space_id: spaceId, ...row })
            .onConflict((oc) => oc.column("id").doUpdateSet(row))
            .compile(),
        ];
      }
      case "effect":
        return [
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
        ];
      case "job": {
        const r = w.row;
        const row = {
          trigger: json(r.trigger),
          started_at: r.startedAt,
          finished_at: r.finishedAt,
          outcome: json(r.outcome),
        };
        return [
          this.db
            .insertInto("kbs_jobs")
            .values({ space_id: spaceId, id: r.id, ...row })
            .onConflict((oc) => oc.columns(["space_id", "id"]).doUpdateSet(row))
            .compile(),
        ];
      }
      case "version":
        return [
          this.db
            .insertInto("kbs_spaces")
            .values({ space_id: spaceId, projection_version: w.version })
            .onConflict((oc) =>
              oc
                .column("space_id")
                .doUpdateSet({ projection_version: w.version }),
            )
            .compile(),
        ];
    }
  }
}
