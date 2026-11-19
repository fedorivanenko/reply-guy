import {
  type CheckedProduced,
  checkProduced,
  digestOf,
  type EffectIntent,
  EVERY,
  type FactRef,
  kindName,
  makeContext,
  ProducedError,
  type Producer,
  parseInput,
  producerId,
  type Registry,
} from "@kbs/core";
import { evolve, type NewEvent, PROJECTION_VERSION } from "./log.ts";
import {
  type Clock,
  type FactWrite,
  type SourceRow,
  type StepRow,
  type StepSink,
  type StepWhy,
  type Store,
  systemClock,
  type Write,
} from "./store.ts";
import { emptyOutcome, type JobRow, type Trigger } from "./triggers.ts";

// The engine moves a space forward. Every change goes the same way: load what it needs, decide what
// to write, and commit it all at once against the space's head, reloading and deciding again when
// another commit landed first. Nothing lives only in memory: a pass that dies is picked up by the
// next one, from the store.
//
// A run's facts are compared with what its source recorded before. A fact whose digest is the same
// is stored but is not a change; only changes run what depends on them (early cutoff). A producer
// that reports facts missing gets them built, all at once, and runs again once every one of them is
// settled: built, or given up on.
//
// Everything starts from a trigger, whatever sent it (a person, a webhook, a scheduler outside), and every
// trigger starts a job: the record of what it set off. Work it causes carries its id; it finishes
// once none of its steps is queued or running. A job stops spreading past a depth and a number of
// runs, and says so in its outcome.
//
// The log is the truth: every decision is a list of events, each carrying the state it leaves behind,
// and the projections are written from them (log.ts). They can be rebuilt from the log at any time.

export type EffectHandler<S> = (
  intent: EffectIntent,
  ctx: { spaceId: string; services: S },
) => Promise<void>;

export interface Limits {
  /** Runs in a row a source may end in "missing" before it is recorded as stuck. */
  maxRounds: number;
  /** Attempts a queued step gets when it throws. */
  maxAttempts: number;
  /** How long a worker holds a running step before recovery takes it back. */
  leaseSeconds: number;
  /** The wait before each retry, by attempt; the last one repeats. */
  backoffSeconds: number[];
  /** A queued step sent this long ago and not taken is sent again. */
  resendSeconds: number;
  /** Inline runs and enqueues one pass may make. */
  maxPass: number;
  /** Commits retried after losing the race to another one. */
  commitRetries: number;
  /** Hops from a trigger a job follows: a run deeper than this is not made. */
  maxDepth: number;
  /** Runs a job may record before it stops spreading. */
  maxJobRuns: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxRounds: 5,
  maxAttempts: 4,
  leaseSeconds: 16 * 60,
  backoffSeconds: [60, 300, 900],
  resendSeconds: 120,
  maxPass: 500,
  commitRetries: 8,
  maxDepth: 5,
  maxJobRuns: 500,
};

export interface EngineOptions<S> {
  registry: Registry<S>;
  store: Store;
  sink: StepSink;
  services: S;
  clock?: Clock;
  effects?: Record<string, EffectHandler<S>>;
  newId?: () => string;
  limits?: Partial<Limits>;
}

/** One source to run (inline) or to queue. */
interface Work {
  source: string;
  producer: Producer<unknown, unknown>;
  input: unknown;
  why: StepWhy;
  depth: number;
}

/** How a run went, before it is recorded. */
type Outcome =
  | { checked: CheckedProduced }
  | { failed: string; final: boolean };

/** The run itself: its observation id, and the current facts it was given. */
interface Run {
  id: string;
  used: string[];
}

export class EngineError extends Error {
  override name = "EngineError";
}

const same = (a: FactRef, b: FactRef) => a.kind === b.kind && a.key === b.key;
const matches = (read: FactRef, change: FactRef) =>
  read.kind === change.kind && (read.key === EVERY || read.key === change.key);
const union = (a: FactRef[], b: FactRef[]) => [
  ...a,
  ...b.filter((r) => !a.some((x) => same(x, r))),
];
const addSeconds = (iso: string, s: number) =>
  new Date(Date.parse(iso) + s * 1000).toISOString();
const message = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).slice(0, 2000);

