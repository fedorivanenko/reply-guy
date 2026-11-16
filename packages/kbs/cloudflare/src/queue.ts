import type { MessageBatch, Queue } from "@cloudflare/workers-types";
import type { StepSink } from "@kbs/engine";

// kbs steps on Cloudflare Queues. The queue only delivers: a message names a step, and the step's row
// in the store is the truth. Retries, backoff and giving up are counted on that row by the engine,
// so a consumer acks every message it handled, whatever the step's outcome.

/** What a queue message carries: which step to run, nothing else. */
export interface StepMessage {
  spaceId: string;
  stepId: string;
}

/** Queues accept delays up to 12 hours. */
const MAX_DELAY_SECONDS = 12 * 60 * 60;

/** A StepSink that sends to a Cloudflare Queue. */
export function queueSink(queue: Queue<StepMessage>): StepSink {
  return {
    async send(ref, options) {
      const delay = options?.delaySeconds;
      await queue.send(
        { spaceId: ref.spaceId, stepId: ref.stepId },
        delay
          ? { delaySeconds: Math.min(Math.ceil(delay), MAX_DELAY_SECONDS) }
          : undefined,
      );
    },
  };
}

/**
 * Runs each message's step. A step that failed is the engine's business and is acked; only a throw
 * from the engine itself (the database unreachable) leaves the message to be delivered again.
 */
export async function consumeSteps(
  engine: { runStep(stepId: string): Promise<void> },
  batch: MessageBatch<StepMessage>,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await engine.runStep(message.body.stepId);
      message.ack();
    } catch (e) {
      console.error("kbs: step could not be run", message.body, e);
      message.retry({ delaySeconds: 30 });
    }
  }
}
