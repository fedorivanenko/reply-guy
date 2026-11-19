import { useEffect, useState } from "react";
import { PostCard, type XPostView } from "../x/PostCard.tsx";

// The inbox's look, whatever feeds it: the live worker or the dev panel's mock data. Each post is
// drawn the way X draws it, with the triage's judgement above and what you can do with it below.
// Keys: j/k move, o reply on X, r replied, s skip, x not for me, w worth answering, u undo.

export type Tab = "reply" | "answers" | "maybe" | "filtered";

export interface InboxItem {
  post: XPostView;
  /** How likely it is worth replying to, 0 to 1. */
  p: number;
  kind: string | null;
  tab: Tab;
  /** You marked it worth answering. */
  picked?: boolean;
  /** An answer to your reply: what you said, and to which post when it was read. */
  answer?: { reply: string; post: { text: string; url: string } | null };
}

export type Action = "replied" | "skipped" | "not_for_me" | "worth_answering";
export const REASONS = [
  ["complaint", "Complaint"],
  ["joke", "Joke"],
  ["shout_out", "Shout-out"],
  ["just_a_link", "Just a link"],
  ["off_topic", "Off my topics"],
  ["other", "Other"],
] as const;
export type Reason = (typeof REASONS)[number][0];

export interface InboxActions {
  act: (postId: string, action: Action, reason?: Reason) => void;
  /** Takes back the last action, while its notice shows. */
  undo?: () => void;
  busy?: boolean;
}

const KIND: Record<string, string> = {
  give_view: "Give your view",
  ask_craft: "Ask about the craft",
  share_story: "Share your story",
  show_up: "Show up",
};
const TABS: { tab: Tab; label: string; note: string }[] = [
  { tab: "reply", label: "To reply", note: "" },
  {
    tab: "answers",
    label: "Answers",
    note: "The authors you replied to, answering you. One leaves once your reply to it is found on X, or when you mark it.",
  },
  {
    tab: "maybe",
    label: "Maybe",
    note: "Just under your threshold. Mark the ones worth answering: it teaches the triage.",
  },
  {
    tab: "filtered",
    label: "Filtered",
    note: "Judged not worth replying to. If one was, mark it: it teaches the triage.",
  },
];

const replyUrl = (id: string) => `https://x.com/intent/post?in_reply_to=${id}`;

