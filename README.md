# reply-guy

TypeScript monorepo for a Cloudflare Worker that creates and publishes X replies.

## Packages

- `apps/worker` — Cloudflare Worker entry point.
- `packages/core` — reply-guy domain logic.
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
