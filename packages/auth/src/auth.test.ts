import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import { getMigrations } from "better-auth/db/migration";
import {
  authOptions,
  createAuth,
  safeNext,
  signInError,
  signInPage,
  signInWithX,
  whoIs,
  X_PROVIDER,
  xTokenFor,
} from "./index.ts";

// Better Auth over an in-memory SQLite. whoIs(): API keys and session cookies in, user ids out.
// Sign in with X end to end against a fake X (its token endpoint and /2/users/me): who may sign in,
// what X is asked for, where the tokens go. The MCP OAuth resume after X is checked on the worker.

const X_ID = "777";

async function setup() {
  const db = new DatabaseSync(":memory:");
  const config = {
    database: db,
    secret: "test-secret-that-is-long-enough-0123456789",
    baseURL: "http://localhost",
    x: { clientId: "client-id", clientSecret: "client-secret" },
  };
  await (await getMigrations(authOptions(config))).runMigrations();
  const auth = createAuth(config);
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.createUser({
    email: `x-${X_ID}@users.reply-guy.invalid`,
    name: "A",
    emailVerified: false,
  });
  const { key } = await auth.api.createApiKey({ body: { userId: user.id } });
  // Linked in advance, as `pnpm user:create --x` does: no tokens until the first sign-in.
  await ctx.internalAdapter.linkAccount({
    userId: user.id,
    providerId: X_PROVIDER,
    accountId: X_ID,
  });
  return { auth, user, key, db };
}

type Auth = Awaited<ReturnType<typeof setup>>["auth"];

// A fake X: the token endpoint (code and refresh grants) and /2/users/me, as whoever `me` says.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
function fakeX(me: { id: string; username: string }) {
  const calls: { url: string; body: string }[] = [];
  let issued = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const body =
      input instanceof Request
        ? await input.clone().text()
        : String(init?.body ?? "");
    calls.push({ url, body });
    if (url.startsWith("https://api.x.com/2/oauth2/token")) {
      issued++;
      return Response.json({
        token_type: "bearer",
        access_token: `access-${issued}`,
        refresh_token: `refresh-${issued}`,
        expires_in: 7200,
        scope: "users.read tweet.read offline.access",
      });
    }
    if (url.includes("/2/users/me?user.fields=confirmed_email"))
      return Response.json({ title: "Forbidden" }, { status: 403 });
    if (url.startsWith("https://api.x.com/2/users/me"))
      return Response.json({
        data: { id: me.id, name: "Someone", username: me.username },
      });
    return realFetch(input, init);
  }) as typeof fetch;
  return calls;
}

const cookiesOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

/** Press Sign in with X, then come back from X with a code, as the browser would. */
async function signInThroughX(auth: Auth, next: string | null) {
  const start = await signInWithX(
    auth,
    new Request(
      `http://localhost/sign-in/x${next ? `?next=${encodeURIComponent(next)}` : ""}`,
    ),
    next,
  );
  const toX = new URL(start.headers.get("location") ?? "");
  const state = toX.searchParams.get("state") ?? "";
  const back = await auth.handler(
    new Request(
      `http://localhost/api/auth/callback/twitter?code=the-code&state=${encodeURIComponent(state)}`,
      { headers: { cookie: cookiesOf(start) } },
    ),
  );
  return { start, toX, back, cookie: cookiesOf(back) };
}

const request = (headers: Record<string, string>) =>
  new Request("http://localhost/api/inbox", { method: "POST", headers });

describe("Sign in with X", () => {
  it("sends you to X for users.read, tweet.read and offline.access only, with PKCE", async () => {
    const { auth } = await setup();
    fakeX({ id: X_ID, username: "fedor" });
    const res = await signInWithX(
      auth,
      new Request("http://localhost/sign-in/x"),
      null,
    );
    assert.equal(res.status, 302);
    const toX = new URL(res.headers.get("location") ?? "");
    assert.equal(toX.origin + toX.pathname, "https://x.com/i/oauth2/authorize");
    assert.equal(
      toX.searchParams.get("scope"),
      "users.read tweet.read offline.access",
    );
    assert.equal(toX.searchParams.get("code_challenge_method"), "S256");
    assert.equal(toX.searchParams.get("client_id"), "client-id");
    assert.ok(res.headers.getSetCookie().length > 0, "a cookie to check X");
  });

  it("signs in a user whose X account was linked, keeps the tokens encrypted, and goes to next", async () => {
    const { auth, user, db } = await setup();
    fakeX({ id: X_ID, username: "fedor" });
    const { back, cookie } = await signInThroughX(auth, "/accounts");
    assert.equal(back.status, 302);
    assert.equal(
      new URL(back.headers.get("location") ?? "", "http://localhost").pathname,
      "/accounts",
    );
    assert.deepEqual(
      await whoIs(auth, request({ cookie, origin: "http://localhost" })),
      { userId: user.id },
    );
    const row = db
      .prepare(
        `select "accessToken", "refreshToken" from "account" where "providerId" = ?`,
      )
      .get(X_PROVIDER) as { accessToken: string; refreshToken: string };
    assert.ok(row.accessToken && row.accessToken !== "access-1", "encrypted");
    assert.ok(
      row.refreshToken && row.refreshToken !== "refresh-1",
      "encrypted",
    );
  });

  it("refuses an X account nobody linked, and makes no user", async () => {
    const { auth, db } = await setup();
    fakeX({ id: "999", username: "stranger" });
    const { back, cookie } = await signInThroughX(auth, null);
    const to = new URL(back.headers.get("location") ?? "", "http://localhost");
    assert.equal(to.pathname, "/sign-in");
    assert.equal(to.searchParams.get("error"), "signup_disabled");
    assert.doesNotMatch(cookie, /session_token/);
    const users = db.prepare(`select count(*) as n from "user"`).get() as {
      n: number;
    };
    assert.equal(users.n, 1);
  });

  it("says in words why a sign-in came back", () => {
    assert.match(signInError("signup_disabled") ?? "", /no reply-guy account/);
    assert.match(signInError("anything") ?? "", /failed/);
    assert.equal(signInError(null), undefined);
  });
});

