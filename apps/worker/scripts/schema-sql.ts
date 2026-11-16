// Prints kbs's schema as SQLite SQL, for a D1 migration file:
//   pnpm db:schema > migrations/0001_kbs.sql
import { schemaSql } from "@kbs/store-kysely";

process.stdout.write(schemaSql());