export class Engine<S> {
  private readonly registry: Registry<S>;
  private readonly store: Store;
  private readonly sink: StepSink;
  private readonly services: S;
  private readonly clock: Clock;
  private readonly effects: Record<string, EffectHandler<S>>;
  private readonly newId: () => string;
  private readonly limits: Limits;

  constructor(options: EngineOptions<S>) {
    this.registry = options.registry;
    this.store = options.store;
    this.sink = options.sink;
    this.services = options.services;
    this.clock = options.clock ?? systemClock;
    this.effects = options.effects ?? {};
    this.newId = options.newId ?? randomId;
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
  }

  // --- what callers use -----------------------------------------------------------------------

  /**
   * Handles one event from outside: runs a producer with props (input), or runs again the sources
   * of facts that may be out of date (invalidate). Starts a job and returns its id; work that is
   * inline is done when this returns, the rest is on the queue under the same job.
   */
  async trigger(spaceId: string, trigger: Trigger): Promise<{ jobId: string }> {
    let work: Work[];
    if (trigger.type === "input") {
      const producer = this.producer(trigger.producer);
      const input = parseInput(producer, trigger.props); // bad props start no job
      work = [
        {
          source: producer.source(input, this.newId()),
          producer,
          input,
          why: "requested",
          depth: 0,
        },
      ];
    } else {
      work = [];
      const facts = await this.store.current(spaceId, trigger.refs);
      for (const source of new Set(facts.map((f) => f.source))) {
        const row = await this.store.source(spaceId, source);
        const w = row && this.workOf(row, "requested", 0);
        if (w) work.push(w);
      }
      // A fact not there yet is built, if anything builds it.
      for (const ref of trigger.refs) {
        if (
          facts.some((f) => kindName(f.kind) === ref.kind && f.key === ref.key)
        )
          continue;
        const w = this.builderOf(ref, "requested", 0);
        if (w && !work.some((x) => x.source === w.source)) work.push(w);
      }
    }

    const jobId = this.newId();
    await this.commitRetrying(
      spaceId,
      async (now) => {
        const row: JobRow = {
          id: jobId,
          trigger,
          startedAt: now,
          finishedAt: null,
          outcome: emptyOutcome(),
        };
        return {
          events: [
            {
              type: "JobStarted",
              payload: { jobId, trigger },
              set: { jobs: [row] },
            },
          ],
          result: null,
        };
      },
      jobId,
    );
    await this.process(spaceId, work, jobId);
    await this.finishJob(spaceId, jobId);
    return { jobId };
  }

  /** One job: what started it, whether it finished, what it did. */
  job(spaceId: string, jobId: string) {
    return this.store.job(spaceId, jobId);
  }

  /** A space's jobs, newest first. */
  jobs(spaceId: string, limit = 20) {
    return this.store.jobs(spaceId, limit);
  }

  /** What a space has queued or running: which producers, for which sources. */
  async pending(
    spaceId: string,
  ): Promise<{ producer: string; source: string; state: string }[]> {
    const steps = await this.store.stepsIn(spaceId, ["queued", "running"]);
    return steps.map((s) => ({
      producer: s.producer,
      source: s.source,
      state: s.state,
    }));
  }

  /** Runs one queued step: what a queue consumer calls with the step id it was sent. */
  async runStep(stepId: string): Promise<void> {
    const claimed = await this.claim(stepId);
    if (!claimed) return;
    const { spaceId, step } = claimed;
    if (step.effect) {
      await this.deliver(spaceId, step, step.effect);
      if (step.jobId) await this.finishJob(spaceId, step.jobId);
      return;
    }

    const work: Work = {
      source: step.source,
      producer: this.producer(step.producer),
      input: step.input,
      why: step.why,
      depth: step.depth,
    };
    const { outcome, run } = await this.execute(spaceId, work, step.attempt);

    const checked = "checked" in outcome ? outcome.checked : null;
    if (checked?.ok === "later" || ("failed" in outcome && !outcome.final)) {
      const reason =
        checked?.ok === "later"
          ? checked.reason
          : (outcome as { failed: string }).failed;
      if (step.attempt < this.limits.maxAttempts) {
        const wait =
          checked?.ok === "later" && checked.retryAfterSeconds
            ? checked.retryAfterSeconds
            : this.backoff(step.attempt);
        return this.retryLater(spaceId, step, reason, wait);
      }
      return this.finish(
        spaceId,
        work,
        {
          failed: `Gave up after ${step.attempt} attempts: ${reason}`,
          final: true,
        },
        run,
        step,
      );
    }
    return this.finish(spaceId, work, outcome, run, step);
  }

