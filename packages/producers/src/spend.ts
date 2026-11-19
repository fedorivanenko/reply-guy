import { EVERY, isOf, kindId, newFact, ref } from "@kbs/core";
import {
  type Credits,
  creditsKind,
  type Judging,
  judgingKind,
  ME,
  type Post,
  postKind,
  SPEND_DAYS,
  type Usage,
  type UsageDay,
  usageKind,
  type Verdict,
  verdictKind,
} from "@reply-guy/facts";
import { z } from "zod";
import { define } from "./services.ts";

const DAY = 86_400_000;
const utcDay = (iso: string) => iso.slice(0, 10);
/** The UTC days still inside the last SPEND_DAYS, today included. */
const inWindow = (day: string, now: string) =>
  Date.parse(utcDay(now)) - Date.parse(day) < SPEND_DAYS * DAY;
const cents = (usd: number) => Math.round(usd * 1e6) / 1e6;

/** A usage fact with one more read added to today: what a read from X returns alongside its facts. */
export function addUsage(
  before: Usage | undefined,
  now: string,
  read: { posts: number; users: number; usd: number },
): Usage {
  const today = utcDay(now);
  const days = (before?.days ?? []).filter((d) => inWindow(d.day, now));
  const current = days.find((d) => d.day === today);
  const next: UsageDay = {
    day: today,
    posts: (current?.posts ?? 0) + read.posts,
    users: (current?.users ?? 0) + read.users,
    usd: cents((current?.usd ?? 0) + read.usd),
  };
  return { days: [...days.filter((d) => d.day !== today), next] };
}

/**
 * Counts what judging each watched account's posts has cost, per UTC day, for the last SPEND_DAYS.
 * Standing: runs whenever a verdict changes. Each judgement is counted once, on the day it was
 * made, at the cost the triage reported (a reused answer costs nothing); a post counts as relevant
 * once, the first time a verdict says so.
 */
export const judgingTally = define({
  name: "judging.tally",
  version: 1,
  label: "Count what judging posts costs",
  description: `Counts, per watched account and UTC day, how many posts were judged, how many were relevant and what judging them cost, for the last ${SPEND_DAYS} days.`,
  input: z.object({}),
  produces: [kindId(judgingKind)],
  source: () => "judging|me",
  reads: () => [ref(verdictKind, EVERY), ref(postKind, EVERY)],
  standing: true,
  mode: "inline",
  async run({ every, previous, now }) {
    const accountOf = new Map(
      every(postKind).map((f) => [f.key, (f.value as Post).accountId]),
    );
    const tallies = new Map(
      previous
        .filter((f) => isOf(f, judgingKind))
        .map((f) => [f.key, f.value as Judging]),
    );
    const live = { counted: new Set<string>(), relevant: new Set<string>() };
    for (const { key: postId, value, at } of every(verdictKind)) {
      const v = value as Verdict;
      const account = accountOf.get(postId);
      if (!account) continue;
      const t = tallies.get(account) ?? {
        days: [],
        counted: [],
        relevantCounted: [],
      };
      const judgement = `${postId}|${v.asked ?? ""}`;
      live.counted.add(judgement);
      const fresh = !t.counted.includes(judgement);
      const nowRelevant = v.relevant && !t.relevantCounted.includes(postId);
      if (v.relevant) live.relevant.add(postId);
      if (!fresh && !nowRelevant) continue;
      const day = utcDay(at);
      const d = t.days.find((x) => x.day === day) ?? {
        day,
        judged: 0,
        relevant: 0,
        usd: 0,
      };
      const next = {
        day,
        judged: d.judged + (fresh ? 1 : 0),
        relevant: d.relevant + (nowRelevant ? 1 : 0),
        usd: cents(d.usd + (fresh ? (v.cost ?? 0) : 0)),
      };
      tallies.set(account, {
        days: [...t.days.filter((x) => x.day !== day), next].sort((a, b) =>
          a.day.localeCompare(b.day),
        ),
        counted: fresh ? [...t.counted, judgement] : t.counted,
        relevantCounted: nowRelevant
          ? [...t.relevantCounted, postId]
          : t.relevantCounted,
      });
    }
    return {
      ok: true,
      facts: [...tallies].map(([account, t]) =>
        newFact(
          judgingKind,
          account,
          {
            days: t.days.filter((d) => inWindow(d.day, now)),
            // Forget what left with its verdict: it cannot come back.
            counted: t.counted.filter((c) => live.counted.has(c)),
            relevantCounted: t.relevantCounted.filter((p) =>
              live.relevant.has(p),
            ),
          },
          now,
        ),
      ),
    };
  },
});

/**
 * Reads what is left to spend on X and on the AI Gateway, on each pull. Keeps the first balance of
 * each UTC day, so what was spent from one day to the next shows. A balance that cannot be read is
 * left null, with the reason; the other is still recorded.
 */
export const creditsRead = define({
  name: "credits.read",
  version: 1,
  label: "Read what is left to spend",
  description:
    "Reads the credit balance left on X and on the AI Gateway, and keeps each UTC day's first balance.",
  input: z.object({}),
  produces: [kindId(creditsKind)],
  source: () => "credits|me",
  mode: "queued",
  async run({ previous, services, now }) {
    const before = previous.find((f) => isOf(f, creditsKind))?.value as
      | Credits
      | undefined;
    const [x, ai] = await Promise.all([
      services.credits.x(),
      services.credits.ai(),
    ]);
    const problems = [
      ...(x.ok ? [] : [`X: ${x.reason}`]),
      ...(ai.ok ? [] : [`AI Gateway: ${ai.reason}`]),
    ];
    const today = utcDay(now);
    const days = (before?.days ?? []).filter((d) => inWindow(d.day, now));
    const first = days.find((d) => d.day === today);
    const xTotal = x.ok ? x.value.total : null;
    const aiBalance = ai.ok ? ai.value.balance : null;
    const todays = {
      day: today,
      x: first?.x ?? xTotal,
      ai: first?.ai ?? aiBalance,
    };
    const value: Credits = {
      x: x.ok ? x.value : null,
      ai: ai.ok ? ai.value : null,
      problems,
      readAt: now,
      days: [...days.filter((d) => d.day !== today), todays],
    };
    return { ok: true, facts: [newFact(creditsKind, ME, value, now)] };
  },
});
