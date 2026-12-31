import { currentRegistryName } from '../src/mcp/registry-address.js';
import { parseCookies, SESSION_COOKIE_NAME } from '../src/server/session.js';
import { currentUser, GUEST_COOKIE } from './auth.js';
import { accountProvider } from './identity.js';
import { MCP_FLOW_COOKIE } from './mcp-authorize.js';
import type { WorkerEnv } from './env.js';

const path = '/account/delete';
const providerNames = {
  qa: 'Staging QA',
  github: 'GitHub',
  google: 'Google',
  apple: 'Apple',
  microsoft: 'Microsoft',
};
const retry = '<a href="/account/delete">Review deletion again</a>';

function page(title: string, body: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Topology Dojo</title>
<link rel="stylesheet" href="/landing/graphite.css">
<style>
main { width:min(90%,38rem); margin:clamp(1.5rem,6vw,5rem) auto; line-height:1.6; overflow-wrap:anywhere }
h1 { font-size:clamp(1.8rem,5vw,2.4rem); margin:1rem 0; line-height:1.2 }
p,li { color:var(--body); margin:.65rem 0 }
strong,label { color:var(--ink) }
form { margin:1.5rem 0; padding:clamp(1rem,4vw,1.5rem); border:1px solid var(--edge); background:var(--paper); border-radius:12px }
label {display:block;margin-bottom:.5rem}
input[type=text] { width:100%;background:var(--bg);border:1px solid var(--edge);font:inherit;padding:.55rem;color:var(--ink); border-radius:6px }
input[type=checkbox] { margin:0 .3rem 0 0 }
button { color:#260806;background:#ff9288;font:inherit;font-weight:700;padding:.6rem 1rem;border-radius:6px }
button:hover {background:#ffb1a9}
a {color:var(--accent);text-decoration:underline;text-underline-offset:.22em}
.row {display:flex; align-items:center;flex-wrap:wrap;gap:1.25rem;margin-top:1.5rem}
.option {margin:1.2rem 0} .option p {font-size:.9rem}
</style></head><body><main>
<a href="/">Topology Dojo</a>
<h1>${title}</h1>${body}
<p><a href="/privacy/">Privacy Policy</a></p></main></body></html>`,
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      },
    },
  );
}

// Bind the form to this exact signed, HttpOnly session. Switching accounts
// in another tab or signing in again invalidates a previously opened form.
async function confirmation(request: Request) {
  const cookie = parseCookies(request.headers.get('cookie'))[
    SESSION_COOKIE_NAME
  ];
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode('account-delete:' + cookie),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

export async function deleteAccountPage(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const { method } = request;
  if (method !== 'GET' && method !== 'POST')
    return new Response('Method not allowed', {
      status: 405,
      headers: { allow: 'GET, POST' },
    });
  if (
    method === 'POST' &&
    request.headers.get('origin') !== new URL(request.url).origin
  )
    return page(
      'Request refused',
      '<p>Open this page from your account menu.</p>',
      403,
    );
  const user = await currentUser(request, env, 600);
  if (!user) {
    return page(
      'Confirm your identity',
      `<p>Sign in again with the account you want to delete. Confirm deletion within ten minutes.</p><p><a href="/login?go=${encodeURIComponent(path)}">Sign in to continue</a></p>`,
      401,
    );
  }
  const token = await confirmation(request);
  if (method === 'GET') {
    const handle = user.login
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    return page(
      'Delete all my data',
      `
<p>You’re signed in with <strong>${providerNames[accountProvider(user.uid)]}</strong> as <strong>@${handle}</strong>. This affects only this Topology Dojo account.</p>
<p><strong>This cannot be undone.</strong> Download any diagrams you want to keep and close other Dojo tabs before continuing.</p>
<ul>
<li>Delete cloud diagrams, including archived diagrams, revisions, checkpoints and private drafts.</li>
<li>Remove assistant conversations, authoring preferences and recent activity.</li>
<li>Revoke share links, connected apps and API keys, and sign out on all devices.</li>
</ul>
<p>Cached links can take a minute to disappear. Copies other people saved, files on your devices and your sign-in provider’s account stay intact. See the <a href="/privacy/#contact">deletion details</a> for retention limits.</p>
<form method="post" action="/account/delete" autocomplete="off">
<input type="hidden" name="token" value="${token}">
<div class="option"><label><input type="checkbox" name="local" value="clear" aria-describedby="shared"> Also clear this browser’s Dojo data</label>
<p id="shared">This removes drafts, recovery copies and settings for <strong>everyone using this browser profile</strong>, including guests. Leave unchecked to keep them.</p></div>
<label for="confirm">Type <strong>DELETE</strong> to confirm</label>
<input id="confirm" type="text" name="confirm" pattern="DELETE" required maxlength="6" spellcheck="false" autocomplete="off">
<div class="row"><button type="submit">Delete all my data</button><a href="/">Cancel</a></div>
</form>`,
    );
  }
  if (
    request.headers.get('content-type')?.split(';')[0] !==
      'application/x-www-form-urlencoded' ||
    Number(request.headers.get('content-length')) > 512
  )
    return page('Invalid request', retry, 400);
  const form = new URLSearchParams(await request.text());
  if (form.get('token') !== token || form.get('confirm') !== 'DELETE')
    return page(
      'Confirmation failed',
      `<p>The account or confirmation changed. Nothing was deleted.</p>${retry}`,
      403,
    );
  const clear = form.get('local') === 'clear';
  try {
    const registry = env.TOPOLOGY_REGISTRY.getByName(
      currentRegistryName(user.uid),
    );
    const result = await registry.purgeAccount(
      user.uid,
      user.accountVersion ?? '',
    );
    if (result === 'busy')
      return page(
        'Account is busy',
        `<p>Wait for any running assistant message or deletion to finish.</p>${retry}`,
        409,
      );
    if (result !== 'deleted') return page('Session changed', retry, 409);
  } catch {
    return page(
      'Deletion incomplete',
      `<p>Some data may already have been removed. Sign in again with the same account and retry. If the problem continues, email <a href="mailto:dojo@harnessed.cloud">dojo@harnessed.cloud</a>.</p>${retry}`,
      503,
    );
  }
  const done = page(
    'Account data deleted',
    `<p>You’re signed out. Signing in again starts a new workspace.</p>
    ${clear ? '<p id="local-status">If your browser kept any local drafts, clear site data for this site.</p><script src="/account/clear-browser.js" defer></script>' : '<p>Drafts and settings in this browser were kept.</p>'}
    <a href="/">Return to Topology Dojo</a>`,
  );
  for (const name of [
    SESSION_COOKIE_NAME,
    'tdg_oauth_state',
    MCP_FLOW_COOKIE,
    GUEST_COOKIE,
  ])
    done.headers.append(
      'set-cookie',
      name + '=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0',
    );
  if (clear) done.headers.set('clear-site-data', '"storage"');
  return done;
}
