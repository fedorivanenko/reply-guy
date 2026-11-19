import { InputError } from "@kbs/core";
import {
  type Actor,
  type Engine,
  input,
  invalidate,
  type JobRow,
} from "@kbs/engine";
import { type SkillActive, skillActiveKind, skillId } from "@kbs/skill";
import {
  type Answer,
  type Credits,
  type Inbox,
  type Interest,
  type Judging,
  ME,
  type MyReply,
  notForMeReason,
  SPEND_DAYS,
  type Timeline,
  type Usage,
  type Verdict,
  type Watch,
  WINDOW_HOURS,
} from "@reply-guy/facts";
import {
  cutoffOf,
  REV3,
  type Services,
  TRIAGE_PRODUCER,
} from "@reply-guy/producers";
import { z } from "zod";

// What you can do with reply-guy: the single source both surfaces (JSON and MCP) project. A command
// writes by triggering the engine (and returns the job's id) or only reads (and starts no job). It
// sees a user id and the engine, never how the caller signed in.

export interface CommandContext {
  engine: Engine<Services>;
  userId: string;
}

export interface Command<P extends z.ZodObject = z.ZodObject> {
  name: string;
  /** Read by people in docs and by models in MCP: say what it does and when to call it. */
  description: string;
  props: P;
  run(
    ctx: CommandContext,
    props: z.output<P>,
  ): Promise<Record<string, unknown>>;
  /** A few lines for a model to read; the full result goes along as structured content. */
  summarize(result: Record<string, unknown>): string;
}

const command = <P extends z.ZodObject>(c: Command<P>): Command =>
  c as unknown as Command;

/** Each user is one space. */
export const spaceOf = (userId: string) => `user:${userId}`;
const you = (userId: string): Actor => ({ kind: "user", id: userId });

const write = async (ctx: CommandContext, producer: string, props: unknown) =>
  ctx.engine.trigger(
    spaceOf(ctx.userId),
    input(producer, props, you(ctx.userId)),
  );

const currentValue = async <V>(
  ctx: CommandContext,
  kind: string,
  key: string,
) =>
  (await ctx.engine.facts(spaceOf(ctx.userId), kind, key))[0]?.value as
    | V
    | undefined;

const handle = z.string().min(1).describe("An X handle, with or without @");

export const watch = command({
  name: "watch",
  description:
    "Start watching an X account. Only posts from now on count: nothing from before the watch is read. Call pull to read new posts; each is judged against your interest. Returns a job id: call status with it to see when the account is found.",
  props: z.object({
    handle,
    note: z
      .string()
      .max(500)
      .optional()
      .describe("Why you watch them; kept with the watch"),
  }),
  run: async (ctx, p) => ({ jobId: (await write(ctx, "watch.set", p)).jobId }),
  summarize: (r) =>
    `Watching started (job ${r.jobId}). Call status with this job id to see when the first read is done.`,
});

export const unwatch = command({
  name: "unwatch",
  description: "Stop watching an X account. Its posts leave the inbox.",
  props: z.object({ handle }),
  run: async (ctx, p) => ({
    jobId: (
      await write(ctx, "watch.set", { handle: p.handle, watching: false })
    ).jobId,
  }),
  summarize: (r) => `Stopped watching (job ${r.jobId}).`,
});

