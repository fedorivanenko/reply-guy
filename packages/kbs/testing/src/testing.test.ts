import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  defineKind,
  defineProducer,
  digestOf,
  InputError,
  kindId,
  newFact,
  ref,
} from "@kbs/core";
import { z } from "zod";
import { factIn, factsOf, runProducer, TestSetupError } from "./index.ts";

const numberKind = defineKind({
  name: "number",
  version: 1,
  label: "A number",
  value: z.object({ n: z.number() }),
  freshness: "never",
  digest: digestOf,
});

const doubleKind = defineKind({
  name: "double",
  version: 1,
  label: "A number, doubled",
  value: z.object({ n: z.number() }),
  freshness: "never",
  digest: digestOf,
});

const doubler = defineProducer({
  name: "double",
  version: 1,
  label: "Double a number",
  description:
    "Reads number:<key>, records double:<key>, and asks to log it when it is over 10.",
  input: z.object({ key: z.string() }),
  produces: [kindId(doubleKind)],
  source: ({ key }) => `double|${key}`,
  reads: ({ key }) => [ref(numberKind, key)],
  mode: "inline",
  async run({ input, get, now }) {
    const number = get(numberKind, input.key);
    if (!number)
      return { ok: "missing", missing: [ref(numberKind, input.key)] };
    const n = number.n * 2;
    return {
      ok: true,
      facts: [newFact(doubleKind, input.key, { n }, now)],
      effects:
        n > 10 ? [{ name: "log", deps: [input.key], payload: { n } }] : [],
    };
  },
});

const kinds = [numberKind, doubleKind];

describe("runProducer", () => {
  it("runs on given facts and returns checked facts and effects", async () => {
    const result = await runProducer(doubler, {
      input: { key: "a" },
      kinds,
      facts: [factIn(numberKind, "a", { n: 7 })],
    });
    assert.deepEqual(
      factsOf(result).map((f) => f.value),
      [{ n: 14 }],
    );
    assert.equal(result.ok === true && result.effects[0]?.name, "log");
  });

  it("refuses a test that leaves out a declared read", async () => {
    await assert.rejects(
      runProducer(doubler, { input: { key: "a" }, kinds }),
      TestSetupError,
    );
  });

  it("can test the missing path on purpose", async () => {
    const result = await runProducer(doubler, {
      input: { key: "a" },
      kinds,
      allowMissingReads: true,
    });
    assert.deepEqual(result, {
      ok: "missing",
      missing: [{ kind: "number", key: "a" }],
    });
  });

  it("checks props against the input schema", async () => {
    await assert.rejects(
      runProducer(doubler, { input: { key: 1 }, kinds }),
      InputError,
    );
  });
});
