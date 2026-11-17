import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { getMigrations } from "better-auth/db/migration";
import {
  authOptions,
  createAuth,
  safeNext,
  signInPage,
  whoIs,
} from "./index.ts";

// whoIs() on Better Auth over an in-memory SQLite: API keys in, user ids out. The MCP OAuth flow is
// checked end to end against the worker; here only that a bad or missing credential is no one.

async function setup() {
  const config = {
    database: new DatabaseSync(":memory:"),
    secret: "test-secret-that-is-long-enough-0123456789",
    baseURL: "http://localhost",
  };
  await (await getMigrations(authOptions(config))).runMigrations();
  const auth = createAuth(config);
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.createUser({
    email: "a@example.com",
    name: "A",
    emailVerified: true,
  });
  const { key } = await auth.api.createApiKey({ body: { userId: user.id } });
  await ctx.internalAdapter.linkAccount({
    userId: user.id,
    providerId: "credential",
    accountId: user.id,
    password: await ctx.password.hash("a-good-password"),
  });
  return { auth, user, key };
}

const request = (headers: Record<string, string>) =>
  new Request("http://localhost/api/inbox", { method: "POST", headers });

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
    const res = await t.auth.api.signInEmail({
      body: { email: "a@example.com", password: "a-good-password" },
      asResponse: true,
    });
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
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
  it("for the dashboard: posts with a script and goes to next", () => {
    const html = signInPage({ action: "/api/auth/sign-in/email", next: "/" });
    assert.match(html, /location\.assign\("\/"\)/);
    assert.match(html, /see your inbox/);
  });

  it("for MCP OAuth: a plain form, no script", () => {
    const html = signInPage({ action: "/api/auth/sign-in/email" });
    assert.doesNotMatch(html, /<script>/);
  });

  it("posts to the given action and escapes what it shows", () => {
    const html = signInPage({
      action: "/api/auth/sign-in/email",
      error: "<b>wrong</b>",
    });
    assert.match(html, /action="\/api\/auth\/sign-in\/email"/);
    assert.match(html, /&lt;b&gt;wrong&lt;\/b&gt;/);
  });
});
