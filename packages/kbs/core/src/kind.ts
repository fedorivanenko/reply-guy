import type { z } from "zod";

// A fact kind: what a space may hold, declared once. It owns what its facts look like, how long one
// stays fresh, and when two of them say the same thing (its digest, for early cutoff). Producers
// name the kinds they produce; the engine refuses a fact of an unknown kind or the wrong shape.

/** How long a fact stays current before its source is due to be observed again. */
export type Freshness = "never" | { maxAgeSeconds: number };

export interface FactKind<V = unknown> {
  /** What it is: "post", "verdict". Lowercase, dot-separated. */
  name: string;
  /** A change of shape is a new version; a fact records name@version. */
  version: number;
  /** A few words for a person. */
  label: string;
  value: z.ZodType<V>;
  freshness: Freshness;
  /** A digest of the parts that matter; equal digests mean "the same", so dependents are not rebuilt. */
  digest(value: V): string;
}

/** Declares a kind, its value type taken from its schema. */
export const defineKind = <Schema extends z.ZodType>(
  kind: Omit<FactKind<z.output<Schema>>, "value"> & { value: Schema },
): FactKind<z.output<Schema>> => kind as FactKind<z.output<Schema>>;

/** A kind as a fact names it: "post@1". */
export const kindId = (kind: Pick<FactKind, "name" | "version">): string =>
  `${kind.name}@${kind.version}`;

/** The part of a kind id that stays the same across versions: "post@1" → "post". */
export const kindName = (id: string): string => id.replace(/@\d+$/, "");

/** Whether a fact recorded at `at` is past its kind's freshness at `now`. */
export function isStale(
  kind: Pick<FactKind, "freshness">,
  at: string,
  now: string,
): boolean {
  if (kind.freshness === "never") return false;
  return Date.parse(now) - Date.parse(at) > kind.freshness.maxAgeSeconds * 1000;
}