export const setInterest = command({
  name: "set_interest",
  description:
    "Say who you are and what makes a post worth replying to: a line about you (what you build, your field), topics you reply about, topics to skip, and how sure the judgement must be (0 to 1, default 0.6). Without topics, anything that is not noise is considered. Open posts are judged again. The threshold is where the triage starts: it tunes it from your judgements (not for me, worth answering, replied) unless pinThreshold keeps yours; a new threshold alone asks the triage nothing again.",
  props: z.object({
    me: z
      .string()
      .max(500)
      .optional()
      .describe("Who you are and what you build, in a line or two"),
    topics: z.array(z.string().min(1)).optional(),
    skip: z.array(z.string().min(1)).optional(),
    threshold: z.number().min(0).max(1).optional(),
    pinThreshold: z
      .boolean()
      .optional()
      .describe(
        "Keep this threshold. Otherwise the triage tunes it from your judgements, starting here.",
      ),
  }),
  run: async (ctx, p) => {
    const { jobId } = await write(ctx, "interest.set", p);
    return {
      jobId,
      interest: await currentValue<Interest>(ctx, "interest", ME),
    };
  },
  summarize: (r) => {
    const i = r.interest as Interest | undefined;
    return i
      ? `Interest set${i.me ? ` for "${i.me}"` : ""}: ${i.topics.length ? i.topics.join(", ") : "any topic"}${i.skip.length ? `; skipping ${i.skip.join(", ")}` : ""}; threshold ${i.threshold}.`
      : "Interest could not be set.";
  },
});

export const inbox = command({
  name: "inbox",
  description:
    "List the posts worth replying to, best first: who wrote them, the text, a link, how likely they are worth it, and the kind of reply that fits (give your view, ask about the craft, share your story, show up). Also lists the answers to your replies by the authors you replied to (mark one replied or skipped to clear it), the posts just under your threshold (maybe) and the rest (filtered), and says how many new posts are still being judged.",
  props: z.object({}),
  run: async (ctx) => {
    // Partial: an inbox built before inbox@3 has no maybe or filtered list.
    const value = await currentValue<Partial<Inbox>>(ctx, "inbox", ME);
    const pending = await ctx.engine.pending(spaceOf(ctx.userId));
    return {
      pending: value?.pending ?? [],
      maybe: value?.maybe ?? [],
      filtered: value?.filtered ?? [],
      // Partial: an inbox built before inbox@5 has no answers.
      answers: value?.answers ?? [],
      judging: pending.filter((p) => p.producer === "post.triage").length,
    };
  },
  summarize: (r) => {
    const posts = r.pending as Inbox["pending"];
    const maybe = r.maybe as Inbox["maybe"];
    const judging = r.judging as number;
    const answers = r.answers as Inbox["answers"];
    const head = answers.length
      ? `${answers.length} answer${answers.length === 1 ? "" : "s"} to your replies:\n${answers
          .map(
            (a) =>
              `- ${a.handle ? `@${a.handle}` : "The author"}: ${a.text.slice(0, 140)}\n  to your "${a.reply.text.slice(0, 60)}" · ${a.url} · id ${a.answerId}`,
          )
          .join("\n")}\n`
      : "";
    const tail =
      (maybe.length
        ? ` ${maybe.length} more just under your threshold: ${maybe
            .map((p) => `@${p.handle} ${p.url}`)
            .join(", ")}.`
        : "") + (judging ? ` ${judging} more still being judged.` : "");
    if (posts.length === 0) return `${head}Nothing pending.${tail}`;
    const lines = posts.map(
      (p) =>
        `- @${p.handle} (${p.score.toFixed(2)}): ${p.text.slice(0, 140)}\n  ${p.why} · ${p.url} · id ${p.postId}`,
    );
    return `${head}${posts.length} post${posts.length === 1 ? "" : "s"} worth replying to:\n${lines.join("\n")}${tail}`;
  },
});

export const mark = command({
  name: "mark",
  description:
    "Mark a post in the inbox. replied or skipped: it leaves the inbox (skipped is 'not now', not a judgement). not_for_me, with an optional reason: it leaves the inbox and teaches the triage it was wrong to suggest it. worth_answering, for a maybe or filtered post: it moves to the posts to reply to and teaches the triage it was wrong to leave it out. unmark takes any of these back.",
  props: z.object({
    postId: z.string().min(1),
    action: z.enum(["replied", "skipped", "not_for_me", "worth_answering"]),
    reason: notForMeReason
      .optional()
      .describe("Why it was not for you, for not_for_me"),
  }),
  run: async (ctx, p) => {
    const job =
      p.action === "replied" || p.action === "skipped"
        ? await write(ctx, "outcome.record", {
            postId: p.postId,
            action: p.action,
          })
        : await write(ctx, "label.record", {
            postId: p.postId,
            worth: p.action === "worth_answering",
            ...(p.reason ? { reason: p.reason } : {}),
          });
    return { jobId: job.jobId };
  },
  summarize: (r) => `Marked (job ${r.jobId}).`,
});

