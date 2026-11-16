import type { D1Database } from "@cloudflare/workers-types";
import { type KbsDatabase, KyselyStore } from "@kbs/store-kysely";
import {
  type CompiledQuery,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  Kysely,
  type QueryResult,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from "kysely";

// kbs on D1. Reads go through a small Kysely dialect; a commit goes through D1's batch(), which runs
// its statements as one transaction. D1 has no interactive transactions, and kbs never asks for one.

class D1Connection implements DatabaseConnection {
  private readonly db: D1Database;
  constructor(db: D1Database) {
    this.db = db;
  }

  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    const result = await this.db
      .prepare(query.sql)
      .bind(...query.parameters)
      .all<R>();
    const changes = result.meta?.changes;
    return {
      rows: result.results ?? [],
      ...(typeof changes === "number"
        ? { numAffectedRows: BigInt(changes) }
        : {}),
    };
  }

  // biome-ignore lint/correctness/useYield: D1 cannot stream; this only refuses.
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error("D1 does not stream query results");
  }
}

const noTransactions = () =>
  Promise.reject(
    new Error(
      "D1 has no interactive transactions: kbs commits through batch()",
    ),
  );

class D1Driver implements Driver {
  private readonly db: D1Database;
  constructor(db: D1Database) {
    this.db = db;
  }
  async init(): Promise<void> {}
  async acquireConnection(): Promise<DatabaseConnection> {
    return new D1Connection(this.db);
  }
  beginTransaction = noTransactions;
  commitTransaction = noTransactions;
  rollbackTransaction = noTransactions;
  async releaseConnection(): Promise<void> {}
  async destroy(): Promise<void> {}
}

/** A Kysely dialect for D1: SQLite's SQL, D1's bindings. */
export class D1Dialect implements Dialect {
  private readonly db: D1Database;
  constructor(db: D1Database) {
    this.db = db;
  }
  createAdapter() {
    return new SqliteAdapter();
  }
  createDriver() {
    return new D1Driver(this.db);
  }
  createQueryCompiler() {
    return new SqliteQueryCompiler();
  }
  createIntrospector(db: Kysely<unknown>) {
    return new SqliteIntrospector(db);
  }
}

/** A Kysely instance on D1, and the kbs Store on it. */
export function d1Store(db: D1Database) {
  const kysely = new Kysely<KbsDatabase>({ dialect: new D1Dialect(db) });
  const store = new KyselyStore(kysely, async (queries) => {
    await db.batch(queries.map((q) => db.prepare(q.sql).bind(...q.parameters)));
  });
  return { kysely, store };
}
