import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import {
  check,
  defineContract,
  instructions,
  questions,
  revise,
  type Skill,
  SkillError,
  skillId,
} from "./index.ts";

const contract = defineContract({
  name: "pick",
  version: 1,
  vars: z.object({ text: z.string(), author: z.object({ name: z.string() }) }),
  decisions: {
    worth: { type: "predicate" },
    tone: { type: "choice", choices: ["warm", "dry"] },
  },
  names: ["text", "author.name"],
  cutoff: { min: 0.4, max: 0.85 },
  maxGuidance: 200,
  maxRules: 5,
});

const skill = (): Skill => ({
  contract: "pick@1",
  rev: "rev1",
  parent: null,
  note: "first",
  cutoff: 0.6,
  decisions: {
    worth: {
      guidance: "Is the `text` worth an answer?",
      rules: [
        { id: "ads", text: "an ad", group: "noise" },
        { id: "jokes", text: "a joke;", group: "noise" },
        { id: "praise", text: "Praise is not noise.", group: null },
      ],
      choices: null,
      layout:
        "{guidance}\n\nNoise:\n{clauses:noise}\n\n{rules}\n\nTrue when it is.",
    },
    tone: {
      guidance: "What tone fits `author.name`?",
      rules: [],
      choices: { warm: "Friendly.", dry: "Matter of fact." },
      layout: null,
    },
  },
  cases: [
    {
      id: "c1",
      vars: { text: "hi", author: { name: "A" } },
      expect: { worth: true, tone: "warm" },
    },
  ],
});

describe("a skill revision", () => {
  it("that fits its contract has no problems, and is named by contract and revision", () => {
    assert.deepEqual(check(contract, skill()), []);
    assert.equal(skillId(skill()), "pick@1/rev1");
  });

  it("is laid out by its layout, or by default as guidance then the rules", () => {
    const [worth, tone] = questions(contract, skill());
    assert.equal(
      worth?.instructions,
      "Is the `text` worth an answer?\n\nNoise:\n- an ad;\n- a joke.\n\n- Praise is not noise.\n\nTrue when it is.",
    );
    assert.deepEqual(tone, {
      name: "tone",
      type: "choice",
      instructions: "What tone fits `author.name`?",
      choices: [
        { value: "warm", description: "Friendly." },
        { value: "dry", description: "Matter of fact." },
      ],
    });
    assert.equal(
      instructions({
        guidance: "G",
        rules: [{ id: "a", text: "one", group: null }],
        choices: null,
        layout: null,
      }),
      "G\n\n- one",
    );
  });

  it("is refused for every way it breaks the contract", () => {
    const s = skill();
    s.contract = "pick@2";
    s.cutoff = 0.95;
    const worth = s.decisions.worth;
    const tone = s.decisions.tone;
    assert.ok(worth && tone);
    worth.guidance = `About \`secret\`. ${"x".repeat(200)}`;
    worth.rules.push({ id: "ads", text: "again", group: "other" });
    worth.layout = "{guidance} {list:noise} {lines:gone} {bogus}";
    tone.choices = { warm: "Friendly.", sharp: "Pointed." };
    s.cases.push({
      id: "c2",
      vars: { text: 1 },
      expect: { worth: "yes", tone: "cold" },
    });
    assert.deepEqual(check(contract, s), [
      "fits pick@2, not pick@1",
      "cut-off 0.95 is outside 0.4..0.85",
      "worth: guidance is 216 characters, over 200",
      "worth: rule ads is there twice",
      "worth: mentions `secret`, which the model is not given",
      "worth: layout has an unknown slot {bogus}",
      "worth: layout leaves out rule praise",
      "worth: layout leaves out rule ads",
      "worth: layout has a slot for gone, which no rule is in",
      "tone: no description for dry",
      "tone: sharp is not one of its choices",
      "case c2: its vars do not fit the contract",
      "case c2: worth is a yes or no",
      "case c2: cold is not a choice of tone",
    ]);
  });

  it("is revised by typed edits to its parent, and checked", () => {
    const next = revise(contract, skill(), {
      rev: "rev2",
      note: "spam is noise; praise first",
      edits: [
        {
          op: "add",
          decision: "worth",
          rule: { id: "spam", text: "spam;", group: "noise" },
          before: "jokes",
        },
        { op: "reword", decision: "worth", id: "ads", text: "an advert;" },
        { op: "move", decision: "worth", id: "praise", before: "ads" },
        { op: "describe", decision: "tone", choice: "dry", text: "Plain." },
        { op: "cutoff", value: 0.65 },
      ],
    });
    assert.deepEqual(
      [
        next.rev,
        next.parent,
        next.cutoff,
        next.decisions.worth?.rules.map((r) => r.id),
      ],
      ["rev2", "rev1", 0.65, ["praise", "ads", "spam", "jokes"]],
    );
    assert.equal(next.decisions.tone?.choices?.dry, "Plain.");
    assert.equal(
      skill().decisions.worth?.rules.length,
      3,
      "the parent is left as it was",
    );
  });

  it("refuses an edit that breaks the contract or names what is not there", () => {
    assert.throws(
      () =>
        revise(contract, skill(), {
          rev: "rev2",
          note: "",
          edits: [
            { op: "remove", decision: "worth", id: "nope" },
            {
              op: "guidance",
              decision: "worth",
              text: "Is the `author.handle` known?",
            },
            { op: "cutoff", value: 0.1 },
          ],
        }),
      (e: unknown) =>
        e instanceof SkillError &&
        e.problems.join(" | ") ===
          "edit names rule nope, which is not there | cut-off 0.1 is outside 0.4..0.85 | worth: mentions `author.handle`, which the model is not given",
    );
  });

  it("can be rewritten whole: the types hold, the wording is free", () => {
    const next = revise(contract, skill(), {
      rev: "rev2",
      note: "rewrite",
      edits: [
        {
          op: "rewrite",
          decision: "worth",
          guidance: "Answer when the `text` invites one.",
          rules: [
            { id: "invites", text: "a question invites one", group: null },
          ],
        },
        { op: "layout", decision: "worth", layout: null },
      ],
    });
    assert.equal(
      questions(contract, next)[0]?.instructions,
      "Answer when the `text` invites one.\n\n- a question invites one",
    );
  });
});
