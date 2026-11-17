import { useState } from "react";
import { PostCard, type XPostView } from "../x/PostCard.tsx";

// The inbox's look, whatever feeds it: the live inbox, or in development the local testing batch.
// Each post is drawn the way X draws it, with reply-guy's judgement above and the actions below.

export type Tab = "reply" | "maybe" | "filtered";

export interface InboxItem {
  post: XPostView;
  /** How likely it is worth replying to, 0 to 1. */
  p: number;
  kind: string | null;
  tab: Tab;
  /** Your own label, shown only for the testing batch. */
  label?: string;
}

export interface InboxActions {
  replied?: (postId: string) => void;
  skipped?: (postId: string) => void;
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
const REASONS = [
  "Complaint",
  "Joke",
  "Shout-out",
  "Just a link",
  "Off my topics",
  "Other",
];

export function InboxList({
  items,
  actions,
}: {
  items: InboxItem[];
  actions: InboxActions;
}) {
  const [tab, setTab] = useState<Tab>("reply");
  const [order, setOrder] = useState<"best" | "new">("best");
  const [why, setWhy] = useState<string | null>(null);
  const count = (t: Tab) => items.filter((i) => i.tab === t).length;
  const note = TABS.find((t) => t.tab === tab)?.note;
  const shown = items
    .filter((i) => i.tab === tab)
    .sort((a, b) =>
      order === "best"
        ? b.p - a.p
        : b.post.createdAt.localeCompare(a.post.createdAt),
    );

  return (
    <>
      <div className="row">
        <fieldset className="tabs" aria-label="Which posts">
          {TABS.map((t) => (
            <button
              key={t.tab}
              type="button"
              aria-pressed={tab === t.tab}
              onClick={() => setTab(t.tab)}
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
        {shown.map((i) => {
          const id = i.post.id;
          return (
            <li key={id} className="triage">
              <div className="triage-head">
                {i.label && <span className="triage-you">you: {i.label}</span>}
                <span className="end">
                  {i.kind ? (
                    <span className={`kind ${i.kind}`}>
                      {KIND[i.kind] ?? i.kind}
                    </span>
                  ) : (
                    <span>Not worth replying to</span>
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
              <PostCard post={i.post} />
              <div className="triage-actions">
                {tab === "reply" ? (
                  <>
                    <a
                      className="button primary"
                      href={`https://x.com/intent/post?in_reply_to=${id}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Reply on X
                    </a>
                    <button
                      type="button"
                      className="secondary"
                      disabled={actions.busy || !actions.replied}
                      onClick={() => actions.replied?.(id)}
                    >
                      Replied
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={actions.busy || !actions.skipped}
                      onClick={() => actions.skipped?.(id)}
                    >
                      Skip
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setWhy(why === id ? null : id)}
                    >
                      Not for me
                    </button>
                  </>
                ) : (
                  <button type="button" disabled title="Not built yet">
                    Worth answering
                  </button>
                )}
              </div>
              {why === id && (
                <div className="triage-reasons">
                  Why not? (not saved yet)
                  {REASONS.map((r) => (
                    <button
                      key={r}
                      type="button"
                      className="secondary"
                      disabled
                    >
                      {r}
                    </button>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
