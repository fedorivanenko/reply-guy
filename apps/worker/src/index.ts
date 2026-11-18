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
import { Engine, input } from "@kbs/engine";
import { handleJson, handleMcp, pullSpace } from "@reply-guy/api";
import {
  AUTH_BASE_PATH,
  createAuth,
  kyselyDatabase,
  SIGN_IN_PATH,
  SIGN_IN_X_PATH,
  safeNext,
  signInError,
  signInPage,
  signInWithX,
  whoIs,
} from "@reply-guy/auth";
import {
  type NotifyPayload,
  REPLIED_EFFECT,
  type RepliedPayload,
  registry,
} from "@reply-guy/producers";
import { sendPush } from "@reply-guy/tool-push";
import {
  oAuthDiscoveryMetadata,
  oAuthProtectedResourceMetadata,
} from "better-auth/plugins";
import { servicesFor } from "./services.ts";

// reply-guy on Cloudflare: routing and wiring only. The web dashboard is static assets (see
// wrangler.jsonc). Better Auth answers /api/auth/* and the OAuth discovery documents; every other
// API call asks whoIs() first (API key, MCP token or the dashboard's session cookie), then goes to
// the JSON or MCP surface with a user id. The queue runs steps. Every 15 minutes the scheduler pulls
// every space that watches accounts, as the system: it is just another caller of trigger(). A pull
// that brings new posts ends in one `notify` effect, which this worker delivers by Web Push.

export interface Env {
  DB: D1Database;
  STEPS: Queue<StepMessage>;
  BETTER_AUTH_SECRET: string;
  /** X's app-only bearer token; without it, reads from X fail and say so. */
  X_BEARER_TOKEN?: string;
  /** The X app's OAuth 2.0 client, for Sign in with X; without it, nobody can sign in. */
  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;
  /** Vercel AI Gateway, for Jev's triage; without it, judging fails and says so. */
  AI_GATEWAY_API_KEY?: string;
  /** Web Push (VAPID) keys, base64url; without them, notifications fail and say so. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** How a push service reaches us: the site's URL (never a person's address). */
  VAPID_SUBJECT: string;
  /** The site's public origin, for Better Auth outside a request (the queue, the scheduler). */
  SITE_URL: string;
}

const SCHEDULE = { kind: "system", id: "schedule" } as const;
/** What your own posts on X set off: a reply found there. */
const FROM_X = { kind: "system", id: "x" } as const;

function engineFor(env: Env) {
  const engine = new Engine({
    registry,
    store: d1Store(env.DB).store,
    sink: queueSink(env.STEPS),
    services: servicesFor(env, authFor(env, env.SITE_URL)),
    effects: {
      // A reply of yours found on X marks the post it answers as replied, as the button does.
      [REPLIED_EFFECT]: async (intent, { spaceId }) => {
        const { postId } = intent.payload as RepliedPayload;
        await engine.trigger(
          spaceId,
          input("outcome.record", { postId, action: "replied" }, FROM_X),
        );
      },
      // One notification per pull with new posts, to every browser of the space. A browser that is
      // gone (404, 410) is dropped; when none was reached, the effect fails and is tried again.
      notify: async (intent, { spaceId }) => {
        if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY)
          throw new Error(
            "No VAPID keys: set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY",
          );
        const sent = await sendPush(intent.payload as NotifyPayload, {
          vapid: {
            publicKey: env.VAPID_PUBLIC_KEY,
            privateKey: env.VAPID_PRIVATE_KEY,
            subject: env.VAPID_SUBJECT,
          },
        });
        for (const endpoint of sent.gone)
          await engine.trigger(
            spaceId,
            input("push.subscribe", { endpoint, subscribed: false }, SCHEDULE),
          );
        if (sent.delivered === 0 && sent.failed.length > 0)
          throw new Error(`No browser reached: ${sent.failed.join(", ")}`);
      },
    },
  });
  return engine;
}

/** Every user space that watches accounts reads what is new, as the scheduler. */
async function pullEverySpace(env: Env): Promise<void> {
  const engine = engineFor(env);
  for (const space of await d1Store(env.DB).store.spaces()) {
    if (!space.startsWith("user:")) continue;
    try {
      await engine.recover(space);
      await pullSpace(engine, space, SCHEDULE);
    } catch (e) {
      // One space's trouble must not stop the others.
      console.error(`scheduled pull of ${space} failed`, e);
    }
  }
}

function authFor(env: Env, origin: string) {
  return createAuth({
    database: kyselyDatabase(d1Store(env.DB).kysely),
    secret: env.BETTER_AUTH_SECRET,
    baseURL: origin,
    ...(env.X_CLIENT_ID && env.X_CLIENT_SECRET
      ? { x: { clientId: env.X_CLIENT_ID, clientSecret: env.X_CLIENT_SECRET } }
      : {}),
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
    // The key browsers subscribe with: public by design.
    if (request.method === "GET" && pathname === "/push-key")
      return env.VAPID_PUBLIC_KEY
        ? Response.json({ publicKey: env.VAPID_PUBLIC_KEY })
        : Response.json(
            { error: "Notifications are not set up" },
            { status: 404 },
          );

    const auth = authFor(env, new URL(request.url).origin);
    if (
      pathname === `${AUTH_BASE_PATH}` ||
      pathname.startsWith(`${AUTH_BASE_PATH}/`)
    )
      return auth.handler(request);
    if (pathname === "/.well-known/oauth-authorization-server")
      return oAuthDiscoveryMetadata(auth)(request);
    if (pathname === "/.well-known/oauth-protected-resource")
      return oAuthProtectedResourceMetadata(auth)(request);
    if (request.method === "GET" && pathname === SIGN_IN_X_PATH) {
      if (!env.X_CLIENT_ID || !env.X_CLIENT_SECRET)
        return Response.redirect(
          new URL(
            `${SIGN_IN_PATH}?error=x_unavailable`,
            request.url,
          ).toString(),
          302,
        );
      const next = safeNext(new URL(request.url).searchParams.get("next"));
      return signInWithX(auth, request, next);
    }
    if (request.method === "GET" && pathname === SIGN_IN_PATH) {
      const params = new URL(request.url).searchParams;
      const next = safeNext(params.get("next"));
      const error = signInError(params.get("error"));
      return new Response(
        signInPage({
          action: SIGN_IN_X_PATH,
          ...(next ? { next } : {}),
          ...(error ? { error } : {}),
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

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(pullEverySpace(env));
  },
} satisfies ExportedHandler<Env, StepMessage>;
