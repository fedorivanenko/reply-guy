import type { Reply, ReplyPublisher } from "@reply-guy/core";

export interface TwitterApiConfig {
  bearerToken: string;
}

export class TwitterApiConnector implements ReplyPublisher {
  constructor(private readonly config: TwitterApiConfig) {}

  async publish(reply: Reply): Promise<{ id: string }> {
    // Dummy implementation. Replace with a call to the Twitter API.
    console.log("Publishing Twitter reply", {
      bearerTokenConfigured: this.config.bearerToken.length > 0,
      reply,
    });

    return { id: `dummy-${reply.inReplyToId}` };
  }
}
