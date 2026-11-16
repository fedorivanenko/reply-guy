import { type FactKind, kindId, kindName } from "./kind.ts";
import type { Producer } from "./producer.ts";

// The registry: every kind and producer an app has, checked once at startup. A builder says how to
// build a missing fact of a kind: which producer, with which props for the key. A kind with no
// builder can only come from an input (a producer someone runs with props).

export interface Builder {
  producer: string;
  input(key: string): unknown;
}

export interface Registry<S = unknown> {
  /** Every kind, by id ("post@1"). */
  kinds: ReadonlyMap<string, FactKind>;
  /** Every producer, by name. */
  producers: ReadonlyMap<string, Producer<any, S>>;
  /** The kind for an id, or its latest version for a bare name. */
  kind(idOrName: string): FactKind | undefined;
  producer(name: string): Producer<any, S> | undefined;
  /** How to build a missing fact of a kind, by kind name. */
  builder(kind: string): Builder | undefined;
}

export class RegistryError extends Error {
  override name = "RegistryError";
}

export interface RegistryDefinition<S> {
  kinds: FactKind<any>[];
  producers: Producer<any, S>[];
  /** By kind name: how a missing fact of it is built. */
  builders?: Record<string, Builder>;
}

export function defineRegistry<S>(def: RegistryDefinition<S>): Registry<S> {
  const kinds = new Map<string, FactKind>();
  const latest = new Map<string, FactKind>();
  for (const kind of def.kinds) {
    const id = kindId(kind);
    if (kinds.has(id)) throw new RegistryError(`Kind ${id} is declared twice.`);
    kinds.set(id, kind as FactKind);
    const prev = latest.get(kind.name);
    if (!prev || prev.version < kind.version)
      latest.set(kind.name, kind as FactKind);
  }

  const producers = new Map<string, Producer<any, S>>();
  for (const p of def.producers) {
    if (producers.has(p.name))
      throw new RegistryError(`Producer ${p.name} is declared twice.`);
    if (p.produces.length === 0)
      throw new RegistryError(`Producer ${p.name} produces no kind.`);
    for (const id of p.produces) {
      if (!kinds.has(id))
        throw new RegistryError(
          `Producer ${p.name} produces ${id}, which is not a declared kind.`,
        );
    }
    producers.set(p.name, p);
  }

  const builders = new Map<string, Builder>();
  for (const [name, builder] of Object.entries(def.builders ?? {})) {
    if (!latest.has(name))
      throw new RegistryError(`Builder for ${name}: no such kind.`);
    const p = producers.get(builder.producer);
    if (!p)
      throw new RegistryError(
        `Builder for ${name}: no producer ${builder.producer}.`,
      );
    if (!p.produces.some((id) => kindName(id) === name)) {
      throw new RegistryError(
        `Builder for ${name}: ${p.name} does not produce it.`,
      );
    }
    builders.set(name, builder);
  }

  return {
    kinds,
    producers,
    kind: (idOrName) => kinds.get(idOrName) ?? latest.get(idOrName),
    producer: (name) => producers.get(name),
    builder: (kind) => builders.get(kind),
  };
}
