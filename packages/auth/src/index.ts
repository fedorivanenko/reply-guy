import { apiKey } from "@better-auth/api-key";
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { mcp } from "better-auth/plugins";
import type { Kysely } from "kysely";

// Who is calling. Better Auth on the same database as everything else: email and password with no
// self sign-up (accounts are created by the operator), API keys for scripts, the MCP OAuth flow for
// MCP clients, which sends a person to the sign-in page once, and a session cookie for the web
// dashboard, set on the same page. Nothing here knows the engine.

/** Where the MCP OAuth flow sends a person to sign in. */
export const SIGN_IN_PATH = "/sign-in";
/** Where Better Auth's own endpoints live. */
export const AUTH_BASE_PATH = "/api/auth";

export interface AuthConfig {
  /** Better Auth's options take any database it supports; the worker passes its Kysely on D1. */
  database: BetterAuthOptions["database"];
  secret: string;
  /** The worker's public origin: https://reply-guy.example.workers.dev */
  baseURL: string;
}

/** Better Auth's options for reply-guy; the schema generator uses them too. */
export function authOptions(config: AuthConfig) {
  return {
    secret: config.secret,
    baseURL: config.baseURL,
    basePath: AUTH_BASE_PATH,
    database: config.database,
    emailAndPassword: { enabled: true, disableSignUp: true },
    plugins: [
      // Better Auth's per-key limiter is off: by default it allows 10 requests a day, copied onto
      // each key when it is made, and its window resets only after a whole window without a
      // request, so a key in steady use stays blocked whatever the limit. Turning it off here
      // covers keys already made too.
      apiKey({ rateLimit: { enabled: false } }),
      mcp({ loginPage: SIGN_IN_PATH }),
    ],
  } satisfies BetterAuthOptions;
}

export function createAuth(config: AuthConfig) {
  return betterAuth(authOptions(config));
}

export type Auth = ReturnType<typeof createAuth>;

/** A Kysely instance as Better Auth's database. */
export const kyselyDatabase = (
  db: Kysely<any>,
): BetterAuthOptions["database"] => ({
  db,
  type: "sqlite",
});

/**
 * The caller: from an API key in `x-api-key`, an MCP OAuth token, or the dashboard's session cookie;
 * null when none checks out. A cookie counts only on a request from the worker's own origin: a page
 * elsewhere cannot make the browser spend it.
 */
export async function whoIs(
  auth: Auth,
  request: Request,
): Promise<{ userId: string } | null> {
  const key = request.headers.get("x-api-key");
  if (key) {
    const result = await auth.api.verifyApiKey({ body: { key } });
    // A key belongs to a user by default (`references: "user"`), so its reference is the user id.
    return result.valid && result.key
      ? { userId: result.key.referenceId }
      : null;
  }
  if (request.headers.get("authorization")?.startsWith("Bearer ")) {
    const token = await auth.api.getMcpSession({ headers: request.headers });
    return token ? { userId: token.userId } : null;
  }
  if (request.headers.get("cookie")) {
    if (request.headers.get("origin") !== new URL(request.url).origin)
      return null;
    const session = await auth.api.getSession({ headers: request.headers });
    return session ? { userId: session.user.id } : null;
  }
  return null;
}

/** A path on this site to go to after signing in; anything else (another site) is refused. */
export function safeNext(next: string | null): string | null {
  return next?.startsWith("/") && !next.startsWith("//") ? next : null;
}

export { signInPage } from "./sign-in.ts";
