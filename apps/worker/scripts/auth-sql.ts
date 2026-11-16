// Prints Better Auth's schema (users, sessions, accounts, API keys, OAuth clients and tokens) as
// SQLite SQL, for a D1 migration file:
//   pnpm db:auth-schema > migrations/0002_auth.sql
import { DatabaseSync } from "node:sqlite";
import { authOptions } from "@reply-guy/auth";
import { getMigrations } from "better-auth/db/migration";

const options = authOptions({
  database: new DatabaseSync(":memory:"),
  secret: "schema-only",
  baseURL: "http://localhost",
});
const { compileMigrations } = await getMigrations(options);
process.stdout.write(`${await compileMigrations()}\n`);
