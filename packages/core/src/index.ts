export interface Mention {
  id: string;
  authorUsername: string;
  text: string;
}

export interface Reply {
  inReplyToId: string;
  text: string;
}

export interface ReplyPublisher {
  publish(reply: Reply): Promise<{ id: string }>;
}

export class ReplyGuy {
  createReply(mention: Mention, text: string): Reply {
    return {
      inReplyToId: mention.id,
      text,
    };
  }
}