  /**
   * Recovery on touch: there is no timer, so whoever touches a space calls this first. It rebuilds
   * the space's projections when an older evolve wrote them, sends again the steps no worker took,
   * and takes back the ones whose worker died (their lease passed).
   */
  async recover(
    spaceId: string,
  ): Promise<{ rebuilt: boolean; resent: number }> {
    let rebuilt = false;
    if (!(await this.projectionsCurrent(spaceId))) {
      await this.rebuild(spaceId);
      rebuilt = true;
    }
    const now = this.clock.now();
    let resent = 0;
    for (const step of await this.store.overdue(spaceId, now)) {
      const handedAt = Math.max(
        Date.parse(step.sentAt ?? step.dueAt),
        Date.parse(step.dueAt),
      );
      if (
        step.state === "queued" &&
        handedAt > Date.parse(now) - this.limits.resendSeconds * 1000
      ) {
        continue;
      }
      const row: StepRow = {
        ...step,
        state: "queued",
        sentAt: now,
        leaseUntil: null,
      };
      const ok = await this.commitRetrying(
        spaceId,
        async () => ({
          events: [
            {
              type: "StepResent",
              payload: { stepId: step.id, was: step.state },
              set: { steps: [row] },
            },
          ],
          result: true,
        }),
        step.jobId,
      );
      if (ok) {
        await this.sink.send({ spaceId, stepId: step.id });
        resent += 1;
      }
    }
    return { rebuilt, resent };
  }

  /** The current facts of a kind (all keys, or one). */
  /** One source's state: what it reads, when it last ran and last ran well, why it last failed. */
  source(spaceId: string, source: string) {
    return this.store.source(spaceId, source);
  }

  facts(spaceId: string, kind: string, key: string = EVERY) {
    return this.store.current(spaceId, [{ kind, key }]);
  }

  /** A space's log. */
  events(spaceId: string, afterSeq?: number) {
    return this.store.events(spaceId, afterSeq);
  }

  /** Whether a space's projections were written by this engine's evolve; a new space counts. */
  async projectionsCurrent(spaceId: string): Promise<boolean> {
    const version = await this.store.projectionVersion(spaceId);
    if (version === PROJECTION_VERSION) return true;
    return version === null && (await this.store.head(spaceId)) === 0;
  }

  /**
   * Throws a space's projections away and writes them again from its log, recording a
   * ProjectionsRebuilt event. Returns how many events were replayed.
   */
  async rebuild(spaceId: string): Promise<{ events: number }> {
    for (let i = 0; i <= this.limits.commitRetries; i++) {
      const head = await this.store.head(spaceId);
      const from = await this.store.projectionVersion(spaceId);
      const log = await this.store.events(spaceId);
      const replay = log.map((e) => ({
        seq: e.seq,
        at: e.at,
        writes: evolve(e),
      }));
      const ok = await this.store.rebuild(
        spaceId,
        head,
        this.clock.now(),
        {
          type: "ProjectionsRebuilt",
          payload: { from, to: PROJECTION_VERSION, events: log.length },
        },
        replay,
        [{ t: "version", version: PROJECTION_VERSION }],
      );
      if (ok) return { events: log.length };
    }
    throw new EngineError(
      `Lost the race to rebuild ${spaceId} ${this.limits.commitRetries + 1} times`,
    );
  }

  // --- a pass ---------------------------------------------------------------------------------

  /** Runs inline work at once and queues the rest, following every change, until nothing is left. */
  private async process(
    spaceId: string,
    initial: Work[],
    jobId: string | null,
  ): Promise<void> {
    const queue: Work[] = [];
    const push = (w: Work) => {
      if (!queue.some((q) => q.source === w.source)) queue.push(w);
    };
    initial.forEach(push);
    const toSend: StepRow[] = [];
    let taken = 0;
    while (queue.length > 0) {
      if (++taken > this.limits.maxPass)
        throw new EngineError(
          `A pass in ${spaceId} took over ${this.limits.maxPass} runs`,
        );
      const w = queue.shift() as Work;
      if (w.producer.mode === "inline") {
        const { outcome, run } = await this.execute(spaceId, w, 1);
        const later =
          "checked" in outcome && outcome.checked.ok === "later"
            ? outcome.checked.reason
            : null;
        const next = await this.record(
          spaceId,
          w,
          later === null
            ? outcome
            : {
                failed: `An inline producer cannot wait: ${later}`,
                final: true,
              },
          run,
          null,
          jobId,
        );
        next.forEach(push);
      } else {
        const step = await this.enqueue(spaceId, w, jobId);
        if (step) toSend.push(step);
      }
    }
    for (const step of toSend)
      await this.sink.send({ spaceId, stepId: step.id });
  }

