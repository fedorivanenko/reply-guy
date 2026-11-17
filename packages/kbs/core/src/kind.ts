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

/** Kinds named kbs.* belong to kbs itself: how producers behave, not what an app knows. */
export const FRAMEWORK_PREFIX = "kbs.";

/** Declares a kind, its value type taken from its schema. An app's kinds may not be named kbs.*. */
export const defineKind = <Schema extends z.ZodType>(
  kind: Omit<FactKind<z.output<Schema>>, "value"> & { value: Schema },
): FactKind<z.output<Schema>> => {
  if (kind.name.startsWith(FRAMEWORK_PREFIX))
    throw new Error(
      `Kind ${kind.name}: the ${FRAMEWORK_PREFIX}* names are kbs's own; name an app's kind otherwise.`,
    );
  return kind as FactKind<z.output<Schema>>;
};

/**
 * Declares one of kbs's own kinds, in the reserved kbs.* namespace: facts about how producers
 * behave (the skill revision in use), kept in the same space as the facts they shape, so a change
 * re-runs what read it. For kbs packages only.
 */
export const defineFrameworkKind = <Schema extends z.ZodType>(
  kind: Omit<FactKind<z.output<Schema>>, "value"> & { value: Schema },
): FactKind<z.output<Schema>> => {
  if (!kind.name.startsWith(FRAMEWORK_PREFIX))
    throw new Error(
      `Kind ${kind.name}: a kbs kind is named ${FRAMEWORK_PREFIX}*.`,
    );
  return kind as FactKind<z.output<Schema>>;
};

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
