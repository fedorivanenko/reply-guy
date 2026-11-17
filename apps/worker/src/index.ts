import type {
  D1Database,
  ExportedHandler,
  MessageBatch,
  Queue,
} from "@cloudflare/workers-types";
import {
  consumeSteps,
  d1Store,
  queueSink,
  type StepMessage,
} from "@kbs/cloudflare";
import { Engine } from "@kbs/engine";
import { handleJson, handleMcp } from "@reply-guy/api";
import {
  AUTH_BASE_PATH,
  createAuth,
  kyselyDatabase,
  SIGN_IN_PATH,
  safeNext,
  signInPage,
  whoIs,
} from "@reply-guy/auth";
import { registry } from "@reply-guy/producers";
import {
  oAuthDiscoveryMetadata,
  oAuthProtectedResourceMetadata,
} from "better-auth/plugins";
import { servicesFor } from "./services.ts";

// reply-guy on Cloudflare: routing and wiring only. The web dashboard is static assets (see
// wrangler.jsonc). Better Auth answers /api/auth/* and the OAuth discovery documents; every other
// API call asks whoIs() first (API key, MCP token or the dashboard's session cookie), then goes to
// the JSON or MCP surface with a user id. Nothing runs on a timer: every run starts from a request or a queued step, and the
// queue runs steps.

export interface Env {
  DB: D1Database;
  STEPS: Queue<StepMessage>;
  BETTER_AUTH_SECRET: string;
  /** X's app-only bearer token; without it, reads from X fail and say so. */
  X_BEARER_TOKEN?: string;
  /** Vercel AI Gateway, for Jev's triage; without it, judging fails and says so. */
  AI_GATEWAY_API_KEY?: string;
}

function engineFor(env: Env) {
  return new Engine({
    registry,
    store: d1Store(env.DB).store,
    sink: queueSink(env.STEPS),
    services: servicesFor(env),
  });
}

function authFor(env: Env, request: Request) {
  return createAuth({
    database: kyselyDatabase(d1Store(env.DB).kysely),
    secret: env.BETTER_AUTH_SECRET,
    baseURL: new URL(request.url).origin,
  });
}

/** 401, pointing an MCP client at where it learns how to sign in. */
function unauthorized(request: Request): Response {
  const origin = new URL(request.url).origin;
  return Response.json(
    {
      error:
        "Sign in: an API key in x-api-key, or an OAuth token from the MCP sign-in",
    },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      },
    },
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (request.method === "GET" && pathname === "/health")
      return Response.json({ ok: true });

    const auth = authFor(env, request);
    if (
      pathname === `${AUTH_BASE_PATH}` ||
      pathname.startsWith(`${AUTH_BASE_PATH}/`)
    )
      return auth.handler(request);
    if (pathname === "/.well-known/oauth-authorization-server")
      return oAuthDiscoveryMetadata(auth)(request);
    if (pathname === "/.well-known/oauth-protected-resource")
      return oAuthProtectedResourceMetadata(auth)(request);
    if (request.method === "GET" && pathname === SIGN_IN_PATH) {
      const next = safeNext(new URL(request.url).searchParams.get("next"));
      return new Response(
        signInPage({
          action: `${AUTH_BASE_PATH}/sign-in/email`,
          ...(next ? { next } : {}),
        }),
        {
          headers: { "content-type": "text/html; charset=utf-8" },
        },
      );
    }

    const isMcp = pathname === "/mcp";
    const command = pathname.startsWith("/api/")
      ? pathname.slice("/api/".length)
      : null;
    if (!isMcp && !command) return new Response("Not found", { status: 404 });

    const caller = await whoIs(auth, request);
    if (!caller) return unauthorized(request);
    const ctx = { engine: engineFor(env), userId: caller.userId };
    return isMcp
      ? handleMcp(request, ctx)
      : handleJson(request, command as string, ctx);
  },

  async queue(batch: MessageBatch<StepMessage>, env: Env): Promise<void> {
    await consumeSteps(engineFor(env), batch);
  },
} satisfies ExportedHandler<Env, StepMessage>;
