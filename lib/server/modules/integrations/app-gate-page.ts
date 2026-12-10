/**
 * The page Homeio shows on a gated app's address, self-contained (inline CSS,
 * no script) so it never collides with the app's own files. Styled after the
 * lock screen: one card, the app's name, a field and a round arrow.
 */

type GatePage =
  | { app: string; step: "password"; next?: string; username?: string; error?: string }
  | { app: string; step: "code"; next?: string; partial: string; error?: string }
  | { app: string; step: "missing" }
  | { app: string; step: "down" }
  | { app: string; step: "slow" };

function escape(value: string) {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

const STYLE = `
:root{--bg:#F4F5F8;--card:#FFFFFF;--fg:#111318;--sub:#4B515C;--line:#D5D8DF;--accent:#1A66E0;--bad:#C62A2F;--badbg:#FDECEC}
@media (prefers-color-scheme: dark){:root{--bg:#0B0B0E;--card:#1C1D23;--fg:#F2F3F5;--sub:#A9AEB8;--line:#3A3D46;--accent:#4D8DFF;--bad:#FF8A84;--badbg:rgba(229,72,77,.16)}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:var(--bg);color:var(--fg);font-family:Figtree,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:400px;display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center}
.logo{width:56px;height:56px;border-radius:17px;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center}
h1{margin:4px 0 0;font-size:26px;font-weight:800;letter-spacing:-.02em}
p{margin:0;font-size:15px;font-weight:500;color:var(--sub);line-height:1.45}
form{width:100%;display:flex;flex-direction:column;gap:10px;margin-top:6px}
input{width:100%;height:52px;border-radius:26px;border:1px solid var(--line);background:var(--card);color:var(--fg);padding:0 20px;font:inherit;font-size:16px;font-weight:600;outline:none}
input:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(26,102,224,.25)}
button{height:52px;border:0;border-radius:26px;background:var(--accent);color:#fff;font:inherit;font-size:16px;font-weight:800;cursor:pointer}
.error{width:100%;border-radius:16px;background:var(--badbg);color:var(--bad);padding:12px 14px;font-size:14px;font-weight:700}
.code{letter-spacing:.3em;text-align:center;font-size:22px}
small{font-size:13px;font-weight:600;color:var(--sub)}
`;

const HOUSE = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/></svg>`;

function shell(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main><span class="logo">${HOUSE}</span>${body}</main></body></html>`;
}

export function renderGatePage(page: GatePage) {
  const app = escape(page.app);
  if (page.step === "missing" || page.step === "down" || page.step === "slow") {
    const message = {
      missing: `<h1>Nothing here</h1><p>This page belongs to Homeio. <a href="/">Open ${app}</a>.</p>`,
      down: `<h1>${app} isn’t answering</h1><p>It may be stopped or starting. Try again in a moment.</p>`,
      slow: `<h1>Slow down</h1><p>Too many requests to ${app} from your address. Wait a minute and try again.</p>`,
    }[page.step];
    return shell(page.app, message);
  }

  const error = page.error ? `<div class="error" role="alert">${escape(page.error)}</div>` : "";
  const next = `<input type="hidden" name="next" value="${escape(page.next ?? "/")}">`;
  const action = `/.homeio/sign-in?next=${encodeURIComponent(page.next ?? "/")}`;

  if (page.step === "code") {
    return shell(
      page.app,
      `<h1>Two-factor code</h1><p>Enter the 6-digit code from your authenticator app, or a backup code.</p>${error}
<form method="post" action="${escape(action)}">${next}<input type="hidden" name="partial" value="${escape(page.partial)}">
<input class="code" name="code" autocomplete="one-time-code" autocapitalize="characters" aria-label="Code" required autofocus>
<button type="submit">Continue</button></form>`,
    );
  }

  return shell(
    page.app,
    `<h1>Sign in to open ${app}</h1><p>${app} is on a Homeio server that asks for a sign-in first.</p>${error}
<form method="post" action="${escape(action)}">${next}
<input name="username" autocomplete="username" placeholder="Name" aria-label="Name" value="${escape(page.username ?? "")}" required ${page.username ? "" : "autofocus"}>
<input name="password" type="password" autocomplete="current-password" placeholder="Password" aria-label="Password" required ${page.username ? "autofocus" : ""}>
<button type="submit">Sign in</button></form><small>Your Homeio account, not ${app}’s.</small>`,
  );
}
