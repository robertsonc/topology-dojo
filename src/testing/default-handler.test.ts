import { readFileSync } from 'node:fs';
import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest';
import { SNAPSHOT_GET_LIMIT } from '../mcp/rate-limit.js';
import { parseDoc } from '../pages/persist.js';
import {
  buildWorkerBundle,
  startMiniflare,
  type MiniflareHandle,
} from './worker-harness.js';
import { DEFAULT_HANDLER_FIXTURE } from './worker-fixtures.js';
import { signSession } from '../server/session.js';

const GITHUB_CLIENT_SECRET = 'w1-test-secret';

let handle: MiniflareHandle;

beforeAll(async () => {
  const bundle = await buildWorkerBundle(DEFAULT_HANDLER_FIXTURE, {
    sourcefile: 'default-handler-fixture.ts',
  });
  handle = await startMiniflare({
    bundle,
    kvNamespaces: ['TOPOLOGY_KV', 'OAUTH_KV'],
    vars: {
      GITHUB_CLIENT_ID: 'test-client-id',
      GOOGLE_CLIENT_ID: 'missing-secret',
      APPLE_CLIENT_ID: 'missing-key',
      MICROSOFT_CLIENT_SECRET: 'missing-id',
      GITHUB_CLIENT_SECRET,
    },
  });
}, 30_000);

afterAll(async () => {
  await handle?.dispose();
});

