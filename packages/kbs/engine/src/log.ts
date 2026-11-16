import type {
  FactWrite,
  ProjectionWrite,
  SourceRow,
  StepRow,
} from "./store.ts";
import type { JobRow } from "./triggers.ts";

// The log is the truth. Every event carries, in `set`, the state it leaves behind: the facts it
// recorded, the sources, steps and jobs it moved. `evolve` turns an event into the projection writes
// that state needs, the same way when the event is committed and when the log is replayed, so the
// projections can always be thrown away and rebuilt.
//
// When the projections change shape, PROJECTION_VERSION goes up and evolve learns to read older
// events; a space whose projections are older is rebuilt on its next touch.

/** The version of `evolve`: projections written by an older one are rebuilt. */
export const PROJECTION_VERSION = 1;

/** The state an event leaves behind. */
export interface EventSet {
  facts?: FactWrite[];
  /** Keys that no longer have a current fact: their source's run no longer returned them. */
  uncurrent?: { kindName: string; key: string }[];
  sources?: SourceRow[];
  steps?: StepRow[];
  effects?: { id: string; source: string; name: string }[];
  jobs?: JobRow[];
  /** Set on a space's first event, and by a rebuild. */
  version?: number;
}

/** An event as the engine decides it, before it is numbered. */
export interface NewEvent {
  type: string;
  payload: Record<string, unknown>;
  set?: EventSet;
}

/** The projection writes one event's state needs, in an order that is safe to apply. */
export function evolve(event: { payload: unknown }): ProjectionWrite[] {
  const set = (event.payload as { set?: EventSet } | null)?.set;
  if (!set) return [];
  const writes: ProjectionWrite[] = [];
  for (const fact of set.facts ?? []) writes.push({ t: "fact", fact });
  for (const u of set.uncurrent ?? [])
    writes.push({ t: "uncurrent", kindName: u.kindName, key: u.key });
  for (const row of set.sources ?? []) writes.push({ t: "source", row });
  for (const row of set.steps ?? []) writes.push({ t: "step", row });
  for (const e of set.effects ?? []) writes.push({ t: "effect", ...e });
  for (const row of set.jobs ?? []) writes.push({ t: "job", row });
  if (set.version !== undefined)
    writes.push({ t: "version", version: set.version });
  return writes;
}
