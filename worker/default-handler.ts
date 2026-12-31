/**
 * The OAuthProvider's "default handler": everything that isn't the protected
 * MCP API route or the provider's own token/registration endpoints. That is:
 *
 *   GET|POST /authorize     → our consent page for an MCP client, then sign-in
 *   GET /callback[/provider] → provider redirect back; issue the MCP grant
 *   /connections, /api/connections → list / revoke the user's MCP grants
 *   GET /api/topology/:id    → a published share snapshot (public, from KV)
 *   DELETE /api/topology/:id → owner-only revoke of that snapshot
 *   GET /try                → enter the editor as a guest (no account)
 *   GET /  (first anonymous visit) → the landing page
 *   /v/:id and everything else → the static SPA (env.ASSETS), signed in or not
 *
 * The upstream sign-in does not authorize an MCP client. We show our
 * own consent page first (worker/mcp-authorize.ts).
 */
import { enabledProviders } from './identity.js';
import { CSP } from './csp.js';
import { isCatalogAssetPath } from '../src/catalog/loader.js';
import {
  analyticsEnabled,
  profilesEnabled,
  workspaceEnabled,
  type WorkerEnv,
} from './env.js';
import {
  completeWebLogin,
  currentUser,
  guestCookie,
  handleLogout,
  handleMe,
  handleTry,
  isDocumentNavigation,
  isReturningGuest,
  isWebCallback,
  loginPage,
  startWebLogin,
  TRY_PATH,
} from './auth.js';
import { handleWorkspaceApi } from './workspace-api.js';
import { handleProfileApi } from './profile-api.js';
import { handleAgentApi } from './agent-api.js';
import { handleAdminApi } from './admin-api.js';
import { handleStagingFault, STAGING_FAULT_PATH } from './staging-fault.js';
import { listShares, publishSnapshot, revokeShare } from './share.js';
import {
  apiKeysDisabledResponse,
  apiKeysEnabled,
  handleApiKeysApi,
  registryApiKeyIndex,
} from './api-keys.js';
import { apiKeysPage, apiKeysScript } from './api-keys-page.js';
import {
  handleAuthorize,
  handleConnectionsApi,
  handleMcpCallback,
} from './mcp-authorize.js';
import { signedSession } from './account-version.js';
import { deleteAccountPage } from './delete-account.js';
import { connectionsPage, connectionsScript } from './connections-page.js';
import { parseDoc } from '../src/pages/persist.js';
import {
  SNAPSHOT_GET_LIMIT,
  consumeFixedWindow,
  snapshotClientIp,
  snapshotRateLimitKey,
} from '../src/mcp/rate-limit.js';
import {
  getShareSnapshot,
  SHARE_CACHE_CONTROL,
} from '../src/share/snapshot.js';

const API_TOPOLOGY_PREFIX = '/api/topology/';

/** Stable 503 body for the `WORKSPACE_ENABLED=false` gate below — see
 * `env.ts`'s `workspaceEnabled` doc comment for the flag semantics. */
const WORKSPACE_DISABLED_BODY = JSON.stringify({ error: 'workspace_disabled' });

/**
 * The workspace surface is off for this deployment: reject before touching
 * `handleWorkspaceApi` (and therefore before any DO/KV binding is read), so
 * the production `v3` bootstrap can ship the `TopologyDocument` binding and
 * migration while staying operationally inert.
 */
function workspaceDisabledResponse(): Response {
  return new Response(WORKSPACE_DISABLED_BODY, {
    status: 503,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    },
  });
}

/** Stable 503 body for the `PROFILES_ENABLED` gate — the profile surface's
 * mirror of `WORKSPACE_DISABLED_BODY` above (see `env.ts`'s `profilesEnabled`;
 * unlike workspaces this flag defaults OFF). */
const PROFILES_DISABLED_BODY = JSON.stringify({ error: 'profiles_disabled' });

