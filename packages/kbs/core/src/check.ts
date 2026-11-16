import type { NewFact } from "./fact.ts";
import type { FactKind } from "./kind.ts";
import type { EffectIntent, Produced, Producer } from "./producer.ts";

// What the engine (and the test kit) checks on everything a producer hands back, before anything is
// recorded: its props against its input, and every fact against the kinds it declared.

/** A fact that passed its kind: its value as the schema parsed it, and its digest. */
export interface CheckedFact extends NewFact {
  digest: string;
}

export type CheckedProduced =
  | {
      ok: true;
      facts: CheckedFact[];
      effects: EffectIntent[];
      cost: number | null;
      evidence: string | null;
    }
  | Exclude<Produced, { ok: true }>;

export class ProducedError extends Error {
  override name = "ProducedError";
  readonly producer: string;
  readonly problems: string[];
  constructor(producer: string, problems: string[]) {
    super(`${producer} returned what it may not:\n- ${problems.join("\n- ")}`);
    this.producer = producer;
    this.problems = problems;
  }
}

export class InputError extends Error {
  override name = "InputError";
  readonly producer: string;
  readonly problems: string[];
  constructor(producer: string, problems: string[]) {
    super(
      `${producer} was given props it does not take:\n- ${problems.join("\n- ")}`,
    );
    this.producer = producer;
    this.problems = problems;
  }
}

/** Props checked against a producer's input; throws InputError. */
export function parseInput<I>(producer: Producer<I, any>, raw: unknown): I {
  const parsed = producer.input.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new InputError(
    producer.name,
    parsed.error.issues.map(
      (i) => `${i.path.join(".") || "(props)"}: ${i.message}`,
    ),
  );
}

/** Everything a run returned, checked; throws ProducedError naming every problem at once. */
export function checkProduced(
  producer: Pick<Producer, "name" | "produces">,
  produced: Produced,
  kind: (id: string) => FactKind | undefined,
): CheckedProduced {
  if (produced.ok !== true) return produced;
  const problems: string[] = [];
  const facts: CheckedFact[] = [];
  const seen = new Set<string>();

  for (const fact of produced.facts) {
    const where = `${fact.kind} ${JSON.stringify(fact.key)}`;
    if (!producer.produces.includes(fact.kind)) {
      problems.push(
        `${where}: not a kind it declares (${producer.produces.join(", ")})`,
      );
      continue;
    }
    const k = kind(fact.kind);
    if (!k) {
      problems.push(`${where}: unknown kind`);
      continue;
    }
    if (fact.key.length === 0) problems.push(`${where}: empty key`);
    if (Number.isNaN(Date.parse(fact.at)))
      problems.push(`${where}: "at" is not a date (${fact.at})`);
    if (seen.has(`${fact.kind}|${fact.key}`))
      problems.push(`${where}: returned twice`);
    seen.add(`${fact.kind}|${fact.key}`);
    const parsed = k.value.safeParse(fact.value);
    if (!parsed.success) {
      for (const i of parsed.error.issues)
        problems.push(
          `${where}: ${i.path.join(".") || "(value)"}: ${i.message}`,
        );
      continue;
    }
    facts.push({ ...fact, value: parsed.data, digest: k.digest(parsed.data) });
  }

  const effects = produced.effects ?? [];
  for (const e of effects) {
    if (e.name.length === 0) problems.push("effect with no name");
    if (e.deps.length === 0)
      problems.push(`effect ${e.name}: no deps (it would run once ever)`);
  }

  if (problems.length > 0) throw new ProducedError(producer.name, problems);
  return {
    ok: true,
    facts,
    effects,
    cost: produced.cost ?? null,
    evidence: produced.evidence ?? null,
  };
}