export function InboxList({
  items,
  actions,
}: {
  items: InboxItem[];
  actions: InboxActions;
}) {
  const [tab, setTab] = useState<Tab>("reply");
  const [order, setOrder] = useState<"best" | "new">("best");
  const [focus, setFocus] = useState(0);
  const [why, setWhy] = useState<string | null>(null);
  const count = (t: Tab) => items.filter((i) => i.tab === t).length;
  const note = TABS.find((t) => t.tab === tab)?.note;
  const shown = items
    .filter((i) => i.tab === tab)
    .sort(
      (a, b) =>
        Number(b.picked ?? false) - Number(a.picked ?? false) ||
        (order === "best"
          ? b.p - a.p
          : b.post.createdAt.localeCompare(a.post.createdAt)),
    );
  const at = Math.min(focus, Math.max(0, shown.length - 1));
  const current = shown[at];

  // Moves the focus and keeps the focused post in view.
  const move = (n: number) => {
    setFocus(n);
    requestAnimationFrame(() =>
      document
        .querySelector(".triage.focus")
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
    );
  };

  const act = (id: string, action: Action, reason?: Reason) => {
    setWhy(null);
    actions.act(id, action, reason);
  };

  // The keyboard works on the focused post; not while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable]")) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const id = current?.post.id;
      const keys: Record<string, () => void> = {
        j: () => move(Math.min(shown.length - 1, at + 1)),
        k: () => move(Math.max(0, at - 1)),
        u: () => actions.undo?.(),
        ...(id && (tab === "reply" || tab === "answers")
          ? {
              o: () => window.open(replyUrl(id), "_blank", "noreferrer"),
              r: () => act(id, "replied"),
              s: () => act(id, "skipped"),
            }
          : {}),
        ...(id && tab === "reply"
          ? {
              x: () => {
                setWhy(why === id ? null : id);
                // The reasons open under the post, maybe off-screen: bring them into view.
                requestAnimationFrame(() =>
                  document
                    .querySelector(".triage-reasons")
                    ?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
                );
              },
            }
          : {}),
        ...(id && (tab === "maybe" || tab === "filtered")
          ? { w: () => act(id, "worth_answering") }
          : {}),
      };
      const run = keys[e.key];
      if (run && !actions.busy) {
        e.preventDefault();
        run();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <>
      <div className="row">
        <fieldset className="tabs" aria-label="Which posts">
          {TABS.map((t) => (
            <button
              key={t.tab}
              type="button"
              aria-pressed={tab === t.tab}
              onClick={() => {
                setTab(t.tab);
                setFocus(0);
                setWhy(null);
              }}
            >
              {t.label}
              <span className="n">{count(t.tab)}</span>
            </button>
          ))}
        </fieldset>
        <div className="triage-actions">
          <button
            type="button"
            className="secondary"
            aria-pressed={order === "best"}
            onClick={() => setOrder("best")}
          >
            Best first
          </button>
          <button
            type="button"
            className="secondary"
            aria-pressed={order === "new"}
            onClick={() => setOrder("new")}
          >
            Newest
          </button>
        </div>
      </div>
      {note && <p className="note">{note}</p>}
      <ul className="posts">
        {shown.map((i, n) => {
          const id = i.post.id;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard has its own shortcuts (j/k).
            <li
              key={id}
              className={`triage${n === at ? " focus" : ""}`}
              onClick={() => setFocus(n)}
            >
              {i.answer ? (
                <div className="answer-context">
                  {i.answer.post && (
                    <a
                      className="answer-post"
                      href={i.answer.post.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {i.answer.post.text}
                    </a>
                  )}
                  <p className="answer-reply">
                    <b>You:</b> {i.answer.reply}
                  </p>
                </div>
              ) : (
                <div className="triage-head">
                  {i.picked && <span className="picked">You picked</span>}
                  <span className="end">
                    {i.kind ? (
                      <span className={`kind ${i.kind}`}>
                        {KIND[i.kind] ?? i.kind}
                      </span>
                    ) : (
                      !i.picked && <span>Not worth replying to</span>
                    )}
                    <span
                      className="meter"
                      title="How likely it is worth replying to"
                      style={{ ["--p" as string]: `${Math.round(i.p * 100)}%` }}
                    >
                      <i />
                      {i.p.toFixed(2)}
                    </span>
                  </span>
                </div>
              )}
              <PostCard post={i.post} />
              <div className="triage-actions">
                {tab === "reply" || tab === "answers" ? (
                  <>
                    <a
                      className="button primary"
                      href={replyUrl(id)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Reply on X
                    </a>
                    <button
                      type="button"
                      className="secondary"
                      disabled={actions.busy}
                      onClick={() => act(id, "replied")}
                    >
                      Replied
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={actions.busy}
                      onClick={() => act(id, "skipped")}
                      title="Not now: not a judgement"
                    >
                      Skip
                    </button>
                    {tab === "reply" && (
                      <button
                        type="button"
                        className="secondary"
                        aria-expanded={why === id}
                        disabled={actions.busy}
                        onClick={() => setWhy(why === id ? null : id)}
                      >
                        Not for me
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={actions.busy}
                    onClick={() => act(id, "worth_answering")}
                  >
                    Worth answering
                  </button>
                )}
              </div>
              {why === id && (
                <div className="triage-reasons">
                  Why not?
                  {REASONS.map(([reason, label]) => (
                    <button
                      key={reason}
                      type="button"
                      className="secondary"
                      disabled={actions.busy}
                      onClick={() => act(id, "not_for_me", reason)}
                    >
                      {label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="link"
                    disabled={actions.busy}
                    onClick={() => act(id, "not_for_me")}
                  >
                    No reason
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="keys note">
        <kbd>j</kbd> <kbd>k</kbd> move · <kbd>o</kbd> reply on X · <kbd>r</kbd>{" "}
        replied · <kbd>s</kbd> skip · <kbd>x</kbd> not for me · <kbd>w</kbd>{" "}
        worth answering · <kbd>u</kbd> undo
      </p>
    </>
  );
}

/** The notice after an action, with Undo, for a few seconds. */
export function UndoNotice({
  text,
  onUndo,
}: {
  text: string;
  onUndo: () => void;
}) {
  return (
    <div className="undo" role="status">
      {text}
      <button type="button" className="link" onClick={onUndo}>
        Undo
      </button>
    </div>
  );
}