/**
 * The authoring-profile surface is off for this deployment: reject before
 * touching `handleProfileApi` (and therefore before the `AUTHORING_PROFILE`
 * DO binding is read), so an un-activated production deploy stays inert.
 */
function profilesDisabledResponse(): Response {
  return new Response(PROFILES_DISABLED_BODY, {
    status: 503,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    },
  });
}

/** Stable 503 body for the `ANALYTICS_ENABLED` gate on `/api/admin/*` — the
 * admin surface's mirror of the profile gate (also opt-in, default off). */
const ADMIN_DISABLED_BODY = JSON.stringify({ error: 'admin_disabled' });

/**
 * The owner-analytics surface is off for this deployment: reject before
 * touching `handleAdminApi` (and therefore before the `ANALYTICS` DO binding
 * is read), so an un-activated production deploy stays inert.
 */
function adminDisabledResponse(): Response {
  return new Response(ADMIN_DISABLED_BODY, {
    status: 503,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    },
  });
}

const NO_STORE = 'no-store';

/** 405 for a non-GET request to a GET-only health/readiness route. */
function methodNotAllowed(): Response {
  return new Response('Method Not Allowed\n', {
    status: 405,
    headers: { 'cache-control': NO_STORE },
  });
}

/**
 * `GET /healthz` — unauthenticated liveness. Proves the Worker script is
 * running and reports its build identity, nothing more: no KV, no Durable
 * Object, no `ASSETS` fetch, no session check. That is what lets it live
 * ahead of the `isDocumentNavigation` front-door check below (see `route()`) and
 * why `scripts/smoke.mjs` can call it with zero credentials against
 * production at any time.
 */
function handleHealthz(request: Request, env: WorkerEnv): Response {
  if (request.method !== 'GET') return methodNotAllowed();
  const body = {
    ok: true,
    sha: env.GIT_SHA ?? null,
    workspaceEnabled: workspaceEnabled(env),
  };
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json', 'cache-control': NO_STORE },
  });
}

/** Result of one binding probe in `GET /readyz`'s response body. */
interface ReadyCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

function describeProbeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * `TOPOLOGY_KV` liveness: a `get` of a key namespaced so it can never collide
 * with a real `doc:<id>` share snapshot (see `serveSnapshot` above). A miss
 * is the expected, and only, result — it still proves the binding round-trips
 * through the KV RPC layer, without ever writing a probe key that would need
 * cleanup or could rot into stale storage.
 */
async function probeKv(env: WorkerEnv): Promise<ReadyCheck> {
  try {
    await env.TOPOLOGY_KV.get('__readyz_probe__');
    return { name: 'kv', ok: true };
  } catch (error) {
    return { name: 'kv', ok: false, detail: describeProbeError(error) };
  }
}

/**
 * `TOPOLOGY_REGISTRY` liveness: `workspaceIds()` against the caller's own
 * per-owner directory DO (`worker/workspaces.ts`'s `user-id:<uid>` naming).
 * It is the cheapest existing read on that class — a single storage `list`
 * already used by the real directory listing path — and, unlike a synthetic
 * probe id, it addresses a DO the owner's normal traffic already touches.
 * The id list itself never leaves this function; only pass/fail is reported.
 */
async function probeRegistry(
  env: WorkerEnv,
  ownerId: string,
): Promise<ReadyCheck> {
  try {
    const ns = env.TOPOLOGY_REGISTRY;
    const stub = ns.get(ns.idFromName(`user-id:${ownerId}`));
    await stub.workspaceIds();
    return { name: 'registry', ok: true };
  } catch (error) {
    return { name: 'registry', ok: false, detail: describeProbeError(error) };
  }
}

