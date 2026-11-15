import { type Mention, ReplyGuy } from "@reply-guy/core";
import { TwitterApiConnector } from "@reply-guy/twitter-api";

interface Env {
  TWITTER_BEARER_TOKEN?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true });
    }

    if (request.method === "POST" && url.pathname === "/reply") {
      const mention = await request.json<Mention>();
      const replyGuy = new ReplyGuy();
      const twitter = new TwitterApiConnector({
        bearerToken: env.TWITTER_BEARER_TOKEN ?? "",
      });
      const reply = replyGuy.createReply(mention);
      const published = await twitter.publish(reply);

      return Response.json({ published, reply });
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
