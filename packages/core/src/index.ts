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
  createReply(mention: Mention): Reply {
    return {
      inReplyToId: mention.id,
      text: `Thanks for the mention, @${mention.authorUsername}!`,
    };
  }
}
