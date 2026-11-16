import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  defineKind,
  defineProducer,
  defineRegistry,
  digestOf,
  EVERY,
  kindId,
  newFact,
  ref,
} from "@kbs/core";
import { CLOCK, invalidate, type Store } from "@kbs/engine";
import { z } from "zod";
import { testEngine } from "./index.ts";

// A small world: numbers you set, their doubles (built on demand), and a standing total of every
// number's double. Doubling can be inline or queued, can fail, can ask to be retried.

interface Services {
  runs: Record<string, number>;
  /** Per key: what the queued doubler does on each attempt. */
  plan: Record<string, ("ok" | "throw" | "later" | "no")[]>;
  delivered: unknown[];
}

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
  label: "A double",
  value: z.object({ n: z.number() }),
  freshness: "never",
  digest: digestOf,
});
const totalKind = defineKind({
  name: "total",
  version: 1,
  label: "The total",
  value: z.object({ sum: z.number(), of: z.number() }),
  freshness: "never",
  digest: digestOf,
});
const tickKind = defineKind({
  name: "tick",
  version: 1,
  label: "A reading that goes stale",
  value: z.object({ n: z.number() }),
  freshness: { maxAgeSeconds: 600 },
  digest: digestOf,
});

const count = (s: Services, name: string) => {
  s.runs[name] = (s.runs[name] ?? 0) + 1;
};

const numberSet = defineProducer({
  name: "number.set",
  version: 1,
  label: "Set a number",
  description: "Sets number:<key>, or removes it with n: null.",
  input: z.object({ key: z.string(), n: z.number().nullable() }),
  produces: [kindId(numberKind)],
  source: ({ key }) => `number|${key}`,
  mode: "inline",
  run: async ({ input, now }) => ({
    ok: true,
    facts:
      input.n === null
        ? []
        : [newFact(numberKind, input.key, { n: input.n }, now)],
  }),
});

const doubler = (mode: "inline" | "queued") =>
  defineProducer<z.ZodObject<{ key: z.ZodString }>, Services>({
    name: "double",
    version: 1,
    label: "Double a number",
    description: "Records double:<key>.",
    input: z.object({ key: z.string() }),
    produces: [kindId(doubleKind)],
    source: ({ key }) => `double|${key}`,
    reads: ({ key }) => [ref(numberKind, key)],
    mode,
    async run({ input, get, services, now, attempt }) {
      count(services, "double");
      const step = services.plan[input.key]?.[attempt - 1] ?? "ok";
      if (step === "throw") throw new Error("flaky");
      if (step === "later")
        return { ok: "later", reason: "busy", retryAfterSeconds: 30 };
      if (step === "no") return { ok: false, reason: "cannot double this one" };
      const number = get(numberKind, input.key);
      if (!number) return { ok: false, reason: "no number" };
      return {
        ok: true,
        facts: [newFact(doubleKind, input.key, { n: number.n * 2 }, now)],
        effects:
          number.n > 100
            ? [
                {
                  name: "announce",
                  deps: [input.key],
                  payload: { n: number.n },
                },
              ]
            : [],
      };
    },
  });

const total = defineProducer<z.ZodObject<Record<string, never>>, Services>({
  name: "total",
  version: 1,
  label: "Total of doubles",
  description: "Sums the double of every number.",
  input: z.object({}),
  produces: [kindId(totalKind)],
  source: () => "total",
  reads: () => [ref(numberKind, EVERY)],
  standing: true,
  mode: "inline",
  async run({ facts, every, get, named, services, now }) {
    count(services, "total");
    const keys = every(numberKind).map((n) => n.key);
    const missing = keys
      .map((k) => ref(doubleKind, k))
      .filter(
        (r) =>
          !facts.some((f) => f.key === r.key && f.kind.startsWith("double@")),
      )
      .filter((r) => !named.some((n) => n.kind === r.kind && n.key === r.key));
    if (missing.length > 0) return { ok: "missing", missing };
    const doubles = keys
      .map((k) => get(doubleKind, k))
      .filter((d) => d !== undefined);
    return {
      ok: true,
      facts: [
        newFact(
          totalKind,
          "all",
          { sum: doubles.reduce((a, d) => a + d.n, 0), of: doubles.length },
          now,
        ),
      ],
    };
  },
});

const tickRead = defineProducer<z.ZodObject<Record<string, never>>, Services>({
  name: "tick.read",
  version: 1,
  label: "Read a tick",
  description: "Records how many times it ran.",
  input: z.object({}),
  produces: [kindId(tickKind)],
  source: () => "tick",
  mode: "inline",
  async run({ services, now }) {
    count(services, "tick");
    return {
      ok: true,
      facts: [newFact(tickKind, "t", { n: services.runs.tick ?? 0 }, now)],
    };
  },
});

