import { type FormEvent, useEffect, useState } from "react";
import {
  CommandError,
  type OpenAnswer,
  type Pending,
  type TriageState,
} from "./api.ts";
import { ago, useCommand, useInbox, useStatus } from "./data.ts";
import {
  type Action,
  type InboxItem,
  InboxList,
  type Reason,
  type Tab,
  UndoNotice,
} from "./inbox/Inbox.tsx";
import { type PushState, pushState, turnOff, turnOn } from "./push.ts";

// The four views: what is worth replying to, who you watch, what you care about, what ran.

function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as Error;
  const problems = error instanceof CommandError ? error.problems : [];
  return (
    <p className="problem" role="alert">
      {e.message}
      {problems.length > 0 && `: ${problems.join("; ")}`}
    </p>
  );
}

function PullButton({ handle, label }: { handle?: string; label: string }) {
  const pull = useCommand<{ handle?: string }>("pull");
  return (
    <button
      type="button"
      className="secondary"
      disabled={pull.isPending}
      onClick={() => pull.mutate(handle ? { handle } : {})}
    >
      {pull.isPending ? "Pulling…" : label}
    </button>
  );
}

/** An answer to your reply, drawn as X draws it, under what you said. */
function toAnswerItem(a: OpenAnswer): InboxItem {
  return {
    post: {
      id: a.answerId,
      author: {
        name: a.author?.name ?? null,
        username: a.handle,
        avatar: a.author?.avatar ?? null,
        verified: a.author?.verified ?? false,
      },
      createdAt: a.createdAt,
      text: a.text,
      entities: {},
      media: [],
      metrics: null,
    },
    p: 1,
    kind: null,
    tab: "answers",
    answer: { reply: a.reply.text, post: a.post },
  };
}

/** An inbox entry, drawn as X draws it. A post read before post@3 shows without author or media. */
function toItem(p: Pending, tab: Tab): InboxItem {
  const q = p.quoted;
  const counts = (m: Pending["metrics"]) =>
    m && {
      reply_count: m.replies,
      retweet_count: m.reposts,
      like_count: m.likes,
      impression_count: m.views,
    };
  return {
    post: {
      id: p.postId,
      author: {
        name: p.author?.name ?? null,
        username: p.handle,
        avatar: p.author?.avatar ?? null,
        verified: p.author?.verified ?? false,
      },
      createdAt: p.createdAt,
      text: p.text,
      entities: p.entities ?? {},
      media: p.media ?? [],
      metrics: counts(p.metrics),
      ...(q
        ? {
            quoted: {
              ...(q.id ? { id: q.id } : {}),
              author: {
                name: q.name ?? null,
                username: q.author || null,
                avatar: q.avatar ?? null,
                verified: q.verified ?? false,
              },
              createdAt: q.createdAt ?? p.createdAt,
              text: q.text,
              entities: q.entities ?? {},
              media: q.media ?? [],
              metrics: null,
            },
          }
        : {}),
    },
    p: p.score,
    kind: p.kind,
    tab,
    picked: p.picked ?? false,
  };
}

const DONE: Record<Action, string> = {
  replied: "Marked replied.",
  skipped: "Skipped.",
  not_for_me: "Not for you: the triage will learn from it.",
  worth_answering: "Moved to reply: the triage will learn from it.",
};

/** Turns browser notifications on or off for this browser: one per pull with new posts. */
function NotifyButton() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    void pushState().then(setState);
  }, []);
  if (state === null) return null;
  const on = state === "on" || state === "tab";
  const toggle = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (on) await turnOff();
      else await turnOn();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
    setState(await pushState());
    setBusy(false);
  };
  if (state === "unsupported")
    return <span className="note small">No notifications in this browser</span>;
  if (state === "blocked")
    return (
      <span
        className="note small"
        title="Allow notifications for this site in the browser's settings."
      >
        Notifications blocked
      </span>
    );
  return (
    <span className="notify">
      <button
        type="button"
        className="secondary"
        aria-pressed={on}
        disabled={busy}
        onClick={() => void toggle()}
        title={
          state === "on"
            ? "You get one notification per pull with new posts, even with no tab open. Click to stop."
            : state === "tab"
              ? "This browser can't receive push, so this tab notifies you while it is open (pin it). Click to stop."
              : "One notification per pull with new posts, every 15 minutes at most."
        }
      >
        {busy
          ? "…"
          : state === "on"
            ? "Notifying"
            : state === "tab"
              ? "Notifying (tab)"
              : "Notify me"}
      </button>
      {state === "tab" && (
        <span className="note small">
          while a reply-guy tab is open: this browser can't receive push
        </span>
      )}
      {problem && <span className="problem small">{problem}</span>}
    </span>
  );
}

