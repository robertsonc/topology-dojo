import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { oidcFixture } from './oidc-fixture.js';
import { signSession, verifySession } from '../server/session.js';
import {
  buildWorkerBundle,
  startMiniflare,
  type MiniflareHandle,
} from './worker-harness.js';

const secret = 'test-only-account-session';
const origin = 'http://worker.test';
const path = '/account/delete';
const fixture = String.raw`
import {DurableObject} from 'cloudflare:workers';
import {onlyCurrentGrants, MCP_GRANT_VERSION} from './worker/mcp-authorize.ts';
import {defaultHandler} from './worker/default-handler.ts';
import {WorkspaceService} from './worker/workspaces.ts';
import {TopologyChat as Chat} from './worker/chat.ts';
import {AuthoringProfile as Profile} from './worker/profile.ts';
import {openOwnerRegistry} from './src/mcp/registry-address.ts';
export {TopologyDocument} from './worker/document.ts';
export {TopologyRegistry} from './worker/registry.ts';
export {AnalyticsLog} from './worker/analytics.ts';
export class AuthoringProfile extends Profile {
  async seed(){await this.ctx.storage.put('probe','settings')}
  async read(){return Boolean(await this.ctx.storage.get('probe'))}
}
export class Session extends DurableObject {
  async seed(uid){await this.ctx.storage.put('owner',uid)}
  async read(){return await this.ctx.storage.get('owner') ?? null}
  async purge(uid){if(await this.read() !== uid)throw Error('foreign session');await this.ctx.storage.deleteAll()}
}
export class TopologyChat extends Chat {
  async failOnce(){await this.ctx.storage.put('fail-once',true)}
  async purge(){if(await this.ctx.storage.delete('fail-once'))throw Error('simulated interruption');await super.purge()}
  async seed(){await this.ctx.storage.put('probe','private conversation');await this.ctx.storage.setAlarm(Date.now()+60000)}
  async read(){return Boolean(await this.ctx.storage.get('probe') || await this.ctx.storage.getAlarm())}
}
export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    if (!url.pathname.startsWith('/test/')) return defaultHandler.fetch(request,env,ctx);
    const uid=url.searchParams.get('uid'), login='user'+uid;
    const registry=env.TOPOLOGY_REGISTRY.getByName('user-id:'+uid);
    const service=new WorkspaceService(env,{uid,login});
    const log=env.ANALYTICS.getByName('global');
    const profile=env.AUTHORING_PROFILE.getByName(uid);
    const chat=env.CHAT_AGENT.getByName('chat:'+uid+':archived');
    const document=env.TOPOLOGY_DOCUMENT.getByName('document:'+uid+':archived');
    const mcp=env.MCP_OBJECT.getByName('session-'+uid);
    if(url.pathname==='/test/grant') {
      const props = { id:uid, grantVersion:MCP_GRANT_VERSION, accountVersion:url.searchParams.get('v') || '' };
      if(url.searchParams.has('key')) props.auth='api_key';
      return onlyCurrentGrants({fetch: async()=>new Response('ok')}).fetch(request,env,{props});
    }
    if(url.pathname==='/test/interrupt') {
      await chat.failOnce();
      return new Response('ok');
    }
    if(url.pathname==='/test/busy') {
      await registry.beginAssistantTurn('busy',60000);
      return new Response('ok');
    }
    if(url.pathname==='/test/many') {
      for (let i=0;i<102;i++) {
        const doc=await service.createEmpty('Diagram '+i);
        if (i%2) await registry.setArchived(doc.id,true);
      }
      return new Response('ok');
    }
    if(url.pathname==='/test/check-document'){
      const doc=env.TOPOLOGY_DOCUMENT.getByName('document:'+uid+':'+url.searchParams.get('id'));
      return Response.json(await doc.isInitialized(uid));
    }
    if(url.pathname==='/test/seed'){
      await service.createEmpty('Visible diagram');
      await mcp.seed(uid);
      await registry.registerMcpSession(mcp.id.toString(),'');
      await document.initialize(uid,'archived',{title:'Archived',pages:[{id:'p1',name:'Page',nodes:[],links:[],zones:[]}],customNodes:[]});
      await registry.markWorkspace({id:'archived',revision:0,title:'Archived',pages:1,archived:true});
      await registry.put('tdoc:draft','{}');
      await env.TOPOLOGY_REGISTRY.getByName('user:'+login).put('tdoc:rollback','{}');
      await profile.seed();
      await chat.seed();
      await log.recordLogin({uid,login});
      await log.recordSession({ownerId:uid,sessionId:'chat-'+uid,surface:'assistant'});
      return new Response('ok');
    }
    const version=await registry.accountVersion();
    const drafts=await (await openOwnerRegistry(env.TOPOLOGY_REGISTRY,{uid,login})).list({prefix:'tdoc:'});
    return Response.json({
      version, mcp:await mcp.read(), drafts:drafts.size, items:(await service.list(true)).length,
      archived:await document.isInitialized(uid),profile:await profile.read(),chat:await chat.read(),
      roster:(await log.listRoster()).some(r=>r.uid===uid),
      recent:(await log.recentLogins()).some(r=>r.uid===uid),
      sessions:(await log.listSessions()).some(r=>r.ownerId===uid)
    });
  }
};
`;