/**
 * `TOPOLOGY_DOCUMENT` liveness, only performed when `workspaceEnabled(env)`
 * (mirrors the traffic gate on `/api/workspaces`). There is no per-owner
 * "list" RPC on this class — each instance is one document — so this probes
 * a dedicated coordinator id that follows the real
 * `document:<owner>:<workspaceId>` naming scheme
 * (`worker/workspaces.ts`'s `WorkspaceService.document`) but with a
 * workspace id (`__readyz_probe__`) that `WorkspaceService.create` can never
 * mint (real ids are `w_<uuid>`), so this coordinator is guaranteed to never
 * be a real user's document. `isInitialized` only reads
 * `this.ctx.storage.get(META_KEY)` (see `worker/document.ts`) and returns
 * `false` for an uninitialized coordinator without writing anything — a
 * true read-only echo, not a disguised initialize call.
 */
async function probeDocument(
  env: WorkerEnv,
  ownerId: string,
): Promise<ReadyCheck> {
  try {
    const ns = env.TOPOLOGY_DOCUMENT;
    const stub = ns.get(ns.idFromName(`document:${ownerId}:__readyz_probe__`));
    await stub.isInitialized(ownerId);
    return { name: 'document', ok: true };
  } catch (error) {
    return { name: 'document', ok: false, detail: describeProbeError(error) };
  }
}

/**
 * `GET /readyz` — owner-authenticated readiness. Reuses the exact session
 * check `handleMe`/`/api/me` uses (`currentUser`), then round-trips every
 * binding this deployment depends on (KV always; the registry DO always; the
 * document DO only when the workspace surfaces are live) and reports
 * per-binding pass/fail. Never returns document/workspace content — only
 * booleans and, on failure, a bounded error message.
 */
async function handleReadyz(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  if (request.method !== 'GET') return methodNotAllowed();
  // When the registry binding itself is absent, a signed cookie can
  // still request the failed readiness report. No account data is served.
  const user = env.TOPOLOGY_REGISTRY
    ? await currentUser(request, env)
    : await signedSession(request, env);
  if (!user) {
    return new Response(JSON.stringify({ error: 'authentication required' }), {
      status: 401,
      headers: {
        'content-type': 'application/json',
        'cache-control': NO_STORE,
      },
    });
  }
  const pending: Promise<ReadyCheck>[] = [
    probeKv(env),
    probeRegistry(env, user.uid),
  ];
  if (workspaceEnabled(env)) pending.push(probeDocument(env, user.uid));
  const checks = await Promise.all(pending);
  const ok = checks.every((check) => check.ok);
  return new Response(JSON.stringify({ ok, checks }), {
    status: ok ? 200 : 503,
    headers: { 'content-type': 'application/json', 'cache-control': NO_STORE },
  });
}

/** Add CSP + hardening headers to a response, preserving its body and status. */
function withSecurityHeaders(resp: Response): Response {
  // A WebSocket upgrade (101) cannot be rebuilt: the copy would be without its
  // socket, and the constructor refuses the status. It has no page to protect.
  if (resp.webSocket) return resp;
  const headers = new Headers(resp.headers);
  if (!headers.has('content-security-policy'))
    headers.set('content-security-policy', CSP);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  headers.set('x-frame-options', 'DENY');
  // Cloudflare adds its Web Analytics script to pages on the way out, and the
  // CSP above then blocks it with an error in every visitor's console. Pages
  // go out as they are. To use Web Analytics, drop this and allow the script.
  if (headers.get('content-type')?.startsWith('text/html')) {
    const cache = headers.get('cache-control');
    if (!cache?.includes('no-transform'))
      headers.set(
        'cache-control',
        cache ? `${cache}, no-transform` : 'no-transform',
      );
  }
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers,
  });
}

/**
 * Per-IP quota on public snapshot GETs. Uses TOPOLOGY_KV (already on this
 * path) with a short-TTL counter — no new Durable Object. Fail-open if the
 * client IP is missing or KV throws, so a probe/blip cannot take the share
 * API down. 429s are never cached (the successful snapshot is immutable).
 */