export function InboxView() {
  const inbox = useInbox();
  const status = useStatus();
  const mark = useCommand<{
    postId: string;
    action: Action;
    reason?: Reason;
  }>("mark");
  const unmark = useCommand<{ postId: string }>("unmark");
  const [notice, setNotice] = useState<{ postId: string; text: string } | null>(
    null,
  );
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  const act = (postId: string, action: Action, reason?: Reason) =>
    mark.mutate(
      { postId, action, ...(reason ? { reason } : {}) },
      { onSuccess: () => setNotice({ postId, text: DONE[action] }) },
    );
  const undo = () => {
    if (!notice) return;
    unmark.mutate({ postId: notice.postId });
    setNotice(null);
  };

  const watching = status.data?.watching.length ?? 0;
  const d = inbox.data;
  const items = [
    ...(d?.pending ?? []).map((p) => toItem(p, "reply")),
    ...(d?.answers ?? []).map(toAnswerItem),
    ...(d?.maybe ?? []).map((p) => toItem(p, "maybe")),
    ...(d?.filtered ?? []).map((p) => toItem(p, "filtered")),
  ];
  const toReply = d?.pending.length ?? 0;

  return (
    <section>
      <header className="row">
        <div>
          <h1>Inbox</h1>
          <p className="note">
            <b>{toReply}</b> to reply
            {d?.answers?.length ? (
              <>
                {" "}
                · <b>{d.answers.length}</b> answered you
              </>
            ) : null}
            {d && d.judging > 0 ? ` · judging ${d.judging} new` : ""}
            {status.data?.interest
              ? ` · at your threshold ${status.data.interest.threshold.toFixed(2)}`
              : ""}
          </p>
        </div>
        <div className="triage-actions">
          <NotifyButton />
          {watching > 0 && <PullButton label="Pull new posts" />}
        </div>
      </header>
      <Problem error={inbox.error ?? mark.error ?? unmark.error} />
      {inbox.isSuccess && items.length === 0 && (
        <p className="empty">
          {watching === 0
            ? "You watch nobody yet. Add accounts under Accounts, then pull."
            : "Nothing to reply to. Pull to read what is new."}
        </p>
      )}
      {items.length > 0 && (
        <InboxList
          items={items}
          actions={{
            busy: mark.isPending || unmark.isPending,
            act,
            ...(notice ? { undo } : {}),
          }}
        />
      )}
      {notice && <UndoNotice text={notice.text} onUndo={undo} />}
    </section>
  );
}

