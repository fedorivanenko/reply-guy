import { defineRegistry } from "@kbs/core";
import { KINDS } from "@reply-guy/facts";
import { inbox } from "./inbox.ts";
import { interestSet, labelRecord, outcomeRecord, watchSet } from "./inputs.ts";
import type { Services } from "./services.ts";
import { timelineRead } from "./timeline.ts";
import { postTriage } from "./triage.ts";

export { inbox } from "./inbox.ts";
export {
  interestSet,
  labelRecord,
  outcomeRecord,
  watchSet,
} from "./inputs.ts";
export * from "./services.ts";
export { newerId, READ_MAX, timelineRead, upgradePost } from "./timeline.ts";
export { KIND_WHY, postTriage } from "./triage.ts";

/** Every kind and producer reply-guy has, and how the engine builds a missing fact. */
export const registry = defineRegistry<Services>({
  kinds: KINDS,
  producers: [
    watchSet,
    interestSet,
    outcomeRecord,
    labelRecord,
    timelineRead,
    postTriage,
    inbox,
  ],
  builders: {
    timeline: {
      producer: timelineRead.name,
      input: (accountId) => ({ accountId }),
    },
    verdict: { producer: postTriage.name, input: (postId) => ({ postId }) },
  },
});
