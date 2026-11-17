// The only server-rendered HTML: the page the MCP OAuth flow and the web dashboard send a person to.
//
// - From MCP OAuth: a plain form posted to Better Auth's email sign-in; when it sets a session,
//   Better Auth resumes the OAuth request and redirects the browser back to the MCP client.
// - From the dashboard (`next` set): a small script posts the same form, shows a wrong password on
//   the page, and goes to `next` once the session cookie is set.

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
  /** Where to go once signed in: a path on this site. Set by the dashboard, not by MCP OAuth. */
  next?: string;
}): string {
  const error = options.error
    ? `<p class="error" role="alert">${escapeHtml(options.error)}</p>`
    : `<p class="error" role="alert" hidden></p>`;
  const lead = options.next
    ? "Sign in to see your inbox."
    : "An app is asking to use reply-guy for you.";
  const script = options.next
    ? `<script>
const form = document.querySelector("form");
const error = document.querySelector(".error");
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  error.hidden = true;
  const res = await fetch(form.action, {
    method: "POST",
    body: new URLSearchParams(new FormData(form)),
    credentials: "same-origin",
  }).catch(() => null);
  if (res && res.ok) { location.assign(${JSON.stringify(options.next)}); return; }
  const body = res ? await res.json().catch(() => null) : null;
  error.textContent = res === null
    ? "Could not reach reply-guy. Try again."
    : res.status === 401 ? "That email and password do not match."
    : (body && body.message) || "Sign-in failed. Try again.";
  error.hidden = false;
});
</script>`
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
  [hidden] { display: none; }
</style>
</head>
<body>
<form method="post" action="${escapeHtml(options.action)}">
  <h1>Sign in to reply-guy</h1>
  <p>${lead}</p>
  ${error}
  <label>Email <input name="email" type="email" autocomplete="email" required></label>
  <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
  <button type="submit">Sign in</button>
</form>
${script}
</body>
</html>`;
}
