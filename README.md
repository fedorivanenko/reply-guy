# reply-guy

TypeScript monorepo for a Cloudflare Worker that creates and publishes Twitter replies.

## Packages

- `apps/worker` — Cloudflare Worker entry point.
- `packages/core` — reply-guy domain logic.
- `packages/twitter-api` — Twitter API connector.

## Setup

```bash
pnpm install
pnpm dev
```

Worker endpoints:

- `GET /health`
- `POST /reply` with `{ "id": "123", "authorUsername": "alice", "text": "hello" }`

Set the Twitter token for local development in `apps/worker/.dev.vars`:

```dotenv
TWITTER_BEARER_TOKEN=replace-me
```

The current Twitter publisher is a dummy implementation and does not call Twitter.
