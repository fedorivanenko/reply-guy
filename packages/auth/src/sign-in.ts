// The only server-rendered HTML: the page the MCP OAuth flow and the web dashboard send a person to.
// One button, Sign in with X: a link to the worker's /sign-in/x, which sends the browser on to X.
// Better Auth takes X's answer at its callback and sets the session; from MCP OAuth it then resumes
// the OAuth request and redirects back to the MCP client, from the dashboard it goes to `next`.

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ] ?? c,
  );

export function signInPage(options: {
  /** Where the button goes: /sign-in/x, with `next` when there is one. */
  action: string;
  error?: string;
  /** Where to go once signed in: a path on this site. Set by the dashboard, not by MCP OAuth. */
  next?: string;
}): string {
  const error = options.error
    ? `<p class="error" role="alert">${escapeHtml(options.error)}</p>`
    : "";
  const lead = options.next
    ? "Sign in to see your inbox."
    : "An app is asking to use reply-guy for you.";
  const href = options.next
    ? `${options.action}?next=${encodeURIComponent(options.next)}`
    : options.action;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in · reply-guy</title>
<style>
  :root { color-scheme: light dark; --fg: #16191d; --bg: #f6f7f8; --line: #c9cfd6; --accent: #0b6e66; }
  @media (prefers-color-scheme: dark) { :root { --fg: #e4e8ec; --bg: #111417; --line: #39424c; --accent: #4fd1c1; } }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg);
    font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; padding: 16px; }
  main { width: 100%; max-width: 320px; display: grid; gap: 12px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p { margin: 0; opacity: 0.75; }
  a.button { display: block; text-align: center; text-decoration: none; font: inherit; padding: 9px; border-radius: 6px;
    background: var(--accent); color: var(--bg); }
  .error { color: #c0392b; opacity: 1; }
</style>
</head>
<body>
<main>
  <h1>Sign in to reply-guy</h1>
  <p>${lead}</p>
  ${error}
  <a class="button" href="${escapeHtml(href)}">Sign in with X</a>
</main>
</body>
</html>`;
}
