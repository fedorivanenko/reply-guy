import type {
  D1Database,
  ExecutionContext,
  ExportedHandler,
  MessageBatch,
  Queue,
  ScheduledController,
} from "@cloudflare/workers-types";
import {
  consumeSteps,
  d1Store,
  queueSink,
  type StepMessage,
} from "@kbs/cloudflare";
import { Engine } from "@kbs/engine";
import { registry } from "@reply-guy/producers";
import { notBuiltYet } from "./services.ts";

// reply-guy on Cloudflare: routing and wiring only. The cron is the clock's event source, the queue
// runs steps, and fetch will carry the API and MCP (part 3 of step 5).

export interface Env {
  DB: D1Database;
  STEPS: Queue<StepMessage>;
}

function engineFor(env: Env) {
  return new Engine({
    registry,
    store: d1Store(env.DB).store,
    sink: queueSink(env.STEPS),
    services: notBuiltYet,
  });
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health")
      return Response.json({ ok: true });
    return new Response("Not found", { status: 404 });
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      engineFor(env)
        .sweep()
        .then((r) => console.log("sweep", r)),
    );
  },

  async queue(batch: MessageBatch<StepMessage>, env: Env): Promise<void> {
    await consumeSteps(engineFor(env), batch);
  },
} satisfies ExportedHandler<Env, StepMessage>;
