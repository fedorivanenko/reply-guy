import { defineRegistry } from "@kbs/core";
import { KINDS } from "@reply-guy/facts";
import { skillCalibrate } from "./calibrate.ts";
import { inbox } from "./inbox.ts";
import { interestSet, labelRecord, outcomeRecord, watchSet } from "./inputs.ts";
import { answerMatch, mentionsRead } from "./mentions.ts";
import { mineRead } from "./mine.ts";
import { pushNotify, pushSubscribe } from "./push.ts";
import type { Services } from "./services.ts";
import { creditsRead, judgingTally } from "./spend.ts";
import { timelineRead } from "./timeline.ts";
import { postTriage } from "./triage.ts";

export { skillCalibrate } from "./calibrate.ts";
export { inbox } from "./inbox.ts";
export {
  interestSet,
  labelRecord,
  outcomeRecord,
  watchSet,
} from "./inputs.ts";
export {
  ANNOUNCE_HOURS,
  announceAnswer,
  answerMatch,
  mentionsRead,
} from "./mentions.ts";
export { mineRead, REPLIED_EFFECT, type RepliedPayload } from "./mine.ts";
export * from "./push.ts";
export * from "./services.ts";
export * from "./skill.ts";
export { addUsage, creditsRead, judgingTally } from "./spend.ts";
export {
  newerId,
  PROFILE_DAYS,
  READ_MAX,
  timelineRead,
  upgradePost,
} from "./timeline.ts";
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
    skillCalibrate,
    pushSubscribe,
    pushNotify,
    mineRead,
    mentionsRead,
    answerMatch,
    judgingTally,
    creditsRead,
  ],
  builders: {
    timeline: {
      producer: timelineRead.name,
      input: (accountId) => ({ accountId }),
    },
    verdict: { producer: postTriage.name, input: (postId) => ({ postId }) },
    mine: { producer: mineRead.name, input: () => ({}) },
    mentions: { producer: mentionsRead.name, input: () => ({}) },
    credits: { producer: creditsRead.name, input: () => ({}) },
  },
});
