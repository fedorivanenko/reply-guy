import type { Mention } from "@reply-guy/core";

export interface ModelToolConfig {
  model: string;
}

export class ModelTool {
  constructor(private readonly config: ModelToolConfig) {}

  async generateReply(mention: Mention): Promise<string> {
    // Dummy implementation. Replace with a call to a model provider.
    return `[${this.config.model}] Thanks for the mention, @${mention.authorUsername}!`;
  }
}
