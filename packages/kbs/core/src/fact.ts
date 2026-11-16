import { type FactKind, kindId, kindName } from "./kind.ts";

/** What a producer reads: the current fact of a kind (by name, any version) for a key. */
export interface FactRef {
  kind: string;
  key: string;
}

/** The key that reads every current fact of a kind, none included. */
export const EVERY = "*";

/** A fact as a producer returns it, before the engine checks and stores it. */
export interface NewFact {
  /** The kind id: "post@1". */
  kind: string;
  /** What it is about, unique within its kind: a post id, "me". */
  key: string;
  value: unknown;
  /** When what it says was true. ISO 8601. */
  at: string;
}

/** A fact as a producer is given it: the current fact for a key it reads. */
export interface FactIn {
  id: string;
  kind: string;
  key: string;
  value: unknown;
  at: string;
}

/** A reference to one key of a kind, or to all of them with EVERY. */
export const ref = (kind: Pick<FactKind, "name">, key: string): FactRef => ({
  kind: kind.name,
  key,
});

/** A new fact of a kind, its value checked against the kind's type. */
export const newFact = <V>(
  kind: FactKind<V>,
  key: string,
  value: V,
  at: string,
): NewFact => ({
  kind: kindId(kind),
  key,
  value,
  at,
});

/** Whether a fact is of this kind, in any version. */
export const isOf = (
  fact: Pick<FactIn, "kind">,
  kind: Pick<FactKind, "name">,
): boolean => kindName(fact.kind) === kind.name;

/** Whether a fact answers a ref. */
export const answers = (
  fact: Pick<FactIn, "kind" | "key">,
  r: FactRef,
): boolean =>
  kindName(fact.kind) === r.kind && (r.key === EVERY || fact.key === r.key);
