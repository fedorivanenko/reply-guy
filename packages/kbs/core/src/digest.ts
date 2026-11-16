// Digests decide "the same" for early cutoff: two facts whose digests match say the same thing, so
// nothing built on the first has to be built again. They are for change detection only, never security.

/** FNV-1a, 64 bits, as 16 hex characters. Synchronous and stable across runtimes. */
export function fnv1a(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * JSON with object keys sorted at every level, so two values that are equal as data serialize the
 * same whatever order their keys were written in. Arrays keep their order: order is data.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) sorted[key] = sortKeys(v);
    }
    return sorted;
  }
  return value;
}

/** A digest of the whole value: the default when every part of a fact matters. */
export const digestOf = (value: unknown): string =>
  fnv1a(stableStringify(value));
