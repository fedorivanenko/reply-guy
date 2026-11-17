// reply-guy's API: one list of commands, projected as JSON and as MCP tools. Platform-neutral:
// Request in, Response out.

export {
  COMMANDS,
  type Command,
  type CommandContext,
  inbox,
  mark,
  pullSpace,
  pushSubscribe,
  pushUnsubscribe,
  setInterest,
  spaceOf,
  status,
  unwatch,
  watch,
} from "./commands.ts";
export { handleJson } from "./json.ts";
export { handleMcp, mcpServer } from "./mcp.ts";
export { type Outcome, runCommand } from "./run.ts";
