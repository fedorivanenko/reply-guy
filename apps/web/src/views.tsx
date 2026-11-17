import { type FormEvent, useState } from "react";
import { CommandError } from "./api.ts";
import { ago, useCommand, useInbox, useStatus } from "./data.ts";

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

export function InboxView() {
  const inbox = useInbox();
  const status = useStatus();
  const mark = useCommand<{ postId: string; action: "replied" | "skipped" }>(
    "mark",
  );
  const watching = status.data?.watching.length ?? 0;
  const posts = inbox.data?.pending ?? [];

  return (
    <section>
      <header className="row">
        <h1>Inbox</h1>
        {watching > 0 && <PullButton label="Pull new posts" />}
      </header>
      <Problem error={inbox.error ?? mark.error} />
      {inbox.data && inbox.data.judging > 0 && (
        <p className="note">Judging {inbox.data.judging} new posts…</p>
      )}
      {inbox.isSuccess && posts.length === 0 && (
        <p className="empty">
          {watching === 0
            ? "You watch nobody yet. Add accounts under Accounts, then pull."
            : "Nothing to reply to. Pull to read what is new."}
        </p>
      )}
      <ul className="posts">
        {posts.map((p) => (
          <li key={p.postId} className="post">
            <div className="meta">
              <a
                href={`https://x.com/${p.handle}`}
                target="_blank"
                rel="noreferrer"
              >
                @{p.handle}
              </a>
              <span>{ago(p.createdAt)}</span>
              <span className="score" title="How sure the judgement is">
                {p.score.toFixed(2)}
              </span>
            </div>
            <p className="text">{p.text}</p>
            <p className="why">{p.why}</p>
            <div className="actions">
              <a
                className="button"
                href={p.url}
                target="_blank"
                rel="noreferrer"
              >
                Open on X
              </a>
              <button
                type="button"
                disabled={mark.isPending}
                onClick={() =>
                  mark.mutate({ postId: p.postId, action: "replied" })
                }
              >
                Replied
              </button>
              <button
                type="button"
                className="secondary"
                disabled={mark.isPending}
                onClick={() =>
                  mark.mutate({ postId: p.postId, action: "skipped" })
                }
              >
                Skip
              </button>
            </div>
          </li>
        ))}
      </ul>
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
    </section>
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
    />
  );
}

function InterestForm(props: {
  me: string;
  topics: string;
  skip: string;
  threshold: number;
}) {
  const save = useCommand<{
    me: string;
    topics: string[];
    skip: string[];
    threshold: number;
  }>("set_interest");
  const [me, setMe] = useState(props.me);
  const [topics, setTopics] = useState(props.topics);
  const [skip, setSkip] = useState(props.skip);
  const [threshold, setThreshold] = useState(props.threshold);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate({
      me: me.trim(),
      topics: list(topics),
      skip: list(skip),
      threshold,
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
          How sure a judgement must be: <strong>{threshold.toFixed(2)}</strong>
        </label>
        <input
          id="threshold"
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={threshold}
          onChange={(e) => setThreshold(Number(e.target.value))}
        />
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
