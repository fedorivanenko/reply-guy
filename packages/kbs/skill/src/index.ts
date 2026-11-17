import { defineFrameworkKind, digestOf } from "@kbs/core";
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

// --- The revision in use, as a fact (kbs's own kind) ---

/**
 * The skill revision a producer uses, keyed by the producer ("post.triage"), in the space whose
 * facts it shapes. Absent until one is promoted: the producer then uses the one it ships with. A
 * producer that declares it reads this runs again when a new revision is promoted.
 */
export const skillActiveKind = defineFrameworkKind({
  name: "kbs.skill.active",
  version: 1,
  label: "The skill revision in use",
  value: z.object({
    skill: skillSchema,
    /** Why it is the one in use: what it won by, or what calibration found. */
    why: z.string(),
  }),
  freshness: "never",
  digest: (v) => digestOf(skillId(v.skill)),
});
export type SkillActive = z.output<typeof skillActiveKind.value>;

// --- Calibration: a producer tunes its own cut-off ---

/**
 * One judgement to calibrate on: what the model said (the probability its predicate decision got,
 * under a given wording) and what it should have said.
 */
export interface Judgement {
  probability: number;
  expected: boolean;
  /** The revision whose wording produced the probability. */
  skill: string;
}

export interface CalibrationRules {
  /** The range the cut-off stays in. */
  min: number;
  max: number;
  /** The most it moves at once. */
  step: number;
  /** The least change worth a new revision, so it does not flicker. */
  minChange: number;
  /** How many judgements it needs, and of each answer. */
  minJudgements: number;
  minEach: number;
  /** How much a miss (a yes judged no) costs against a wrong yes. */
  missWeight: number;
}

export const DEFAULT_CALIBRATION: CalibrationRules = {
  min: 0.4,
  max: 0.85,
  step: 0.05,
  minChange: 0.02,
  minJudgements: 20,
  minEach: 5,
  missWeight: 2,
};

export type Calibration =
  | { moved: false; reason: string; judgements: number }
  | {
      moved: true;
      cutoff: number;
      judgements: number;
      /** Agreement with the expected answers, before and after. */
      agreeBefore: number;
      agreeAfter: number;
      why: string;
    };

/**
 * The same wording, whatever its cut-off: "post.triage@2/rev3.2" → "post.triage@2/rev3". A
 * calibrated revision is its parent plus ".n"; only judgements made under the same wording say
 * anything about where its cut-off belongs.
 */
export const wordingOf = (id: string) => id.replace(/(\.\d+)+$/, "");

/** The next calibrated revision's name: rev3 → rev3.1 → rev3.2. */
export function calibratedRev(rev: string): string {
  const m = /^(.*?)(?:\.(\d+))?$/.exec(rev);
  const base = m?.[1] ?? rev;
  return `${base}.${Number(m?.[2] ?? 0) + 1}`;
}

/**
 * Where the cut-off should be for these judgements: the one that costs least, a miss costing
 * missWeight wrong yeses, ties going to the nearest to now, then moved at most one step. Judgements
 * made under another wording are left out. No move without enough of them, or for less than
 * minChange.
 */
export function calibrate(
  skill: Skill,
  judgements: Judgement[],
  rules: CalibrationRules = DEFAULT_CALIBRATION,
): Calibration {
  const wording = wordingOf(skillId(skill));
  const js = judgements.filter((j) => wordingOf(j.skill) === wording);
  const yes = js.filter((j) => j.expected).length;
  const no = js.length - yes;
  if (
    js.length < rules.minJudgements ||
    yes < rules.minEach ||
    no < rules.minEach
  )
    return {
      moved: false,
      judgements: js.length,
      reason: `${js.length} judgements (${yes} yes, ${no} no) under this wording; it needs ${rules.minJudgements}, with ${rules.minEach} of each`,
    };

  const costAt = (t: number) =>
    js.reduce(
      (c, j) =>
        c +
        (j.expected && j.probability < t
          ? rules.missWeight
          : !j.expected && j.probability >= t
            ? 1
            : 0),
      0,
    );
  const agreeAt = (t: number) =>
    js.filter((j) => j.probability >= t === j.expected).length;
  const now = skill.cutoff;
  let best = now;
  let bestCost = costAt(now);
  for (
    let i = Math.round(rules.min * 100);
    i <= Math.round(rules.max * 100);
    i++
  ) {
    const t = i / 100;
    const c = costAt(t);
    if (
      c < bestCost ||
      (c === bestCost && Math.abs(t - now) < Math.abs(best - now))
    ) {
      best = t;
      bestCost = c;
    }
  }
  const cutoff =
    Math.round(
      Math.min(
        rules.max,
        Math.max(
          rules.min,
          now + Math.max(-rules.step, Math.min(rules.step, best - now)),
        ),
      ) * 100,
    ) / 100;
  if (Math.abs(cutoff - now) < rules.minChange - 1e-9)
    return {
      moved: false,
      judgements: js.length,
      reason: `the best cut-off, ${best.toFixed(2)}, is within ${rules.minChange} of ${now.toFixed(2)}`,
    };
  const agreeBefore = agreeAt(now);
  const agreeAfter = agreeAt(cutoff);
  return {
    moved: true,
    cutoff,
    judgements: js.length,
    agreeBefore,
    agreeAfter,
    why: `Tuned from ${js.length} judgements: ${now.toFixed(2)} → ${cutoff.toFixed(2)}${cutoff !== best ? ` (on the way to ${best.toFixed(2)})` : ""}, agreeing on ${agreeAfter} instead of ${agreeBefore}.`,
  };
}
