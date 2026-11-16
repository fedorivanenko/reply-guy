import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import {
  checkProduced,
  defineKind,
  defineProducer,
  defineRegistry,
  digestOf,
  isStale,
  kindId,
  newFact,
  ProducedError,
  RegistryError,
  stableStringify,
} from "./index.ts";

const noteKind = defineKind({
  name: "note",
  version: 1,
  label: "A note",
  value: z.object({ text: z.string().min(1) }),
  freshness: "never",
  digest: (v) => digestOf(v.text),
});

const clockKind = defineKind({
  name: "clock",
  version: 1,
  label: "A reading",
  value: z.object({ n: z.number() }),
  freshness: { maxAgeSeconds: 60 },
  digest: digestOf,
});

const noteProducer = defineProducer({
  name: "note.set",
  version: 1,
  label: "Write a note",
  description: "Records a note.",
  input: z.object({ text: z.string() }),
  produces: [kindId(noteKind)],
  source: (_input, observationId) => `note|${observationId}`,
  mode: "inline",
  run: async ({ input, observationId, now }) => ({
    ok: true,
    facts: [newFact(noteKind, observationId, { text: input.text }, now)],
  }),
});

describe("digest", () => {
  it("ignores key order but not array order", () => {
    assert.equal(
      stableStringify({ b: 1, a: { d: 2, c: 3 } }),
      stableStringify({ a: { c: 3, d: 2 }, b: 1 }),
    );
    assert.notEqual(digestOf([1, 2]), digestOf([2, 1]));
  });
});

describe("freshness", () => {
  it("is stale only past its age", () => {
    assert.equal(
      isStale(clockKind, "2026-01-01T00:00:00Z", "2026-01-01T00:01:00Z"),
      false,
    );
    assert.equal(
      isStale(clockKind, "2026-01-01T00:00:00Z", "2026-01-01T00:01:01Z"),
      true,
    );
    assert.equal(
      isStale(noteKind, "2000-01-01T00:00:00Z", "2026-01-01T00:00:00Z"),
      false,
    );
  });
});

describe("registry", () => {
  it("resolves kinds by id and by latest name", () => {
    const reg = defineRegistry({
      kinds: [noteKind, clockKind],
      producers: [noteProducer],
    });
    assert.equal(reg.kind("note@1"), noteKind);
    assert.equal(reg.kind("note"), noteKind);
  });

  it("refuses a producer of an undeclared kind", () => {
    assert.throws(
      () => defineRegistry({ kinds: [clockKind], producers: [noteProducer] }),
      RegistryError,
    );
  });

  it("refuses a builder whose producer does not produce the kind", () => {
    assert.throws(
      () =>
        defineRegistry({
          kinds: [noteKind, clockKind],
          producers: [noteProducer],
          builders: { clock: { producer: "note.set", input: () => ({}) } },
        }),
      RegistryError,
    );
  });
});

describe("checkProduced", () => {
  const kind = (id: string) =>
    ({ "note@1": noteKind, "clock@1": clockKind })[id];

  it("passes good facts and adds their digest", () => {
    const out = checkProduced(
      noteProducer,
      {
        ok: true,
        facts: [newFact(noteKind, "a", { text: "hi" }, "2026-01-01T00:00:00Z")],
      },
      kind,
    );
    assert.equal(out.ok, true);
    if (out.ok === true) assert.equal(out.facts[0]?.digest, digestOf("hi"));
  });

  it("names every problem at once", () => {
    try {
      checkProduced(
        noteProducer,
        {
          ok: true,
          facts: [
            { kind: "note@1", key: "", value: { text: "" }, at: "nope" },
            newFact(clockKind, "c", { n: 1 }, "2026-01-01T00:00:00Z"),
          ],
          effects: [{ name: "notify", deps: [], payload: null }],
        },
        kind,
      );
      assert.fail("expected ProducedError");
    } catch (e) {
      assert.ok(e instanceof ProducedError);
      assert.equal(e.problems.length, 5);
    }
  });
});
