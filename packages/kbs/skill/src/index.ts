import { z } from "zod";

// kbs typed skills. A producer that asks a model splits in two:
// - a contract: code, versioned with the producer. What the code depends on: the typed inputs, the
//   decisions asked and their shapes, how the answers become a result.
// - a skill: data, revised by a person or by a learning loop. What the model reads: the wording.
// A skill is typed in three bands. Strict where the code depends on it (the decisions and their
// choices, the cut-off, the cases, the names the wording may mention); light for rules (an id and
// free text); free for guidance prose and the layout. check() refuses a revision that breaks the
// contract before it is ever tested or used, so a revision can reword anything and break nothing.

// --- The contract (code) ---

export type DecisionSpec =
  | { type: "predicate" }
  | { type: "choice"; choices: readonly string[] };

export interface Contract<
  Vars,
  D extends Record<string, DecisionSpec> = Record<string, DecisionSpec>,
> {
  /** The producer that asks: "post.triage". */
  name: string;
  /** A change of what the code depends on is a new version; every skill names the one it fits. */
  version: number;
  /** What the model is given, typed. */
  vars: z.ZodType<Vars>;
  /** The decisions asked, in order, and their shapes. */
  decisions: D;
  /** The names the wording may mention in backticks: fields of vars, like `quoted.ownPost`. */
  names: readonly string[];
  /** The range a revision's cut-off must fall in. */
  cutoff: { min: number; max: number };
  /** The most guidance a decision may carry, in characters. */
  maxGuidance: number;
  /** The most rules a decision may carry. */
  maxRules: number;
}

export function defineContract<
  Vars,
  const D extends Record<string, DecisionSpec>,
>(c: Contract<Vars, D>): Contract<Vars, D> {
  return c;
}

/** "post.triage@2": the contract a skill fits. */
export const contractId = (c: Pick<Contract<unknown>, "name" | "version">) =>
  `${c.name}@${c.version}`;

// --- A skill revision (data) ---

/** A rule: light. An id to point at, free text, and an optional group the layout places. */
export const ruleSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]*$/, "a short lower-case id"),
  text: z.string().min(1),
  group: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .nullable(),
});
export type Rule = z.output<typeof ruleSchema>;

/** What a revision says about one decision. */
export const decisionSkillSchema = z.object({
  /** Free prose. */
  guidance: z.string(),
  rules: z.array(ruleSchema),
  /** For a choice: a description per choice. Strict keys, free wording. */
  choices: z.record(z.string(), z.string()).nullable(),
  /**
   * Free: how the decision is laid out, with slots: {guidance}, {list:group} (each rule of the
   * group as "- text"), {clauses:group} (the same, punctuated as one sentence: "- a;\n- b."; the
   * rules carry no end punctuation), {lines:group} (each on its own line), {rules} (the ungrouped
   * rules, as a list). Null for the default: the guidance, then the rules as a list.
   */
  layout: z.string().nullable(),
});
export type DecisionSkill = z.output<typeof decisionSkillSchema>;

/** A case the revision must keep answering right: what the model is given and what it should say. */
export const caseSchema = z.object({
  id: z.string().min(1),
  vars: z.unknown(),
  expect: z.record(z.string(), z.union([z.boolean(), z.string()])),
});
export type Case = z.output<typeof caseSchema>;

export const skillSchema = z.object({
  /** The contract it fits: "post.triage@2". */
  contract: z.string().min(1),
  /** This revision: "rev3". */
  rev: z.string().regex(/^[a-z0-9][a-z0-9_.-]*$/),
  /** The revision it was made from; null for one written whole. */
  parent: z.string().nullable(),
  /** Why it differs from its parent, in a line. */
  note: z.string(),
  decisions: z.record(z.string(), decisionSkillSchema),
  /** The cut-off the revision was tuned for. */
  cutoff: z.number().min(0).max(1),
  cases: z.array(caseSchema),
});
export type Skill = z.output<typeof skillSchema>;

/** "post.triage@2/rev3": a revision's full id, as a verdict records it. */
export const skillId = (s: Pick<Skill, "contract" | "rev">) =>
  `${s.contract}/${s.rev}`;

// --- Checking a revision against its contract ---

const SLOT =
  /\{(guidance|rules|list:[a-z0-9_]+|clauses:[a-z0-9_]+|lines:[a-z0-9_]+)\}/g;