  /** Queues a source's run, unless one is already waiting. */
  private async enqueue(
    spaceId: string,
    w: Work,
    jobId: string | null,
  ): Promise<StepRow | null> {
    return this.commitRetrying(
      spaceId,
      async (now) => {
        if (
          (await this.store.stepsOf(spaceId, w.source, ["queued"])).length > 0
        )
          return { events: [], result: null };
        const row: StepRow = {
          id: this.newId(),
          jobId,
          source: w.source,
          producer: w.producer.name,
          input: w.input,
          why: w.why,
          depth: w.depth,
          effect: null,
          state: "queued",
          attempt: 0,
          dueAt: now,
          sentAt: now,
          leaseUntil: null,
          reason: null,
        };
        const src =
          (await this.store.source(spaceId, w.source)) ?? this.freshSource(w);
        return {
          events: [
            {
              type: "StepQueued",
              payload: {
                stepId: row.id,
                source: w.source,
                producer: producerId(w.producer),
                why: w.why,
              },
              set: {
                sources: [
                  { ...src, producer: w.producer.name, input: w.input },
                ],
                steps: [row],
              },
            },
          ],
          result: row,
        };
      },
      jobId,
    );
  }

  /** Runs a producer on the current facts it reads. Never throws: a throw is an outcome. */
  private async execute(
    spaceId: string,
    w: Work,
    attempt: number,
  ): Promise<{ outcome: Outcome; run: Run }> {
    const run: Run = { id: this.newId(), used: [] };
    try {
      const src = await this.store.source(spaceId, w.source);
      // `named` tells a producer what was given up on: asked for, settled, and still absent. What is
      // still being built is not named, so it is asked for again rather than gone without.
      const asked = src?.named ?? [];
      const named = asked.filter(
        (r) => !(src?.awaiting ?? []).some((a) => same(a, r)),
      );
      const reads = union(
        union(w.producer.reads?.(w.input) ?? [], src?.reads ?? []),
        asked,
      );
      const facts = await this.store.current(spaceId, reads);
      run.used = facts.map((f) => f.id);
      const ctx = makeContext({
        input: w.input,
        spaceId,
        facts,
        previous: await this.store.currentBySource(spaceId, w.source),
        named,
        attempt,
        services: this.services as unknown,
        observationId: run.id,
        now: this.clock.now(),
      });
      const produced = await w.producer.run(ctx);
      return {
        outcome: {
          checked: checkProduced(w.producer, produced, (id) =>
            this.registry.kind(id),
          ),
        },
        run,
      };
    } catch (e) {
      // A result that breaks its contract fails the same way every time: no retry.
      return {
        outcome: { failed: message(e), final: e instanceof ProducedError },
        run,
      };
    }
  }

  /** Records a run that is over, then everything it changed and every waiter it settled. */
  private async finish(
    spaceId: string,
    w: Work,
    outcome: Outcome,
    run: Run,
    step: StepRow,
  ): Promise<void> {
    const next = await this.record(spaceId, w, outcome, run, step, step.jobId);
    await this.process(spaceId, next, step.jobId);
    if (step.jobId) await this.finishJob(spaceId, step.jobId);
  }

