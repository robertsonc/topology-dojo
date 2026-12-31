import { createRemoteJWKSet, jwtVerify } from 'jose';
import { currentRegistryName } from '../src/mcp/registry-address.js';
import {
  signSession,
  sessionHmacSecret,
  SESSION_COOKIE_NAME,
} from '../src/server/session.js';
import { TopologyRegistry } from './registry.js';
import type { WorkerEnv } from './env.js';

const origin = 'https://topology-dojo-staging.robertson-corey.workers.dev';
const issuer = 'https://token.actions.githubusercontent.com';
const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'));
const repo = 'robertsonc/topology-dojo';
const ref = 'refs/heads/main';
const runWindow = 15 * 60_000;
const leaseKey = 'qa:lease';
type Lease = { uid: string; deadline: number; used: string[]; closed: boolean };
const decimal = /^[1-9][0-9]{0,19}$/;

async function verify(request: Request, env: WorkerEnv, path: string) {
  const token = request.headers
    .get('authorization')
    ?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) return null;
  const { payload: p } = await jwtVerify(token, keys, {
    issuer,
    algorithms: ['RS256'],
    audience: origin + path + '/' + env.GIT_SHA,
    requiredClaims: ['exp', 'iat', 'jti'],
    maxTokenAge: '5m',
  });
  if (
    p.repository !== repo ||
    p.repository_id !== '1261632515' ||
    p.repository_owner_id !== '17257145' ||
    p.ref !== ref ||
    p.event_name !== 'workflow_dispatch' ||
    p.environment !== 'staging-qa' ||
    p.workflow_ref !== repo + '/.github/workflows/staging-ui-qa.yml@' + ref ||
    typeof p.run_id !== 'string' ||
    !decimal.test(p.run_id) ||
    typeof p.run_attempt !== 'string' ||
    !decimal.test(p.run_attempt) ||
    typeof p.jti !== 'string' ||
    !p.jti ||
    p.jti.length > 128
  )
    return null;
  return { run: p.run_id + '_' + p.run_attempt, jti: p.jti };
}

function result(status: number, cookie?: string) {
  const headers = new Headers({ 'cache-control': 'no-store' });
  if (cookie) headers.set('set-cookie', cookie);
  return new Response(null, { status, headers });
}

export async function handleQa(
  request: Request,
  env: WorkerEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/__staging/qa/')) return null;
  const route =
    /^\/__staging\/qa\/([12])\/(alice|bob)\/(login|expire|cleanup)$/.exec(
      url.pathname,
    );
  if (
    !route ||
    url.search ||
    request.method !== 'POST' ||
    url.origin !== origin ||
    env.PUBLIC_BASE_URL !== origin ||
    env.DIAGNOSTICS_ENV !== 'staging' ||
    env.DIAGNOSTICS_QA !== 'true' ||
    !/^[0-9a-f]{40}$/.test(env.GIT_SHA ?? '')
  )
    return result(404);
  const identity = await verify(request, env, url.pathname).catch(() => null);
  if (!identity) return result(403);
  // No principal, role, or cleanup target ever comes from a request body.
  const uid = 'qa_' + identity.run + '_' + route[1] + '_' + route[2];
  if (uid === env.ADMIN_GITHUB_ID) return result(403);
  // The shared WorkerEnv declares the production class. The staging
  // entry exports its subclass on this same binding.
  const registry = env.TOPOLOGY_REGISTRY.getByName(
    currentRegistryName(uid),
  ) as DurableObjectStub<TopologyRegistry> &
    Pick<QaRegistry, 'admitQa' | 'finishQa'>;
  try {
    if (route[3] === 'cleanup') {
      await registry.finishQa(uid);
      return result(204);
    }
    const version = await registry.admitQa(uid, identity.jti);
    if (version === null) return result(403);
    const ttl = route[3] === 'expire' ? 5 : 300;
    const session = await signSession(
      { uid, login: uid, accountVersion: version },
      sessionHmacSecret(env),
      undefined,
      ttl,
      crypto.randomUUID(),
    );
    return result(
      204,
      SESSION_COOKIE_NAME +
        '=' +
        session +
        '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' +
        ttl,
    );
  } catch {
    return result(503);
  }
}

export class QaRegistry extends TopologyRegistry {
  private assertQa(uid: string) {
    if (
      this.env.DIAGNOSTICS_ENV !== 'staging' ||
      this.env.PUBLIC_BASE_URL !== origin ||
      !/^qa_[1-9]\d{0,19}_[1-9]\d{0,19}_[12]_(alice|bob)$/.test(uid) ||
      !this.ctx.id.equals(
        this.env.TOPOLOGY_REGISTRY.idFromName(currentRegistryName(uid)),
      )
    )
      throw new Error('Wrong QA registry');
  }

  async admitQa(uid: string, jti: string) {
    this.assertQa(uid);
    const version = await this.accountVersion();
    if (version === null) return null;
    return this.ctx.storage.transaction(async (tx) => {
      if (await tx.get('qa:closed')) return null;
      const lease: Lease = (await tx.get<Lease>(leaseKey)) ?? {
        uid,
        deadline: Date.now() + runWindow,
        used: [],
        closed: false,
      };
      if (
        lease.closed ||
        Date.now() >= lease.deadline ||
        lease.used.includes(jti) ||
        lease.used.length >= 32
      )
        return null;
      lease.used.push(jti);
      await tx.setAlarm(lease.deadline);
      await tx.put(leaseKey, lease);
      return version;
    });
  }

  async finishQa(uid: string) {
    this.assertQa(uid);
    const storage = this.ctx.storage;
    const lease = await storage.transaction(async (tx) => {
      const current = await tx.get<Lease>(leaseKey);
      if (!current) return;
      current.closed = true;
      await tx.put(leaseKey, current);
      // Schedule the retry before crossing object boundaries. A running
      // assistant turn, interrupted cleanup or temporary outage can defer it.
      await tx.setAlarm(Date.now() + 60_000);
      return current;
    });
    if (!lease) return;
    const version = await this.accountVersion();
    if (
      version === null ||
      (await this.purgeAccount(uid, version)) !== 'deleted'
    )
      throw new Error('QA cleanup pending');
    // Keep a closed marker beyond the workflow timeout and OIDC lifetime.
    await storage.transaction(async (tx) => {
      await tx.delete(leaseKey);
      await tx.put('qa:closed', true);
      await tx.setAlarm(Date.now() + runWindow);
    });
  }

  override async alarm() {
    const lease = await this.ctx.storage.get<Lease>(leaseKey);
    if (lease) await this.finishQa(lease.uid);
    else await this.ctx.storage.delete('qa:closed');
  }
}
