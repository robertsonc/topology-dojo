import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { Response, type Request } from 'miniflare';
import { verifySession } from '../server/session.js';
import {
  buildWorkerBundle,
  startMiniflare,
  type MiniflareHandle,
} from './worker-harness.js';

const origin = 'https://topology-dojo-staging.robertson-corey.workers.dev';
const issuer = 'https://token.actions.githubusercontent.com';
const sha = 'a'.repeat(40);
const sessionSecret = 'local-qa-only';
const alice = '/__staging/qa/1/alice/';
const bob = '/__staging/qa/1/bob/';
const workspaces = '/api/workspaces';
const fixture = String.raw`
import {handleQa,QaRegistry} from './worker/staging-qa.ts';
import {defaultHandler} from './worker/default-handler.ts';
export {TopologyDocument} from './worker/document.ts';
export {TopologyChat} from './worker/chat.ts';
export {AuthoringProfile} from './worker/profile.ts';
export {AnalyticsLog} from './worker/analytics.ts';
export class TopologyRegistry extends QaRegistry {
  async inspect(){return {ids:await this.workspaceIds(),scheduled:!!await this.ctx.storage.getAlarm()}}
  async abandon(){await this.alarm()}
}
export default {
  async fetch(request,env,ctx){
    const url=new URL(request.url);
    if(url.pathname==='/test/lease'){
      const registry=env.TOPOLOGY_REGISTRY.getByName('user-id:qa_111_1_1_alice');
      if(request.method==='POST')await registry.abandon();
      if(request.method==='PUT')await registry.beginAssistantTurn('busy',60000);
      if(request.method==='DELETE')await registry.endAssistantTurn('busy');
      return Response.json(await registry.inspect());
    }
    if(request.headers.has('disabled'))env={...env,DIAGNOSTICS_QA:'false'};
    return (await handleQa(request,env)) ?? defaultHandler.fetch(request,env,ctx);
  }
};`;

