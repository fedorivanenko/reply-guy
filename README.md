# reply-guy

TypeScript monorepo for an agent that watches X accounts and lists the posts worth replying to.

## Design

Architecture, diagrams and decisions: [reply-guy architecture](https://claude.ai/artifact/59SDMjpCutNHSkcMnVEe3M).

## Packages

- `apps/worker` — Cloudflare Worker: routing and wiring only (fetch → commands, queue → steps). No cron.
- `packages/kbs/core` — kbs, the knowledge build system: fact kinds, the producer contract, the registry, checks.
- `packages/kbs/engine` — kbs engine: triggers, jobs, steps, early cutoff, an event log the projections rebuild from, recovery on touch; platform-neutral ports.
- `packages/kbs/store-kysely` — kbs Store on Kysely, and its schema as SQL.
- `packages/kbs/cloudflare` — kbs on Cloudflare: D1 dialect and store, queue sink and consumer.
- `packages/kbs/testing` — kbs test kit: run one producer, or the engine on node:sqlite.
- `packages/facts` — reply-guy's fact kinds.
- `packages/producers` — reply-guy's producers, the ports they read X and the model through, and the registry.
- `packages/auth` — Better Auth: email and password (no self sign-up), API keys, MCP OAuth with a minimal sign-in page; `whoIs(request)`.
- `packages/api` — the commands (watch, unwatch, set_interest, inbox, mark, pull, status), as a JSON API and as MCP tools.
- `packages/tool-x`, `packages/tool-model` — placeholders; design pending.

## Setup

```bash
pnpm install
cd apps/worker
printf 'BETTER_AUTH_SECRET=%s\n' "$(openssl rand -base64 32)" > .dev.vars
pnpm db:migrate:local                                   # kbs and Better Auth tables in local D1
pnpm user:create --email you@example.com --password '…' # no self sign-up; prints a first API key
pnpm dev                                                # wrangler dev
pnpm test                                               # from the repo root: every package
```

Call it:

- JSON: `curl -X POST localhost:8787/api/inbox -H "x-api-key: <key>"`; every command is `POST /api/<command>` with its props as the body.
- MCP: point a client at `http://localhost:8787/mcp`. It finds the OAuth server, registers itself, and sends you to `/sign-in` once.

Migrations are generated: `pnpm db:schema` (kbs) and `pnpm db:auth-schema` (Better Auth) print the SQL for a new migration file.
The X reader and the triage model are stand-ins that fail with "not built yet" until they are designed.
