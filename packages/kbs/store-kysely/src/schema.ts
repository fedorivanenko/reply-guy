import {
  DummyDriver,
  Kysely,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from "kysely";

// kbs's tables, in SQL every dialect shares: text, integers, no JSON types (JSON is stored as text),
// no dialect-only clauses. Every row is keyed by its space. kbs_events is the truth; every other
// table is a projection of it and can be rebuilt from it.

export interface EventsTable {
  space_id: string;
  seq: number;
  job_id: string | null;
  at: string;
  type: string;
  payload: string;
}

export interface FactsTable {
  id: string;
  space_id: string;
  seq: number;
  observation_id: string;
  kind: string;
  kind_name: string;
  key: string;
  source: string;
  value: string;
  at: string;
  digest: string;
}

export interface CurrentTable {
  space_id: string;
  kind_name: string;
  key: string;
  kind: string;
  fact_id: string;
  source: string;
  value: string;
  at: string;
  digest: string;
}

export interface SourcesTable {
  space_id: string;
  source: string;
  producer: string;
  input: string;
  reads: string;
  awaiting: string;
  named: string;
  rounds: number;
  last_attempt_at: string | null;
  last_ok_at: string | null;
  last_reason: string | null;
}

export interface StepsTable {
  id: string;
  space_id: string;
  job_id: string | null;
  source: string;
  producer: string;
  input: string;
  why: string;
  depth: number;
  effect: string | null;
  state: string;
  attempt: number;
  due_at: string;
  sent_at: string | null;
  lease_until: string | null;
  reason: string | null;
}

export interface EffectsTable {
  space_id: string;
  id: string;
  source: string;
  name: string;
  at: string;
}

export interface JobsTable {
  space_id: string;
  id: string;
  trigger: string;
  started_at: string;
  finished_at: string | null;
  outcome: string;
}

/** One row per space: which version of evolve wrote its projections. */
export interface SpacesTable {
  space_id: string;
  projection_version: number;
}

export interface KbsDatabase {
  kbs_spaces: SpacesTable;
  kbs_jobs: JobsTable;
  kbs_events: EventsTable;
  kbs_facts: FactsTable;
  kbs_current: CurrentTable;
  kbs_sources: SourcesTable;
  kbs_steps: StepsTable;
  kbs_effects: EffectsTable;
}

/** kbs's tables and indexes, as statements: each creates its object when it is not there. */
export function schemaStatements(db: Kysely<KbsDatabase>) {
  return [
    db.schema
      .createTable("kbs_events")
      .ifNotExists()
      .addColumn("space_id", "text", (c) => c.notNull())
      .addColumn("seq", "integer", (c) => c.notNull())
      .addColumn("job_id", "text")
      .addColumn("at", "text", (c) => c.notNull())
      .addColumn("type", "text", (c) => c.notNull())
      .addColumn("payload", "text", (c) => c.notNull())
      .addPrimaryKeyConstraint("kbs_events_pk", ["space_id", "seq"]),
    db.schema
      .createTable("kbs_facts")
      .ifNotExists()
      .addColumn("id", "text", (c) => c.primaryKey())
      .addColumn("space_id", "text", (c) => c.notNull())
      .addColumn("seq", "integer", (c) => c.notNull())
      .addColumn("observation_id", "text", (c) => c.notNull())
      .addColumn("kind", "text", (c) => c.notNull())
      .addColumn("kind_name", "text", (c) => c.notNull())
      .addColumn("key", "text", (c) => c.notNull())
      .addColumn("source", "text", (c) => c.notNull())
      .addColumn("value", "text", (c) => c.notNull())
      .addColumn("at", "text", (c) => c.notNull())
      .addColumn("digest", "text", (c) => c.notNull()),
    db.schema
      .createTable("kbs_current")
      .ifNotExists()
      .addColumn("space_id", "text", (c) => c.notNull())
      .addColumn("kind_name", "text", (c) => c.notNull())
      .addColumn("key", "text", (c) => c.notNull())
      .addColumn("kind", "text", (c) => c.notNull())
      .addColumn("fact_id", "text", (c) => c.notNull())
      .addColumn("source", "text", (c) => c.notNull())
      .addColumn("value", "text", (c) => c.notNull())
      .addColumn("at", "text", (c) => c.notNull())
      .addColumn("digest", "text", (c) => c.notNull())
      .addPrimaryKeyConstraint("kbs_current_pk", [
        "space_id",
        "kind_name",
        "key",
      ]),
    db.schema
      .createIndex("kbs_current_source")
      .ifNotExists()
      .on("kbs_current")
      .columns(["space_id", "source"]),
    db.schema
      .createIndex("kbs_current_at")
      .ifNotExists()
      .on("kbs_current")
      .columns(["kind_name", "at"]),
    db.schema
      .createTable("kbs_sources")
      .ifNotExists()
      .addColumn("space_id", "text", (c) => c.notNull())
      .addColumn("source", "text", (c) => c.notNull())
      .addColumn("producer", "text", (c) => c.notNull())
      .addColumn("input", "text", (c) => c.notNull())
      .addColumn("reads", "text", (c) => c.notNull())
      .addColumn("awaiting", "text", (c) => c.notNull())
      .addColumn("named", "text", (c) => c.notNull())
      .addColumn("rounds", "integer", (c) => c.notNull())
      .addColumn("last_attempt_at", "text")
      .addColumn("last_ok_at", "text")
      .addColumn("last_reason", "text")
      .addPrimaryKeyConstraint("kbs_sources_pk", ["space_id", "source"]),
    db.schema
      .createTable("kbs_steps")
      .ifNotExists()
      .addColumn("id", "text", (c) => c.primaryKey())
      .addColumn("space_id", "text", (c) => c.notNull())
      .addColumn("job_id", "text")
      .addColumn("source", "text", (c) => c.notNull())
      .addColumn("producer", "text", (c) => c.notNull())
      .addColumn("input", "text", (c) => c.notNull())
      .addColumn("why", "text", (c) => c.notNull())
      .addColumn("depth", "integer", (c) => c.notNull())
      .addColumn("effect", "text")
      .addColumn("state", "text", (c) => c.notNull())
      .addColumn("attempt", "integer", (c) => c.notNull())
      .addColumn("due_at", "text", (c) => c.notNull())
      .addColumn("sent_at", "text")
      .addColumn("lease_until", "text")
      .addColumn("reason", "text"),
    db.schema
      .createIndex("kbs_steps_source")
      .ifNotExists()
      .on("kbs_steps")
      .columns(["space_id", "source", "state"]),
    db.schema
      .createIndex("kbs_steps_due")
      .ifNotExists()
      .on("kbs_steps")
      .columns(["state", "due_at"]),
    db.schema
      .createTable("kbs_effects")
      .ifNotExists()
      .addColumn("space_id", "text", (c) => c.notNull())
      .addColumn("id", "text", (c) => c.notNull())
      .addColumn("source", "text", (c) => c.notNull())
      .addColumn("name", "text", (c) => c.notNull())
      .addColumn("at", "text", (c) => c.notNull())
      .addPrimaryKeyConstraint("kbs_effects_pk", ["space_id", "id"]),
    db.schema
      .createIndex("kbs_steps_job")
      .ifNotExists()
      .on("kbs_steps")
      .columns(["space_id", "job_id", "state"]),
    db.schema
      .createTable("kbs_jobs")
      .ifNotExists()
      .addColumn("space_id", "text", (c) => c.notNull())
      .addColumn("id", "text", (c) => c.notNull())
      .addColumn("trigger", "text", (c) => c.notNull())
      .addColumn("started_at", "text", (c) => c.notNull())
      .addColumn("finished_at", "text")
      .addColumn("outcome", "text", (c) => c.notNull())
      .addPrimaryKeyConstraint("kbs_jobs_pk", ["space_id", "id"]),
    db.schema
      .createIndex("kbs_facts_observation")
      .ifNotExists()
      .on("kbs_facts")
      .columns(["space_id", "observation_id"]),
    db.schema
      .createTable("kbs_spaces")
      .ifNotExists()
      .addColumn("space_id", "text", (c) => c.primaryKey())
      .addColumn("projection_version", "integer", (c) => c.notNull()),
    db.schema
      .createIndex("kbs_jobs_started")
      .ifNotExists()
      .on("kbs_jobs")
      .columns(["space_id", "started_at"]),
  ];
}

/** Creates kbs's tables and indexes when they are not there. */
export async function createSchema(db: Kysely<KbsDatabase>): Promise<void> {
  for (const statement of schemaStatements(db)) await statement.execute();
}

/** kbs's schema as SQLite SQL (D1 included), for a migration file. */
export function schemaSql(): string {
  const db = new Kysely<KbsDatabase>({
    dialect: {
      createAdapter: () => new SqliteAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (k) => new SqliteIntrospector(k),
      createQueryCompiler: () => new SqliteQueryCompiler(),
    },
  });
  return `${schemaStatements(db)
    .map((s) => `${s.compile().sql};`)
    .join("\n")}\n`;
}
