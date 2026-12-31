/** Browser sign-in issues a session cookie. MCP uses the same upstream
 * providers with separate state, consent and grants in mcp-authorize.ts. */
import {
  accountVersion,
  sessionUser as currentUser,
} from './account-version.js';
import { SignJWT, jwtVerify } from 'jose';
import {
  accountProvider,
  beginLogin,
  enabledProviders,
  finishLogin,
  randomKey,
  type Provider,
  type LoginFlow,
} from './identity.js';
import type { WorkerEnv } from './env.js';
import { analyticsEnabled, assistantEnabled, isAdmin } from './env.js';
import {
  SESSION_COOKIE_NAME,
  parseCookies,
  sessionHmacSecret,
  signSession,
  SESSION_TTL_SEC,
  type SessionUser,
} from '../src/server/session.js';
import { safePath } from '../src/server/safe-path.js';
import { cinematicLoginPage } from './landing.js';

/** Narrow RPC view of the analytics DO — kept explicit so the cross-DO call
 * typechecks without Cloudflare's conservative Stubable<> inference (same
 * pattern as `profile-api.ts`). */
interface AnalyticsRecordRpc {
  recordLogin(input: {
    uid: string;
    login: string;
    name?: string;
    at: string;
  }): Promise<void>;
}

/**
 * Best-effort: record a browser login into the owner-analytics store. Wrapped
 * so a storage hiccup can never fail the login (it runs under `ctx.waitUntil`,
 * off the response path). Gated by the caller via `analyticsEnabled`.
 */
async function recordLogin(env: WorkerEnv, user: SessionUser): Promise<void> {
  try {
    const ns = env.ANALYTICS;
    const stub = ns.get(
      ns.idFromName('global'),
    ) as unknown as AnalyticsRecordRpc;
    await stub.recordLogin({
      uid: user.uid,
      login: user.login,
      ...(user.name ? { name: user.name } : {}),
      at: new Date().toISOString(),
    });
  } catch (err) {
    console.error('login analytics record failed', err);
  }
}

const COOKIE_SESSION = SESSION_COOKIE_NAME;
const COOKIE_STATE = 'tdg_oauth_state';
const WEB_STATE_PREFIX = 'web.';

function cookie(name: string, value: string, maxAgeSec: number): string {
  return (
    `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; ` +
    `Max-Age=${maxAgeSec}`
  );
}

export { currentUser };

const flowKey = (env: WorkerEnv) =>
  new TextEncoder().encode(sessionHmacSecret(env));
const FLOW_TYPE = 'tdg-web-login+jwt';

/** Keep PKCE and the return path in a short-lived signed, HttpOnly cookie.
 * Only the opaque state and OIDC nonce travel to the provider. */
export async function startWebLogin(
  request: Request,
  env: WorkerEnv,
  provider: Provider,
): Promise<Response> {
  const go = safePath(new URL(request.url).searchParams.get('go'));
  const state = WEB_STATE_PREFIX + randomKey();
  const { flow, location } = await beginLogin(request, env, provider, state);
  const token = await new SignJWT({ state, go, flow })
    .setProtectedHeader({ alg: 'HS256', typ: FLOW_TYPE })
    .setExpirationTime('10m')
    .sign(flowKey(env));
  return new Response(null, {
    status: 302,
    headers: {
      location,
      'set-cookie': cookie(COOKIE_STATE, token, 600),
      'cache-control': 'no-store',
    },
  });
}

/** True when a `/callback` request belongs to the browser flow (not MCP). */
export function isWebCallback(state: string | null): boolean {
  return !!state && state.startsWith(WEB_STATE_PREFIX);
}

/** Finish the browser login: validate state, exchange code, set the session.
 * `ctx` is threaded through so a successful login can be recorded off the
 * response path (`ctx.waitUntil`, best-effort, gated by `ANALYTICS_ENABLED`). */