describe('GET /login', () => {
  it('serves the branded sign-in page linking to /auth/github', async () => {
    const res = await handle.fetch('/login');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const body = await res.text();
    expect(body).toContain('Sign in with GitHub');
    expect(body).toContain('href="/privacy/"');
    expect(body).toContain('/auth/github?go=%2F');
  });

  it('does not offer partially configured providers or start their flows', async () => {
    const page = await (await handle.fetch('/login')).text();
    for (const provider of ['google', 'apple', 'microsoft', 'unknown']) {
      expect(page).not.toContain('/auth/' + provider);
      expect(
        (await handle.fetch('/auth/' + provider, { redirect: 'manual' }))
          .status,
      ).toBe(404);
      expect((await handle.fetch('/callback/' + provider)).status).toBe(404);
    }
  });

  it('tells Cloudflare not to add its analytics script to a page', async () => {
    const page = await handle.fetch('/login');
    expect(page.headers.get('cache-control')).toBe('no-store, no-transform');
    const data = await handle.fetch('/healthz');
    expect(data.headers.get('cache-control')).toBe('no-store');
  });

  it('loads the diagram controls and stylesheet under the self-only script policy', async () => {
    const res = await handle.fetch('/login');
    const body = await res.text();
    expect(body).toContain('href="/landing/graphite.css"');
    expect(body).toContain('src="/landing/graphite.js"');
    expect(body.split('href="/auth/github?go=%2F"').length - 1).toBe(2);
    expect(res.headers.get('content-security-policy')).toContain(
      "script-src 'self'",
    );
    expect(res.headers.get('content-security-policy')).not.toContain(
      'unsafe-inline',
    );
  });

  it('preserves the safe OAuth return path', async () => {
    const res = await handle.fetch('/login?go=%2Fkeys');
    const body = await res.text();
    expect(body.split('href="/auth/github?go=%2Fkeys"').length - 1).toBe(2);
  });

  it('allows anonymous requests for landing assets and editable diagrams', async () => {
    for (const path of [
      '/landing/graphite.css',
      '/landing/graphite.js',
      '/landing/kansas-city.json',
      '/landing/review/kansas-city-3.json',
      '/landing/stills/02-dark-fiber.webp',
      '/landing/atlas/02-dark-fiber.json',
    ]) {
      const res = await handle.fetch(path, {
        headers: { accept: '*/*' },
        redirect: 'manual',
      });
      // This harness stubs ASSETS; non-redirect proves the auth gate is skipped.
      expect(res.status, path).not.toBe(302);
    }
  });

  it('highlights the exact hops in each downloadable Kansas City flow', async () => {
    const body = await (await handle.fetch('/login')).text();
    const file = new URL(
      '../../public/landing/kansas-city.json',
      import.meta.url,
    );
    const page = parseDoc(readFileSync(file, 'utf8'))?.pages[0];
    assert(page, 'The editor must be able to open the Kansas City example');
    expect(body).toContain('href="/landing/kansas-city.json" download');
    expect(page.flowPaths).toHaveLength(2);
    expect(body).toContain(`data-route="${page.flowPaths[0]!.id}"`);
    const buttons = [
      ...body.matchAll(/<button [^>]*data-path="([^"]+)"[^>]*>/g),
    ];
    expect(buttons.map(([, id]) => id)).toEqual(
      page.flowPaths.map((f) => f.id),
    );
    const labels = new Map(page.nodes.map((node) => [node.id, node.label]));
    const links = new Map(page.links.map((link) => [link.id, link]));
    for (const [index, flow] of page.flowPaths.entries()) {
      const steps = flow.waypoints.map((id) => labels.get(id)).join(' → ');
      const button = buttons[index]![0];
      expect(button).toContain(`aria-pressed="${index === 0}"`);
      expect(button).toContain(`data-steps="${steps}"`);
      if (index === 0)
        expect(body).toContain(`aria-live="polite">${steps}</span>`);

      // Read the highlighted cables back from the SVG. A hop may traverse
      // a link in either direction, but the sequence must follow the file.
      const route = body
        .split(`<g class="route ${flow.id}">`)[1]
        ?.split('</g>')[0];
      assert(route, `Missing SVG route for ${flow.id}`);
      const hops = [
        ...route.matchAll(/<use href="#([^"]+)" class="highlight"/g),
      ];
      expect(hops, flow.id).toHaveLength(flow.waypoints.length - 1);
      for (const [i, [, id]] of hops.entries()) {
        const link = links.get(id!);
        assert(link, `Unknown link ${id} on ${flow.id}`);
        expect(body).toContain(`<path id="${id}"`);
        expect([link.from, link.to].sort(), flow.id).toEqual(
          flow.waypoints.slice(i, i + 2).sort(),
        );
      }
    }
  });

  it('pairs each still with an optional animation and editable Atlas download', async () => {
    const body = await (await handle.fetch('/login')).text();
    const expected = [
      '01-multicloud',
      '02-dark-fiber',
      '03-seattle',
      '04-portland',
      '05-denver',
      '06-minneapolis',
      '07-chicago',
      '08-boston',
      '09-phoenix',
      '10-miami',
    ];
    const cards = body.match(/<article\b[^>]*>[\s\S]*?<\/article>/g) ?? [];
    expect(cards).toHaveLength(expected.length);
    expect(body).not.toContain('src="/showcase/');
    expect(body).toContain('aria-controls="cards"');
    const preview = body.match(/<dialog\b[\s\S]*?<\/dialog>/)?.[0];
    expect(preview).toMatch(/<button [^>]*aria-pressed="false"/);
    expect(preview).toMatch(/<a [^>]*\sdownload[\s=>]/);
    for (const [i, slug] of expected.entries()) {
      const card = cards[i]!;
      const still = `/landing/stills/${slug}.webp`;
      expect(card).toContain(`href="${still}"`);
      expect(card).toContain(`src="${still}"`);
      expect(card).toMatch(/<img [^>]*alt="[^"]+"/);
      expect(card).toContain(`data-loop="/showcase/${slug}.webp"`);
      expect(card).toContain(
        `href="/landing/atlas/${slug}.json" download="${slug}.json"`,
      );

      // ASSETS is stubbed. Check the real inputs, including the source Vite
      // publishes under /landing/atlas/ for File → Open.
      const source = new URL(
        `../../reference/atlas/json/${slug}.json`,
        import.meta.url,
      );
      expect(parseDoc(readFileSync(source, 'utf8')), slug).not.toBeNull();
      const poster = readFileSync(
        new URL(`../../public${still}`, import.meta.url),
      );
      expect(poster.toString('ascii', 8, 12), slug).toBe('WEBP');
      expect(poster.includes('ANMF'), slug).toBe(false);
      const file = readFileSync(
        new URL(`../../public/showcase/${slug}.webp`, import.meta.url),
      );
      expect(file.toString('ascii', 8, 16), slug).toBe('WEBPVP8X');
      expect(file[20]! & 0x02, slug).toBe(0x02); // VP8X animation flag
      expect(file.includes('ANMF'), slug).toBe(true);
    }
  });

  it('does not gate showcase image requests behind sign-in', async () => {
    // Image sub-resources are not document navigations, so the editor gate must
    // fall through to ASSETS rather than 302-redirecting to /login. (The test
    // harness stubs ASSETS, so a non-redirect status is the signal.)
    const res = await handle.fetch('/showcase/02-dark-fiber.webp', {
      headers: { accept: 'image/webp' },
      redirect: 'manual',
    });
    expect(res.status).not.toBe(302);
  });
});