  /** Commits a run's outcome; returns the work it leads to. */
  private async record(
    spaceId: string,
    w: Work,
    outcome: Outcome,
    run: Run,
    step: StepRow | null,
    jobId: string | null,
  ): Promise<Work[]> {
    const pid = producerId(w.producer);
    const observation = {
      id: run.id,
      producer: pid,
      source: w.source,
      input: w.input,
      why: w.why,
      used: run.used,
    };
    const result = await this.commitRetrying(
      spaceId,
      async (now) => {
        const events: NewEvent[] = [];
        const facts: FactWrite[] = [];
        const uncurrent: { kindName: string; key: string }[] = [];
        const sources: SourceRow[] = [];
        const steps: StepRow[] = [];
        const src: SourceRow =
          (await this.store.source(spaceId, w.source)) ?? this.freshSource(w);
        const declared = w.producer.reads?.(w.input) ?? [];
        const changes: FactRef[] = [];
        const effectSteps: StepRow[] = [];
        let build: Work[] = [];
        let settled = true;
        let next: SourceRow;
        let stepState: StepRow["state"] = "done";
        let main: NewEvent;
        const checked = "checked" in outcome ? outcome.checked : null;

        if (checked?.ok === true) {
          const before = await this.store.currentBySource(spaceId, w.source);
          const keys = checked.facts.map((f) => ({
            kind: kindName(f.kind),
            key: f.key,
          }));
          const existing = await this.store.current(spaceId, keys);
          for (const f of checked.facts) {
            const name = kindName(f.kind);
            const was = existing.find(
              (e) => kindName(e.kind) === name && e.key === f.key,
            );
            // The same fact again is not written: it stays as the run that first recorded it left it.
            if (
              was &&
              was.kind === f.kind &&
              was.digest === f.digest &&
              stableJson(was.value) === stableJson(f.value)
            )
              continue;
            facts.push({
              id: this.newId(),
              observation: run.id,
              kind: f.kind,
              kindName: name,
              key: f.key,
              source: w.source,
              value: f.value,
              at: f.at,
              digest: f.digest,
            });
            if (!was || was.digest !== f.digest)
              changes.push({ kind: name, key: f.key });
          }
          for (const b of before) {
            const name = kindName(b.kind);
            if (!keys.some((k) => k.kind === name && k.key === b.key)) {
              uncurrent.push({ kindName: name, key: b.key });
              changes.push({ kind: name, key: b.key });
            }
          }
          main =
            facts.length === 0 &&
            uncurrent.length === 0 &&
            checked.effects.length === 0
              ? // Nothing new: only that it ran, and what it cost.
                {
                  type: "Unchanged",
                  payload: {
                    observation: {
                      id: run.id,
                      producer: pid,
                      source: w.source,
                      why: w.why,
                      cost: checked.cost,
                    },
                  },
                }
              : {
                  type: "Observed",
                  payload: {
                    observation: {
                      ...observation,
                      evidence: checked.evidence,
                      cost: checked.cost,
                    },
                    changed: changes,
                    facts: checked.facts.length,
                  },
                };
          for (const intent of checked.effects) {
            const id = digestOf([w.source, intent.name, intent.deps]);
            if (await this.store.effectExists(spaceId, id)) continue;
            const row: StepRow = {
              id: this.newId(),
              jobId,
              source: w.source,
              producer: w.producer.name,
              input: null,
              why: w.why,
              depth: w.depth,
              effect: intent,
              state: "queued",
              attempt: 0,
              dueAt: now,
              sentAt: now,
              leaseUntil: null,
              reason: null,
            };
            effectSteps.push(row);
            events.push({
              type: "EffectQueued",
              payload: {
                stepId: row.id,
                source: w.source,
                name: intent.name,
                deps: intent.deps,
              },
              set: {
                effects: [{ id, source: w.source, name: intent.name }],
                steps: [row],
              },
            });
          }
          // What it discovered it reads (by reporting it missing) stays read while it exists, so a
          // change to it runs this again and the next run is given it without asking.
          const discovered = union(src.reads, src.named).filter(
            (r) => r.key !== EVERY && !declared.some((d) => same(d, r)),
          );
          const kept = (await this.store.current(spaceId, discovered)).map(
            (f) => ({ kind: kindName(f.kind), key: f.key }),
          );
          next = {
            ...src,
            // Facts still being built stay read too: when they land, this runs again.
            reads: union(union(declared, kept), src.awaiting),
            awaiting: [],
            named: [],
            rounds: 0,
            lastAttemptAt: now,
            lastOkAt: now,
            lastReason: null,
          };
        } else if (
          checked?.ok === "missing" &&
          !(await this.stuck(spaceId, src, checked.missing))
        ) {
          const missing = checked.missing;
          const present = (await this.store.current(spaceId, missing)).map(
            (f) => ({ kind: kindName(f.kind), key: f.key }),
          );
          const named = union(src.named, missing);
          const awaiting: FactRef[] = [];
          for (const ref of missing) {
            if (present.some((p) => same(p, ref))) continue; // it exists: reading it is enough
            const builder = this.builderOf(ref, "needed", w.depth + 1);
            if (!builder) continue; // nothing can build it: settled at once, given up on
            build.push(builder);
            awaiting.push(ref);
          }
          main = {
            type: "StepMissing",
            payload: { observation, missing },
          };
          const reasked = missing.some(
            (r) =>
              src.named.some((n) => same(n, r)) &&
              !src.awaiting.some((a) => same(a, r)),
          );
          next = {
            ...src,
            reads: union(union(declared, src.reads), named),
            awaiting,
            named,
            rounds: reasked ? src.rounds + 1 : src.rounds,
            lastAttemptAt: now,
          };
          settled = false;
          // Nothing it lacks needs building: run it again at once, given what exists, told what was
          // given up on.
          if (awaiting.length === 0) build = [w];
        } else {
          const reason =
            checked?.ok === false
              ? checked.reason
              : checked?.ok === "missing"
                ? `Still missing after ${this.limits.maxRounds} rounds: ${checked.missing.map((r) => `${r.kind}:${r.key}`).join(", ")}`
                : "failed" in outcome
                  ? outcome.failed
                  : "unexpected outcome";
          const failed = checked?.ok !== false;
          if (failed) stepState = "failed";
          main = {
            type: failed ? "RunFailed" : "Attempted",
            payload: { observation, reason },
          };
          next = {
            ...src,
            reads: declared,
            awaiting: [],
            named: [],
            rounds: 0,
            lastAttemptAt: now,
            lastReason: reason,
          };
        }

        sources.push(next);
        if (step)
          steps.push({
            ...step,
            state: stepState,
            leaseUntil: null,
            reason: next.lastReason,
          });

        // Waiters: sources whose awaited facts this run built, or gave up on.
        const settles = (r: FactRef) =>
          changes.some((c) => same(c, r)) ||
          (settled && this.builderOf(r, "needed", 0)?.source === w.source);
        const work: Work[] = [...build];
        const deeper = w.depth + 1;
        for (const other of await this.store.sources(spaceId)) {
          if (other.source === w.source) continue;
          const reads = union(other.reads, other.named);
          const rest = other.awaiting.filter((r) => !settles(r));
          if (rest.length !== other.awaiting.length) {
            sources.push({ ...other, awaiting: rest });
            if (rest.length === 0)
              this.pushWork(work, other, "dependent", deeper);
          } else if (reads.some((r) => changes.some((c) => matches(r, c)))) {
            this.pushWork(work, other, "dependent", deeper);
          }
        }
        // Standing producers that never ran start when a fact they read first appears.
        for (const p of this.registry.producers.values()) {
          if (!p.standing) continue;
          const input = parseInput(p, {});
          const source = p.source(input, "");
          if (source === w.source || work.some((x) => x.source === source))
            continue;
          if (
            !(p.reads?.(input) ?? []).some((r) =>
              changes.some((c) => matches(r, c)),
            )
          )
            continue;
          if (!(await this.store.source(spaceId, source)))
            work.push({
              source,
              producer: p,
              input,
              why: "dependent",
              depth: deeper,
            });
        }

        // The job sums what its runs did, and stops spreading past its caps.
        const job = jobId ? await this.store.job(spaceId, jobId) : null;
        let allowed = work;
        if (job) {
          const o = job.outcome;
          const runs = o.runs + 1;
          const reasons = next.lastReason ? [next.lastReason] : [];
          allowed = [];
          let capped = 0;
          for (const x of work) {
            const tooDeep = x.depth > this.limits.maxDepth;
            const tooMany = runs + allowed.length >= this.limits.maxJobRuns;
            if (tooDeep || tooMany) {
              capped += 1;
              reasons.push(
                tooDeep
                  ? `Stopped at depth ${this.limits.maxDepth}: ${x.source} not run`
                  : `Stopped at ${this.limits.maxJobRuns} runs: ${x.source} not run`,
              );
            } else allowed.push(x);
          }
          const failed = stepState === "failed";
          main.set = {
            ...main.set,
            jobs: [
              {
                ...job,
                outcome: {
                  runs,
                  changed: o.changed + changes.length,
                  failed: o.failed + (failed ? 1 : 0),
                  cost:
                    o.cost + (checked?.ok === true ? (checked.cost ?? 0) : 0),
                  reasons: [...o.reasons, ...reasons].slice(-5),
                  capped: (o.capped ?? 0) + capped,
                },
              },
            ],
          };
        }
        main.set = {
          ...main.set,
          ...(facts.length ? { facts } : {}),
          ...(uncurrent.length ? { uncurrent } : {}),
          sources,
          ...(steps.length ? { steps } : {}),
        };
        return {
          events: [main, ...events],
          result: { work: allowed, effectSteps },
        };
      },
      jobId,
    );

    for (const step of result.effectSteps)
      await this.sink.send({ spaceId, stepId: step.id });
    return result.work;
  }

