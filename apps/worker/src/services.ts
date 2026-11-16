import type { Services, XReader } from "@reply-guy/producers";
import { keywordTriage } from "@reply-guy/tool-model";
import { xReader } from "@reply-guy/tool-x";

// What producers reach the outside world through. X is read with the app's bearer token
// (X_BEARER_TOKEN: .dev.vars locally, `wrangler secret put` when deployed); without one, every read
// fails and says so, so a job that needed X ends with a reason, not a mystery. Triage is the v0
// keyword stand-in.

const NO_TOKEN = {
  ok: false as const,
  reason: "No X bearer token: set X_BEARER_TOKEN",
  later: false,
  retryAfterSeconds: null,
};

const noX: XReader = {
  findAccount: async () => NO_TOKEN,
  recentPosts: async () => NO_TOKEN,
};

export function servicesFor(env: { X_BEARER_TOKEN?: string }): Services {
  return {
    x: env.X_BEARER_TOKEN ? xReader({ bearerToken: env.X_BEARER_TOKEN }) : noX,
    triage: keywordTriage,
  };
}
