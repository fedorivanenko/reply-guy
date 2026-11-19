import { type Auth, xTokenFor } from "@reply-guy/auth";
import type { MyX, Services, XReader } from "@reply-guy/producers";
import {
  gatewayCredits,
  jevTriage,
  unconfiguredTriage,
} from "@reply-guy/tool-model";
import {
  myMentionsReader,
  myPostsReader,
  xCredits,
  xReader,
} from "@reply-guy/tool-x";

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

/**
 * Your own posts and your mentions, read as you: the space user:<id> is that user, whose X token
 * Sign in with X keeps (refreshed when it expires). Without one, the read fails and says to sign in
 * with X.
 */
function myX(auth: Auth): MyX {
  const asYou =
    (read: ReturnType<typeof myPostsReader>): MyX["posts"] =>
    async ({ spaceId, sinceId, startTime }) => {
      if (!spaceId.startsWith("user:"))
        return { ...NO_TOKEN, reason: `${spaceId} is no user's space` };
      const token = await xTokenFor(auth, spaceId.slice("user:".length));
      if (!token.ok) return { ...NO_TOKEN, reason: token.reason };
      const posts = await read({
        token: token.token,
        accountId: token.accountId,
        sinceId,
        startTime,
      });
      return posts.ok
        ? {
            ok: true,
            value: { accountId: token.accountId, posts: posts.value },
          }
        : posts;
    };
  return {
    posts: asYou(myPostsReader({})),
    mentions: asYou(myMentionsReader({})),
  };
}

export function servicesFor(
  env: {
    X_BEARER_TOKEN?: string;
    AI_GATEWAY_API_KEY?: string;
  },
  auth: Auth,
): Services {
  return {
    x: env.X_BEARER_TOKEN ? xReader({ bearerToken: env.X_BEARER_TOKEN }) : noX,
    me: myX(auth),
    triage: env.AI_GATEWAY_API_KEY
      ? jevTriage({ apiKey: env.AI_GATEWAY_API_KEY })
      : unconfiguredTriage("No AI Gateway key: set AI_GATEWAY_API_KEY"),
    credits: {
      x: env.X_BEARER_TOKEN
        ? xCredits({ bearerToken: env.X_BEARER_TOKEN })
        : async () => NO_TOKEN,
      ai: env.AI_GATEWAY_API_KEY
        ? gatewayCredits({ apiKey: env.AI_GATEWAY_API_KEY })
        : async () => ({
            ...NO_TOKEN,
            reason: "No AI Gateway key: set AI_GATEWAY_API_KEY",
          }),
    },
  };
}
