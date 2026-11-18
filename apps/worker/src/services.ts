import type { Services, XReader } from "@reply-guy/producers";
import { jevTriage, unconfiguredTriage } from "@reply-guy/tool-model";
import { xReader } from "@reply-guy/tool-x";

// What producers reach the outside world through. X is read with the app's bearer token
// (X_BEARER_TOKEN); posts are judged by Jev through Vercel AI Gateway (AI_GATEWAY_API_KEY). Both are
// .dev.vars locally and `wrangler secret put` when deployed. Without one, every call that needs it
// fails and says so, so a job ends with a reason, not a mystery.

const NO_TOKEN = {
  ok: false as const,
  reason: "No X bearer token: set X_BEARER_TOKEN",
  later: false,
  retryAfterSeconds: null,
};

const noX: XReader = {
  findAccount: async () => NO_TOKEN,
  profile: async () => NO_TOKEN,
  recentPosts: async () => NO_TOKEN,
};

export function servicesFor(env: {
  X_BEARER_TOKEN?: string;
  AI_GATEWAY_API_KEY?: string;
}): Services {
  return {
    x: env.X_BEARER_TOKEN ? xReader({ bearerToken: env.X_BEARER_TOKEN }) : noX,
    triage: env.AI_GATEWAY_API_KEY
      ? jevTriage({ apiKey: env.AI_GATEWAY_API_KEY })
      : unconfiguredTriage("No AI Gateway key: set AI_GATEWAY_API_KEY"),
  };
}