async function limitSnapshotGet(
  request: Request,
  env: WorkerEnv,
): Promise<Response | null> {
  const ip = snapshotClientIp(request);
  if (!ip) return null;
  try {
    const now = Date.now();
    const key = snapshotRateLimitKey(ip, now);
    const raw = await env.TOPOLOGY_KV.get(key);
    const parsed = raw === null ? 0 : Number(raw);
    const current =
      Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
    const outcome = consumeFixedWindow(current, now, SNAPSHOT_GET_LIMIT);
    if (!outcome.result.allowed) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(outcome.result.retryAfterMs / 1000),
      );
      return new Response(
        JSON.stringify({ error: 'rate_limited', retryAfterSeconds }),
        {
          status: 429,
          headers: {
            'content-type': 'application/json',
            'cache-control': 'no-store',
            'retry-after': String(retryAfterSeconds),
          },
        },
      );
    }
    await env.TOPOLOGY_KV.put(key, String(outcome.next), {
      expirationTtl: Math.ceil(SNAPSHOT_GET_LIMIT.windowMs / 1000) + 1,
    });
    return null;
  } catch {
    return null;
  }
}

/** Serve a published snapshot's JSON from KV (the SPA fetches this for /v/:id). */
async function serveSnapshot(
  id: string,
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const limited = await limitSnapshotGet(request, env);
  if (limited) return limited;
  const json = await getShareSnapshot(env.TOPOLOGY_KV, id);

  if (!json) {
    return new Response(JSON.stringify({ error: 'not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  }
  return new Response(json, {
    headers: {
      'content-type': 'application/json',
      // Short public cache so an owner revoke can take effect without a 24h
      // immutable window. GET stays unauthenticated on purpose.
      'cache-control': SHARE_CACHE_CONTROL,
    },
  });
}

/** Owner-only unpublish: delete `doc:<id>` when the session matches the
 * publisher. Goes through `worker/share.ts` so the owner's listing index
 * (the Share dialog's "published links") is pruned alongside the snapshot;
 * ownership itself is decided by the snapshot's KV metadata. */
async function revokeSnapshot(
  id: string,
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const user = await currentUser(request, env);
  if (!user) {
    return new Response(JSON.stringify({ error: 'authentication required' }), {
      status: 401,
      headers: {
        'content-type': 'application/json',
        'cache-control': NO_STORE,
      },
    });
  }
  const result = await revokeShare(env, user.uid, id);
  if (result === 'not_found') {
    return new Response(JSON.stringify({ error: 'not found' }), {
      status: 404,
      headers: {
        'content-type': 'application/json',
        'cache-control': NO_STORE,
      },
    });
  }
  if (result === 'forbidden') {
    return new Response(JSON.stringify({ error: 'forbidden' }), {
      status: 403,
      headers: {
        'content-type': 'application/json',
        'cache-control': NO_STORE,
      },
    });
  }
  return new Response(JSON.stringify({ revoked: true }), {
    headers: {
      'content-type': 'application/json',
      'cache-control': NO_STORE,
    },
  });
}

/**
 * Owner share management (`/api/share`): the browser's publish + list
 * surface — the same helpers the MCP tools use (`worker/share.ts`), behind
 * the browser session cookie. Revocation lives on the canonical
 * `DELETE /api/topology/:id` route above (metadata-checked ownership).
 */
async function handleShareApi(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const user = await currentUser(request, env);
  const headers = { 'content-type': 'application/json' };
  if (!user) {
    return new Response(JSON.stringify({ error: 'authentication required' }), {
      status: 401,
      headers,
    });
  }
  const url = new URL(request.url);
  const rest = url.pathname.slice('/api/share'.length).replace(/^\//, '');
  if (request.method === 'GET' && !rest) {
    return new Response(
      JSON.stringify({ shares: await listShares(env, user.uid) }),
      { headers },
    );
  }
  if (request.method === 'POST' && !rest) {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: 'invalid JSON body' }), {
        status: 400,
        headers,
      });
    }
    const doc = parseDoc(
      (body as { document?: unknown } | null)?.document ?? body,
    );
    if (!doc) {
      return new Response(
        JSON.stringify({ error: 'not a recognizable topology document' }),
        { status: 400, headers },
      );
    }
    const published = await publishSnapshot(env, user.uid, doc);
    return new Response(JSON.stringify(published), { status: 201, headers });
  }
  return new Response(JSON.stringify({ error: 'method not allowed' }), {
    status: 405,
    headers,
  });
}

export const defaultHandler = {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<Response> {
    return withSecurityHeaders(await route(request, env, ctx));
  },
};

async function route(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;

  // Browser login flow (separate from the MCP OAuth flow below).
  if (pathname === '/login')
    return loginPage(env, url.searchParams.get('go') ?? '/');
  if (pathname === TRY_PATH) return handleTry();
  // Each upstream has a distinct callback. The signed cookie or MCP flow
  // record must independently agree on both provider and state.
  if (
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/callback/') ||
    pathname === '/callback'
  ) {
    if (request.method !== 'GET') return methodNotAllowed();
    const start = pathname.startsWith('/auth/');
    const name =
      pathname === '/callback'
        ? 'github'
        : pathname.slice((start ? '/auth/' : '/callback/').length);
    const provider = enabledProviders(env).find((p) => p.id === name);
    if (!provider || pathname === '/callback/github')
      return new Response('Not Found\n', { status: 404 });
    if (start) return startWebLogin(request, env, provider.id);
    return isWebCallback(url.searchParams.get('state'))
      ? completeWebLogin(provider.id, request, env, ctx)
      : handleMcpCallback(request, env, provider.id);
  }
  if (pathname === '/account/delete') return deleteAccountPage(request, env);
  if (pathname === '/logout') return handleLogout();
  if (pathname === '/api/me') return handleMe(request, env);
  // Health/readiness: handled before the document-navigation front-door
  // check below so a direct browser visit to /healthz (which does send an
  // `accept: text/html` document navigation) never gets the landing page —
  // it must stay reachable, unauthenticated, from outside at all times.
  if (pathname === '/healthz') return handleHealthz(request, env);
  if (pathname === '/readyz') return handleReadyz(request, env);
  // Staging-only synthetic fault injection (game-day drills). Inert — the
  // handler returns null and the path falls through to the normal
  // unknown-path behavior below — unless this deployment says
  // DIAGNOSTICS_ENV="staging" AND the staging-only DIAGNOSTICS_TOKEN secret
  // is configured; see worker/staging-fault.ts for the full gate chain and
  // scripts/check-wrangler-env.mjs for the CI rule keeping both out of
  // production config.
  if (pathname === STAGING_FAULT_PATH) {
    const fault = handleStagingFault(request, env);
    if (fault) return fault;
  }
  if (
    pathname === '/api/workspaces' ||
    pathname.startsWith('/api/workspaces/')
  ) {
    if (!workspaceEnabled(env)) return workspaceDisabledResponse();
    return handleWorkspaceApi(request, env);
  }
  if (pathname === '/api/profile' || pathname.startsWith('/api/profile/')) {
    if (!profilesEnabled(env)) return profilesDisabledResponse();
    return handleProfileApi(request, env);
  }
  // The in-app assistant (proposal 0017). Its own flag, session and origin
  // checks are the first thing the handler does.
  if (pathname === '/api/agent' || pathname.startsWith('/api/agent/'))
    return handleAgentApi(request, env);
  if (pathname === '/api/share' || pathname.startsWith('/api/share/')) {
    return handleShareApi(request, env);
  }
  // User-tied API keys (proposal 0005). The management page and its script
  // are cookie-gated pages; the JSON routes are cookie-gated too and 503
  // behind API_KEYS_ENABLED before any KV read, like the workspace gate.
  if (pathname === '/keys') {
    const user = await currentUser(request, env);
    if (!user)
      return Response.redirect(new URL('/login?go=%2Fkeys', url).href, 302);
    return apiKeysPage(user, apiKeysEnabled(env));
  }
  if (pathname === '/keys.js') return apiKeysScript();
  // The user's MCP grants (apps connected through /authorize).
  if (pathname === '/connections') {
    const user = await currentUser(request, env);
    if (!user)
      return Response.redirect(
        new URL('/login?go=%2Fconnections', url).href,
        302,
      );
    return connectionsPage(user);
  }
  if (pathname === '/connections.js') return connectionsScript();
  if (
    pathname === '/api/connections' ||
    pathname.startsWith('/api/connections/')
  ) {
    return handleConnectionsApi(request, env);
  }
  if (pathname === '/api/keys' || pathname.startsWith('/api/keys/')) {
    if (!apiKeysEnabled(env)) return apiKeysDisabledResponse();
    return handleApiKeysApi(request, env, (uid) =>
      registryApiKeyIndex(env.TOPOLOGY_REGISTRY, uid),
    );
  }
  if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
    if (!analyticsEnabled(env)) return adminDisabledResponse();
    return handleAdminApi(request, env);
  }

  if (pathname === '/authorize') return handleAuthorize(request, env);

  // Public share snapshot API (backs the read-only /v/:id view). GET is
  // unauthenticated on purpose; DELETE is owner-only revoke.
  if (pathname.startsWith(API_TOPOLOGY_PREFIX)) {
    const id = pathname.slice(API_TOPOLOGY_PREFIX.length);
    if (!id) return new Response('Not Found\n', { status: 404 });
    if (request.method === 'GET') return serveSnapshot(id, request, env);
    if (request.method === 'DELETE') return revokeSnapshot(id, request, env);
    return new Response('Method Not Allowed\n', { status: 405 });
  }

  // Hardware catalog bundles are Worker-internal (read through ASSETS by
  // worker/catalog.ts): provenance rows name internal documents, so the
  // static files are never served over public HTTP.
  if (isCatalogAssetPath(pathname))
    return new Response('Not Found\n', { status: 404 });

  // The editor is open to anonymous visitors (guest mode: the document lives
  // in this browser's storage). What needs an account is gated where it is
  // served, not here: /api/workspaces, /api/share, /api/profile, /api/admin,
  // /api/keys, /api/connections and DELETE /api/topology/:id all 401 without
  // a session, /keys and /connections redirect to /login, and /mcp sits
  // behind the OAuth provider. The SPA reveals those surfaces only after
  // /api/me answers with a user.
  //
  // Only the front door differs: a first-time anonymous navigation to `/`
  // gets the landing page, whose primary action (/try) sets the guest cookie
  // and comes back here to the editor. Anyone who has entered once — as a
  // guest, through a share link, or by signing in — goes straight to the
  // editor. Local Vite dev never hits the Worker, so dev is the editor.
  if (isDocumentNavigation(request)) {
    const isSharedView = pathname === '/v' || pathname.startsWith('/v/');
    if (pathname === '/' && !isReturningGuest(request)) {
      const user = await currentUser(request, env);
      if (!user) return loginPage(env, '/', 'front');
    }
    // A share link drops the visitor into the editor (the app then rewrites
    // the URL to `/`), so remember them as a guest: a refresh must reopen
    // the editor, not the landing page.
    if (isSharedView && !isReturningGuest(request)) {
      const resp = await env.ASSETS.fetch(request);
      const headers = new Headers(resp.headers);
      headers.append('set-cookie', guestCookie());
      return new Response(resp.body, {
        status: resp.status,
        statusText: resp.statusText,
        headers,
      });
    }
  }

  // /v/:id and everything else fall through to the SPA (the not-found handler
  // serves index.html, and the app reads the share id from the path).
  return env.ASSETS.fetch(request);
}
