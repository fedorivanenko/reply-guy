import type { ReactNode } from "react";

// A post drawn the way X draws it, from data we already hold: avatar, name, @handle, time, the text
// with its links, mentions and hashtags, images, the quoted post, and the counts. No iframe, no X
// script: it follows the page's light or dark theme and stays fast and keyboard-friendly.

export interface XAuthor {
  name: string | null;
  username: string | null;
  avatar: string | null;
  verified: boolean;
}

export interface XEntities {
  urls?: {
    start: number;
    end: number;
    url: string;
    expanded_url?: string | null;
    display_url?: string | null;
    media_key?: string;
  }[];
  mentions?: { start: number; end: number; username: string }[];
  hashtags?: { start: number; end: number; tag: string }[];
}

export interface XMedia {
  type: string;
  url: string | null;
  width: number | null;
  height: number | null;
  alt: string | null;
}

export interface XPostView {
  id: string;
  author: XAuthor;
  createdAt: string;
  text: string;
  entities: XEntities;
  media: XMedia[];
  metrics: {
    reply_count?: number | null;
    retweet_count?: number | null;
    like_count?: number | null;
    impression_count?: number | null;
  } | null;
  quoted?: Omit<XPostView, "quoted" | "id"> & { id?: string };
}

const postUrl = (username: string | null, id?: string) =>
  username && id ? `https://x.com/${username}/status/${id}` : "https://x.com";

/** "3h", "5d", or "Nov 3" for older, as X writes it. */
export function xTime(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return `${Math.floor(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** 13333 → "13K", 1456 → "1.4K", as X counts. */
export function xCount(n: number | null | undefined): string {
  if (!n) return "";
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 10_000) return `${Math.floor(n / 1000)}K`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

/**
 * The text with links, mentions and hashtags as links. X counts entity positions in code points,
 * so the text is split into code points first. Links to the post's own media are dropped: the media
 * is shown below, as is the link to the quoted post.
 */
export function richText(
  text: string,
  entities: XEntities,
  quotedId?: string,
): ReactNode[] {
  const chars = Array.from(text);
  type Span = { start: number; end: number; node: ReactNode | null };
  const spans: Span[] = [];
  for (const u of entities.urls ?? []) {
    const hidden =
      (quotedId && u.expanded_url?.includes(`/status/${quotedId}`)) ||
      u.media_key ||
      /^https:\/\/x\.com\/[^/]+\/status\/\d+\/(photo|video)\//.test(
        u.expanded_url ?? "",
      );
    spans.push({
      start: u.start,
      end: u.end,
      node: hidden ? null : (
        <a
          key={`u${u.start}`}
          href={u.expanded_url ?? u.url}
          target="_blank"
          rel="noreferrer"
        >
          {u.display_url ?? u.url}
        </a>
      ),
    });
  }
  for (const m of entities.mentions ?? [])
    spans.push({
      start: m.start,
      end: m.end,
      node: (
        <a
          key={`m${m.start}`}
          href={`https://x.com/${m.username}`}
          target="_blank"
          rel="noreferrer"
        >
          @{m.username}
        </a>
      ),
    });
  for (const h of entities.hashtags ?? [])
    spans.push({
      start: h.start,
      end: h.end,
      node: (
        <a
          key={`h${h.start}`}
          href={`https://x.com/hashtag/${h.tag}`}
          target="_blank"
          rel="noreferrer"
        >
          #{h.tag}
        </a>
      ),
    });
  spans.sort((a, b) => a.start - b.start);
  const out: ReactNode[] = [];
  let at = 0;
  for (const s of spans) {
    if (s.start < at) continue;
    out.push(chars.slice(at, s.start).join(""));
    if (s.node) out.push(s.node);
    at = s.end;
  }
  out.push(chars.slice(at).join("").trimEnd());
  return out;
}

const Icon = ({ d }: { d: string }) => (
  <svg
    viewBox="0 0 24 24"
    width="17"
    height="17"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d={d} />
  </svg>
);
const ICONS = {
  reply:
    "M4 6.5A3.5 3.5 0 0 1 7.5 3h9A3.5 3.5 0 0 1 20 6.5v6a3.5 3.5 0 0 1-3.5 3.5H11l-4.5 4v-4h0A3.5 3.5 0 0 1 4 12.5z",
  repost:
    "M7 4 4 7l3 3M4 7h11a4 4 0 0 1 4 4v1M17 20l3-3-3-3M20 17H9a4 4 0 0 1-4-4v-1",
  like: "M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z",
  views: "M5 20V12M10 20V6M15 20v-9M20 20V4",
};

