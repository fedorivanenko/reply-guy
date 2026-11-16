import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { COMMANDS, type CommandContext } from "./commands.ts";
import { runCommand } from "./run.ts";

// The MCP surface: the same commands as tools, over streamable HTTP. Stateless: a server per request,
// no MCP session, JSON responses. A result comes back as structured content (what the JSON surface
// returns) and as a short text summary for the model.

export function mcpServer(ctx: CommandContext): McpServer {
  const server = new McpServer({ name: "reply-guy", version: "0.0.0" });
  for (const command of COMMANDS) {
    server.registerTool(
      command.name,
      { description: command.description, inputSchema: command.props },
      async (props: unknown) => {
        const outcome = await runCommand(command, ctx, props);
        if (!outcome.ok) {
          const problems = outcome.problems.length
            ? `\n${outcome.problems.join("\n")}`
            : "";
          return {
            isError: true,
            content: [
              { type: "text" as const, text: `${outcome.error}${problems}` },
            ],
          };
        }
        return {
          content: [
            { type: "text" as const, text: command.summarize(outcome.result) },
          ],
          structuredContent: outcome.result,
        };
      },
    );
  }
  return server;
}

export async function handleMcp(
  request: Request,
  ctx: CommandContext,
): Promise<Response> {
  // No session id generator: stateless, every request stands alone.
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  await mcpServer(ctx).connect(transport);
  return transport.handleRequest(request);
}
