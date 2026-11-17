# reply-guy

TypeScript monorepo for an agent that watches X accounts and lists the posts worth replying to.

## Design

Architecture, diagrams and decisions: [reply-guy architecture](https://claude.ai/artifact/59SDMjpCutNHSkcMnVEe3M).

## Packages

- `apps/worker` — Cloudflare Worker: routing and wiring only (fetch → commands, queue → steps, the dashboard as static assets). No cron.
- `apps/web` — the web dashboard: inbox, accounts, interest, recent jobs. A TanStack Router + Query single-page app built with Vite.
- `packages/kbs/core` — kbs, the knowledge build system: fact kinds, the producer contract, the registry, checks.
- `packages/kbs/engine` — kbs engine: triggers, jobs, steps, early cutoff, an event log the projections rebuild from, recovery on touch; platform-neutral ports.
- `packages/kbs/store-kysely` — kbs Store on Kysely, and its schema as SQL.
- `packages/kbs/cloudflare` — kbs on Cloudflare: D1 dialect and store, queue sink and consumer.
- `packages/kbs/testing` — kbs test kit: run one producer, or the engine on node:sqlite.
- `packages/facts` — reply-guy's fact kinds.
- `packages/producers` — reply-guy's producers, the ports they read X and the model through, and the registry.
- `packages/auth` — Better Auth: email and password (no self sign-up), API keys, MCP OAuth and the dashboard's session cookie, with a minimal sign-in page; `whoIs(request)`.
- `packages/api` — the commands (watch, unwatch, set_interest, inbox, mark, pull, status), as a JSON API and as MCP tools.
- `packages/tool-x` — the X reader on X API v2 (app-only bearer token).
- `packages/tool-model` — triage; v0 is a keyword stand-in.

## Setup

```bash
pnpm install
cd apps/worker
printf 'BETTER_AUTH_SECRET=%s\n' "$(openssl rand -base64 32)" > .dev.vars
echo 'X_BEARER_TOKEN=…' >> .dev.vars                     # your X app's bearer token (console.x.com)
pnpm db:migrate:local                                   # kbs and Better Auth tables in local D1
pnpm user:create --email you@example.com --password '…' # no self sign-up; prints a first API key
pnpm dev                                                # builds the dashboard, then wrangler dev
pnpm test                                               # from the repo root: every package
```

Use it:

- Dashboard: open `http://localhost:8787` and sign in. While you work on it, `pnpm dev` in `apps/web` rebuilds on every change.

- JSON: `curl -X POST localhost:8787/api/inbox -H "x-api-key: <key>"`; every command is `POST /api/<command>` with its props as the body.
- MCP: point a client at `http://localhost:8787/mcp`. It finds the OAuth server, registers itself, and sends you to `/sign-in` once.

Deploy (Cloudflare account pinned in `apps/worker/wrangler.jsonc`; wrangler acts as it through `CLOUDFLARE_API_TOKEN` in `apps/worker/.env`, gitignored):

```bash
cd apps/worker
npx wrangler d1 migrations apply reply-guy --remote   # when there is a new migration
pnpm run deploy                                       # builds the dashboard, then wrangler deploy
pnpm user:create --remote --email you@example.com --password '…'
```

Secrets live in Cloudflare (`wrangler secret put BETTER_AUTH_SECRET`, `X_BEARER_TOKEN`), not in `.dev.vars`.

Migrations are generated: `pnpm db:schema` (kbs) and `pnpm db:auth-schema` (Better Auth) print the SQL for a new migration file.
Without `X_BEARER_TOKEN`, every read from X fails and the job says so. Triage is a keyword stand-in until the model is designed. Nothing reads X on its own: call `pull`.