export function AccountsView() {
  const status = useStatus();
  const watch = useCommand<{ handle: string; note?: string }>("watch");
  const unwatch = useCommand<{ handle: string }>("unwatch");
  const [handle, setHandle] = useState("");

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!handle.trim()) return;
    watch.mutate({ handle: handle.trim() }, { onSuccess: () => setHandle("") });
  };
  const accounts = status.data?.watching ?? [];

  return (
    <section>
      <header className="row">
        <h1>Accounts</h1>
        {accounts.length > 0 && <PullButton label="Pull all" />}
      </header>
      <form className="inline" onSubmit={add}>
        <label htmlFor="handle">Watch an account</label>
        <input
          id="handle"
          placeholder="@handle"
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
        />
        <button type="submit" disabled={watch.isPending}>
          {watch.isPending ? "Adding…" : "Watch"}
        </button>
      </form>
      <p className="note">
        Only posts from now on count: a new watch reads nothing older.
      </p>
      <Problem error={status.error ?? watch.error ?? unwatch.error} />
      {status.isSuccess && accounts.length === 0 && (
        <p className="empty">You watch nobody yet.</p>
      )}
      {accounts.length > 0 && (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th className="num">Posts / day</th>
                <th className="num">Relevant</th>
                <th
                  className="num"
                  title="Your replies in the last 30 days · answered by the account"
                >
                  Your replies
                </th>
                <th
                  className="num"
                  title="Last 7 days: reading it on X (estimated) and judging its posts, a day on average · per relevant post"
                >
                  Cost
                </th>
                <th>Last read</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.handle}>
                  <td>
                    <a
                      href={`https://x.com/${a.handle}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      @{a.handle}
                    </a>
                    {a.lastPull?.failed ? (
                      <div className="problem small">
                        {a.lastPull.reasons.at(-1) ?? "Last pull failed"}
                      </div>
                    ) : null}
                  </td>
                  <td className="num">{a.postsPerDay ?? "–"}</td>
                  <td className="num">
                    {a.relevant} of {a.posts}
                  </td>
                  <td className="num">
                    {a.replies?.count
                      ? `${a.replies.count} · ${a.replies.answered} answered`
                      : "–"}
                  </td>
                  <td
                    className="num"
                    title={
                      a.cost
                        ? `X ${usd(a.cost.x)} + judging ${usd(a.cost.model)} over ${a.cost.days} days`
                        : undefined
                    }
                  >
                    {a.cost
                      ? `${usd(a.cost.perDay)}/day${a.cost.perRelevant === null ? "" : ` · ${usd(a.cost.perRelevant)}/hit`}`
                      : "–"}
                  </td>
                  <td>{ago(a.lastRead)}</td>
                  <td className="actions">
                    <PullButton handle={a.handle} label="Pull" />
                    <button
                      type="button"
                      className="secondary"
                      disabled={unwatch.isPending}
                      onClick={() => unwatch.mutate({ handle: a.handle })}
                    >
                      Unwatch
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {status.data?.yourPosts && (
        <p className="note">
          Reading your own replies and mentions:{" "}
          {usd(status.data.yourPosts.perDay)}/day.
        </p>
      )}
    </section>
  );
}

/** Dollars: a tenth of a cent shows under ten cents. */
export const usd = (n: number) => `$${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`;

/** What is left on X and the AI Gateway, in the nav. */
export function Credits() {
  const c = useStatus().data?.credits;
  if (!c) return null;
  const spent = (n: number | null | undefined) =>
    n == null ? "" : ` (−${usd(n)} since yesterday)`;
  return (
    <span
      className="credits"
      title={[
        c.x?.freeExpires
          ? `X free credits expire ${c.x.freeExpires.slice(0, 10)}`
          : null,
        `Read ${ago(c.readAt)}`,
        ...c.problems,
      ]
        .filter(Boolean)
        .join("\n")}
    >
      {c.x ? `X ${usd(c.x.total)}${spent(c.yesterday?.x)}` : "X ?"} ·{" "}
      {c.ai ? `AI ${usd(c.ai.balance)}${spent(c.yesterday?.ai)}` : "AI ?"}
    </span>
  );
}

const list = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

export function InterestView() {
  const status = useStatus();
  if (!status.isSuccess)
    return (
      <section>
        <h1>Interest</h1>
        <Problem error={status.error} />
      </section>
    );
  // The form starts from what is saved when the view opens, and keeps what you type after that.
  const i = status.data.interest;
  return (
    <InterestForm
      me={i?.me ?? ""}
      topics={i?.topics.join(", ") ?? ""}
      skip={i?.skip.join(", ") ?? ""}
      threshold={i?.threshold ?? 0.6}
      pinThreshold={i?.pinThreshold ?? false}
      triage={status.data.triage}
    />
  );
}

function InterestForm(props: {
  me: string;
  topics: string;
  skip: string;
  threshold: number;
  pinThreshold: boolean;
  triage: TriageState;
}) {
  const save = useCommand<{
    me: string;
    topics: string[];
    skip: string[];
    threshold: number;
    pinThreshold: boolean;
  }>("set_interest");
  const [me, setMe] = useState(props.me);
  const [topics, setTopics] = useState(props.topics);
  const [skip, setSkip] = useState(props.skip);
  const [threshold, setThreshold] = useState(props.threshold);
  const [pin, setPin] = useState(props.pinThreshold);
  const t = props.triage;
  // Tuned and not kept: the triage moves the cut-off itself; your threshold was where it started.
  const auto = t.tuned && !pin;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate({
      me: me.trim(),
      topics: list(topics),
      skip: list(skip),
      threshold,
      pinThreshold: pin,
    });
  };

  return (
    <section>
      <h1>Interest</h1>
      <p className="note">
        What makes a post worth replying to. Saving judges open posts again.
      </p>
      <form className="stack" onSubmit={submit}>
        <label htmlFor="me">
          About you: what you build, your field (the triage judges posts for
          this)
        </label>
        <textarea
          id="me"
          rows={3}
          maxLength={500}
          value={me}
          onChange={(e) => setMe(e.target.value)}
          placeholder="I build developer tools and AI agents."
        />
        <label htmlFor="topics">
          Topics you reply about, separated by commas (optional)
        </label>
        <input
          id="topics"
          value={topics}
          onChange={(e) => setTopics(e.target.value)}
          placeholder="evals, AI agents"
        />
        <label htmlFor="skip">Topics to skip</label>
        <input
          id="skip"
          value={skip}
          onChange={(e) => setSkip(e.target.value)}
          placeholder="crypto"
        />
        <label htmlFor="threshold">
          How sure a judgement must be:{" "}
          <strong>
            {(auto && t.cutoff !== null ? t.cutoff : threshold).toFixed(2)}
          </strong>
          {auto ? " (tuned)" : ""}
        </label>
        <input
          id="threshold"
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={auto && t.cutoff !== null ? t.cutoff : threshold}
          disabled={auto}
          onChange={(e) => setThreshold(Number(e.target.value))}
        />
        <p className="note">
          {auto
            ? `The triage tunes this from your judgements (Not for me, Worth answering, Replied). ${t.why ?? ""} It started at ${threshold.toFixed(2)}.`
            : pin
              ? "Kept: the triage uses your threshold and does not tune it."
              : "The triage starts here and tunes it from your judgements (Not for me, Worth answering, Replied) once it has about 20 of them."}{" "}
          <span className="muted small">Skill {t.skill}.</span>
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={pin}
            onChange={(e) => setPin(e.target.checked)}
          />{" "}
          Keep my threshold
        </label>
        <Problem error={save.error} />
        <div>
          <button type="submit" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </button>
          {save.isSuccess && !save.isPending && (
            <span className="note saved">
              {" "}
              Saved. Open posts are judged again.
            </span>
          )}
        </div>
      </form>
    </section>
  );
}

export function JobsView() {
  const status = useStatus();
  const jobs = status.data?.recentJobs ?? [];
  return (
    <section>
      <h1>Recent jobs</h1>
      <p className="note">
        Everything you start is a job: what it ran, what changed, what failed.
      </p>
      <Problem error={status.error} />
      {jobs.length > 0 && (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Started</th>
                <th>By</th>
                <th>State</th>
                <th className="num">Runs</th>
                <th className="num">Changed</th>
                <th>Problems</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <td>{ago(j.startedAt)}</td>
                  <td>
                    <code>{j.trigger}</code>
                  </td>
                  <td>
                    <span className={j.finishedAt ? "chip" : "chip live"}>
                      {j.finishedAt ? "done" : "running"}
                    </span>
                  </td>
                  <td className="num">{j.outcome.runs}</td>
                  <td className="num">{j.outcome.changed}</td>
                  <td
                    className={
                      j.outcome.failed ? "problem small" : "muted small"
                    }
                  >
                    {j.outcome.reasons.join("; ") || "none"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