function Verified() {
  return (
    <svg
      className="x-verified"
      viewBox="0 0 22 22"
      width="17"
      height="17"
      role="img"
      aria-label="Verified account"
    >
      <path
        fill="currentColor"
        d="M20.4 11c0-1.4-.8-2.6-2-3.2.4-1.3.1-2.8-.9-3.8s-2.4-1.3-3.8-.9C13.1 1.9 11.9 1.1 10.5 1.1S7.9 1.9 7.3 3.1c-1.3-.4-2.8-.1-3.8.9s-1.3 2.5-.9 3.8c-1.2.6-2 1.8-2 3.2s.8 2.6 2 3.2c-.4 1.3-.1 2.8.9 3.8s2.5 1.3 3.8.9c.6 1.2 1.8 2 3.2 2s2.6-.8 3.2-2c1.3.4 2.8.1 3.8-.9s1.3-2.5.9-3.8c1.2-.6 2-1.8 2-3.2z"
      />
      <path
        fill="none"
        stroke="var(--x-bg)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="m7 11 2.6 2.6L15.3 8"
      />
    </svg>
  );
}

function Avatar({ author, size }: { author: XAuthor; size: number }) {
  return author.avatar ? (
    <img
      className="x-avatar"
      src={author.avatar}
      alt=""
      width={size}
      height={size}
      loading="lazy"
    />
  ) : (
    <span
      className="x-avatar x-avatar-empty"
      style={{ width: size, height: size }}
    />
  );
}

function Media({ media }: { media: XMedia[] }) {
  const shown = media.filter((m) => m.url).slice(0, 4);
  if (shown.length === 0) return null;
  return (
    <div className={`x-media x-media-${shown.length}`}>
      {shown.map((m) => (
        <div
          key={m.url}
          className="x-media-item"
          style={
            shown.length === 1 && m.width && m.height
              ? { aspectRatio: `${m.width} / ${m.height}` }
              : undefined
          }
        >
          <img src={m.url ?? ""} alt={m.alt ?? ""} loading="lazy" />
          {m.type !== "photo" && (
            <span className="x-play" role="img" aria-label="Video" />
          )}
        </div>
      ))}
    </div>
  );
}

function Head({
  author,
  createdAt,
  href,
  small,
}: {
  author: XAuthor;
  createdAt: string;
  href: string;
  small?: boolean;
}) {
  return (
    <div className="x-head">
      {small && <Avatar author={author} size={20} />}
      <span className="x-name">{author.name ?? author.username}</span>
      {author.verified && <Verified />}
      <span className="x-sub">
        @{author.username} ·{" "}
        <a href={href} target="_blank" rel="noreferrer">
          {xTime(createdAt)}
        </a>
      </span>
    </div>
  );
}

/** One post, as X draws it. */
export function PostCard({ post }: { post: XPostView }) {
  const href = postUrl(post.author.username, post.id);
  const q = post.quoted;
  const m = post.metrics;
  return (
    <article className="x-post">
      <Avatar author={post.author} size={40} />
      <div className="x-body">
        <Head author={post.author} createdAt={post.createdAt} href={href} />
        <p className="x-text">{richText(post.text, post.entities, q?.id)}</p>
        <Media media={post.media} />
        {q && (
          <a
            className="x-quote"
            href={postUrl(q.author.username, q.id)}
            target="_blank"
            rel="noreferrer"
          >
            <Head
              author={q.author}
              createdAt={q.createdAt}
              href={postUrl(q.author.username, q.id)}
              small
            />
            <span className="x-text">{richText(q.text, q.entities)}</span>
            <Media media={q.media} />
          </a>
        )}
        {m && (
          <div className="x-counts">
            <span title="Replies">
              <Icon d={ICONS.reply} />
              {xCount(m.reply_count)}
            </span>
            <span title="Reposts">
              <Icon d={ICONS.repost} />
              {xCount(m.retweet_count)}
            </span>
            <span title="Likes">
              <Icon d={ICONS.like} />
              {xCount(m.like_count)}
            </span>
            <span title="Views">
              <Icon d={ICONS.views} />
              {xCount(m.impression_count)}
            </span>
          </div>
        )}
      </div>
    </article>
  );
}