const ANY_SLOT = /\{[^{}\s]+\}/g;
const MENTION = /`([^`]+)`/g;

/** Every way a revision breaks its contract; empty when it fits. */
export function check<V>(contract: Contract<V>, skill: Skill): string[] {
  const problems: string[] = [];
  const parsed = skillSchema.safeParse(skill);
  if (!parsed.success)
    return parsed.error.issues.map(
      (i) => `${i.path.join(".") || "skill"}: ${i.message}`,
    );

  if (skill.contract !== contractId(contract))
    problems.push(`fits ${skill.contract}, not ${contractId(contract)}`);
  if (skill.cutoff < contract.cutoff.min || skill.cutoff > contract.cutoff.max)
    problems.push(
      `cut-off ${skill.cutoff} is outside ${contract.cutoff.min}..${contract.cutoff.max}`,
    );

  const asked = Object.keys(contract.decisions);
  const said = Object.keys(skill.decisions);
  for (const d of asked)
    if (!said.includes(d)) problems.push(`no wording for decision ${d}`);
  for (const d of said)
    if (!asked.includes(d))
      problems.push(`decision ${d} is not in the contract`);

  const names = new Set(contract.names);
  for (const [name, spec] of Object.entries(contract.decisions)) {
    const d = skill.decisions[name];
    if (!d) continue;
    const at = (what: string) => `${name}: ${what}`;

    // Strict: a choice's keys are the contract's, every one described.
    if (spec.type === "choice") {
      const keys = Object.keys(d.choices ?? {});
      for (const c of spec.choices)
        if (!keys.includes(c)) problems.push(at(`no description for ${c}`));
      for (const k of keys)
        if (!spec.choices.includes(k))
          problems.push(at(`${k} is not one of its choices`));
    } else if (d.choices !== null)
      problems.push(at("a predicate has no choices"));

    if (d.guidance.length > contract.maxGuidance)
      problems.push(
        at(
          `guidance is ${d.guidance.length} characters, over ${contract.maxGuidance}`,
        ),
      );
    if (d.rules.length > contract.maxRules)
      problems.push(at(`${d.rules.length} rules, over ${contract.maxRules}`));

    const ids = new Set<string>();
    for (const r of d.rules) {
      if (ids.has(r.id)) problems.push(at(`rule ${r.id} is there twice`));
      ids.add(r.id);
    }

    // Strict: the wording mentions only names the model is given.
    const texts = [
      d.guidance,
      ...d.rules.map((r) => r.text),
      ...Object.values(d.choices ?? {}),
    ];
    for (const t of texts)
      for (const [, mention] of t.matchAll(MENTION))
        if (mention && !names.has(mention))
          problems.push(
            at(`mentions \`${mention}\`, which the model is not given`),
          );

    // Free, but whole: a layout has only known slots and places every rule.
    if (d.layout !== null) {
      const slots = [...d.layout.matchAll(SLOT)].map((m) => m[1] ?? "");
      for (const [s] of d.layout.matchAll(ANY_SLOT))
        if (!s.match(SLOT))
          problems.push(at(`layout has an unknown slot ${s}`));
      const groups = new Set(
        slots
          .filter((s) => s.includes(":"))
          .map((s) => s.slice(s.indexOf(":") + 1)),
      );
      for (const r of d.rules) {
        const placed =
          r.group === null ? slots.includes("rules") : groups.has(r.group);
        if (!placed) problems.push(at(`layout leaves out rule ${r.id}`));
      }
      for (const g of groups)
        if (!d.rules.some((r) => r.group === g))
          problems.push(at(`layout has a slot for ${g}, which no rule is in`));
    }
  }

  for (const c of skill.cases) {
    const vars = contract.vars.safeParse(c.vars);
    if (!vars.success)
      problems.push(`case ${c.id}: its vars do not fit the contract`);
    for (const [d, value] of Object.entries(c.expect)) {
      const spec = contract.decisions[d];
      if (!spec)
        problems.push(`case ${c.id}: expects ${d}, which is not asked`);
      else if (spec.type === "predicate" && typeof value !== "boolean")
        problems.push(`case ${c.id}: ${d} is a yes or no`);
      else if (
        spec.type === "choice" &&
        (typeof value !== "string" || !spec.choices.includes(value))
      )
        problems.push(`case ${c.id}: ${String(value)} is not a choice of ${d}`);
    }
  }
  return problems;
}

export class SkillError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`The skill breaks its contract: ${problems.join("; ")}`);
    this.problems = problems;
  }
}

/** The revision, or a SkillError naming every way it breaks the contract. */
export function checked<V>(contract: Contract<V>, skill: Skill): Skill {
  const problems = check(contract, skill);
  if (problems.length) throw new SkillError(problems);
  return skill;
}

// --- Rendering: what the model reads ---

export interface Question {
  name: string;
  type: "predicate" | "choice";
  instructions: string;
  choices?: { value: string; description: string }[];
}

