import { currentRegistryName } from '../src/mcp/registry-address.js';
import {
  parseCookies,
  SESSION_COOKIE_NAME,
  sessionHmacSecret,
  verifySession,
  type SessionUser,
} from '../src/server/session.js';

interface SessionEnvironment {
  DIAGNOSTICS_ENV?: string;
  DIAGNOSTICS_QA?: string;
  PUBLIC_BASE_URL?: string;
}

export interface VersionEnv extends SessionEnvironment {
  TOPOLOGY_REGISTRY: {
    getByName(name: string): { accountVersion(): Promise<string | null> };
  };
}

// The account registry is authoritative even while deletes propagate in KV.
// Older sessions start with the empty version.
export async function accountVersion(
  env: VersionEnv,
  uid: string,
): Promise<string | null> {
  if (!env.TOPOLOGY_REGISTRY) return null;
  return env.TOPOLOGY_REGISTRY.getByName(
    currentRegistryName(uid),
  ).accountVersion();
}

export async function signedSession(
  request: Request,
  env: SessionEnvironment & {
    GITHUB_CLIENT_SECRET: string;
    SESSION_HMAC_SECRET?: string;
  },
  maxAgeSec?: number,
): Promise<SessionUser | null> {
  const token = parseCookies(request.headers.get('cookie'))[
    SESSION_COOKIE_NAME
  ];
  const user = await verifySession(
    token,
    sessionHmacSecret(env),
    undefined,
    maxAgeSec,
  );
  if (
    user?.uid.startsWith('qa_') &&
    (env.DIAGNOSTICS_ENV !== 'staging' ||
      env.DIAGNOSTICS_QA !== 'true' ||
      new URL(request.url).origin !== env.PUBLIC_BASE_URL)
  )
    return null;
  return user;
}

export async function sessionUser(
  request: Request,
  env: VersionEnv & {
    GITHUB_CLIENT_SECRET: string;
    SESSION_HMAC_SECRET?: string;
  },
  maxAgeSec?: number,
): Promise<SessionUser | null> {
  const user = await signedSession(request, env, maxAgeSec);
  if (
    !user ||
    (await accountVersion(env, user.uid)) !== (user.accountVersion ?? '')
  )
    return null;
  return user;
}
