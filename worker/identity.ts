/** Shared upstream sign-in for browser sessions and MCP grants. Only fixed
 * provider endpoints may receive credentials or supply verification keys. */
import {
  base64url,
  createRemoteJWKSet,
  importPKCS8,
  jwtVerify,
  SignJWT,
} from 'jose';
import type { SessionUser } from '../src/server/session.js';
import type { WorkerEnv } from './env.js';

const microsoft = 'https://login.microsoftonline.com';
const apple = 'https://appleid.apple.com';
const tenantIssuer = microsoft + '/{tenantid}/v2.0';

const providers = {
  github: {
    label: 'GitHub',
    authorize: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    scope: 'read:user',
  },
  google: {
    label: 'Google',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid profile',
    keys: createRemoteJWKSet(
      new URL('https://www.googleapis.com/oauth2/v3/certs'),
    ),
  },
  apple: {
    label: 'Apple',
    authorize: apple + '/auth/authorize',
    token: apple + '/auth/token',
    // No profile scopes: Apple allows a query callback with SameSite=Lax.
    scope: '',
    keys: createRemoteJWKSet(new URL(apple + '/auth/keys')),
  },
  microsoft: {
    label: 'Microsoft',
    authorize: microsoft + '/common/oauth2/v2.0/authorize',
    token: microsoft + '/common/oauth2/v2.0/token',
    scope: 'openid profile',
    keys: createRemoteJWKSet(
      new URL(microsoft + '/common/discovery/v2.0/keys'),
    ),
  },
};
export type Provider = keyof typeof providers;

function clientId(env: WorkerEnv, provider: Provider): string | undefined {
  switch (provider) {
    case 'github':
      return env.GITHUB_CLIENT_ID;
    case 'google':
      return env.GOOGLE_CLIENT_SECRET?.trim()
        ? env.GOOGLE_CLIENT_ID?.trim()
        : undefined;
    case 'microsoft':
      return env.MICROSOFT_CLIENT_SECRET?.trim()
        ? env.MICROSOFT_CLIENT_ID?.trim()
        : undefined;
    case 'apple':
      return env.APPLE_TEAM_ID?.trim() &&
        env.APPLE_KEY_ID?.trim() &&
        env.APPLE_PRIVATE_KEY?.trim()
        ? env.APPLE_CLIENT_ID?.trim()
        : undefined;
  }
}

export function enabledProviders(env: WorkerEnv) {
  return (Object.keys(providers) as Provider[])
    .filter((id) => clientId(env, id))
    .map((id) => ({ id, label: providers[id].label }));
}

export function accountProvider(uid: string): Provider | 'qa' {
  if (uid.startsWith('qa_')) return 'qa';
  if (uid.startsWith('google_')) return 'google';
  if (uid.startsWith('apple_')) return 'apple';
  if (uid.startsWith('microsoft_')) return 'microsoft';
  return 'github';
}

function callback(request: Request, provider: Provider): string {
  const path = provider === 'github' ? '/callback' : '/callback/' + provider;
  return new URL(path, request.url).href;
}

export function randomKey(): string {
  return base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
}

async function digest(value: string): Promise<string> {
  return base64url.encode(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
    ),
  );
}

export interface LoginFlow {
  provider: Provider;
  nonce: string;
  verifier: string;
}

export async function beginLogin(
  request: Request,
  env: WorkerEnv,
  provider: Provider,
  state: string,
) {
  const id = clientId(env, provider);
  if (!id) throw new Error('Unconfigured provider');
  const config = providers[provider];
  const url = new URL(config.authorize);
  const flow: LoginFlow = {
    provider,
    nonce: randomKey(),
    verifier: randomKey(),
  };
  url.search = new URLSearchParams({
    client_id: id,
    redirect_uri: callback(request, provider),
    response_type: 'code',
    state,
  }).toString();
  if (config.scope) url.searchParams.set('scope', config.scope);
  if (provider !== 'github') url.searchParams.set('nonce', flow.nonce);
  if (provider === 'apple') {
    url.searchParams.set('response_mode', 'query');
  } else {
    url.searchParams.set('code_challenge', await digest(flow.verifier));
    url.searchParams.set('code_challenge_method', 'S256');
  }
  return { flow, location: url.href };
}

async function clientSecret(
  env: WorkerEnv,
  provider: Provider,
  id: string,
): Promise<string> {
  switch (provider) {
    case 'github':
      return env.GITHUB_CLIENT_SECRET;
    case 'google':
      return env.GOOGLE_CLIENT_SECRET!.trim();
    case 'microsoft':
      return env.MICROSOFT_CLIENT_SECRET!.trim();
    case 'apple': {
      const key = await importPKCS8(
        env.APPLE_PRIVATE_KEY!.trim().replace(/\\n/g, '\n'),
        'ES256',
      );
      return new SignJWT({})
        .setProtectedHeader({ alg: 'ES256', kid: env.APPLE_KEY_ID!.trim() })
        .setIssuer(env.APPLE_TEAM_ID!.trim())
        .setSubject(id)
        .setAudience(apple)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(key);
    }
  }
}