describe('disposable staging identities in workerd', () => {
  let h: MiniflareHandle;
  let signing: Awaited<ReturnType<typeof generateKeyPair>>;
  beforeAll(async () => {
    signing = await generateKeyPair('RS256');
    const key = await exportJWK(signing.publicKey);
    h = await startMiniflare({
      bundle: await buildWorkerBundle(fixture),
      kvNamespaces: ['OAUTH_KV', 'TOPOLOGY_KV'],
      vars: {
        GITHUB_CLIENT_SECRET: sessionSecret,
        PUBLIC_BASE_URL: origin,
        DIAGNOSTICS_ENV: 'staging',
        DIAGNOSTICS_QA: 'true',
        GIT_SHA: sha,
        WORKSPACE_ENABLED: 'true',
        API_KEYS_ENABLED: 'true',
      },
      durableObjects: {
        TOPOLOGY_REGISTRY: { className: 'TopologyRegistry', useSQLite: true },
        TOPOLOGY_DOCUMENT: { className: 'TopologyDocument', useSQLite: true },
        ANALYTICS: { className: 'AnalyticsLog', useSQLite: true },
        AUTHORING_PROFILE: { className: 'AuthoringProfile', useSQLite: true },
        CHAT_AGENT: { className: 'TopologyChat', useSQLite: true },
      },
      outboundService: async (request: Request) =>
        request.url === issuer + '/.well-known/jwks'
          ? Response.json({ keys: [{ ...key, kid: 'test' }] })
          : new Response(null, { status: 404 }),
    });
  }, 30000);
  afterAll(async () => {
    await h?.dispose();
  });

  async function assertion(
    path: string,
    claims: JWTPayload = {},
    key = signing.privateKey,
  ) {
    const now = Math.floor(Date.now() / 1000);
    return (
      'Bearer ' +
      (await new SignJWT({
        iss: issuer,
        iat: now,
        exp: now + 300,
        jti: crypto.randomUUID(),
        aud: origin + path + '/' + sha,
        repository: 'robertsonc/topology-dojo',
        repository_id: '1261632515',
        repository_owner_id: '17257145',
        ref: 'refs/heads/main',
        event_name: 'workflow_dispatch',
        environment: 'staging-qa',
        workflow_ref:
          'robertsonc/topology-dojo/.github/workflows/staging-ui-qa.yml@refs/heads/main',
        run_id: '111',
        run_attempt: '1',
        ...claims,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'test' })
        .sign(key))
    );
  }
  const post = (path: string, authorization: string) =>
    h.fetch(origin + path, { method: 'POST', headers: { authorization } });
  async function login(path: string, run_id = '111') {
    const result = await post(path, await assertion(path, { run_id }));
    expect(result.status).toBe(204);
    expect(result.headers.get('cache-control')).toBe('no-store');
    const header = result.headers.get('set-cookie') ?? '';
    expect(header.includes('Secure; HttpOnly; SameSite=Lax')).toBe(true);
    return header.split(';')[0]!;
  }
  async function create(cookie: string) {
    const response = await h.fetch(origin + workspaces, {
      method: 'POST',
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        document: {
          title: 'Synthetic',
          pages: [{ id: 'p1', name: 'Page', nodes: [], links: [], zones: [] }],
          customNodes: [],
        },
      }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }
  const get = (cookie: string, path = workspaces) =>
    h.fetch(origin + path, { headers: { cookie } });

  it('refuses other hosts, disabled QA, invalid routes, untrusted runs and incorrect audiences', async () => {
    const path = alice + 'login';
    const authorization = await assertion(path);
    expect(
      (await h.fetch(path, { method: 'POST', headers: { authorization } }))
        .status,
    ).toBe(404);
    expect(
      (
        await h.fetch(origin + path, {
          method: 'POST',
          headers: { authorization, disabled: '1' },
        })
      ).status,
    ).toBe(404);
    expect(
      (await h.fetch(origin + path, { headers: { authorization } })).status,
    ).toBe(404);
    expect((await post(path + '?uid=123', authorization)).status).toBe(404);
    expect(
      (await post('/__staging/qa/1/admin/login', authorization)).status,
    ).toBe(404);
    expect((await post(path, '')).status).toBe(403);
    for (const claims of [
      { iss: 'https://elsewhere.example' },
      { repository: 'fork/topology-dojo' },
      { repository_id: '1' },
      { repository_owner_id: '2' },
      { ref: 'refs/heads/dev' },
      { event_name: 'pull_request' },
      { environment: 'production' },
      { workflow_ref: 'other.yml' },
      { run_id: '../123' },
      { run_attempt: '0' },
      { aud: origin + path + '/' + 'b'.repeat(40) },
      { exp: 1 },
      { iat: 1 },
    ]) {
      expect((await post(path, await assertion(path, claims))).status).toBe(
        403,
      );
    }
    expect(
      (
        await post(
          path,
          await assertion(
            path,
            {},
            (await generateKeyPair('RS256')).privateKey,
          ),
        )
      ).status,
    ).toBe(403);
    expect((await post(bob + 'login', authorization)).status).toBe(403);
    expect((await post(alice + 'cleanup', authorization)).status).toBe(403);
    expect((await post(path, authorization)).status).toBe(204);
    expect((await post(path, authorization)).status).toBe(403);
  });

  it('enforces the short expiry and normal lifetime in the signed session itself', async () => {
    for (const [action, ttl] of [
      ['expire', 5],
      ['login', 300],
    ] as const) {
      const cookie = await login(alice + action, '333');
      const value = cookie.slice(cookie.indexOf('=') + 1);
      const now = Math.floor(Date.now() / 1000);
      expect(!!(await verifySession(value, sessionSecret, now))).toBe(true);
      expect(!!(await verifySession(value, sessionSecret, now + ttl + 1))).toBe(
        false,
      );
    }
  });

  it('isolates diagrams, blocks durable credentials and recovers an abandoned run', async () => {
    const a = await login(alice + 'login');
    const second = await login(alice + 'login');
    expect(a !== second).toBe(true);
    const b = await login(bob + 'login');
    const id = await create(a);
    const path = workspaces + '/' + id;
    expect((await get(second, path)).status).toBe(200);
    expect((await get(b, path)).status).toBe(404);
    expect(await (await get(b)).json()).toEqual([]);
    expect(await (await get(a, '/api/me')).json()).toMatchObject({
      admin: false,
      login: 'qa_111_1_1_alice',
    });
    expect(
      (
        await h.fetch(origin + workspaces, {
          headers: { cookie: a, disabled: '1' },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await h.fetch(origin + '/api/keys', {
          method: 'POST',
          headers: { cookie: a, origin, 'content-type': 'application/json' },
          body: '{}',
        })
      ).status,
    ).toBe(403);
    // Simulate an interrupted purge. A busy account keeps its data and
    // retry alarm, and cannot issue more sessions while cleanup is pending.
    await h.fetch(origin + '/test/lease', { method: 'PUT' });
    const cleanup = alice + 'cleanup';
    expect((await post(cleanup, await assertion(cleanup))).status).toBe(503);
    expect(
      (await post(alice + 'login', await assertion(alice + 'login'))).status,
    ).toBe(403);
    await h.fetch(origin + '/test/lease', { method: 'DELETE' });
    expect(await (await h.fetch(origin + '/test/lease')).json()).toEqual({
      ids: [id],
      scheduled: true,
    });
    expect(
      await (await h.fetch(origin + '/test/lease', { method: 'POST' })).json(),
    ).toMatchObject({ ids: [] });
    for (const cookie of [a, second])
      expect((await get(cookie)).status).toBe(401);
    expect((await get(b)).status).toBe(200);
    expect(
      (await post(alice + 'login', await assertion(alice + 'login'))).status,
    ).toBe(403);
  });

  it('cleanup is idempotent and cannot revoke another run', async () => {
    const session = await login(bob + 'login', '222');
    const path = workspaces + '/' + (await create(session));
    const cleanup = bob + 'cleanup';
    for (let i = 0; i < 2; i++)
      expect((await post(cleanup, await assertion(cleanup))).status).toBe(204);
    expect((await get(session, path)).status).toBe(200);
    expect(
      (await post(cleanup, await assertion(cleanup, { run_id: '222' }))).status,
    ).toBe(204);
    expect((await get(session, path)).status).toBe(401);
  });
});