describe('guest mode: the editor without an account', () => {
  const nav = (cookie?: string) => ({
    headers: {
      accept: 'text/html',
      'sec-fetch-dest': 'document',
      ...(cookie ? { cookie } : {}),
    },
    redirect: 'manual' as const,
  });

  it('serves the landing page at / on a first anonymous visit', async () => {
    const res = await handle.fetch('/', nav());
    expect(res.status).toBe(200);
    const body = await res.text();
    // Primary CTA enters as a guest; sign-in is the secondary path.
    expect(body).toContain('class="button primary" href="/try"');
    expect(body).toContain('href="#examples"');
    expect(body).toContain('data-route=');
    expect(body).toContain('/auth/github?go=%2F');
    expect(body).toContain('Sign in with GitHub');
  });

  it('/try sets the guest cookie and returns to /', async () => {
    const res = await handle.fetch('/try', nav());
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/^tdg_guest=1;/);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
  });

  it('a returning guest gets the editor at /, not the landing page', async () => {
    const res = await handle.fetch('/', nav('tdg_guest=1'));
    // This harness stubs ASSETS with a bare "Not Found": reaching it proves
    // the request fell through to the SPA instead of the landing page.
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not Found');
  });

  it('a signed-in user gets the editor at / without the guest cookie', async () => {
    const token = await signSession(
      { uid: '7', login: 'octocat' },
      GITHUB_CLIENT_SECRET,
    );
    const res = await handle.fetch('/', nav(`tdg_session=${token}`));
    expect(await res.text()).toBe('Not Found');
  });

  it('never redirects an anonymous editor navigation to /login', async () => {
    for (const path of ['/anything', '/v/abc123']) {
      const res = await handle.fetch(path, nav());
      expect(res.status, path).not.toBe(302);
      expect(await res.text(), path).toBe('Not Found');
    }
  });

  it('remembers a share-link visitor as a guest', async () => {
    const res = await handle.fetch('/v/abc123', nav());
    expect(res.headers.get('set-cookie') ?? '').toMatch(/^tdg_guest=1;/);
    const again = await handle.fetch('/v/abc123', nav('tdg_guest=1'));
    expect(again.headers.get('set-cookie')).toBeNull();
  });

  it('the guest cookie unlocks no per-user surface', async () => {
    const cookie = 'tdg_guest=1';
    for (const [path, method] of [
      ['/api/me', 'GET'],
      ['/api/share', 'GET'],
      ['/api/share', 'POST'],
      ['/api/connections', 'GET'],
      ['/api/topology/abc123', 'DELETE'],
      ['/readyz', 'GET'],
    ] as const) {
      const res = await handle.fetch(path, {
        method,
        headers: { cookie, accept: 'application/json' },
        redirect: 'manual',
      });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    for (const path of ['/keys', '/connections']) {
      const res = await handle.fetch(path, nav(cookie));
      expect(res.status, path).toBe(302);
      expect(res.headers.get('location') ?? '', path).toContain('/login');
    }
  });

  it('/login still leads with GitHub sign-in and offers guest entry', async () => {
    const res = await handle.fetch('/login');
    const body = await res.text();
    expect(body).toContain('class="button primary" href="/auth/github?go=%2F"');
    expect(body).toContain('href="/try"');
  });
});