const world = (mode: "inline" | "queued") =>
  defineRegistry<Services>({
    kinds: [numberKind, doubleKind, totalKind, tickKind],
    producers: [numberSet, doubler(mode), total, tickRead],
    builders: { double: { producer: "double", input: (key) => ({ key }) } },
  });

const services = (plan: Services["plan"] = {}): Services => ({
  runs: {},
  plan,
  delivered: [],
});

async function setup(mode: "inline" | "queued", plan: Services["plan"] = {}) {
  const s = services(plan);
  const t = await testEngine({
    registry: world(mode),
    services: s,
    effects: {
      announce: async (intent, ctx) => {
        ctx.services.delivered.push(intent.payload);
      },
    },
  });
  const totalOf = async () => (await t.engine.facts("u", "total"))[0]?.value;
  const types = async () => (await t.engine.events("u")).map((e) => e.type);
  return { ...t, s, totalOf, types };
}

describe("engine", () => {
  it("builds what a standing producer reports missing, then runs it again", async () => {
    const { run, totalOf, s } = await setup("inline");
    await run("u", "number.set", { key: "a", n: 2 });
    await run("u", "number.set", { key: "b", n: 5 });
    assert.deepEqual(await totalOf(), { sum: 14, of: 2 });
    assert.equal(s.runs.double, 2, "double:a is not rebuilt when b arrives");
  });

  it("stops at an unchanged fact (early cutoff)", async () => {
    const { run, s } = await setup("inline");
    await run("u", "number.set", { key: "a", n: 2 });
    const before = { ...s.runs };
    await run("u", "number.set", { key: "a", n: 2 });
    assert.deepEqual(s.runs, before);
  });

  it("rebuilds through a change, and through a removal", async () => {
    const { run, totalOf } = await setup("inline");
    await run("u", "number.set", { key: "a", n: 2 });
    await run("u", "number.set", { key: "b", n: 3 });
    await run("u", "number.set", { key: "a", n: 10 });
    assert.deepEqual(await totalOf(), { sum: 26, of: 2 });
    await run("u", "number.set", { key: "a", n: null });
    assert.deepEqual(await totalOf(), { sum: 6, of: 1 });
  });

  it("queues what is queued, and finishes once the steps ran", async () => {
    const { run, totalOf, drain, sink } = await setup("queued");
    await run("u", "number.set", { key: "a", n: 2 });
    await run("u", "number.set", { key: "b", n: 3 });
    assert.equal(await totalOf(), undefined);
    assert.equal(sink.sent.length, 2, "both doubles queued at once");
    await drain();
    assert.deepEqual(await totalOf(), { sum: 10, of: 2 });
  });

  it("retries a step that threw, after its backoff", async () => {
    const { run, totalOf, drain, clock, types } = await setup("queued", {
      a: ["throw", "ok"],
    });
    await run("u", "number.set", { key: "a", n: 4 });
    await drain();
    assert.equal(await totalOf(), undefined);
    assert.ok((await types()).includes("StepDeferred"));
    clock.advance(61);
    await drain();
    assert.deepEqual(await totalOf(), { sum: 8, of: 1 });
  });

  it("waits as long as a producer asks before running it again", async () => {
    const { run, totalOf, drain, clock } = await setup("queued", {
      a: ["later", "ok"],
    });
    await run("u", "number.set", { key: "a", n: 1 });
    await drain();
    clock.advance(20);
    await drain();
    assert.equal(await totalOf(), undefined, "not before its 30s");
    clock.advance(11);
    await drain();
    assert.deepEqual(await totalOf(), { sum: 2, of: 1 });
  });

  it("goes on without a fact that could not be built", async () => {
    const { run, totalOf, drain } = await setup("queued", {
      b: ["no"],
    });
    await run("u", "number.set", { key: "a", n: 1 });
    await run("u", "number.set", { key: "b", n: 2 });
    await drain();
    assert.deepEqual(await totalOf(), { sum: 2, of: 1 });
  });

  it("gives up on a step that keeps throwing", async () => {
    const { engine, run, drain, clock, types, totalOf } = await setup(
      "queued",
      {
        a: ["throw", "throw", "throw", "throw"],
      },
    );
    await run("u", "number.set", { key: "a", n: 1 });
    for (let i = 0; i < 5; i++) {
      await drain();
      clock.advance(1000);
      await engine.sweep();
    }
    assert.ok((await types()).includes("RunFailed"));
    assert.deepEqual(await totalOf(), { sum: 0, of: 0 });
  });

  it("runs an effect once per distinct deps", async () => {
    const { run, drain, s } = await setup("queued");
    await run("u", "number.set", { key: "a", n: 200 });
    await drain();
    await run("u", "number.set", { key: "a", n: 300 });
    await drain();
    assert.deepEqual(s.delivered, [{ n: 200 }]);
  });

  it("refreshes facts past their freshness on sweep", async () => {
    const { engine, run, clock, s } = await setup("inline");
    await run("u", "tick.read", {});
    assert.equal((await engine.sweep()).triggered, 0);
    clock.advance(601);
    assert.equal((await engine.sweep()).triggered, 1);
    assert.equal(s.runs.tick, 2);
  });

  it("decides again when another commit landed first", async () => {
    const { run, store, totalOf } = await setup("inline");
    await run("u", "number.set", { key: "a", n: 1 });
    let raced = false;
    const commit = store.commit.bind(store);
    (store as Store).commit = async (spaceId, head, at, writes) => {
      if (!raced) {
        raced = true;
        await commit(spaceId, head, at, [
          { t: "event", type: "Elsewhere", payload: null },
        ]);
      }
      return commit(spaceId, head, at, writes);
    };
    await run("u", "number.set", { key: "a", n: 7 });
    assert.ok(raced);
    assert.deepEqual(await totalOf(), { sum: 14, of: 1 });
  });

  it("an input is a job that finishes once its queued steps ran", async () => {
    const { engine, run, drain } = await setup("queued");
    const { jobId } = await run("u", "number.set", { key: "a", n: 2 });
    assert.equal(
      (await engine.job("u", jobId))?.finishedAt,
      null,
      "double:a is queued",
    );
    await drain();
    const job = await engine.job("u", jobId);
    assert.ok(job?.finishedAt);
    assert.equal(job?.trigger.actor.kind, "user");
    assert.deepEqual(
      {
        runs: job?.outcome.runs,
        changed: job?.outcome.changed,
        failed: job?.outcome.failed,
      },
      { runs: 4, changed: 3, failed: 0 },
    );
  });

  it("a job stays open while a step waits to retry, and counts its failure", async () => {
    const { engine, run, drain, clock } = await setup("queued", {
      a: ["throw", "no"],
    });
    const { jobId } = await run("u", "number.set", { key: "a", n: 1 });
    await drain();
    assert.equal((await engine.job("u", jobId))?.finishedAt, null);
    clock.advance(61);
    await drain();
    const job = await engine.job("u", jobId);
    assert.ok(job?.finishedAt);
    assert.deepEqual(job?.outcome.reasons, ["cannot double this one"]);
  });

  it("the clock is an event source: a stale fact starts a job of its own", async () => {
    const { engine, run, clock } = await setup("inline");
    await run("u", "tick.read", {});
    clock.advance(601);
    await engine.sweep();
    const [latest] = await engine.jobs("u", 1);
    assert.deepEqual(latest?.trigger, {
      type: "invalidate",
      refs: [{ kind: "tick", key: "t" }],
      reason: "stale",
      actor: CLOCK,
    });
    assert.ok(latest?.finishedAt);
    assert.equal(latest?.outcome.changed, 1);
  });

  it("any source can invalidate: a webhook runs the facts' sources again", async () => {
    const { engine, run, s } = await setup("inline");
    await run("u", "tick.read", {});
    await engine.trigger(
      "u",
      invalidate([{ kind: "tick", key: "t" }], "x:new-post", {
        kind: "system",
        id: "x",
      }),
    );
    assert.equal(s.runs.tick, 2);
  });

  it("invalidating a fact that is not there builds it", async () => {
    const { engine, run, totalOf } = await setup("inline");
    await run("u", "number.set", { key: "a", n: 3 });
    await engine.trigger(
      "u",
      invalidate([{ kind: "double", key: "a" }], "check", CLOCK),
    );
    assert.deepEqual(await totalOf(), { sum: 6, of: 1 });
  });

  it("every event a job causes carries its id", async () => {
    const { engine, run, drain } = await setup("queued");
    const { jobId } = await run("u", "number.set", { key: "a", n: 2 });
    await drain();
    const events = await engine.events("u");
    assert.ok(
      events.every((e) => e.jobId === jobId),
      JSON.stringify(events.map((e) => [e.type, e.jobId])),
    );
    assert.deepEqual(
      [events[0]?.type, events.at(-1)?.type],
      ["JobStarted", "JobFinished"],
    );
  });

  it("bad props start no job", async () => {
    const { engine, run } = await setup("inline");
    await assert.rejects(run("u", "number.set", { key: 1 }));
    assert.deepEqual(await engine.jobs("u"), []);
  });
});