export async function completeWebLogin(
  provider: Provider,
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state') ?? '';
  const stateCookie = parseCookies(request.headers.get('cookie'))[COOKIE_STATE];
  const bad = () => new Response('Bad sign-in state\n', { status: 400 });
  if (!stateCookie || !isWebCallback(state)) return bad();
  let go: string;
  let flow: LoginFlow;
  try {
    const { payload } = await jwtVerify<{
      state: string;
      go: string;
      flow: LoginFlow;
    }>(stateCookie, flowKey(env), {
      algorithms: ['HS256'],
      typ: FLOW_TYPE,
      requiredClaims: ['exp'],
    });
    if (state !== payload.state || payload.flow.provider !== provider)
      return bad();
    ({ go, flow } = payload);
  } catch {
    return bad();
  }
  if (url.searchParams.has('error')) {
    // A cancelled sign-in returns to the chooser with its original destination.
    return new Response(null, {
      status: 302,
      headers: {
        location: '/login?go=' + encodeURIComponent(safePath(go)),
        'set-cookie': cookie(COOKIE_STATE, '', 0),
        'cache-control': 'no-store',
      },
    });
  }
  if (!code) return bad();
  const sessionUser = await finishLogin(request, env, flow, code);
  if (!sessionUser)
    return new Response('Authorization failed. Please sign in again.\n', {
      status: 401,
      headers: {
        'cache-control': 'no-store',
        'set-cookie': cookie(COOKIE_STATE, '', 0),
      },
    });
  const version = await accountVersion(env, sessionUser.uid);
  if (version === null)
    return new Response('Account deletion in progress. Try again later.', {
      status: 409,
    });
  const session = await signSession(
    { ...sessionUser, accountVersion: version },
    sessionHmacSecret(env),
  );
  // Owner-analytics: record the login off the response path, gated + best-effort
  // (never blocks or fails the sign-in). Inert unless ANALYTICS_ENABLED.
  if (analyticsEnabled(env)) ctx.waitUntil(recordLogin(env, sessionUser));
  const headers = new Headers();
  headers.set('location', safePath(go));
  headers.set('cache-control', 'no-store');
  headers.append(
    'set-cookie',
    cookie(COOKIE_SESSION, session, SESSION_TTL_SEC),
  );
  // Clear the one-shot state cookie.
  headers.append('set-cookie', cookie(COOKIE_STATE, '', 0));
  return new Response(null, { status: 302, headers });
}

/** Sign out: clear the session cookie and return to the login page. */
export function handleLogout(): Response {
  return new Response(null, {
    status: 302,
    headers: {
      location: '/login',
      'set-cookie': `${COOKIE_SESSION}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    },
  });
}

/**
 * GET /api/me → the signed-in user, or 401. The app header chip asks with
 * `?optional=1`, where being signed out is an answer (`login: null`) and not
 * a refusal: it asks on every load, and browsers log each 401 as an error.
 */
export async function handleMe(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const user = await currentUser(request, env);
  // Told to guests as well: the editor offers them the way to sign in.
  const assistant = assistantEnabled(env);
  if (!user)
    return new URL(request.url).searchParams.get('optional') === '1'
      ? new Response(JSON.stringify({ login: null, assistant }), {
          headers: json,
        })
      : new Response('{}', { status: 401, headers: json });
  // `admin` lets the app reveal the owner-only Admin chip without exposing the
  // configured admin id; the real gate is the `/api/admin` routes, not this.
  return new Response(
    JSON.stringify({
      login: user.login,
      name: user.name,
      provider: accountProvider(user.uid),
      admin: isAdmin(env, user.uid),
      assistant,
    }),
    { headers: json },
  );
}

const json = { 'content-type': 'application/json' };

/** Is this a top-level page navigation (vs a sub-resource fetch)? */
export function isDocumentNavigation(request: Request): boolean {
  if (request.method !== 'GET') return false;
  if (request.headers.get('sec-fetch-dest') === 'document') return true;
  // Fallback for clients without Fetch Metadata: an HTML-accepting GET.
  return (request.headers.get('accept') ?? '').includes('text/html');
}

/** Guest entry route: the landing page's "enter without signing up" door. */
export const TRY_PATH = '/try';

export function loginPage(
  env: WorkerEnv,
  go = '/',
  mode: 'login' | 'front' = 'login',
): Response {
  const target = encodeURIComponent(safePath(go));
  const options = enabledProviders(env).map(({ id, label }) => ({
    label,
    href: '/auth/' + id + '?go=' + target,
  }));
  return cinematicLoginPage({
    providers: options,
    tryHref: TRY_PATH,
    mode,
  });
}

/**
 * Remembers that this browser has entered the editor without an account, so
 * later visits to `/` open the editor instead of the landing page. It is a
 * routing preference, not a credential: it grants nothing, every per-user
 * surface still checks the signed session cookie. One year; HttpOnly because
 * the app never reads it.
 */
export const GUEST_COOKIE = 'tdg_guest';
const GUEST_MAX_AGE_SEC = 365 * 24 * 60 * 60;

export function guestCookie(): string {
  return cookie(GUEST_COOKIE, '1', GUEST_MAX_AGE_SEC);
}

/** Has this browser entered as a guest before? */
export function isReturningGuest(request: Request): boolean {
  return parseCookies(request.headers.get('cookie'))[GUEST_COOKIE] === '1';
}

/** `GET /try`: mark this browser as a guest and open the editor. */
export function handleTry(): Response {
  return new Response(null, {
    status: 302,
    headers: {
      location: '/',
      'set-cookie': guestCookie(),
      'cache-control': 'no-store',
    },
  });
}
