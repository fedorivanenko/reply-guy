import { type Mention, ReplyGuy } from "@reply-guy/core";
import { ModelTool } from "@reply-guy/tool-model";
import { XTool } from "@reply-guy/tool-x";

interface Env {
  MODEL_NAME?: string;
  X_BEARER_TOKEN?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true });
    }

    if (request.method === "POST" && url.pathname === "/reply") {
      const mention = await request.json<Mention>();
      const model = new ModelTool({ model: env.MODEL_NAME ?? "dummy-model" });
      const x = new XTool({ bearerToken: env.X_BEARER_TOKEN ?? "" });
      const replyGuy = new ReplyGuy();
      const text = await model.generateReply(mention);
      const reply = replyGuy.createReply(mention, text);
      const published = await x.publish(reply);

      return Response.json({ published, reply });
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