async function cookie(uid: string, accountVersion = '', age = 0) {
  return (
    'tdg_session=' +
    (await signSession(
      { uid, login: 'user' + uid, accountVersion },
      secret,
      Math.floor(Date.now() / 1000) - age,
    ))
  );
}

describe('self-service deletion inside workerd', () => {
  let h: MiniflareHandle;
  let oidc: Awaited<ReturnType<typeof oidcFixture>>;
  beforeAll(async () => {
    oidc = await oidcFixture();
    h = await startMiniflare({
      outboundService: oidc.outboundService,
      bundle: await buildWorkerBundle(fixture),
      kvNamespaces: ['TOPOLOGY_KV', 'OAUTH_KV'],
      vars: {
        ...oidc.vars,
        GITHUB_CLIENT_SECRET: secret,
        WORKSPACE_ENABLED: 'true',
        API_KEYS_ENABLED: 'true',
      },
      durableObjects: {
        TOPOLOGY_REGISTRY: { className: 'TopologyRegistry', useSQLite: true },
        TOPOLOGY_DOCUMENT: { className: 'TopologyDocument', useSQLite: true },
        ANALYTICS: { className: 'AnalyticsLog', useSQLite: true },
        AUTHORING_PROFILE: { className: 'AuthoringProfile', useSQLite: true },
        MCP_OBJECT: { className: 'Session', useSQLite: true },
        CHAT_AGENT: { className: 'TopologyChat', useSQLite: true },
      },
    });
  }, 30000);
  afterAll(async () => {
    await h?.dispose();
  });
  async function form(session: string) {
    const response = await h.fetch(path, { headers: { cookie: session } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const html = await response.text();
    expect(html).toContain('Delete all my data');
    const token = html.match(/name="token" value="([0-9a-f]+)"/)?.[1];
    expect(token).toBeTruthy();
    return token!;
  }
  function submit(
    session: string,
    token: string,
    fields: Record<string, string> = {},
    from = origin,
  ) {
    return h.fetch(path, {
      method: 'POST',
      headers: {
        cookie: session,
        origin: from,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        token,
        confirm: 'DELETE',
        ...fields,
      }).toString(),
    });
  }
  async function inspect(uid: string) {
    return (await (await h.fetch('/test/read?uid=' + uid)).json()) as {
      version: string;
    };
  }
  it('requires a recent browser login, same origin, matching account and exact phrase', async () => {
    const alice = await cookie('101');
    expect((await h.fetch(path)).status).toBe(401);
    expect(
      (await h.fetch(path, { method: 'DELETE', headers: { cookie: alice } }))
        .status,
    ).toBe(405);
    const token = await form(alice);
    expect((await submit(await cookie('101', '', 601), token)).status).toBe(
      401,
    );
    expect(
      (await submit(alice, token, {}, 'https://elsewhere.example')).status,
    ).toBe(403);
    expect((await submit(alice, 'wrong')).status).toBe(403);
    expect((await submit(await cookie('102'), token)).status).toBe(403);
    expect((await submit(alice, token, { confirm: 'delete' })).status).toBe(
      403,
    );
    expect((await inspect('101')).version).toBe('');
  });
  it('does not start while the assistant owns its turn lock', async () => {
    const session = await cookie('201');
    await h.fetch('/test/busy?uid=201');
    expect((await submit(session, await form(session))).status).toBe(409);
    expect((await inspect('201')).version).toBe('');
  });
  it('purges only the signed-in owner, including archived content and off-list shares, and prevents restoration', async () => {
    const session = await cookie('42');
    const other = await cookie('420');
    const kv = await h.miniflare.getKVNamespace('TOPOLOGY_KV');
    const auth = await h.miniflare.getKVNamespace('OAUTH_KV');
    for (const uid of ['42', '420']) {
      expect((await h.fetch('/test/seed?uid=' + uid)).status).toBe(200);
      await kv.put('doc:unlisted' + uid, '{}', { metadata: { ownerId: uid } });
      for (const prefix of ['grant', 'token', 'mcpconsent', 'apikeyowner'])
        await auth.put(prefix + ':' + uid + ':key' + uid, 'data');
      await auth.put('apikey:key' + uid, JSON.stringify({ uid }));
      await auth.put('apikeyuse:key' + uid, 'time');
    }
    await kv.put(
      'shares:42',
      JSON.stringify([{ id: 'unlisted420' }, { id: 'ownerless' }]),
    );
    await kv.put('doc:ownerless', '{}');
    const before = await inspect('420');
    expect(before).toMatchObject({
      mcp: '420',
      archived: true,
      profile: true,
      chat: true,
      roster: true,
      recent: true,
      sessions: true,
      drafts: 2,
    });
    const token = await form(session);
    const res = await submit(session, token, { uid: '420' });
    expect(res.status, await res.text()).toBe(200);
    expect(res.headers.get('clear-site-data')).toBeNull();
    expect(
      res.headers.getSetCookie().some((c) => c.startsWith('tdg_session=;')),
    ).toBe(true);
    const after = await inspect('42');
    expect(after).toMatchObject({
      items: 0,
      drafts: 0,
      mcp: null,
      archived: false,
      profile: false,
      chat: false,
      roster: false,
      recent: false,
      sessions: false,
    });
    expect(after.version).toBeTruthy();
    expect(await inspect('420')).toEqual(before);
    expect(await kv.get('doc:unlisted42')).toBeNull();
    expect(await kv.get('doc:unlisted420')).toBe('{}');
    expect(await kv.get('doc:ownerless')).toBe('{}');
    expect(await kv.get('shares:42')).toBeNull();
    expect((await auth.list()).keys.map((k) => k.name)).toEqual([
      'apikey:key420',
      'apikeyowner:420:key420',
      'apikeyuse:key420',
      'grant:420:key420',
      'mcpconsent:420:key420',
      'token:420:key420',
    ]);
    expect((await submit(session, token)).status).toBe(401);
    for (const route of ['/api/me', '/api/workspaces', '/api/keys'])
      expect(
        (await h.fetch(route, { headers: { cookie: session } })).status,
      ).toBe(401);
    expect(
      (await h.fetch('/api/me', { headers: { cookie: other } })).status,
    ).toBe(200);
    const fresh = await cookie('42', after.version);
    expect(
      await (
        await h.fetch('/api/workspaces', { headers: { cookie: fresh } })
      ).json(),
    ).toEqual([]);
    expect((await submit(fresh, token)).status).toBe(403);
    for (const suffix of ['', '&key']) {
      const url = '/test/grant?uid=42' + suffix;
      expect((await h.fetch(url)).status).toBe(401);
      expect((await h.fetch(url + '&v=' + after.version)).status).toBe(200);
    }
  });
  it('erases documents beyond the first 50 in both the active and archived lists', async () => {
    const session = await cookie('501');
    expect((await h.fetch('/test/many?uid=501')).status).toBe(200);
    const rows = (await (
      await h.fetch('/api/workspaces', { headers: { cookie: session } })
    ).json()) as { id: string; archived?: boolean }[];
    const active = rows.filter((r) => !r.archived);
    const archived = rows.filter((r) => r.archived);
    expect(active).toHaveLength(51);
    expect(archived).toHaveLength(51);
    const read = async (id: string) =>
      (await h.fetch('/test/check-document?uid=501&id=' + id)).json();
    const last = [active[50]!.id, archived[50]!.id];
    for (const id of last) expect(await read(id)).toBe(true);
    expect((await submit(session, await form(session))).status).toBe(200);
    expect(await inspect('501')).toMatchObject({ items: 0 });
    for (const id of last) expect(await read(id)).toBe(false);
  }, 20000);
  it('keeps the directory for retry after an interrupted purge and blocks old credentials', async () => {
    const session = await cookie('301');
    expect((await h.fetch('/test/seed?uid=301')).status).toBe(200);
    await h.fetch('/test/interrupt?uid=301');
    const token = await form(session);
    const failed = await submit(session, token, { local: 'clear' });
    expect(failed.status).toBe(503);
    expect(await failed.text()).toContain('Deletion incomplete');
    expect(failed.headers.get('clear-site-data')).toBeNull();
    expect((await submit(session, token)).status).toBe(401);
    const partial = await inspect('301');
    expect(partial).toMatchObject({ archived: true, chat: true });
    const fresh = await cookie('301', partial.version);
    expect((await submit(fresh, await form(fresh))).status).toBe(200);
    expect(await inspect('301')).toMatchObject({
      items: 0,
      archived: false,
      chat: false,
    });
  });
  it('signs the same Google account back in with a new session after deletion', async () => {
    async function login() {
      const start = await h.fetch('/auth/google?go=%2Faccount%2Fdelete', {
        redirect: 'manual',
      });
      const dest = new URL(start.headers.get('location')!);
      const flow = start.headers.get('set-cookie')!.split(';')[0]!;
      const result = await h.fetch(
        '/callback/google?' +
          new URLSearchParams({
            code: await oidc.code(dest),
            state: dest.searchParams.get('state')!,
          }),
        { headers: { cookie: flow }, redirect: 'manual' },
      );
      expect(result.headers.get('location')).toBe('/account/delete');
      const session = result.headers
        .getSetCookie()
        .find((s) => s.startsWith('tdg_session='))!
        .split(';')[0]!;
      const user = await verifySession(session.split('=')[1], secret);
      expect(user?.uid).toMatch(/^google_/);
      return { session, user: user! };
    }
    const prior = await login();
    const response = await submit(prior.session, await form(prior.session));
    expect(response.status).toBe(200);
    const fresh = await login();
    expect(fresh.user.uid).toBe(prior.user.uid);
    expect(fresh.user.accountVersion).toBeTruthy();
    expect(
      (await h.fetch('/api/me', { headers: { cookie: prior.session } })).status,
    ).toBe(401);
    expect(
      (await h.fetch('/api/me', { headers: { cookie: fresh.session } })).status,
    ).toBe(200);
  });
  it('clears site storage only when explicitly selected for a successful purge', async () => {
    const session = await cookie('google_' + 'g'.repeat(43));
    const token = await form(session);
    const response = await submit(session, token, { local: 'clear' });
    expect(response.status).toBe(200);
    expect(response.headers.get('clear-site-data')).toBe('"storage"');
    expect(await response.text()).toContain('/account/clear-browser.js');
  });
});
