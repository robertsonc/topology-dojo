import type { BrowserContext } from '@playwright/test';

export const origin =
  'https://topology-dojo-staging.robertson-corey.workers.dev';
type Identity = 'alice' | 'bob';
type Operation = 'login' | 'expire' | 'cleanup';

const sha = process.env.E2E_DEPLOYED_SHA;
export async function checkDeployment() {
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw Error('Missing staging commit');
  const response = await fetch(origin + '/healthz', {
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  const health = await response.json();
  if (!response.ok || health.ok !== true || health.sha !== sha)
    throw Error('Staging commit mismatch');
}

// Only the Node test process asks Actions for a single-purpose assertion.
// A context's API client shares its cookie jar with the browser. Never read,
// serialize or inject the resulting HttpOnly session into page JavaScript.
export function qaSession(round: 1 | 2) {
  async function exchange(
    identity: Identity,
    action: Operation,
    context?: BrowserContext,
  ) {
    try {
      const path = '/__staging/qa/' + round + '/' + identity + '/' + action;
      const endpoint = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL!);
      const credential = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
      if (endpoint.protocol !== 'https:' || !credential) throw Error();
      endpoint.searchParams.set('audience', origin + path + '/' + sha);
      const reply = await fetch(endpoint, {
        headers: { authorization: 'Bearer ' + credential },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (!reply.ok) throw Error();
      const { value } = await reply.json();
      if (typeof value !== 'string' || !value) throw Error();
      const headers = { authorization: 'Bearer ' + value };
      const status = context
        ? (
            await context.request.post(origin + path, {
              headers,
              maxRedirects: 0,
              timeout: 15_000,
            })
          ).status()
        : (
            await fetch(origin + path, {
              method: 'POST',
              headers,
              redirect: 'error',
              signal: AbortSignal.timeout(15_000),
            })
          ).status;
      if (status !== 204) throw Error();
    } catch {
      throw Error('QA ' + action + ' failed');
    }
  }
  return {
    signIn: (context: BrowserContext, identity: Identity, short = false) =>
      exchange(identity, short ? 'expire' : 'login', context),
    async cleanup() {
      const outcomes = await Promise.allSettled([
        exchange('alice', 'cleanup'),
        exchange('bob', 'cleanup'),
      ]);
      if (outcomes.some((o) => o.status === 'rejected'))
        throw Error('QA cleanup failed');
    },
  };
}
