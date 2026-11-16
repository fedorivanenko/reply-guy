// The only HTML in v0: the page the MCP OAuth flow sends a person to. A plain form posted to Better
// Auth's email sign-in; when it sets a session, Better Auth resumes the OAuth request it was asked for
// and redirects the browser back to the MCP client with a code.

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ] ?? c,
  );

export function signInPage(options: {
  action: string;
  error?: string;
}): string {
  const error = options.error
    ? `<p class="error" role="alert">${escapeHtml(options.error)}</p>`
    : "";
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
  form { width: 100%; max-width: 320px; display: grid; gap: 12px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p { margin: 0; opacity: 0.75; }
  label { display: grid; gap: 4px; font-size: 13px; }
  input { font: inherit; padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; background: transparent; color: inherit; }
  button { font: inherit; padding: 9px; border: 0; border-radius: 6px; background: var(--accent); color: var(--bg); cursor: pointer; }
  .error { color: #c0392b; opacity: 1; }
</style>
</head>
<body>
<form method="post" action="${escapeHtml(options.action)}">
  <h1>Sign in to reply-guy</h1>
  <p>An app is asking to use reply-guy for you.</p>
  ${error}
  <label>Email <input name="email" type="email" autocomplete="email" required></label>
  <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
  <button type="submit">Sign in</button>
</form>
</body>
</html>`;
}