  /** A source that keeps asking for what was already given up on is stuck: it is recorded as failed. */
  private async stuck(
    _spaceId: string,
    src: SourceRow,
    missing: FactRef[],
  ): Promise<boolean> {
    const reasked = missing.some(
      (r) =>
        src.named.some((n) => same(n, r)) &&
        !src.awaiting.some((a) => same(a, r)),
    );
    return reasked && src.rounds + 1 >= this.limits.maxRounds;
  }

  /**
   * The run that builds a missing fact: its kind's builder, with props for its key. A builder's
   * source must depend on its props only, so the same fact always names the same source.
   */
  private builderOf(ref: FactRef, why: StepWhy, depth: number): Work | null {
    if (ref.key === EVERY) return null;
    const builder = this.registry.builder(ref.kind);
    const producer = builder && this.registry.producer(builder.producer);
    if (!builder || !producer) return null;
    const input = parseInput(producer, builder.input(ref.key));
    return {
      source: producer.source(input, ""),
      producer: producer as Producer<unknown, unknown>,
      input,
      why,
      depth,
    };
  }

  // --- steps ----------------------------------------------------------------------------------

  private async claim(
    stepId: string,
  ): Promise<{ spaceId: string; step: StepRow } | null> {
    const found = await this.store.step(stepId);
    if (!found) return null;
    const { spaceId } = found;
    return this.commitRetrying(
      spaceId,
      async (now) => {
        const current = await this.store.step(stepId);
        if (!current) return { events: [], result: null };
        const leaseLive =
          current.state === "running" &&
          current.leaseUntil !== null &&
          current.leaseUntil > now;
        if (current.state === "done" || current.state === "failed" || leaseLive)
          return { events: [], result: null };
        if (current.state === "queued" && current.dueAt > now)
          return { events: [], result: null };
        const step: StepRow = {
          ...withoutSpace(current),
          state: "running",
          attempt: current.attempt + 1,
          leaseUntil: addSeconds(now, this.limits.leaseSeconds),
        };
        return {
          events: [
            {
              type: "StepStarted",
              payload: { stepId, source: step.source, attempt: step.attempt },
              set: { steps: [step] },
            },
          ],
          result: { spaceId, step },
        };
      },
      found.jobId,
    );
  }

