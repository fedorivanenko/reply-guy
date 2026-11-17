import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineFrameworkKind, defineKind } from "@kbs/core";
import { z } from "zod";
import {
  calibrate,
  calibratedRev,
  DEFAULT_CALIBRATION,
  type Judgement,
  type Skill,
  skillActiveKind,
  wordingOf,
} from "./index.ts";

const skill = (cutoff = 0.6, rev = "rev3"): Skill => ({
  contract: "pick@1",
  rev,
  parent: null,
  note: "",
  cutoff,
  decisions: {},
  cases: [],
});
const at = (probabilities: number[], expected: boolean, rev = "rev3") =>
  probabilities.map(
    (probability): Judgement => ({
      probability,
      expected,
      skill: `pick@1/${rev}`,
    }),
  );
/** Clear cases far from any cut-off: enough to pass the minimums, never in the way. */
const clear = [
  ...at(Array(10).fill(0.95), true),
  ...at(Array(10).fill(0.05), false),
];

describe("calibration", () => {
  it("does not move without enough judgements, of each answer, under this wording", () => {
    assert.deepEqual(calibrate(skill(), at([0.9, 0.2], true)), {
      moved: false,
      judgements: 2,
      reason:
        "2 judgements (2 yes, 0 no) under this wording; it needs 20, with 5 of each",
    });
    const elsewhere = calibrate(skill(), [
      ...clear.map((j) => ({ ...j, skill: "pick@1/rev2" })),
    ]);
    assert.equal(
      elsewhere.judgements,
      0,
      "another wording says nothing about this one",
    );
    assert.equal(
      calibrate(skill(0.6, "rev3.2"), clear).judgements,
      20,
      "a calibrated revision shares its parent's wording",
    );
  });

  it("moves toward the cheapest cut-off, one step at a time", () => {
    // Five wrong yeses just above 0.6; nothing is lost by moving above them.
    const r = calibrate(skill(), [
      ...clear,
      ...at([0.62, 0.64, 0.66, 0.68, 0.7], false),
      ...at([0.75, 0.8], true),
    ]);
    assert.deepEqual(r, {
      moved: true,
      cutoff: 0.65,
      judgements: 27,
      agreeBefore: 22,
      agreeAfter: 24,
      why: "Tuned from 27 judgements: 0.60 → 0.65 (on the way to 0.71), agreeing on 24 instead of 22.",
    });
  });

  it("counts a miss double by default, which can tip it down", () => {
    const js = [
      ...clear,
      ...at([0.55, 0.55], true),
      ...at([0.56, 0.57, 0.58], false),
    ];
    const double = calibrate(skill(), js);
    assert.equal(double.moved && double.cutoff, 0.55);
    const even = calibrate(skill(), js, {
      ...DEFAULT_CALIBRATION,
      missWeight: 1,
    });
    assert.equal(even.moved, false);
  });

  it("does not move for less than the least change, nor out of its range", () => {
    const small = calibrate(skill(), [...clear, ...at([0.6], false)]);
    assert.deepEqual(small, {
      moved: false,
      judgements: 21,
      reason: "the best cut-off, 0.61, is within 0.02 of 0.60",
    });
    const high = calibrate(skill(0.84), [
      ...clear,
      ...at([0.86, 0.9, 0.92], false),
    ]);
    assert.equal(
      high.moved,
      false,
      "0.85 is the ceiling: one step up is not worth a revision",
    );
  });

  it("names calibrated revisions after their wording", () => {
    assert.deepEqual(
      [
        calibratedRev("rev3"),
        calibratedRev("rev3.1"),
        calibratedRev("rev4a.9"),
      ],
      ["rev3.1", "rev3.2", "rev4a.10"],
    );
    assert.equal(wordingOf("post.triage@2/rev3.2"), "post.triage@2/rev3");
    assert.equal(wordingOf("post.triage@2/rev4a"), "post.triage@2/rev4a");
  });
});

describe("kbs's own kinds", () => {
  it("are named kbs.*, a name no app kind may take", () => {
    assert.equal(skillActiveKind.name, "kbs.skill.active");
    assert.throws(
      () =>
        defineKind({
          name: "kbs.mine",
          version: 1,
          label: "",
          value: z.null(),
          freshness: "never",
          digest: () => "",
        }),
      /kbs's own/,
    );
    assert.throws(
      () =>
        defineFrameworkKind({
          name: "mine",
          version: 1,
          label: "",
          value: z.null(),
          freshness: "never",
          digest: () => "",
        }),
      /a kbs kind is named kbs/,
    );
  });
});
