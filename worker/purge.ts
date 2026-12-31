import {
  apiKeyOwnerPrefix,
  apiKeyStorageKey,
  apiKeyUsageKey,
} from '../src/server/api-key.js';
import {
  revokeShareSnapshot,
  type ShareMetadata,
} from '../src/share/snapshot.js';
import type { WorkerEnv } from './env.js';

// Collect before mutating a namespace. A deletion must never move the cursor
// past rows, or mistake a short page for the last one.
async function keys(kv: KVNamespace, prefix: string, owner?: string) {
  const names: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await kv.list<ShareMetadata>({ prefix, cursor });
    for (const key of page.keys) {
      if (owner === undefined || key.metadata?.ownerId === owner)
        names.push(key.name);
    }
    if (page.list_complete) return names;
    cursor = page.cursor;
  }
}

async function purgeCredentials(
  env: WorkerEnv,
  uid: string,
  keyIds: Set<string>,
) {
  const kv = env.OAUTH_KV;
  // Same owner-delimited prefixes used by workers-oauth-provider.revokeGrant.
  // Include orphan tokens and consents with no remaining grant.
  for (const kind of ['token', 'grant', 'mcpconsent']) {
    for (const key of await keys(kv, kind + ':' + uid + ':'))
      await kv.delete(key);
  }
  const prefix = apiKeyOwnerPrefix(uid);
  for (const marker of await keys(kv, prefix))
    keyIds.add(marker.slice(prefix.length));
  for (const id of keyIds) {
    const key = apiKeyStorageKey(id);
    const raw = await kv.get(key);
    if (raw === null || JSON.parse(raw).uid === uid) {
      if (raw !== null) await kv.delete(key);
      await kv.delete(apiKeyUsageKey(id));
    }
    await kv.delete(prefix + id);
  }
}

async function purgeShares(env: WorkerEnv, uid: string) {
  const kv = env.TOPOLOGY_KV;
  // The public list is capped at 50. Scan metadata too, including older
  // snapshots and publishes whose index write was lost.
  const ids = new Set((await keys(kv, 'doc:', uid)).map((key) => key.slice(4)));
  const index = 'shares:' + uid;
  const rows = (await kv.get(index, 'json')) as { id: string }[] | null;
  for (const row of rows ?? [])
    if (typeof row?.id === 'string') ids.add(row.id);
  for (const id of ids) await revokeShareSnapshot(kv, id, uid);
  await kv.delete(index);
}

export async function purgeOwnedData(
  env: WorkerEnv,
  uid: string,
  ids: string[],
  keyIds: Set<string>,
  sessionIds: Set<string>,
) {
  await purgeCredentials(env, uid, keyIds);
  await purgeShares(env, uid);
  for (const id of ids) {
    await env.CHAT_AGENT.getByName('chat:' + uid + ':' + id).purge();
    await env.TOPOLOGY_DOCUMENT.getByName('document:' + uid + ':' + id).purge(
      uid,
    );
  }
  await env.AUTHORING_PROFILE.getByName(uid).purge();
  const log = env.ANALYTICS.getByName('global');
  for (const id of await log.mcpSessionsFor(uid)) sessionIds.add(id);
  for (const id of sessionIds) {
    const stub = env.MCP_OBJECT.get(
      env.MCP_OBJECT.idFromString(id),
    ) as unknown as { purge(owner: string): Promise<void> };
    await stub.purge(uid);
  }
  await log.forgetAccount(uid);
}