  private async retryLater(
    spaceId: string,
    step: StepRow,
    reason: string,
    waitSeconds: number,
  ): Promise<void> {
    const ok = await this.commitRetrying(
      spaceId,
      async (now) => {
        const row: StepRow = {
          ...step,
          state: "queued",
          dueAt: addSeconds(now, waitSeconds),
          sentAt: now,
          leaseUntil: null,
          reason,
        };
        return {
          events: [
            {
              type: "StepDeferred",
              payload: {
                stepId: step.id,
                source: step.source,
                reason,
                waitSeconds,
              },
              set: { steps: [row] },
            },
          ],
          result: true,
        };
      },
      step.jobId,
    );
    if (ok)
      await this.sink.send(
        { spaceId, stepId: step.id },
        { delaySeconds: waitSeconds },
      );
  }

  private async deliver(
    spaceId: string,
    step: StepRow,
    intent: EffectIntent,
  ): Promise<void> {
    const handler = this.effects[intent.name];
    let failure: string | null = handler
      ? null
      : `No handler for effect ${intent.name}`;
    if (handler) {
      try {
        await handler(intent, { spaceId, services: this.services });
      } catch (e) {
        failure = message(e);
        if (step.attempt < this.limits.maxAttempts)
          return this.retryLater(
            spaceId,
            step,
            failure,
            this.backoff(step.attempt),
          );
      }
    }
    await this.commitRetrying(
      spaceId,
      async () => ({
        events: [
          {
            type: failure ? "EffectFailed" : "EffectDone",
            payload: {
              stepId: step.id,
              name: intent.name,
              deps: intent.deps,
              ...(failure ? { reason: failure } : {}),
            },
            set: {
              steps: [
                {
                  ...step,
                  state: failure ? "failed" : "done",
                  leaseUntil: null,
                  reason: failure,
                },
              ],
            },
          },
        ],
        result: true,
      }),
      step.jobId,
    );
  }