export const unmark = command({
  name: "unmark",
  description:
    "Take back what mark did to a post: it is open again, in whichever list the triage puts it.",
  props: z.object({ postId: z.string().min(1) }),
  run: async (ctx, p) => {
    await write(ctx, "outcome.record", { postId: p.postId, action: null });
    const job = await write(ctx, "label.record", {
      postId: p.postId,
      worth: null,
    });
    return { jobId: job.jobId };
  },
  summarize: (r) => `Taken back (job ${r.jobId}).`,
});

/**
 * Reads new posts in a space: every watched account, or one. The pull command's work, and the
 * scheduled pull's: a scheduler is just another caller, as the system actor.
 */
export async function pullSpace(
  engine: Engine<Services>,
  spaceId: string,
  actor: Actor,
  handle?: string,
): Promise<{ jobId: string | null; accounts: string[] }> {
  const watches = (await engine.facts(spaceId, "watch")).map(
    (f) => f.value as Watch,
  );
  const wanted = handle?.replace(/^@/, "").toLowerCase();
  const chosen = wanted
    ? watches.filter((w) => w.handle.toLowerCase() === wanted)
    : watches;
  if (wanted && chosen.length === 0)
    throw new InputError("pull", [`handle: you are not watching @${wanted}`]);
  // A whole pull also reads your own posts and your mentions: your replies, how they land, and
  // who answers them.
  const mine = wanted
    ? []
    : [
        { kind: "mine", key: ME },
        { kind: "mentions", key: ME },
        { kind: "credits", key: ME },
      ];
  if (chosen.length === 0 && mine.length === 0)
    return { jobId: null, accounts: [] };
  const { jobId } = await engine.trigger(
    spaceId,
    invalidate(
      [...chosen.map((w) => ({ kind: "timeline", key: w.accountId })), ...mine],
      actor.kind === "system" ? actor.id : "pull",
      actor,
    ),
  );
  return { jobId, accounts: chosen.map((w) => w.handle) };
}

export const pull = command({
  name: "pull",
  description:
    "Read new posts now: every watched account, or one handle. Nothing reads X on its own, so call this when you want to know what is new; each new post is judged against your interest. Returns a job id: call status with it, then inbox.",
  props: z.object({
    handle: handle
      .optional()
      .describe("One watched account; all when left out"),
  }),
  run: (ctx, p) =>
    pullSpace(ctx.engine, spaceOf(ctx.userId), you(ctx.userId), p.handle),
  summarize: (r) => {
    const accounts = r.accounts as string[];
    if (accounts.length === 0) return "Watching nobody yet: nothing to read.";
    return `Reading ${accounts.map((h) => `@${h}`).join(", ")} (job ${r.jobId}). Call status with this job id, then inbox.`;
  },
});

/**
 * Posts a day over what a timeline covers: the last WINDOW_HOURS before its read, or less when the
 * watch began later. An hour is the least it counts, so a new watch does not look busy.
 */
function perDay(posts: number, since: string, readAt: string): number {
  const end = Date.parse(readAt);
  const start = Math.max(Date.parse(since), end - WINDOW_HOURS * 3600_000);
  const days = Math.max(end - start, 3600_000) / 86_400_000;
  return Math.round((posts / days) * 10) / 10;
}

const round = (usd: number) => Math.round(usd * 10_000) / 10_000;

