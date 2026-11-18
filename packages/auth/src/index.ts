import { apiKey } from "@better-auth/api-key";
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { mcp } from "better-auth/plugins";
import type { Kysely } from "kysely";

// Who is calling. Better Auth on the same database as everything else: Sign in with X with no self
// sign-up (the operator creates each user with their X account linked in advance), API keys for
// scripts, the MCP OAuth flow for MCP clients, which sends a person to the sign-in page once, and a
// session cookie for the web dashboard, set by the same sign-in. Signing in with X also keeps the
// user's X token, encrypted, so reply-guy can read X as them (xTokenFor). Nothing here knows the
// engine.

/** Where the MCP OAuth flow sends a person to sign in. */
export const SIGN_IN_PATH = "/sign-in";
/** Where the sign-in page's button goes: on to X, then back through Better Auth's callback. */
export const SIGN_IN_X_PATH = "/sign-in/x";
/** Where Better Auth's own endpoints live. */
export const AUTH_BASE_PATH = "/api/auth";
/** Better Auth's name for X, kept from when X was Twitter: the account rows carry it. */
export const X_PROVIDER = "twitter";
/**
 * What reply-guy asks X for: who you are, your posts and mentions, and a refresh token so it can go
 * on reading after the 2-hour access token expires. Not your email (Better Auth's default).
 */
export const X_SCOPES = ["users.read", "tweet.read", "offline.access"];

export interface AuthConfig {
  /** Better Auth's options take any database it supports; the worker passes its Kysely on D1. */
  database: BetterAuthOptions["database"];
  secret: string;
  /** The worker's public origin: https://reply-guy.example.workers.dev */
  baseURL: string;
  /** The X app's OAuth 2.0 client; without it, nobody can sign in (API keys still work). */
  x?: { clientId: string; clientSecret: string };
}

/** Better Auth's options for reply-guy; the schema generator uses them too. */
export function authOptions(config: AuthConfig) {
  return {
    secret: config.secret,
    baseURL: config.baseURL,
    basePath: AUTH_BASE_PATH,
    database: config.database,
    socialProviders: {
      twitter: {
        // Without a client the provider is still declared, so the schema and the tokens' handling
        // stay the same; signing in then fails at X, and the page says it is not set up.
        clientId: config.x?.clientId ?? "",
        clientSecret: config.x?.clientSecret ?? "",
        disableDefaultScope: true,
        scope: X_SCOPES,
        // Only X accounts the operator linked to a user may sign in: no account is ever made here.
        disableSignUp: true,
      },
    },
    account: {
      // X tokens are kept encrypted with the auth secret.
      encryptOAuthTokens: true,
      // A user is found by their X account id alone, never matched by email.
      accountLinking: { enabled: false },
    },
    // A refused or failed sign-in comes back to the sign-in page, which says why.
    onAPIError: { errorURL: `${config.baseURL}${SIGN_IN_PATH}` },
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

/**
 * The sign-in button: asks Better Auth for X's authorization URL and sends the browser there. It
 * carries the request's cookies, so a pending MCP OAuth request resumes once X sends you back, and
 * passes on the cookie Better Auth sets to check X's answer.
 */
export async function signInWithX(
  auth: Auth,
  request: Request,
  next: string | null,
): Promise<Response> {
  const back = next ?? "/";
  const res = await auth.api.signInSocial({
    body: {
      provider: X_PROVIDER,
      callbackURL: back,
      errorCallbackURL: next
        ? `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`
        : SIGN_IN_PATH,
    },
    headers: request.headers,
    asResponse: true,
  });
  const body = (await res.json().catch(() => null)) as { url?: string } | null;
  if (!res.ok || !body?.url)
    return Response.redirect(
      new URL(`${SIGN_IN_PATH}?error=x_unavailable`, request.url).toString(),
      302,
    );
  const headers = new Headers({ location: body.url });
  for (const cookie of res.headers.getSetCookie())
    headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

/** Why a sign-in came back, in words, from the `error` Better Auth puts on the sign-in page. */
export function signInError(code: string | null): string | undefined {
  if (!code) return undefined;
  if (code === "signup_disabled")
    return "That X account has no reply-guy account. Ask the operator to add it.";
  if (code === "x_unavailable") return "Sign in with X is not set up here.";
  if (code === "access_denied") return "X sign-in was cancelled.";
  return "Sign-in with X failed. Try again.";
}

/** A user's X access token, and their X account id, as X issued them when they signed in. */
export type XToken =
  | { ok: true; token: string; accountId: string }
  | { ok: false; reason: string };

/**
 * A user's X token, refreshed when it has expired. X's refresh tokens work once: when two callers
 * refresh at the same time, one of them is refused, but the other has stored a fresh token by then,
 * so a refusal is tried once more and reads that one.
 */
export async function xTokenFor(auth: Auth, userId: string): Promise<XToken> {
  const ctx = await auth.$context;
  const account = (await ctx.internalAdapter.findAccounts(userId)).find(
    (a) => a.providerId === X_PROVIDER,
  );
  if (!account) return { ok: false, reason: "No X account: sign in with X" };
  for (let attempt = 0; ; attempt++) {
    try {
      const got = await auth.api.getAccessToken({
        body: { providerId: X_PROVIDER, userId },
      });
      if (got.accessToken)
        return {
          ok: true,
          token: got.accessToken,
          accountId: account.accountId,
        };
      return { ok: false, reason: "X is disconnected: sign in with X again" };
    } catch {
      if (attempt >= 1)
        return { ok: false, reason: "X is disconnected: sign in with X again" };
    }
  }
}

/** A path on this site to go to after signing in; anything else (another site) is refused. */
export function safeNext(next: string | null): string | null {
  return next?.startsWith("/") && !next.startsWith("//") ? next : null;
}

export { signInPage } from "./sign-in.ts";
