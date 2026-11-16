# reply-guy

TypeScript monorepo for an agent that watches X accounts and lists the posts worth replying to.

## Design

Architecture, diagrams and decisions: [reply-guy architecture](https://claude.ai/artifact/59SDMjpCutNHSkcMnVEe3M).

## Packages

- `apps/worker` — Cloudflare Worker entry point.
- `packages/kbs/core` — kbs, the knowledge build system: fact kinds, the producer contract, the registry, checks.
- `packages/kbs/testing` — kbs test kit: run one producer on given facts, checked like the engine does.
- `packages/facts` — reply-guy's fact kinds: watch, interest, outcome, timeline, post, verdict, inbox.
- `packages/producers` — reply-guy's six producers, the service ports they read X and the model through, and the registry.
- `packages/core` — the original dummy domain logic, still used by `apps/worker`.
- `packages/tool-model` — model provider tool.
- `packages/tool-x` — X API tool.

## Setup

```bash
pnpm install
pnpm dev
```

Worker endpoints:

- `GET /health`
- `POST /reply` with `{ "id": "123", "authorUsername": "alice", "text": "hello" }`

Set local configuration in `apps/worker/.dev.vars`:

```dotenv
MODEL_NAME=dummy-model
X_BEARER_TOKEN=replace-me
```

Both tools are dummy implementations and do not call external APIs.
