import { InputError } from "@kbs/core";
import { type Command, type CommandContext, spaceOf } from "./commands.ts";

// Running a command the same way for every surface: props checked against its schema, then run.
// A surface only maps the outcome to its transport. There is no timer, so every command first
// recovers the caller's space: steps a lost message or a dead worker left behind are sent again.

export type Outcome =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; status: 400; error: string; problems: string[] }
  | { ok: false; status: 500; error: string; problems: [] };

export async function runCommand(
  command: Command,
  ctx: CommandContext,
  raw: unknown,
): Promise<Outcome> {
  const parsed = command.props.safeParse(raw ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: `${command.name} was given props it does not take`,
      problems: parsed.error.issues.map(
        (i) => `${i.path.join(".") || "(props)"}: ${i.message}`,
      ),
    };
  }
  try {
    await ctx.engine.recover(spaceOf(ctx.userId));
    return { ok: true, result: await command.run(ctx, parsed.data) };
  } catch (e) {
    // The producer behind it checks props too (a handle's shape, say): its refusal is the caller's.
    if (e instanceof InputError)
      return { ok: false, status: 400, error: e.message, problems: e.problems };
    console.error(`api: ${command.name} failed`, e);
    return {
      ok: false,
      status: 500,
      error: `${command.name} failed`,
      problems: [],
    };
  }
}
