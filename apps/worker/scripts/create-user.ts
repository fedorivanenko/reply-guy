// Creates an account (there is no self sign-up) and its first API key, in the local D1 that
// `wrangler dev` uses, or with --remote in the deployed one:
//   pnpm user:create --email you@example.com --password '…' [--name You] [--remote]
// Better Auth itself hashes the password and writes the rows, so they match what sign-in expects.
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import type { D1Database } from "@cloudflare/workers-types";
import { d1Store } from "@kbs/cloudflare";
import { createAuth, kyselyDatabase } from "@reply-guy/auth";
import { getPlatformProxy } from "wrangler";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    password: { type: "string" },
    name: { type: "string" },
    remote: { type: "boolean", default: false },
  },
});
if (!values.email || !values.password) {
  console.error(
    "Usage: pnpm user:create --email you@example.com --password '…' [--name You] [--remote]",
  );
  process.exit(1);
}

// The remote database is reached as the account in .env (CLOUDFLARE_API_TOKEN), as the wrangler CLI
// does in this folder; a plain Node script has to load that file itself.
if (values.remote && existsSync(".env")) process.loadEnvFile(".env");

const proxy = await getPlatformProxy<{
  DB: D1Database;
  BETTER_AUTH_SECRET?: string;
}>({
  configPath: "wrangler.jsonc",
  ...(values.remote ? { environment: "remote" } : {}),
});
try {
  const auth = createAuth({
    database: kyselyDatabase(d1Store(proxy.env.DB).kysely),
    // Not used for passwords or API keys (both hashed without it), but Better Auth wants one.
    secret:
      proxy.env.BETTER_AUTH_SECRET ??
      "user-create-only-placeholder-secret-0000",
    baseURL: "http://localhost",
  });
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.createUser({
    email: values.email.toLowerCase(),
    name: values.name ?? values.email,
    emailVerified: true,
  });
  await ctx.internalAdapter.linkAccount({
    userId: user.id,
    providerId: "credential",
    accountId: user.id,
    password: await ctx.password.hash(values.password),
  });
  const key = await auth.api.createApiKey({
    body: { userId: user.id, name: "first key" },
  });
  console.log(
    `Created ${user.email} (${user.id}) in the ${values.remote ? "deployed" : "local"} database.`,
  );
  console.log(`API key (shown once; send it as x-api-key): ${key.key}`);
} finally {
  await proxy.dispose();
}
