import type { Services } from "@reply-guy/producers";

// Stand-ins for the outside world until the X reader and the triage model are designed and built.
// They fail on purpose and say why, so a job that needed them ends with a reason, not a mystery.

const NOT_BUILT = "not built yet: its design is pending";

export const notBuiltYet: Services = {
  x: {
    findAccount: async () => ({
      ok: false,
      reason: `X reader ${NOT_BUILT}`,
      later: false,
      retryAfterSeconds: null,
    }),
    recentPosts: async () => ({
      ok: false,
      reason: `X reader ${NOT_BUILT}`,
      later: false,
      retryAfterSeconds: null,
    }),
  },
  triage: {
    judge: async () => {
      throw new Error(`Triage ${NOT_BUILT}`);
    },
  },
};
