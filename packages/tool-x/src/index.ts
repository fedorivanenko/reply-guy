import type { Reply, ReplyPublisher } from "@reply-guy/core";

export interface XToolConfig {
  bearerToken: string;
}

export class XTool implements ReplyPublisher {
  constructor(private readonly config: XToolConfig) {}

  async publish(reply: Reply): Promise<{ id: string }> {
    // Dummy implementation. Replace with a call to the X API.
    console.log("Publishing X reply", {
      bearerTokenConfigured: this.config.bearerToken.length > 0,
      reply,
    });

    return { id: `dummy-${reply.inReplyToId}` };
  }
}