describe('hardware catalog bundles', () => {
  it('are never served over public HTTP, however the path is spelled', async () => {
    // The ASSETS stub answers "Not Found" (no newline); the handler's own
    // refusal is "Not Found\n", so the body proves ASSETS was never asked.
    for (const p of [
      '/catalog/manifest.json',
      '/Catalog/manifest.json',
      '/%63atalog/manifest.json',
    ]) {
      const res = await handle.fetch(p);
      expect(res.status, p).toBe(404);
      expect(await res.text(), p).toBe('Not Found\n');
    }
  });
});

describe('GET /auth/github', () => {
  it('redirects to GitHub and sets a state cookie', async () => {
    const res = await handle.fetch('/auth/github', { redirect: 'manual' });
    expect(res.status).toBe(302);
    const location = res.headers.get('location') ?? '';
    expect(location).toMatch(
      /^https:\/\/github\.com\/login\/oauth\/authorize\?/,
    );
    expect(location).toContain('client_id=test-client-id');
    expect(location).toContain('state=web.');
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^tdg_oauth_state=/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Max-Age=600');
    expect(cookie).toContain('Path=/');
  });
});

describe('GET /logout', () => {
  it('clears the session cookie and redirects to /login', async () => {
    const res = await handle.fetch('/logout', { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/login');
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^tdg_session=;/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Max-Age=0');
  });
});

describe('GET /callback (web flow) — M18 regression guard', () => {
  it('rejects a mismatched state/nonce with 400 instead of completing sign-in', async () => {
    const res = await handle.fetch(
      '/callback?state=web.attacker-nonce&code=some-code',
      { headers: { cookie: 'tdg_oauth_state=real-nonce|%2F' } },
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Bad sign-in state');
    // No session must be granted on a mismatch.
    expect(res.headers.get('set-cookie')).toBeFalsy();
  });

  it('rejects when no state cookie was ever set', async () => {
    const res = await handle.fetch(
      '/callback?state=web.some-nonce&code=some-code',
    );
    expect(res.status).toBe(400);
  });
});

describe('GET /api/topology/:id', () => {
  it('serves a stored share snapshot from KV', async () => {
    const kv = await handle.miniflare.getKVNamespace('TOPOLOGY_KV');
    const doc = { title: 'Shared', customNodes: [], pages: [] };
    await kv.put('doc:share123', JSON.stringify(doc));

    const res = await handle.fetch('/api/topology/share123');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    // Revocation-compatible caching (finding M20): NEVER immutable — a
    // revoked link must stop resolving within a bounded cache window.
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(res.headers.get('cache-control')).not.toContain('immutable');
    await expect(res.json()).resolves.toEqual(doc);
  });

  it('404s for an id with no stored snapshot', async () => {
    const res = await handle.fetch('/api/topology/does-not-exist');
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not found' });
  });

  it('429s a public snapshot GET after the per-IP window is exhausted', async () => {
    // SNAPSHOT_GET_LIMIT counts in fixed one-minute windows aligned to the
    // clock. If the 61 requests below straddle a minute boundary the count
    // resets mid-loop and no 429 ever comes (seen on a slow CI runner), so
    // start well inside a window: within 10s of the boundary, wait it out.
    const windowMs = SNAPSHOT_GET_LIMIT.windowMs;
    const intoWindow = Date.now() % windowMs;
    if (intoWindow > windowMs - 10_000)
      await new Promise((r) => setTimeout(r, windowMs - intoWindow + 50));
    const kv = await handle.miniflare.getKVNamespace('TOPOLOGY_KV');
    await kv.put('doc:ratelimit', JSON.stringify({ title: 'RL' }));
    const headers = { 'CF-Connecting-IP': '198.51.100.77' };
    let limited: Awaited<ReturnType<typeof handle.fetch>> | undefined;
    for (let i = 0; i < 61; i++) {
      const res = await handle.fetch('/api/topology/ratelimit', { headers });
      if (res.status === 429) {
        limited = res;
        break;
      }
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    expect(limited?.status).toBe(429);
    expect(limited?.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(limited?.headers.get('cache-control')).toContain('no-store');
    await expect(limited!.json()).resolves.toMatchObject({
      error: 'rate_limited',
    });
  }, 20_000);

  it("does not let one IP's quota block a different client", async () => {
    const kv = await handle.miniflare.getKVNamespace('TOPOLOGY_KV');
    await kv.put('doc:other-ip', JSON.stringify({ title: 'Other' }));
    const res = await handle.fetch('/api/topology/other-ip', {
      headers: { 'CF-Connecting-IP': '203.0.113.10' },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ title: 'Other' });
  });
});

describe('DELETE /api/topology/:id', () => {
  const doc = { title: 'Shared', customNodes: [], pages: [] };

  async function sessionCookie(
    uid: string,
    login = 'octocat',
  ): Promise<string> {
    const token = await signSession(
      { uid, login, name: 'The Octocat' },
      GITHUB_CLIENT_SECRET,
    );
    return `tdg_session=${token}`;
  }

  it('401s without a session cookie', async () => {
    const res = await handle.fetch('/api/topology/owned123', {
      method: 'DELETE',
    });
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({
      error: 'authentication required',
    });
  });

  it('lets the publisher revoke and then 404s the public GET', async () => {
    const kv = await handle.miniflare.getKVNamespace('TOPOLOGY_KV');
    await kv.put('doc:owned123', JSON.stringify(doc), {
      metadata: { ownerId: '99' },
    });

    const res = await handle.fetch('/api/topology/owned123', {
      method: 'DELETE',
      headers: { cookie: await sessionCookie('99') },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ revoked: true });

    const get = await handle.fetch('/api/topology/owned123');
    expect(get.status).toBe(404);
    await expect(get.json()).resolves.toEqual({ error: 'not found' });
  });

  it('403s when a different signed-in user tries to revoke', async () => {
    const kv = await handle.miniflare.getKVNamespace('TOPOLOGY_KV');
    await kv.put('doc:owned456', JSON.stringify(doc), {
      metadata: { ownerId: '99' },
    });

    const res = await handle.fetch('/api/topology/owned456', {
      method: 'DELETE',
      headers: { cookie: await sessionCookie('7', 'other') },
    });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: 'forbidden' });

    const get = await handle.fetch('/api/topology/owned456');
    expect(get.status).toBe(200);
    await expect(get.json()).resolves.toEqual(doc);
  });

  it('403s a legacy snapshot that has no owner metadata', async () => {
    const kv = await handle.miniflare.getKVNamespace('TOPOLOGY_KV');
    await kv.put('doc:legacy123', JSON.stringify(doc));

    const res = await handle.fetch('/api/topology/legacy123', {
      method: 'DELETE',
      headers: { cookie: await sessionCookie('99') },
    });
    expect(res.status).toBe(403);

    const get = await handle.fetch('/api/topology/legacy123');
    expect(get.status).toBe(200);
  });

  it('404s when the snapshot is already gone', async () => {
    const res = await handle.fetch('/api/topology/does-not-exist', {
      method: 'DELETE',
      headers: { cookie: await sessionCookie('99') },
    });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not found' });
  });

  it('leaves GET unauthenticated after an owner session exists', async () => {
    const kv = await handle.miniflare.getKVNamespace('TOPOLOGY_KV');
    await kv.put('doc:public123', JSON.stringify(doc), {
      metadata: { ownerId: '99' },
    });
    const res = await handle.fetch('/api/topology/public123');
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual(doc);
  });
});

describe('GET /api/me', () => {
  it('401s with no session cookie', async () => {
    const res = await handle.fetch('/api/me');
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({});
  });

  it('answers the app header without an error when signed out', async () => {
    const res = await handle.fetch('/api/me?optional=1');
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      login: null,
      assistant: false,
    });
  });

  it('returns the signed-in user for a valid session cookie', async () => {
    const token = await signSession(
      { uid: '99', login: 'octocat', name: 'The Octocat' },
      GITHUB_CLIENT_SECRET,
    );
    const res = await handle.fetch('/api/me', {
      headers: { cookie: `tdg_session=${token}` },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      login: 'octocat',
      name: 'The Octocat',
      provider: 'github',
      admin: false,
      assistant: false,
    });
  });
});