/**
 * What an account has cost over the last SPEND_DAYS (or since the watch began, a day at least):
 * reading it on X (estimated from what X returned) and judging its posts (as the triage reported),
 * a day on average, and per relevant post.
 */
function costOf(
  usage: Usage | undefined,
  judging: Judging | undefined,
  since: string,
  now: number,
) {
  const sum = (days: { usd: number }[] | undefined) =>
    (days ?? []).reduce((n, d) => n + d.usd, 0);
  const x = sum(usage?.days);
  const model = sum(judging?.days);
  const relevant = (judging?.days ?? []).reduce((n, d) => n + d.relevant, 0);
  const days = Math.min(
    SPEND_DAYS,
    Math.max(1, (now - Date.parse(since)) / 86_400_000),
  );
  return {
    days: Math.round(days * 10) / 10,
    x: round(x),
    model: round(model),
    relevant,
    perDay: round((x + model) / days),
    perRelevant: relevant ? round((x + model) / relevant) : null,
  };
}

/** What is left on X and the AI Gateway, and what each balance dropped by since the day before. */
function creditsOf(c: Credits | null) {
  if (!c) return null;
  const [before, today] = c.days.slice(-2);
  const drop = (a: number | null, b: number | null) =>
    a !== null && b !== null && a >= b ? round(a - b) : null;
  return {
    x: c.x,
    ai: c.ai,
    readAt: c.readAt,
    problems: c.problems,
    yesterday:
      before && today
        ? { x: drop(before.x, today.x), ai: drop(before.ai, today.ai) }
        : null,
  };
}

/** The job that last pulled an account's timeline, if any of the recent ones did. */
const lastPullOf = (jobs: JobRow[], accountId: string) =>
  jobs.find(
    (j) =>
      j.trigger.type === "invalidate" &&
      j.trigger.refs.some((r) => r.kind === "timeline" && r.key === accountId),
  );