  /** Finishes a job once none of its steps is queued or running, with what it did. */
  private async finishJob(spaceId: string, jobId: string): Promise<void> {
    await this.commitRetrying(
      spaceId,
      async (now) => {
        const job = await this.store.job(spaceId, jobId);
        if (!job || job.finishedAt) return { events: [], result: null };
        const pending = await this.store.stepsOfJob(spaceId, jobId, [
          "queued",
          "running",
        ]);
        if (pending.length > 0) return { events: [], result: null };
        return {
          events: [
            {
              type: "JobFinished",
              payload: { jobId, outcome: job.outcome },
              set: { jobs: [{ ...job, finishedAt: now }] },
            },
          ],
          result: null,
        };
      },
      jobId,
    );
  }

  // --- helpers --------------------------------------------------------------------------------

  /**
   * Load, decide, commit; again from the top when another commit landed first. A decision is a list
   * of events; each is stored with the state it sets, followed by the projection writes evolve
   * derives from it, so committing and replaying write the same rows.
   */
  private async commitRetrying<T>(
    spaceId: string,
    decide: (now: string) => Promise<{ events: NewEvent[]; result: T }>,
    jobId: string | null = null,
  ): Promise<T> {
    for (let i = 0; i <= this.limits.commitRetries; i++) {
      const head = await this.store.head(spaceId);
      const now = this.clock.now();
      const { events, result } = await decide(now);
      if (events.length === 0) return result;
      // A space's first event records which projections it is written for.
      if (head === 0) {
        const [first] = events as [NewEvent];
        events[0] = {
          ...first,
          set: { ...first.set, version: PROJECTION_VERSION },
        };
      }
      const writes: Write[] = [];
      for (const e of events) {
        const payload = e.set ? { ...e.payload, set: e.set } : e.payload;
        // Every event a job causes carries its id.
        writes.push({ t: "event", type: e.type, payload, jobId });
        writes.push(...evolve({ payload }));
      }
      if (await this.store.commit(spaceId, head, now, writes)) return result;
    }
    throw new EngineError(
      `Lost the race to commit in ${spaceId} ${this.limits.commitRetries + 1} times`,
    );
  }

  private producer(name: string): Producer<unknown, unknown> {
    const p = this.registry.producer(name);
    if (!p) throw new EngineError(`No producer ${name}`);
    return p as Producer<unknown, unknown>;
  }

  private workOf(row: SourceRow, why: StepWhy, depth: number): Work | null {
    const p = this.registry.producer(row.producer);
    return p
      ? {
          source: row.source,
          producer: p as Producer<unknown, unknown>,
          input: row.input,
          why,
          depth,
        }
      : null;
  }

  private pushWork(work: Work[], row: SourceRow, why: StepWhy, depth: number) {
    const w = this.workOf(row, why, depth);
    if (w && !work.some((x) => x.source === w.source)) work.push(w);
  }

  private freshSource(w: Work): SourceRow {
    return {
      source: w.source,
      producer: w.producer.name,
      input: w.input,
      reads: w.producer.reads?.(w.input) ?? [],
      awaiting: [],
      named: [],
      rounds: 0,
      lastAttemptAt: null,
      lastOkAt: null,
      lastReason: null,
    };
  }

  private backoff(attempt: number): number {
    const b = this.limits.backoffSeconds;
    return b[Math.min(attempt - 1, b.length - 1)] ?? 60;
  }
}

/** A step row without the space it belongs to, as events carry it. */
function withoutSpace(step: StepRow & { spaceId?: string }): StepRow {
  const { spaceId: _ignored, ...row } = step;
  return row;
}

/** A random id from the runtime's Web Crypto, which every target (Workers, Node, browsers) has. */
function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID(): string } }).crypto;
  if (!c) throw new EngineError("No crypto.randomUUID here: pass newId");
  return c.randomUUID();
}

/** JSON with object keys sorted, so two equal values compare equal whatever their key order. */
function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : x,
  );
}
