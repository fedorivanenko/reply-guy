// Makes a user who signs in with X (there is no self sign-up), in the local D1 that `wrangler dev`
// uses, or with --remote in the deployed one:
//   pnpm user:create --x <handle> [--name You] [--remote]
//     a new user, their X account linked in advance, and a first API key
//   pnpm user:create --x <handle> --email you@example.com [--remote]
//     an existing user (an email-and-password account from before Sign in with X) moves to X: the X
//     account is linked to it and its password removed, so its id, and its space, stay the same
// The X handle is looked up with the app's bearer token (X_BEARER_TOKEN from the environment or
// .dev.vars); --x-id <id> skips the lookup. The first sign-in with X fills in the X tokens.
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import type { D1Database } from "@cloudflare/workers-types";
import { d1Store } from "@kbs/cloudflare";
import { createAuth, kyselyDatabase, X_PROVIDER } from "@reply-guy/auth";
import { xReader } from "@reply-guy/tool-x";
import { getPlatformProxy } from "wrangler";

const { values } = parseArgs({
  options: {
    x: { type: "string" },
    "x-id": { type: "string" },
    email: { type: "string" },
    name: { type: "string" },
    remote: { type: "boolean", default: false },
  },
});
if (!values.x) {
  console.error(
    "Usage: pnpm user:create --x <handle> [--x-id <id>] [--email existing@example.com] [--name You] [--remote]",
  );
  process.exit(1);
}
const handle = values.x.replace(/^@/, "");

// The remote database is reached as the account in .env (CLOUDFLARE_API_TOKEN), as the wrangler CLI
// does in this folder; a plain Node script has to load that file itself.
if (values.remote && existsSync(".env")) process.loadEnvFile(".env");

const proxy = await getPlatformProxy<{
  DB: D1Database;
  BETTER_AUTH_SECRET?: string;
  X_BEARER_TOKEN?: string;
}>({
  configPath: "wrangler.jsonc",
  ...(values.remote ? { environment: "remote" } : {}),
});
try {
  const xId =
    values["x-id"] ?? (await lookUp(handle, proxy.env.X_BEARER_TOKEN));
  const auth = createAuth({
    database: kyselyDatabase(d1Store(proxy.env.DB).kysely),
    // Not used for API keys (hashed without it), but Better Auth wants one.
    secret:
      proxy.env.BETTER_AUTH_SECRET ??
      "user-create-only-placeholder-secret-0000",
    baseURL: "http://localhost",
  });
  const ctx = await auth.$context;
  const where = values.remote ? "deployed" : "local";

  const taken = await ctx.internalAdapter.findAccountByProviderId(
    xId,
    X_PROVIDER,
  );
  if (taken) {
    console.error(
      `@${handle} (${xId}) already belongs to user ${taken.userId}.`,
    );
    process.exit(1);
  }

  if (values.email) {
    const found = await ctx.internalAdapter.findUserByEmail(
      values.email.toLowerCase(),
      { includeAccounts: true },
    );
    if (!found) {
      console.error(`No user ${values.email} in the ${where} database.`);
      process.exit(1);
    }
    await ctx.internalAdapter.linkAccount({
      userId: found.user.id,
      providerId: X_PROVIDER,
      accountId: xId,
    });
    for (const a of found.accounts)
      if (a.providerId === "credential")
        await ctx.internalAdapter.deleteAccount(a.id);
    console.log(
      `${found.user.email} (${found.user.id}) now signs in with X as @${handle} (${xId}); its password is gone. Its API keys and its space stay.`,
    );
  } else {
    const user = await ctx.internalAdapter.createUser({
      // Better Auth wants a unique email; reply-guy never uses it, and X is not asked for one.
      email: `x-${xId}@users.reply-guy.invalid`,
      name: values.name ?? handle,
      emailVerified: false,
    });
    await ctx.internalAdapter.linkAccount({
      userId: user.id,
      providerId: X_PROVIDER,
      accountId: xId,
    });
    const key = await auth.api.createApiKey({
      body: { userId: user.id, name: "first key" },
    });
    console.log(
      `Created a user for @${handle} (${xId}), ${user.id}, in the ${where} database. They sign in with X.`,
    );
    console.log(`API key (shown once; send it as x-api-key): ${key.key}`);
  }
} finally {
  await proxy.dispose();
}

async function lookUp(handle: string, envToken?: string): Promise<string> {
  const bearerToken = process.env.X_BEARER_TOKEN ?? envToken;
  if (!bearerToken) {
    console.error(
      "No X_BEARER_TOKEN to look the handle up: set it, or pass --x-id <id>.",
    );
    process.exit(1);
  }
  const found = await xReader({ bearerToken }).findAccount(handle);
  if (!found.ok) {
    console.error(`X: ${found.reason}`);
    process.exit(1);
  }
  if (!found.value) {
    console.error(`No X account @${handle}.`);
    process.exit(1);
  }
  return found.value.accountId;
}