export const status = command({
  name: "status",
  description:
    "Show what is watched and whether it is worth it: for each account its last read and last pull, how many posts a day it makes and how many of them were relevant to you (over the last 48 hours, or since the watch began), how many times you replied to it in the last 30 days and how many of those it answered, what it costs a day and per relevant post (last 7 days: X reads estimated, judging as billed), the credits left on X and the AI Gateway, your interest, and recent jobs. Use it to decide what to unwatch. With a job id, show that job: whether it finished and what it did.",
  props: z.object({ jobId: z.string().optional() }),
  run: async (ctx, p) => {
    const space = spaceOf(ctx.userId);
    if (p.jobId) return { job: await ctx.engine.job(space, p.jobId) };
    const [
      watches,
      timelines,
      verdicts,
      jobs,
      replies,
      answers,
      usages,
      judgings,
    ] = await Promise.all([
      ctx.engine.facts(space, "watch"),
      ctx.engine.facts(space, "timeline"),
      ctx.engine.facts(space, "verdict"),
      ctx.engine.jobs(space, 50),
      ctx.engine.facts(space, "reply"),
      ctx.engine.facts(space, "answer"),
      ctx.engine.facts(space, "usage"),
      ctx.engine.facts(space, "judging"),
    ]);
    const now = Date.now();
    const sources = new Map(
      await Promise.all(
        watches.map(
          async (w) =>
            [
              w.key,
              await ctx.engine.source(space, `timeline|${w.key}`),
            ] as const,
        ),
      ),
    );
    const usageOf = (key: string) =>
      usages.find((u) => u.key === key)?.value as Usage | undefined;
    const answered = new Set(answers.map((a) => (a.value as Answer).replyId));
    const relevant = new Set(
      verdicts.filter((v) => (v.value as Verdict).relevant).map((v) => v.key),
    );
    const watching = watches.map((w) => {
      const v = w.value as Watch;
      const pulled = lastPullOf(jobs, v.accountId);
      const read = timelines.find((t) => t.key === v.accountId);
      // A read that found nothing new leaves the timeline as it was: its source says when it ran.
      const readAt = sources.get(v.accountId)?.lastOkAt ?? read?.at ?? null;
      const posts = (read?.value as Timeline | undefined)?.posts ?? [];
      return {
        handle: v.handle,
        since: v.since,
        lastRead: readAt,
        lastPull: pulled
          ? {
              finishedAt: pulled.finishedAt,
              failed: pulled.outcome.failed,
              reasons: pulled.outcome.reasons,
            }
          : null,
        posts: posts.length,
        postsPerDay:
          read && readAt ? perDay(posts.length, v.since, readAt) : null,
        relevant: posts.filter((p) => relevant.has(p.id)).length,
        // What it cost over the last SPEND_DAYS: reading it, judging it, per relevant post.
        cost: costOf(
          usageOf(v.accountId),
          judgings.find((j) => j.key === v.accountId)?.value as
            | Judging
            | undefined,
          v.since,
          now,
        ),
        // Your replies to the account (kept 30 days), and how many it answered.
        replies: (() => {
          const to = replies
            .map((f) => f.value as MyReply)
            .filter((r) => r.toAccountId === v.accountId);
          return {
            count: to.length,
            answered: to.filter((r) => answered.has(r.replyId)).length,
          };
        })(),
      };
    });
    const interest =
      (await currentValue<Interest>(ctx, "interest", ME)) ?? null;
    const active = await currentValue<SkillActive>(
      ctx,
      skillActiveKind.name,
      TRIAGE_PRODUCER,
    );
    const wording = active?.skill ?? REV3;
    // Reading your own posts and mentions: owned reads, no one account's.
    const yours = ["mine", "mentions"].flatMap((k) => usageOf(k)?.days ?? []);
    const firstDay = yours.map((d) => d.day).sort()[0];
    const yourDays = firstDay
      ? Math.min(
          SPEND_DAYS,
          Math.max(1, (now - Date.parse(firstDay)) / 86_400_000),
        )
      : 1;
    const yourUsd = yours.reduce((n, d) => n + d.usd, 0);
    return {
      watching,
      yourPosts: { x: round(yourUsd), perDay: round(yourUsd / yourDays) },
      credits: creditsOf(
        (await currentValue<Credits>(ctx, "credits", ME)) ?? null,
      ),
      interest,
      // How many browsers get notifications.
      notifications: {
        browsers: (await ctx.engine.facts(space, "push.subscription")).length,
      },
      // What the triage judges with: its revision, and the cut-off in use (tuned, or yours).
      triage: {
        skill: skillId(wording),
        cutoff: interest ? cutoffOf(interest, active) : null,
        tuned: !!active && !interest?.pinThreshold,
        why: active?.why ?? null,
      },
      recentJobs: jobs.slice(0, 10).map((j) => ({
        id: j.id,
        trigger:
          j.trigger.type === "input"
            ? j.trigger.producer
            : `invalidate (${j.trigger.reason})`,
        startedAt: j.startedAt,
        finishedAt: j.finishedAt,
        outcome: j.outcome,
      })),
    };
  },
  summarize: (r) => {
    if ("job" in r) {
      const j = r.job as JobRow | null;
      if (!j) return "No such job.";
      const state = j.finishedAt ? `finished ${j.finishedAt}` : "still running";
      const reasons = j.outcome.reasons.length
        ? ` Problems: ${j.outcome.reasons.join("; ")}`
        : "";
      return `Job ${j.id}: ${state}; ${j.outcome.runs} runs, ${j.outcome.changed} changes, ${j.outcome.failed} failed.${reasons}`;
    }
    const watching = r.watching as {
      handle: string;
      lastRead: string | null;
      lastPull: { failed: number; reasons: string[] } | null;
      postsPerDay: number | null;
      relevant: number;
      posts: number;
      replies?: { count: number; answered: number };
      cost?: { perDay: number; perRelevant: number | null };
    }[];
    const interest = r.interest as Interest | null;
    const usd = (n: number) => `$${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`;
    const lines = watching.map((w) => {
      const problem = w.lastPull?.failed
        ? ` — last pull failed: ${w.lastPull.reasons.at(-1) ?? "unknown"}`
        : "";
      const rate =
        w.postsPerDay === null
          ? "not read yet"
          : `${w.postsPerDay} posts/day, ${w.relevant} of ${w.posts} relevant`;
      const replied = w.replies?.count
        ? `; you replied ${w.replies.count}×, ${w.replies.answered} answered`
        : "";
      const perRelevant =
        w.cost?.perRelevant == null
          ? ""
          : `, ${usd(w.cost.perRelevant)} per relevant post`;
      const cost = w.cost
        ? `; costs ${usd(w.cost.perDay)}/day${perRelevant}`
        : "";
      return `- @${w.handle}: ${rate}${replied}${cost}; last read ${w.lastRead ?? "never"}${problem}`;
    });
    return [
      watching.length
        ? `Watching ${watching.length}:\n${lines.join("\n")}`
        : "Watching nobody yet.",
      (() => {
        const y = r.yourPosts as { perDay: number } | undefined;
        return y ? `Your posts and mentions: ${usd(y.perDay)}/day.` : "";
      })(),
      (() => {
        const c = r.credits as ReturnType<typeof creditsOf> | undefined;
        if (!c) return "Credits: not read yet.";
        const left = [
          c.x ? `X ${usd(c.x.total)}` : null,
          c.ai ? `AI Gateway ${usd(c.ai.balance)}` : null,
        ].filter(Boolean);
        const fmt = (n: number | null) => (n === null ? "?" : usd(n));
        const spent = c.yesterday
          ? ` Since yesterday: X ${fmt(c.yesterday.x)}, AI ${fmt(c.yesterday.ai)}.`
          : "";
        const problems = c.problems.length ? ` (${c.problems.join("; ")})` : "";
        return `Credits left: ${left.join(", ") || "unknown"}.${spent}${problems}`;
      })(),
      interest
        ? `Interest: ${interest.topics.length ? interest.topics.join(", ") : "any topic"} (threshold ${interest.threshold}${interest.pinThreshold ? ", kept" : ""}).`
        : "No interest set yet.",
      (() => {
        const t = r.triage as {
          skill: string;
          cutoff: number | null;
          tuned: boolean;
          why: string | null;
        };
        return t.tuned
          ? `Triage: ${t.skill}, cut-off ${t.cutoff}. ${t.why ?? ""}`
          : `Triage: ${t.skill}, at your threshold.`;
      })(),
    ].join("\n");
  },
});

/** Every command, in the order surfaces list them. */
const pushKeys = z.object({
  p256dh: z.string().min(1),
  auth: z.string().min(1),
});

export const pushSubscribe = command({
  name: "push_subscribe",
  description:
    "Turn on browser notifications for one browser: its push subscription, as the browser's PushManager gives it. One notification per pull with new posts.",
  props: z.object({ endpoint: z.string().url(), keys: pushKeys }),
  run: async (ctx, p) => ({
    jobId: (await write(ctx, "push.subscribe", p)).jobId,
  }),
  summarize: () => "Notifications are on for this browser.",
});

export const pushUnsubscribe = command({
  name: "push_unsubscribe",
  description:
    "Turn off browser notifications for one browser, by its push endpoint.",
  props: z.object({ endpoint: z.string().url() }),
  run: async (ctx, p) => ({
    jobId: (
      await write(ctx, "push.subscribe", {
        endpoint: p.endpoint,
        subscribed: false,
      })
    ).jobId,
  }),
  summarize: () => "Notifications are off for this browser.",
});

export const COMMANDS: Command[] = [
  watch,
  unwatch,
  setInterest,
  inbox,
  mark,
  unmark,
  pushSubscribe,
  pushUnsubscribe,
  pull,
  status,
];