// Workers supports only manual and follow. Both credential-bearing requests
// use manual and reject non-2xx responses, including redirects.
async function githubUser(accessToken: string): Promise<SessionUser> {
  const response = await fetch('https://api.github.com/user', {
    headers: {
      authorization: 'Bearer ' + accessToken,
      accept: 'application/vnd.github+json',
      'user-agent': 'topology-dojo',
      'x-github-api-version': '2022-11-28',
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('Profile lookup failed');
  const user = (await response.json()) as {
    id: number;
    login: string;
    name?: string;
  };
  if (
    !Number.isSafeInteger(user.id) ||
    user.id <= 0 ||
    typeof user.login !== 'string' ||
    !user.login
  )
    throw new Error('Invalid GitHub profile');
  // Existing storage, grants and administrator settings use this exact id.
  return {
    uid: String(user.id),
    login: user.login,
    ...(user.name ? { name: user.name } : {}),
  };
}

async function oidcUser(
  provider: Exclude<Provider, 'github'>,
  id: string,
  token: string,
  nonce: string,
): Promise<SessionUser> {
  const keys = providers[provider].keys;
  const { payload, protectedHeader } = await jwtVerify(token, keys, {
    algorithms: ['RS256'],
    audience: id,
    requiredClaims: ['iss', 'sub', 'iat', 'exp', 'nonce'],
    maxTokenAge: '10m',
    clockTolerance: 30,
  });
  if (
    payload.nonce !== nonce ||
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    payload.aud !== id ||
    (payload.azp !== undefined && payload.azp !== id)
  )
    throw new Error('Invalid ID token');
  let issuer: string;
  if (provider === 'microsoft') {
    const tid = payload.tid;
    if (
      typeof tid !== 'string' ||
      !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(tid)
    )
      throw new Error('Invalid tenant');
    issuer = tenantIssuer.replace('{tenantid}', tid);
    // The common key set contains both tenant-specific and shared keys.
    const matching = keys
      .jwks()
      ?.keys.filter((k) => k.kid === protectedHeader.kid);
    const keyIssuer = (matching?.[0] as { issuer?: unknown } | undefined)
      ?.issuer;
    if (
      !protectedHeader.kid ||
      matching?.length !== 1 ||
      (keyIssuer !== tenantIssuer && keyIssuer !== issuer)
    )
      throw new Error('Invalid key issuer');
  } else {
    issuer = provider === 'apple' ? apple : 'https://accounts.google.com';
  }
  if (
    payload.iss !== issuer &&
    !(provider === 'google' && payload.iss === 'accounts.google.com')
  )
    throw new Error('Invalid issuer');

  // MCP bearer tokens reserve ":" as a delimiter. Hash the issuer/subject
  // pair to keep IDs bounded and opaque. No linking by email or display name.
  const hash = await digest(JSON.stringify([issuer, payload.sub]));
  const name =
    typeof payload.name === 'string' ? payload.name.trim().slice(0, 80) : '';
  return {
    uid: provider + '_' + hash,
    login: provider + '_' + hash.slice(0, 16),
    ...(name ? { name } : {}),
  };
}

export async function finishLogin(
  request: Request,
  env: WorkerEnv,
  flow: LoginFlow,
  code: string,
): Promise<SessionUser | null> {
  const { provider, nonce, verifier } = flow;
  const id = clientId(env, provider);
  if (!id) return null;
  try {
    const params = {
      client_id: id,
      client_secret: await clientSecret(env, provider, id),
      code,
      redirect_uri: callback(request, provider),
      grant_type: 'authorization_code',
      ...(provider === 'apple' ? {} : { code_verifier: verifier }),
    };
    const github = provider === 'github';
    const response = await fetch(providers[provider].token, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: {
        accept: 'application/json',
        'content-type': github
          ? 'application/json'
          : 'application/x-www-form-urlencoded',
      },
      body: github
        ? JSON.stringify(params)
        : new URLSearchParams(params).toString(),
    });
    if (!response.ok) throw new Error('Exchange failed');
    const token = (await response.json()) as {
      access_token?: string;
      id_token?: string;
      error?: unknown;
    };
    if (token.error) throw new Error('Exchange refused');
    if (provider === 'github' && token.access_token)
      return await githubUser(token.access_token);
    if (provider !== 'github' && token.id_token)
      return await oidcUser(provider, id, token.id_token, nonce);
    throw new Error('Missing token');
  } catch {
    // Never log codes, identity claims, upstream responses or secrets.
    console.error('web login: provider authorization failed', provider);
    return null;
  }
}
