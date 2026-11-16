import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { getMigrations } from "better-auth/db/migration";
import { authOptions, createAuth, signInPage, whoIs } from "./index.ts";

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

describe("sign-in page", () => {
  it("posts to the given action and escapes what it shows", () => {
    const html = signInPage({
      action: "/api/auth/sign-in/email",
      error: "<b>wrong</b>",
    });
    assert.match(html, /action="\/api\/auth\/sign-in\/email"/);
    assert.match(html, /&lt;b&gt;wrong&lt;\/b&gt;/);
  });
});