describe("xTokenFor", () => {
  it("gives the token X issued at sign-in, and the X account id", async () => {
    const { auth, user } = await setup();
    fakeX({ id: X_ID, username: "fedor" });
    await signInThroughX(auth, null);
    assert.deepEqual(await xTokenFor(auth, user.id), {
      ok: true,
      token: "access-1",
      accountId: X_ID,
    });
  });

  it("refreshes an expired token, once, and keeps the new one", async () => {
    const { auth, user, db } = await setup();
    const calls = fakeX({ id: X_ID, username: "fedor" });
    await signInThroughX(auth, null);
    db.prepare(
      `update "account" set "accessTokenExpiresAt" = ? where "providerId" = ?`,
    ).run(new Date(Date.now() - 60_000).toISOString(), X_PROVIDER);
    const got = await xTokenFor(auth, user.id);
    assert.deepEqual(got, { ok: true, token: "access-2", accountId: X_ID });
    assert.deepEqual(await xTokenFor(auth, user.id), got);
    const refreshes = calls.filter((c) =>
      c.body.includes("grant_type=refresh_token"),
    );
    assert.equal(refreshes.length, 1);
    assert.match(refreshes[0]?.body ?? "", /refresh_token=refresh-1/);
  });

  it("says to sign in when there is no X account, or no token yet", async () => {
    const { auth, user } = await setup();
    assert.equal((await xTokenFor(auth, "no-such-user")).ok, false);
    assert.equal((await xTokenFor(auth, user.id)).ok, false);
  });
});

describe("whoIs", () => {
  it("knows the owner of an API key", async () => {
    const { auth, user, key } = await setup();
    assert.deepEqual(await whoIs(auth, request({ "x-api-key": key })), {
      userId: user.id,
    });
  });

  it("lets a key through as often as it is used: no daily cap", async () => {
    const { auth, key, user } = await setup();
    for (let i = 0; i < 25; i++)
      assert.deepEqual(await whoIs(auth, request({ "x-api-key": key })), {
        userId: user.id,
      });
  });

  it("is no one for a wrong key, a bad token, or nothing", async () => {
    const { auth } = await setup();
    assert.equal(await whoIs(auth, request({ "x-api-key": "nope" })), null);
    assert.equal(
      await whoIs(auth, request({ authorization: "Bearer nope" })),
      null,
    );
    assert.equal(await whoIs(auth, request({})), null);
  });
});

describe("whoIs with the dashboard's session cookie", () => {
  async function signedIn() {
    const t = await setup();
    fakeX({ id: X_ID, username: "fedor" });
    const { cookie } = await signInThroughX(t.auth, null);
    return { ...t, cookie };
  }

  it("knows who holds the cookie, from the worker's own origin", async () => {
    const { auth, user, cookie } = await signedIn();
    assert.deepEqual(
      await whoIs(auth, request({ cookie, origin: "http://localhost" })),
      { userId: user.id },
    );
  });

  it("ignores the cookie from another origin, or with no origin", async () => {
    const { auth, cookie } = await signedIn();
    assert.equal(
      await whoIs(auth, request({ cookie, origin: "https://evil.example" })),
      null,
    );
    assert.equal(await whoIs(auth, request({ cookie })), null);
  });

  it("goes only to a path on this site after signing in", () => {
    assert.equal(safeNext("/accounts"), "/accounts");
    assert.equal(safeNext("//evil.example"), null);
    assert.equal(safeNext("https://evil.example"), null);
    assert.equal(safeNext(null), null);
  });
});

describe("sign-in page", () => {
  it("is one button to X, carrying next", () => {
    const html = signInPage({ action: "/sign-in/x", next: "/accounts" });
    assert.match(html, /href="\/sign-in\/x\?next=%2Faccounts"/);
    assert.match(html, /Sign in with X/);
    assert.match(html, /see your inbox/);
    assert.doesNotMatch(html, /password/i);
  });

  it("for MCP OAuth: no next", () => {
    const html = signInPage({ action: "/sign-in/x" });
    assert.match(html, /href="\/sign-in\/x"/);
    assert.match(html, /An app is asking/);
  });

  it("escapes what it shows", () => {
    const html = signInPage({ action: "/sign-in/x", error: "<b>wrong</b>" });
    assert.match(html, /&lt;b&gt;wrong&lt;\/b&gt;/);
  });
});
