# reply-guy

TypeScript monorepo for an agent that watches X accounts and lists the posts worth replying to.

## Design

Architecture, diagrams and decisions: [reply-guy architecture](https://claude.ai/artifact/59SDMjpCutNHSkcMnVEe3M).

## Packages

- `apps/worker` — Cloudflare Worker: routing and wiring only (cron → sweep, queue → steps, fetch).
- `packages/kbs/core` — kbs, the knowledge build system: fact kinds, the producer contract, the registry, checks.
- `packages/kbs/engine` — kbs engine: triggers, jobs, steps, early cutoff, sweep; platform-neutral ports.
- `packages/kbs/store-kysely` — kbs Store on Kysely, and its schema as SQL.
- `packages/kbs/cloudflare` — kbs on Cloudflare: D1 dialect and store, queue sink and consumer.
- `packages/kbs/testing` — kbs test kit: run one producer, or the engine on node:sqlite.
- `packages/facts` — reply-guy's fact kinds.
- `packages/producers` — reply-guy's producers, the ports they read X and the model through, and the registry.
- `packages/tool-x`, `packages/tool-model` — placeholders; design pending.

## Setup

```bash
pnpm install
pnpm --filter @reply-guy/worker db:migrate:local   # create kbs's tables in local D1
pnpm dev                                           # wrangler dev
pnpm test
```

The schema is generated: `pnpm --filter @reply-guy/worker db:schema` prints it for a new migration file.
The X reader and the triage model are stand-ins that fail with "not built yet" until they are designed.
