import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildWorkerBundle,
  startMiniflare,
  type MiniflareHandle,
} from './worker-harness.js';
import { DEFAULT_HANDLER_FIXTURE } from './worker-fixtures.js';
import { signSession } from '../server/session.js';
import type { NodeConfig } from '../vendor/topology-ds.js';
import type { WorkspaceListItem } from '../workspace/model.js';

const GITHUB_CLIENT_SECRET = 'w1-workspace-test-secret';

let handle: MiniflareHandle;

function minimalDocument(title: string, nodes: NodeConfig[] = []) {
  return {
    title,
    customNodes: [],
    pages: [
      {
        id: 'p1',
        name: 'Frame 1',
        viewBox: '0 0 1050 700',
        nodes,
        links: [],
        anchors: [],
        zones: [],
        flowPaths: [],
        policyMarkers: [],
      },
    ],
  };
}

async function sessionCookie(uid: string, login: string): Promise<string> {
  const token = await signSession({ uid, login }, GITHUB_CLIENT_SECRET);
  return `tdg_session=${token}`;
}

beforeAll(async () => {
  const bundle = await buildWorkerBundle(DEFAULT_HANDLER_FIXTURE, {
    sourcefile: 'workspace-api-fixture.ts',
  });
  handle = await startMiniflare({
    bundle,
    kvNamespaces: ['TOPOLOGY_KV', 'OAUTH_KV'],
    durableObjects: {
      TOPOLOGY_DOCUMENT: { className: 'TopologyDocument', useSQLite: true },
      TOPOLOGY_REGISTRY: { className: 'TopologyRegistry', useSQLite: true },
    },
    vars: {
      GITHUB_CLIENT_ID: 'test-client-id',
      GITHUB_CLIENT_SECRET,
    },
  });
}, 30_000);

afterAll(async () => {
  await handle?.dispose();
});

describe('GET /api/workspaces', () => {
  it('401s unauthenticated', async () => {
    const res = await handle.fetch('/api/workspaces');
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({
      error: 'authentication required',
    });
  });
});

describe('workspace ownership isolation', () => {
  it("owner B cannot read owner A's workspace", async () => {
    const ownerA = await sessionCookie('alice-1', 'alice');
    const ownerB = await sessionCookie('bob-2', 'bob');

    const created = await handle.fetch('/api/workspaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: ownerA },
      body: JSON.stringify({ document: minimalDocument('Alice only') }),
    });
    expect(created.status).toBe(201);
    const snapshot = (await created.json()) as { id: string };
    expect(snapshot.id).toMatch(/^w_/);

    // The owner can read her own workspace straight back.
    const own = await handle.fetch(`/api/workspaces/${snapshot.id}`, {
      headers: { cookie: ownerA },
    });
    expect(own.status).toBe(200);

    // A different signed-in owner gets no such workspace — never a leak of
    // Alice's document, never a silent empty result.
    const cross = await handle.fetch(`/api/workspaces/${snapshot.id}`, {
      headers: { cookie: ownerB },
    });
    expect(cross.status).toBe(404);
    const crossBody = (await cross.json()) as { error: string };
    expect(crossBody.error).toContain('unknown workspace');

    // ...and it doesn't show up in owner B's list either.
    const listB = await handle.fetch('/api/workspaces', {
      headers: { cookie: ownerB },
    });
    const listed = (await listB.json()) as Array<{ id: string }>;
    expect(listed.some((w) => w.id === snapshot.id)).toBe(false);
  });
});

describe('browser workspace directory', () => {
  it('lists a geometry-only preview and preserves owner archive state through a rename', async () => {
    const owner = await sessionCookie('directory-1', 'directory-owner');
    const other = await sessionCookie('directory-2', 'directory-other');
    const headers = { 'content-type': 'application/json', cookie: owner };
    const document = minimalDocument('Branch', [
      {
        id: 'private-router-id',
        type: 'ec',
        x: 240,
        y: 100,
        label: 'Private label',
      },
    ]);
    const created = await handle.fetch('/api/workspaces', {
      method: 'POST',
      headers,
      body: JSON.stringify({ document }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const path = '/api/workspaces/' + id;
    const list = async (cookie: string) => {
      const response = await handle.fetch('/api/workspaces', {
        headers: { cookie },
      });
      expect(response.status).toBe(200);
      return (await response.json()) as WorkspaceListItem[];
    };
    const archive = (cookie: string, archived: unknown) =>
      handle.fetch(path + '/archive', {
        method: 'PUT',
        headers: { ...headers, cookie },
        body: JSON.stringify({ archived }),
      });

    const initial = await list(owner);
    expect(initial).toMatchObject([
      { id, title: 'Branch', pages: 1, revision: 0, thumbnail: '56,32|' },
    ]);
    expect(initial[0]?.archived).not.toBe(true);
    expect(JSON.stringify(initial)).not.toContain('private-router-id');
    expect(JSON.stringify(initial)).not.toContain('Private label');
    expect(await list(other)).toEqual([]);

    expect((await archive('', true)).status).toBe(401);
    expect((await archive(other, true)).status).toBe(404);
    const invalid = await archive(owner, 'true');
    expect(invalid.status).toBe(400);
    await expect(invalid.json()).resolves.toEqual({
      error: 'archived must be a boolean',
    });
    expect(await list(owner)).toEqual(initial);

    const archived = await archive(owner, true);
    expect(archived.status).toBe(200);
    await expect(archived.json()).resolves.toEqual({ archived: true });
    expect(await list(owner)).toMatchObject([
      { id, archived: true, revision: 0 },
    ]);
    expect((await archive(other, false)).status).toBe(404);

    const renamed = await handle.fetch(path + '/operations', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        operationId: 'rename-archived',
        baseRevision: 0,
        operations: [
          { type: 'document.patch', patch: { set: { title: 'HQ' } } },
        ],
      }),
    });
    expect(renamed.status).toBe(200);
    await expect(renamed.json()).resolves.toMatchObject({
      ok: true,
      revision: 1,
    });
    const updated = { id, title: 'HQ', revision: 1, thumbnail: '56,32|' };
    expect(await list(owner)).toMatchObject([{ ...updated, archived: true }]);

    const restored = await archive(owner, false);
    expect(restored.status).toBe(200);
    await expect(restored.json()).resolves.toEqual({ archived: false });
    const visible = await list(owner);
    expect(visible).toMatchObject([updated]);
    expect(visible[0]?.archived).not.toBe(true);
    const snapshot = await handle.fetch(path, { headers });
    await expect(snapshot.json()).resolves.toMatchObject({
      id,
      revision: 1,
      lease: null,
      document: { title: 'HQ' },
    });
  });
});