/** One decision's instructions: its layout, or the default (guidance, then the rules as a list). */
export function instructions(d: DecisionSkill): string {
  const rules = (group: string | null) =>
    d.rules.filter((r) => r.group === group);
  const list = (rs: Rule[]) => rs.map((r) => `- ${r.text}`).join("\n");
  const layout =
    d.layout ?? (d.rules.length ? "{guidance}\n\n{rules}" : "{guidance}");
  return layout.replace(SLOT, (_, slot: string) => {
    if (slot === "guidance") return d.guidance;
    if (slot === "rules") return list(rules(null));
    const group = slot.slice(slot.indexOf(":") + 1);
    if (slot.startsWith("list:")) return list(rules(group));
    if (slot.startsWith("clauses:"))
      return rules(group)
        .map((r) => `- ${r.text.replace(/[\s;.,]+$/, "")}`)
        .join(";\n")
        .concat(".");
    return rules(group)
      .map((r) => r.text)
      .join("\n");
  });
}

/** The questions a checked revision asks, in the contract's order. */
export function questions<V>(contract: Contract<V>, skill: Skill): Question[] {
  return Object.entries(contract.decisions).map(([name, spec]) => {
    const d = skill.decisions[name];
    if (!d) throw new SkillError([`no wording for decision ${name}`]);
    return spec.type === "choice"
      ? {
          name,
          type: "choice",
          instructions: instructions(d),
          choices: spec.choices.map((value) => ({
            value,
            description: d.choices?.[value] ?? "",
          })),
        }
      : { name, type: "predicate", instructions: instructions(d) };
  });
}

// --- Revising: typed edits to a parent, or a rewrite ---

export type Edit =
  | { op: "add"; decision: string; rule: Rule; before?: string }
  | { op: "reword"; decision: string; id: string; text: string }
  | { op: "remove"; decision: string; id: string }
  | { op: "move"; decision: string; id: string; before: string | null }
  | { op: "describe"; decision: string; choice: string; text: string }
  | { op: "guidance"; decision: string; text: string }
  | { op: "layout"; decision: string; layout: string | null }
  | { op: "cutoff"; value: number }
  | { op: "rewrite"; decision: string; rules: Rule[]; guidance: string };

/**
 * A new revision: the parent with the edits applied, in order, then checked. An edit that names a
 * rule or a decision that is not there is a problem too, not a silent no-op.
 */
export function revise<V>(
  contract: Contract<V>,
  parent: Skill,
  next: { rev: string; note: string; edits: Edit[] },
): Skill {
  // A revision is plain data: a JSON copy leaves the parent untouched.
  const skill: Skill = JSON.parse(
    JSON.stringify({
      ...parent,
      rev: next.rev,
      parent: parent.rev,
      note: next.note,
    }),
  );
  const problems: string[] = [];
  const decision = (name: string) => {
    const d = skill.decisions[name];
    if (!d) problems.push(`edit names decision ${name}, which has no wording`);
    return d;
  };
  const indexOf = (d: DecisionSkill, id: string) => {
    const i = d.rules.findIndex((r) => r.id === id);
    if (i < 0) problems.push(`edit names rule ${id}, which is not there`);
    return i;
  };
  for (const e of next.edits) {
    if (e.op === "cutoff") {
      skill.cutoff = e.value;
      continue;
    }
    const d = decision(e.decision);
    if (!d) continue;
    switch (e.op) {
      case "add": {
        const at =
          e.before === undefined ? d.rules.length : indexOf(d, e.before);
        if (at >= 0) d.rules.splice(at, 0, e.rule);
        break;
      }
      case "reword": {
        const i = indexOf(d, e.id);
        const rule = d.rules[i];
        if (rule) rule.text = e.text;
        break;
      }
      case "remove": {
        const i = indexOf(d, e.id);
        if (i >= 0) d.rules.splice(i, 1);
        break;
      }
      case "move": {
        const i = indexOf(d, e.id);
        const [rule] = i >= 0 ? d.rules.splice(i, 1) : [];
        if (!rule) break;
        const at = e.before === null ? d.rules.length : indexOf(d, e.before);
        d.rules.splice(at < 0 ? i : at, 0, rule);
        break;
      }
      case "describe":
        if (d.choices) d.choices[e.choice] = e.text;
        else problems.push(`${e.decision} has no choices to describe`);
        break;
      case "guidance":
        d.guidance = e.text;
        break;
      case "layout":
        d.layout = e.layout;
        break;
      case "rewrite":
        d.rules = e.rules;
        d.guidance = e.guidance;
        break;
    }
  }
  problems.push(...check(contract, skill));
  if (problems.length) throw new SkillError(problems);
  return skill;
}
