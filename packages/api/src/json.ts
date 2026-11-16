import { COMMANDS, type CommandContext } from "./commands.ts";
import { runCommand } from "./run.ts";

// The JSON surface: POST /api/<command>, props as the body, the result as the response.

const json = (status: number, body: unknown) => Response.json(body, { status });

/** Handles a request whose command name is already taken from the path. */
export async function handleJson(
  request: Request,
  name: string,
  ctx: CommandContext,
): Promise<Response> {
  const command = COMMANDS.find((c) => c.name === name);
  if (!command)
    return json(404, {
      error: `No command ${name}`,
      commands: COMMANDS.map((c) => c.name),
    });
  if (request.method !== "POST")
    return json(405, { error: "Use POST, with the props as a JSON body" });

  let body: unknown = {};
  const text = await request.text();
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return json(400, { error: "The body is not JSON", problems: [] });
    }
  }
  const outcome = await runCommand(command, ctx, body);
  return outcome.ok
    ? json(200, outcome.result)
    : json(outcome.status, {
        error: outcome.error,
        problems: outcome.problems,
      });
}
