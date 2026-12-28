import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildWorkerBundle,
  startMiniflare,
  type MiniflareHandle,
} from '../testing/worker-harness.js';

const harness = String.raw`
import { TopologyDocument } from './worker/document.ts';
export { TopologyDocument };
export default {
  async fetch(request, env) {
    try {
      const input = await request.json();
      const owner = String(input.owner ?? '42');
      const workspace = String(input.workspace ?? 'w1');
      const stub = env.DOC.get(env.DOC.idFromName(owner + ':' + workspace));
      const user = { kind: 'user', id: owner };
      const agent = {
        kind: 'agent',
        id: input.agentId ? String(input.agentId) : owner,
        ...(input.sessionId ? { sessionId: String(input.sessionId) } : {}),
        ...(input.guidanceConsultedBefore
          ? { guidanceConsultedBefore: true }
          : {}),
      };
      let result;
      switch (input.action) {
        case 'initialize': result = await stub.initialize(owner, workspace, input.document); break;
        case 'snapshot': result = await stub.getSnapshot(owner); break;
        case 'changes': result = await stub.getChanges(owner, Number(input.since ?? 0), 20, Boolean(input.detail)); break;
        case 'user': result = await stub.applyUserOperations(owner, user, input.commit); break;
        case 'agent': result = await stub.applyAgentOperations(owner, agent, input.commit); break;
        case 'turn': result = await stub.applyChatTurn(owner, input.asUser ? user : { kind: 'agent', id: owner + ':in-ui-assistant' }, input.commit, { id: String(input.checkpointId), name: 'Before: ' + String(input.checkpointId) }); break;
        case 'proposeTurn': result = await stub.propose(owner, { kind: 'agent', id: owner + ':in-ui-assistant' }, input.commit, 'Assistant'); break;
        case 'propose': result = await stub.propose(owner, agent, input.commit, String(input.title ?? 'Proposal')); break;
        case 'accept': result = await stub.acceptProposal(owner, user, String(input.proposalId), String(input.operationId), input.selectedOperationIndices, Boolean(input.supersede)); break;
        case 'proposal': result = await stub.getProposal(owner, String(input.proposalId)); break;
        case 'checkpoint': result = await stub.createCheckpoint(owner, input.asAgent ? agent : user, String(input.name)); break;
        case 'checkpoints': result = await stub.listCheckpoints(owner); break;
        case 'deleteCheckpoint': await stub.deleteCheckpoint(owner, user, String(input.checkpointId)); result = { deleted: String(input.checkpointId) }; break;
        case 'restoreCheckpoint': result = await stub.restoreCheckpoint(owner, user, String(input.checkpointId), String(input.operationId)); break;
        case 'checkpointDoc': result = await stub.getCheckpointDocument(owner, String(input.checkpointId)); break;
        case 'lease': result = await stub.grantPageLease(owner, user, String(input.pageId), 600); break;
        default: return Response.json({ error: 'bad action' }, { status: 400 });
      }
      return Response.json(result);
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
    }
  }
};
`;

let handle: MiniflareHandle;

async function dispatch(input: Record<string, unknown>) {
  return handle.fetch('/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
}

async function call<T>(input: Record<string, unknown>): Promise<T> {
  const response = await dispatch(input);
  if (!response.ok)
    throw new Error(`${response.status}: ${await response.text()}`);
  return response.json() as Promise<T>;
}

function page(id: string, nodeId: string) {
  return {
    id,
    name: id,
    viewBox: '0 0 1050 700',
    nodes: [{ id: nodeId, type: 'ec', x: 10, y: 10, label: nodeId }],
    links: [],
    anchors: [],
    zones: [],
    flowPaths: [],
    policyMarkers: [],
  };
}

function patch(
  pageId: string,
  elementId: string,
  set: Record<string, unknown>,
) {
  return {
    type: 'element.patch',
    pageId,
    kind: 'nodes',
    elementId,
    patch: { set },
  };
}

function addNode(pageId: string, id: string) {
  return {
    type: 'element.add',
    pageId,
    kind: 'nodes',
    element: { id, type: 'ec', x: 40, y: 40, label: id },
  };
}

function addLink(pageId: string, id: string, from: string, to: string) {
  return {
    type: 'element.add',
    pageId,
    kind: 'links',
    element: { id, type: 'line', from, to },
  };
}

beforeAll(async () => {
  const bundle = await buildWorkerBundle(harness, {
    sourcefile: 'workspace-do-harness.ts',
  });
  handle = await startMiniflare({
    bundle,
    durableObjects: {
      DOC: { className: 'TopologyDocument', useSQLite: true },
    },
  });
}, 30_000);

afterAll(async () => {
  await handle?.dispose();
});

describe('TopologyDocument Durable Object', () => {
  it('returns the original success after the request cache evicts it (#305)', async () => {
    const workspace = 'late-retry';
    await call({
      action: 'initialize',
      workspace,
      document: {
        title: 'Cache rollover',
        customNodes: [],
        pages: [page('p1', 'router')],
      },
    });
    const commit = (
      operationId: string,
      baseRevision: number,
      set: Record<string, unknown>,
    ) =>
      call({
        action: 'user',
        workspace,
        commit: {
          operationId,
          baseRevision,
          operations: [patch('p1', 'router', set)],
        },
      });
    const retry = () => commit('first', 0, { x: 55 });
    const first = await retry();
    expect(first).toMatchObject({ ok: true, revision: 1 });
    // This second write originally rebased. Its retry must say so, too.
    const second = await commit('second', 0, { label: 'core' });
    expect(second).toMatchObject({ ok: true, revision: 2, rebased: true });
    for (let rev = 2; rev < 202; rev++) {
      await commit('tick-' + rev, rev, { y: rev + 100 });
    }
    const before = await call({ action: 'snapshot', workspace });
    expect(before).toMatchObject({ revision: 202 });
    expect(await retry()).toEqual(first);
    expect(await commit('second', 0, { label: 'core' })).toEqual(second);
    expect(await call({ action: 'snapshot', workspace })).toEqual(before);
  }, 30_000);

  it('merges distinct IDs containing a slash but rejects a real collision (#306)', async () => {
    const workspace = 'escaped-node-ids';
    await call({
      action: 'initialize',
      workspace,
      document: {
        title: 'Interfaces',
        customNodes: [],
        pages: [page('p1', 'core1/eth0')],
      },
    });
    const edit = (operationId: string, op: unknown) =>
      call({
        action: 'user',
        workspace,
        commit: { operationId, baseRevision: 0, operations: [op] },
      });
    expect(await edit('add', addNode('p1', 'core1'))).toMatchObject({
      ok: true,
      revision: 1,
    });
    expect(
      await edit('port', patch('p1', 'core1/eth0', { x: 35 })),
    ).toMatchObject({ ok: true, revision: 2, rebased: true });
    expect(
      await edit('collision', patch('p1', 'core1/eth0', { x: 50 })),
    ).toMatchObject({
      ok: false,
      code: 'conflict',
      conflictingTargets: ['page/p1/element/nodes/core1%2Feth0/field/x'],
    });
  });

  it('serializes revisions, rebases disjoint fields, enforces proposals/leases, and is idempotent', async () => {
    const document = {
      title: 'Integration',
      customNodes: [],
      pages: [page('p1', 'a'), page('p2', 'b')],
    };
    const initial = await call<{ revision: number }>({
      action: 'initialize',
      document,
    });
    expect(initial.revision).toBe(0);

    const first = await call<{
      ok: boolean;
      revision: number;
    }>({
      action: 'user',
      commit: {
        baseRevision: 0,
        operationId: 'u1',
        operations: [patch('p1', 'a', { x: 30 })],
      },
    });
    const second = await call<{
      ok: boolean;
      revision: number;
      rebased: boolean;
    }>({
      action: 'user',
      commit: {
        baseRevision: 0,
        operationId: 'u2',
        operations: [patch('p1', 'a', { label: 'Branch A' })],
      },
    });
    expect(first).toMatchObject({ ok: true, revision: 1 });
    expect(second).toMatchObject({ ok: true, revision: 2, rebased: true });

    const conflict = await call<{ ok: boolean; code: string }>({
      action: 'user',
      commit: {
        baseRevision: 0,
        operationId: 'u3',
        operations: [patch('p1', 'a', { x: 40 })],
      },
    });
    expect(conflict).toMatchObject({ ok: false, code: 'conflict' });

    const noLease = await call<{ ok: boolean; code: string }>({
      action: 'agent',
      commit: {
        baseRevision: 2,
        operationId: 'a1',
        operations: [patch('p1', 'a', { y: 40 })],
      },
    });
    expect(noLease).toMatchObject({ ok: false, code: 'lease-required' });

    const proposed = await call<{
      ok: true;
      proposal: { id: string; status: string };
    }>({
      action: 'propose',
      title: 'Rename second branch',
      commit: {
        baseRevision: 2,
        operationId: 'pr1',
        operations: [patch('p2', 'b', { label: 'Branch B' })],
      },
    });
    expect(proposed.proposal.status).toBe('pending');
    const beforeAccept = await call<{
      revision: number;
      document: { pages: Array<{ nodes: Array<{ label: string }> }> };
    }>({ action: 'snapshot' });
    expect(beforeAccept.revision).toBe(2);
    expect(beforeAccept.document.pages[1]!.nodes[0]!.label).toBe('b');

    const accepted = await call<{ ok: boolean; revision: number }>({
      action: 'accept',
      proposalId: proposed.proposal.id,
      operationId: 'accept1',
    });
    expect(accepted).toMatchObject({ ok: true, revision: 3 });

    await call({ action: 'lease', pageId: 'p1' });
    const leased = await call<{ ok: boolean; revision: number }>({
      action: 'agent',
      commit: {
        baseRevision: 3,
        operationId: 'a2',
        operations: [patch('p1', 'a', { y: 50 })],
      },
    });
    const outside = await call<{ ok: boolean; code: string }>({
      action: 'agent',
      commit: {
        baseRevision: 4,
        operationId: 'a3',
        operations: [patch('p2', 'b', { y: 60 })],
      },
    });
    expect(leased).toMatchObject({ ok: true, revision: 4 });
    expect(outside).toMatchObject({ ok: false, code: 'out-of-scope' });

    const duplicate = await call<{ ok: boolean; revision: number }>({
      action: 'agent',
      commit: {
        baseRevision: 3,
        operationId: 'a2',
        operations: [patch('p1', 'a', { y: 50 })],
      },
    });
    expect(duplicate).toMatchObject({ ok: true, revision: 4 });

    const changes = await call<{
      revision: number;
      changes: Array<Record<string, unknown>>;
    }>({ action: 'changes', since: 0 });
    expect(changes.revision).toBe(4);
    expect(changes.changes).toHaveLength(4);
    expect(changes.changes[0]).not.toHaveProperty('operations');
  }, 30_000);

  it('normalizes element.upsert into add/patch by source identity (proposal 0006)', async () => {
    await call({
      action: 'initialize',
      workspace: 'w-upsert',
      document: { title: 'Upsert', customNodes: [], pages: [page('p1', 'a')] },
    });
    const upsert = (id: string, extra: Record<string, unknown>) => ({
      type: 'element.upsert',
      pageId: 'p1',
      kind: 'nodes',
      source: {
        system: 'netbox',
        kind: 'device',
        id,
        fetchedAt: '2026-09-20T00:00:00Z',
      },
      element: { type: 'router', x: 100, y: 100, label: id, ...extra },
    });

    // First proposal: nothing matches → element.add (with the requested id).
    const first = await call<{
      ok: boolean;
      proposal: {
        id: string;
        operations: { type: string; element?: { id: string } }[];
        summary: { byType: Record<string, number> };
      };
    }>({
      action: 'propose',
      workspace: 'w-upsert',
      title: 'import',
      commit: {
        baseRevision: 0,
        operationId: 'pr-1',
        operations: [upsert('core1', { id: 'n-core1' }), upsert('core2', {})],
      },
    });
    expect(first.ok).toBe(true);
    expect(first.proposal.summary.byType).toEqual({ 'element.add': 2 });
    expect(first.proposal.operations[0]).toMatchObject({
      type: 'element.add',
      element: { id: 'n-core1', source: { system: 'netbox', id: 'core1' } },
    });
    const generated = first.proposal.operations[1]!.element!.id;
    expect(generated).toMatch(/^node-[0-9a-f]{8}$/);

    await call({
      action: 'accept',
      workspace: 'w-upsert',
      proposalId: first.proposal.id,
      operationId: 'acc-1',
    });

    // Second batch (leased direct apply): same sources → element.patch, ids kept.
    await call({ action: 'lease', workspace: 'w-upsert', pageId: 'p1' });
    const second = await call<{ ok: boolean; revision: number }>({
      action: 'agent',
      workspace: 'w-upsert',
      commit: {
        baseRevision: 1,
        operationId: 'ag-1',
        operations: [
          upsert('core1', { label: 'core1 (renamed)' }),
          upsert('core3', {}),
        ],
      },
    });
    expect(second).toMatchObject({ ok: true, revision: 2 });
    const changes = await call<{
      changes: {
        operations: {
          type: string;
          elementId?: string;
          element?: { id: string };
        }[];
      }[];
    }>({ action: 'changes', workspace: 'w-upsert', since: 1, detail: true });
    const ops = changes.changes[0]!.operations;
    expect(ops[0]).toMatchObject({
      type: 'element.patch',
      elementId: 'n-core1',
    });
    expect(ops[1]).toMatchObject({ type: 'element.add' });

    const snapshot = await call<{
      document: {
        pages: {
          nodes: { id: string; label: string; source?: { id: string } }[];
        }[];
      };
    }>({
      action: 'snapshot',
      workspace: 'w-upsert',
    });
    const nodes = snapshot.document.pages[0]!.nodes;
    expect(nodes.map((n) => n.source?.id ?? n.id).sort()).toEqual([
      'a',
      'core1',
      'core2',
      'core3',
    ]);
    expect(nodes.find((n) => n.id === 'n-core1')?.label).toBe(
      'core1 (renamed)',
    );

    // Creating without the kind's required fields is rejected before storage.
    const bad = await dispatch({
      action: 'propose',
      workspace: 'w-upsert',
      title: 'bad',
      commit: {
        baseRevision: 2,
        operationId: 'pr-bad',
        operations: [
          {
            type: 'element.upsert',
            pageId: 'p1',
            kind: 'nodes',
            source: { system: 'netbox', kind: 'device', id: 'new' },
            element: { label: 'no type' },
          },
        ],
      },
    });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toMatch(/requires: type, x, y/);
  });

  it('stores an aggregate document above 2 MiB while rejecting an oversize page', async () => {
    const pages = Array.from({ length: 20 }, (_, index) => ({
      ...page(`large-${index}`, `n-${index}`),
      // Size ballast via emphasis ids (not a display string — captions are
      // field-capped at 500). Coordinator still enforces the page/meta byte cap.
      emphasis: ['x'.repeat(120_000)],
    }));
    const aggregate = await call<{ revision: number }>({
      action: 'initialize',
      workspace: 'large',
      document: { title: 'Large', customNodes: [], pages },
    });
    expect(aggregate.revision).toBe(0);

    const oversize = await dispatch({
      action: 'initialize',
      workspace: 'oversize',
      document: {
        title: 'Oversize',
        customNodes: [],
        pages: [{ ...page('huge', 'n'), emphasis: ['x'.repeat(1_900_000)] }],
      },
    });
    expect(oversize.status).toBe(400);
    await expect(oversize.json()).resolves.toMatchObject({
      error: expect.stringContaining('1.8 MiB'),
    });
  }, 30_000);

  it('a delayed upsert proposal conflicts instead of duplicating a source bound meanwhile (proposal 0006 review)', async () => {
    await call({
      action: 'initialize',
      workspace: 'w-src',
      document: { title: 'Src', customNodes: [], pages: [page('p1', 'a')] },
    });
    const upsert = (extra: Record<string, unknown>) => ({
      type: 'element.upsert',
      pageId: 'p1',
      kind: 'nodes',
      source: { system: 'netbox', kind: 'device', id: 'core9' },
      element: { type: 'router', x: 40, y: 40, label: 'core9', ...extra },
    });
    const proposed = await call<{
      ok: boolean;
      proposal: { id: string; summary: { byType: Record<string, number> } };
    }>({
      action: 'propose',
      workspace: 'w-src',
      title: 'import',
      commit: {
        baseRevision: 0,
        operationId: 'pr-src',
        operations: [upsert({})],
      },
    });
    expect(proposed.proposal.summary.byType).toEqual({ 'element.add': 1 });

    // Meanwhile a leased apply binds the same source under another id.
    await call({ action: 'lease', workspace: 'w-src', pageId: 'p1' });
    const direct = await call<{ ok: boolean; revision: number }>({
      action: 'agent',
      workspace: 'w-src',
      commit: {
        baseRevision: 0,
        operationId: 'ag-src',
        operations: [upsert({ id: 'n-other' })],
      },
    });
    expect(direct).toMatchObject({ ok: true, revision: 1 });

    const accepted = await call<{
      ok: boolean;
      code?: string;
      conflictingTargets?: string[];
    }>({
      action: 'accept',
      workspace: 'w-src',
      proposalId: proposed.proposal.id,
      operationId: 'acc-src',
    });
    expect(accepted).toMatchObject({ ok: false, code: 'conflict' });
    expect(accepted.conflictingTargets).toContain(
      'page/p1/source/nodes/netbox/device/core9',
    );

    const snapshot = await call<{
      revision: number;
      document: {
        pages: { nodes: { id: string; source?: { id: string } }[] }[];
      };
    }>({ action: 'snapshot', workspace: 'w-src' });
    expect(snapshot.revision).toBe(1);
    expect(
      snapshot.document.pages[0]!.nodes.filter((n) => n.source?.id === 'core9'),
    ).toHaveLength(1);
  }, 30_000);

  it('re-checks the 512 KiB batch limit after element.upsert normalization', async () => {
    await call({
      action: 'initialize',
      workspace: 'w-big',
      document: { title: 'Big', customNodes: [], pages: [page('p1', 'a')] },
    });
    // Bulk comes from many meta values, each at its 2000-character cap: one
    // giant label would now be refused by the display-text check (#277)
    // before the byte limit is ever measured.
    const fill = (chars: number) => {
      const meta: Record<string, string> = {};
      for (let i = 0; chars > 0; i++) {
        const n = Math.min(chars, 2000);
        meta[`k${i}`] = 'x'.repeat(n);
        chars -= n;
      }
      return meta;
    };
    const build = (metaChars: number, keyPad = 0) => [
      {
        type: 'element.upsert',
        pageId: 'p1',
        kind: 'nodes',
        source: { system: 'netbox', kind: 'device', id: 'huge' },
        element: {
          type: 'router',
          x: 1,
          y: 1,
          meta: { ...fill(metaChars), [`pad${'y'.repeat(keyPad)}`]: 'x' },
        },
      },
    ];
    const limit = 512 * 1024;
    const size = (ops: unknown) =>
      new TextEncoder().encode(JSON.stringify(ops)).byteLength;
    // Input sits exactly at the limit; the minted id pushes the stored
    // element.add over it (normalization adds ~22 bytes). Each extra meta
    // entry costs a few bytes of key syntax, so converge on the limit with
    // values, then land on it precisely with the last key's length (a few
    // characters, far under the 200-character key cap).
    let length = limit - size(build(0));
    while (size(build(length)) > limit) length -= size(build(length)) - limit;
    const operations = build(length, limit - size(build(length)));
    expect(size(operations)).toBe(limit);
    await expect(
      call({
        action: 'propose',
        workspace: 'w-big',
        title: 'huge',
        commit: { baseRevision: 0, operationId: 'pr-big', operations },
      }),
    ).rejects.toThrow(/512 KiB limit after element.upsert normalization/);
  }, 30_000);

  it('rejects a selective accept whose ops depend on unselected ones', async () => {
    const W = 'r2-dep';
    await call({
      action: 'initialize',
      workspace: W,
      document: { title: 'T', customNodes: [], pages: [page('p1', 'a')] },
    });
    const proposed = await call<{ proposal: { id: string } }>({
      action: 'propose',
      workspace: W,
      title: 'link two new nodes',
      commit: {
        baseRevision: 0,
        operationId: 'pr1',
        operations: [
          addNode('p1', 'n1'),
          addNode('p1', 'n2'),
          addLink('p1', 'l1', 'n1', 'n2'),
        ],
      },
    });
    // Accept only the link (index 2) — its endpoints are created by ops 0 and 1.
    const rejected = await call<{
      ok: boolean;
      code: string;
      missingDependencies: string[];
    }>({
      action: 'accept',
      workspace: W,
      proposalId: proposed.proposal.id,
      operationId: 'acc1',
      selectedOperationIndices: [2],
    });
    expect(rejected).toMatchObject({ ok: false, code: 'incoherent-subset' });
    expect([...rejected.missingDependencies].sort()).toEqual(['n1', 'n2']);
    // Nothing was applied.
    const snap = await call<{ revision: number }>({
      action: 'snapshot',
      workspace: W,
    });
    expect(snap.revision).toBe(0);
  }, 30_000);

  it('applies a coherent subset and keeps the remainder reviewable', async () => {
    const W = 'r2-partial';
    await call({
      action: 'initialize',
      workspace: W,
      document: { title: 'T', customNodes: [], pages: [page('p1', 'a')] },
    });
    const proposed = await call<{ proposal: { id: string } }>({
      action: 'propose',
      workspace: W,
      title: 'nodes then link',
      commit: {
        baseRevision: 0,
        operationId: 'pr1',
        operations: [
          addNode('p1', 'n1'),
          addNode('p1', 'n2'),
          addLink('p1', 'l1', 'n1', 'n2'),
        ],
      },
    });
    const pid = proposed.proposal.id;
    // Accept the two nodes; the link (index 2) stays behind.
    const partial = await call<{ ok: boolean; revision: number }>({
      action: 'accept',
      workspace: W,
      proposalId: pid,
      operationId: 'acc1',
      selectedOperationIndices: [0, 1],
    });
    expect(partial).toMatchObject({ ok: true, revision: 1 });

    const residual = await call<{
      status: string;
      baseRevision: number;
      operations: Array<{ type: string }>;
    }>({ action: 'proposal', workspace: W, proposalId: pid });
    expect(residual.status).toBe('partially-accepted');
    expect(residual.operations).toHaveLength(1);
    expect(residual.baseRevision).toBe(1); // rebased onto the accepted revision

    const mid = await call<{
      document: {
        pages: Array<{ nodes: Array<{ id: string }>; links: unknown[] }>;
      };
    }>({ action: 'snapshot', workspace: W });
    expect(mid.document.pages[0]!.nodes.map((n) => n.id).sort()).toEqual([
      'a',
      'n1',
      'n2',
    ]);
    expect(mid.document.pages[0]!.links).toHaveLength(0);

    // Accept the residual — the link now resolves against the new revision.
    const rest = await call<{ ok: boolean; revision: number }>({
      action: 'accept',
      workspace: W,
      proposalId: pid,
      operationId: 'acc2',
    });
    expect(rest).toMatchObject({ ok: true, revision: 2 });
    const done = await call<{ status: string }>({
      action: 'proposal',
      workspace: W,
      proposalId: pid,
    });
    expect(done.status).toBe('accepted');
    const final = await call<{
      document: { pages: Array<{ links: Array<{ id: string }> }> };
    }>({ action: 'snapshot', workspace: W });
    expect(final.document.pages[0]!.links.map((l) => l.id)).toEqual(['l1']);
  }, 30_000);

  it('is idempotent for a repeated selective accept (same operationId)', async () => {
    const W = 'r2-idem';
    await call({
      action: 'initialize',
      workspace: W,
      document: { title: 'T', customNodes: [], pages: [page('p1', 'a')] },
    });
    const proposed = await call<{ proposal: { id: string } }>({
      action: 'propose',
      workspace: W,
      title: 'two nodes',
      commit: {
        baseRevision: 0,
        operationId: 'pr1',
        operations: [addNode('p1', 'n1'), addNode('p1', 'n2')],
      },
    });
    const pid = proposed.proposal.id;
    const first = await call<{ ok: boolean; revision: number }>({
      action: 'accept',
      workspace: W,
      proposalId: pid,
      operationId: 'accX',
      selectedOperationIndices: [0],
    });
    expect(first).toMatchObject({ ok: true, revision: 1 });
    // Same operationId → cached result, no second application.
    const repeat = await call<{ ok: boolean; revision: number }>({
      action: 'accept',
      workspace: W,
      proposalId: pid,
      operationId: 'accX',
      selectedOperationIndices: [0],
    });
    expect(repeat).toMatchObject({ ok: true, revision: 1 });
    const snap = await call<{ revision: number }>({
      action: 'snapshot',
      workspace: W,
    });
    expect(snap.revision).toBe(1);
    const prop = await call<{ operations: unknown[] }>({
      action: 'proposal',
      workspace: W,
      proposalId: pid,
    });
    expect(prop.operations).toHaveLength(1); // residual n2, not doubled
  }, 30_000);

  it('conflicts a subset overlapping an interleaved user revision', async () => {
    const W = 'r2-conflict';
    await call({
      action: 'initialize',
      workspace: W,
      document: {
        title: 'T',
        customNodes: [],
        pages: [
          {
            id: 'p1',
            name: 'p1',
            viewBox: '0 0 1050 700',
            nodes: [
              { id: 'a', type: 'ec', x: 10, y: 10, label: 'a' },
              { id: 'b', type: 'ec', x: 20, y: 20, label: 'b' },
            ],
            links: [],
            anchors: [],
            zones: [],
            flowPaths: [],
            policyMarkers: [],
          },
        ],
      },
    });
    const proposed = await call<{ proposal: { id: string } }>({
      action: 'propose',
      workspace: W,
      title: 'move a and b',
      commit: {
        baseRevision: 0,
        operationId: 'pr1',
        operations: [
          patch('p1', 'a', { x: 100 }),
          patch('p1', 'b', { x: 200 }),
        ],
      },
    });
    const pid = proposed.proposal.id;
    // Interleaved user edit to node 'a'.
    await call({
      action: 'user',
      workspace: W,
      commit: {
        baseRevision: 0,
        operationId: 'u1',
        operations: [patch('p1', 'a', { x: 5 })],
      },
    });
    // Accepting the 'a' patch (index 0) overlaps the user edit → conflict.
    const conflictSub = await call<{ ok: boolean; code: string }>({
      action: 'accept',
      workspace: W,
      proposalId: pid,
      operationId: 'accA',
      selectedOperationIndices: [0],
    });
    expect(conflictSub).toMatchObject({ ok: false, code: 'conflict' });
    // Accepting the disjoint 'b' patch (index 1) is unaffected.
    const okSub = await call<{ ok: boolean }>({
      action: 'accept',
      workspace: W,
      proposalId: pid,
      operationId: 'accB',
      selectedOperationIndices: [1],
    });
    expect(okSub).toMatchObject({ ok: true });
  }, 30_000);

  it('creates, lists, and restores a named checkpoint forward-only', async () => {
    const W = 'r3-restore';
    await call({
      action: 'initialize',
      workspace: W,
      document: { title: 'T', customNodes: [], pages: [page('p1', 'a')] },
    });
    // Snapshot at r0, then move node 'a' (r1).
    const cp = await call<{ id: string; revision: number; pageCount: number }>({
      action: 'checkpoint',
      workspace: W,
      name: 'before move',
    });
    expect(cp).toMatchObject({ revision: 0, pageCount: 1 });
    await call({
      action: 'user',
      workspace: W,
      commit: {
        baseRevision: 0,
        operationId: 'u1',
        operations: [patch('p1', 'a', { x: 999 })],
      },
    });
    const list = await call<Array<{ id: string; name: string }>>({
      action: 'checkpoints',
      workspace: W,
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: cp.id, name: 'before move' });

    // Restore → a NEW revision (r2) whose document matches the checkpoint.
    const restored = await call<{ ok: boolean; revision: number }>({
      action: 'restoreCheckpoint',
      workspace: W,
      checkpointId: cp.id,
      operationId: 'rc1',
    });
    expect(restored).toMatchObject({ ok: true, revision: 2 });
    const snap = await call<{
      revision: number;
      document: { pages: Array<{ nodes: Array<{ x: number }> }> };
    }>({ action: 'snapshot', workspace: W });
    expect(snap.revision).toBe(2);
    expect(snap.document.pages[0]!.nodes[0]!.x).toBe(10); // reverted from 999

    // History is not rewritten: the intervening r1 change still exists, and the
    // restore is attributed with source 'restore'.
    const changes = await call<{
      changes: Array<{ revision: number; source: string }>;
    }>({ action: 'changes', workspace: W, since: 0 });
    expect(changes.changes.map((c) => c.revision)).toEqual([1, 2]);
    expect(changes.changes[1]!.source).toBe('restore');

    // Idempotent: replaying the same restore operationId does not add a revision.
    const replay = await call<{ ok: boolean; revision: number }>({
      action: 'restoreCheckpoint',
      workspace: W,
      checkpointId: cp.id,
      operationId: 'rc1',
    });
    expect(replay).toMatchObject({ ok: true, revision: 2 });
  }, 30_000);

  it('enforces the checkpoint cap without silently evicting', async () => {
    const W = 'r3-cap';
    await call({
      action: 'initialize',
      workspace: W,
      document: { title: 'T', customNodes: [], pages: [page('p1', 'a')] },
    });
    const created: string[] = [];
    for (let i = 0; i < 12; i++) {
      const cp = await call<{ id: string }>({
        action: 'checkpoint',
        workspace: W,
        name: `cp ${i}`,
      });
      created.push(cp.id);
    }
    // The 13th is refused (no eviction of a named checkpoint).
    const over = await dispatch({
      action: 'checkpoint',
      workspace: W,
      name: 'cp 12',
    });
    expect(over.status).toBe(400);
    await expect(over.json()).resolves.toMatchObject({
      error: expect.stringContaining('limit'),
    });
    expect(
      (await call<unknown[]>({ action: 'checkpoints', workspace: W })).length,
    ).toBe(12);
    // Deleting one makes room again.
    await call({
      action: 'deleteCheckpoint',
      workspace: W,
      checkpointId: created[0],
    });
    const room = await call<{ id: string }>({
      action: 'checkpoint',
      workspace: W,
      name: 'cp fresh',
    });
    expect(room.id).toBeTruthy();
    expect(
      (await call<unknown[]>({ action: 'checkpoints', workspace: W })).length,
    ).toBe(12);
  }, 30_000);

  it('isolates a checkpoint copy from later edits (fork seed)', async () => {
    const W = 'r3-isolation';
    await call({
      action: 'initialize',
      workspace: W,
      document: { title: 'T', customNodes: [], pages: [page('p1', 'a')] },
    });
    const cp = await call<{ id: string }>({
      action: 'checkpoint',
      workspace: W,
      name: 'seed',
    });
    // Mutate the live workspace after the snapshot.
    await call({
      action: 'user',
      workspace: W,
      commit: {
        baseRevision: 0,
        operationId: 'u1',
        operations: [patch('p1', 'a', { x: 777 })],
      },
    });
    // The checkpoint document (what a fork seeds from) reflects the OLD state.
    const doc = await call<{
      pages: Array<{ nodes: Array<{ x: number }> }>;
    }>({ action: 'checkpointDoc', workspace: W, checkpointId: cp.id });
    expect(doc.pages[0]!.nodes[0]!.x).toBe(10);
  }, 30_000);

  it('lets an agent create a checkpoint (authority carve-out)', async () => {
    const W = 'r3-agent';
    await call({
      action: 'initialize',
      workspace: W,
      document: { title: 'T', customNodes: [], pages: [page('p1', 'a')] },
    });
    const cp = await call<{ id: string; name: string }>({
      action: 'checkpoint',
      workspace: W,
      name: 'agent snapshot',
      asAgent: true,
    });
    expect(cp).toMatchObject({ name: 'agent snapshot' });
    const list = await call<Array<{ createdBy: { kind: string } }>>({
      action: 'checkpoints',
      workspace: W,
    });
    expect(list[0]!.createdBy.kind).toBe('agent');
  }, 30_000);
});

describe('agent revision explainability (Initiative A)', () => {
  it('stamps guidance-consulted only when the agent actor carried it; accept copies from the proposal', async () => {
    const W = 'a4-explain';
    await call({
      action: 'initialize',
      workspace: W,
      document: { title: 'T', customNodes: [], pages: [page('p1', 'a')] },
    });
    await call({ action: 'lease', workspace: W, pageId: 'p1' });

    const guided = await call<{ ok: boolean; revision: number }>({
      action: 'agent',
      workspace: W,
      sessionId: 'sess-guided',
      guidanceConsultedBefore: true,
      commit: {
        baseRevision: 0,
        operationId: 'a-guided',
        operations: [patch('p1', 'a', { label: 'guided' })],
      },
    });
    expect(guided).toMatchObject({ ok: true, revision: 1 });

    const unguided = await call<{ ok: boolean; revision: number }>({
      action: 'agent',
      workspace: W,
      sessionId: 'sess-plain',
      commit: {
        baseRevision: 1,
        operationId: 'a-plain',
        operations: [patch('p1', 'a', { x: 20 })],
      },
    });
    expect(unguided).toMatchObject({ ok: true, revision: 2 });

    const omitted = await call<{ ok: boolean; revision: number }>({
      action: 'agent',
      workspace: W,
      commit: {
        baseRevision: 2,
        operationId: 'a-omit',
        operations: [patch('p1', 'a', { y: 20 })],
      },
    });
    expect(omitted).toMatchObject({ ok: true, revision: 3 });

    const proposed = await call<{
      ok: true;
      proposal: {
        id: string;
        createdBy: {
          sessionId?: string;
          guidanceConsultedBefore?: boolean;
        };
      };
    }>({
      action: 'propose',
      workspace: W,
      sessionId: 'sess-prop',
      guidanceConsultedBefore: true,
      title: 'Relabel',
      commit: {
        baseRevision: 3,
        operationId: 'pr-guided',
        operations: [patch('p1', 'a', { label: 'from proposal' })],
      },
    });
    expect(proposed.proposal.createdBy.sessionId).toBe('sess-prop');
    expect(proposed.proposal.createdBy.guidanceConsultedBefore).toBe(true);

    await call({
      action: 'accept',
      workspace: W,
      proposalId: proposed.proposal.id,
      operationId: 'acc-guided',
    });

    const log = await call<{
      changes: Array<{
        revision: number;
        source: string;
        sessionId?: string;
        guidanceConsultedBefore?: boolean;
      }>;
    }>({ action: 'changes', workspace: W, since: 0 });
    const byRev = Object.fromEntries(log.changes.map((c) => [c.revision, c]));

    expect(byRev[1]).toMatchObject({
      source: 'agent-lease',
      sessionId: 'sess-guided',
      guidanceConsultedBefore: true,
    });
    expect(byRev[2]).toMatchObject({
      source: 'agent-lease',
      sessionId: 'sess-plain',
    });
    expect(byRev[2]!.guidanceConsultedBefore).toBeUndefined();
    expect(byRev[3]!.sessionId).toBeUndefined();
    expect(byRev[3]!.guidanceConsultedBefore).toBeUndefined();
    expect(byRev[4]).toMatchObject({
      source: 'proposal',
      sessionId: 'sess-prop',
      guidanceConsultedBefore: true,
    });
  }, 30_000);
});

describe('attributed conflicts and same-author supersede (issue #269)', () => {
  interface Conflict {
    target: string;
    revision: number;
    operationId: string;
    proposalId?: string;
    author?: { kind: string; id: string };
    operationType: string;
    value?: unknown;
  }
  interface Outcome {
    ok: boolean;
    code?: string;
    revision: number;
    rebased?: boolean;
    message?: string;
    conflictingTargets?: string[];
    conflicts?: Conflict[];
    superseded?: string[];
  }
  interface Stored {
    id: string;
    status: string;
    conflictingTargets?: string[];
    conflicts?: Conflict[];
    supersede?: boolean;
    superseded?: string[];
  }
  const fields = (label: string, sublabel: string) => ({
    label,
    sublabel,
    meta: { role: label.toLowerCase() },
  });
  const sixTargets = [
    'page/p1/element/nodes/a/field/label',
    'page/p1/element/nodes/a/field/meta',
    'page/p1/element/nodes/a/field/sublabel',
    'page/p1/element/nodes/b/field/label',
    'page/p1/element/nodes/b/field/meta',
    'page/p1/element/nodes/b/field/sublabel',
  ];

  /** Proposal A by `agentId` rewrites a and b (base r0) and is accepted at
   * r1; proposal B by agent "x" (base r0) rewrites the same fields. */
  async function selfCollision(
    W: string,
    agentId: string,
    bOps: unknown[] = [
      patch('p1', 'a', fields('A2', 'edge-2')),
      patch('p1', 'b', fields('B2', 'edge-2')),
    ],
    bExtra: Record<string, unknown> = {},
  ) {
    await call({
      action: 'initialize',
      workspace: W,
      document: {
        title: 'T',
        customNodes: [],
        pages: [
          {
            id: 'p1',
            name: 'p1',
            viewBox: '0 0 1050 700',
            nodes: [
              { id: 'a', type: 'ec', x: 10, y: 10, label: 'a' },
              { id: 'b', type: 'ec', x: 20, y: 20, label: 'b' },
            ],
            links: [],
            anchors: [],
            zones: [],
            flowPaths: [],
            policyMarkers: [],
          },
        ],
      },
    });
    const a = await call<{ proposal: { id: string } }>({
      action: 'propose',
      workspace: W,
      agentId,
      title: 'first pass',
      commit: {
        baseRevision: 0,
        operationId: `${W}-prA`,
        operations: [
          patch('p1', 'a', fields('A1', 'edge-1')),
          patch('p1', 'b', fields('B1', 'edge-1')),
        ],
      },
    });
    const acceptedA = await call<Outcome>({
      action: 'accept',
      workspace: W,
      proposalId: a.proposal.id,
      operationId: `ui_accept_${W}-A`,
    });
    expect(acceptedA).toMatchObject({ ok: true, revision: 1 });
    const b = await call<{ proposal: Stored }>({
      action: 'propose',
      workspace: W,
      agentId: 'x',
      title: 'second pass',
      commit: {
        baseRevision: 0,
        operationId: `${W}-prB`,
        operations: bOps,
        ...bExtra,
      },
    });
    return { aId: a.proposal.id, b: b.proposal };
  }

  it('attributes every conflicting target to the accept of the earlier proposal', async () => {
    const W = 'r269-attr';
    const { aId, b } = await selfCollision(W, 'x');
    // Stamped at submission with the same attribution the accept returns.
    expect(b.status).toBe('conflicted');
    expect(b.conflictingTargets).toEqual(sixTargets);
    expect(b.conflicts).toHaveLength(6);
    const accepted = await call<Outcome>({
      action: 'accept',
      workspace: W,
      proposalId: b.id,
      operationId: `ui_accept_${W}-B`,
    });
    expect(accepted).toMatchObject({
      ok: false,
      code: 'conflict',
      revision: 1,
      message: 'proposal overlaps changes committed after its base revision',
    });
    expect(accepted.conflictingTargets).toEqual(sixTargets);
    expect(accepted.conflicts!.map((c) => c.target)).toEqual(sixTargets);
    for (const conflict of accepted.conflicts!)
      expect(conflict).toMatchObject({
        revision: 1,
        operationId: `ui_accept_${W}-A`,
        proposalId: aId,
        author: { kind: 'agent', id: 'x' },
        operationType: 'element.patch',
      });
    const byTarget = Object.fromEntries(
      accepted.conflicts!.map((c) => [c.target, c]),
    );
    expect(byTarget['page/p1/element/nodes/a/field/label']!.value).toBe('A1');
    expect(byTarget['page/p1/element/nodes/b/field/meta']!.value).toEqual({
      role: 'b1',
    });
    // The stored proposal carries the attribution for listings/get.
    const stored = await call<Stored>({
      action: 'proposal',
      workspace: W,
      proposalId: b.id,
    });
    expect(stored.status).toBe('conflicted');
    expect(stored.conflicts).toEqual(accepted.conflicts);
    // The accepted proposal's revision records its content author.
    const log = await call<{
      changes: Array<{
        revision: number;
        source: string;
        proposalId?: string;
        author?: { kind: string; id: string };
        actor: { kind: string };
      }>;
    }>({ action: 'changes', workspace: W, since: 0 });
    expect(log.changes[0]).toMatchObject({
      revision: 1,
      source: 'proposal',
      proposalId: aId,
      actor: { kind: 'user' },
      author: { kind: 'agent', id: 'x' },
    });
  }, 30_000);

  it("supersede on accept rebases over the same author's own accepted writes", async () => {
    const W = 'r269-super';
    const { b } = await selfCollision(W, 'x');
    const accepted = await call<Outcome>({
      action: 'accept',
      workspace: W,
      proposalId: b.id,
      operationId: `ui_accept_${W}-B`,
      supersede: true,
    });
    expect(accepted).toMatchObject({ ok: true, revision: 2, rebased: true });
    expect(accepted.superseded).toEqual(sixTargets);
    const snapshot = await call<{
      revision: number;
      document: {
        pages: Array<{
          nodes: Array<{
            id: string;
            label: string;
            sublabel: string;
            meta: { role: string };
          }>;
        }>;
      };
    }>({ action: 'snapshot', workspace: W });
    expect(snapshot.revision).toBe(2);
    expect(snapshot.document.pages[0]!.nodes).toMatchObject([
      { id: 'a', label: 'A2', sublabel: 'edge-2', meta: { role: 'a2' } },
      { id: 'b', label: 'B2', sublabel: 'edge-2', meta: { role: 'b2' } },
    ]);
    const stored = await call<Stored>({
      action: 'proposal',
      workspace: W,
      proposalId: b.id,
    });
    expect(stored.status).toBe('accepted');
    expect(stored.superseded).toEqual(sixTargets);
    expect(stored.conflicts).toBeUndefined();
    expect(stored.conflictingTargets).toBeUndefined();
  }, 30_000);

  it('refuses supersede when the earlier proposal was by another author', async () => {
    const W = 'r269-other';
    const { aId, b } = await selfCollision(W, 'y');
    const accepted = await call<Outcome>({
      action: 'accept',
      workspace: W,
      proposalId: b.id,
      operationId: `ui_accept_${W}-B`,
      supersede: true,
    });
    expect(accepted).toMatchObject({ ok: false, code: 'conflict' });
    expect(accepted.conflictingTargets).toEqual(sixTargets);
    for (const conflict of accepted.conflicts!)
      expect(conflict).toMatchObject({
        proposalId: aId,
        author: { kind: 'agent', id: 'y' },
      });
    const snapshot = await call<{ revision: number }>({
      action: 'snapshot',
      workspace: W,
    });
    expect(snapshot.revision).toBe(1);
  }, 30_000);

  it("refuses the owner's supersede of what an agent wrote", async () => {
    // The in-app assistant is theirs (agent-api.test.ts); this one is not.
    const W = 'r269-owner';
    await selfCollision(W, 'x');
    const saved = await call<Outcome>({
      action: 'user',
      workspace: W,
      commit: {
        baseRevision: 0,
        operationId: `${W}-u`,
        operations: [patch('p1', 'a', { label: 'mine' })],
        supersede: true,
      },
    });
    expect(saved).toMatchObject({ ok: false, code: 'conflict' });
  });

  it('refuses supersede when the owner edited one of the fields directly', async () => {
    const W = 'r269-user';
    const { b } = await selfCollision(W, 'x');
    await call({
      action: 'user',
      workspace: W,
      commit: {
        baseRevision: 1,
        operationId: `${W}-u`,
        operations: [patch('p1', 'a', { label: 'owner wrote this' })],
      },
    });
    const accepted = await call<Outcome>({
      action: 'accept',
      workspace: W,
      proposalId: b.id,
      operationId: `ui_accept_${W}-B`,
      supersede: true,
    });
    expect(accepted).toMatchObject({ ok: false, code: 'conflict' });
    const byTarget = Object.fromEntries(
      accepted.conflicts!.map((c) => [c.target, c]),
    );
    expect(byTarget['page/p1/element/nodes/a/field/label']).toMatchObject({
      revision: 2,
      operationId: `${W}-u`,
      author: { kind: 'user' },
      value: 'owner wrote this',
    });
    expect(
      byTarget['page/p1/element/nodes/a/field/label']!.proposalId,
    ).toBeUndefined();
    expect(byTarget['page/p1/element/nodes/b/field/label']).toMatchObject({
      revision: 1,
      author: { kind: 'agent', id: 'x' },
    });
  }, 30_000);

  it('does not list a field the later proposal sets to the already-committed value', async () => {
    const W = 'r269-same';
    const { b } = await selfCollision(W, 'x', [
      // a.sublabel keeps A's value; everything else differs.
      patch('p1', 'a', fields('A2', 'edge-1')),
      patch('p1', 'b', fields('B2', 'edge-2')),
    ]);
    expect(b.status).toBe('conflicted');
    const accepted = await call<Outcome>({
      action: 'accept',
      workspace: W,
      proposalId: b.id,
      operationId: `ui_accept_${W}-B`,
    });
    expect(accepted).toMatchObject({ ok: false, code: 'conflict' });
    expect(accepted.conflictingTargets).toEqual(
      sixTargets.filter((t) => t !== 'page/p1/element/nodes/a/field/sublabel'),
    );
    expect(accepted.conflicts!.map((c) => c.target)).toEqual(
      accepted.conflictingTargets,
    );
  }, 30_000);

  it('a proposal submitted with supersede is pending and its plain accept rebases', async () => {
    const W = 'r269-propose';
    const { b } = await selfCollision(W, 'x', undefined, { supersede: true });
    expect(b.status).toBe('pending');
    expect(b.supersede).toBe(true);
    expect(b.superseded).toEqual(sixTargets);
    expect(b.conflicts).toBeUndefined();
    const accepted = await call<Outcome>({
      action: 'accept',
      workspace: W,
      proposalId: b.id,
      operationId: `ui_accept_${W}-B`,
    });
    expect(accepted).toMatchObject({ ok: true, revision: 2, rebased: true });
    expect(accepted.superseded).toEqual(sixTargets);
  }, 30_000);

  it("never supersedes a collision with the author's own removal", async () => {
    const W = 'r269-remove';
    await call({
      action: 'initialize',
      workspace: W,
      document: { title: 'T', customNodes: [], pages: [page('p1', 'a')] },
    });
    await call({ action: 'lease', workspace: W, pageId: 'p1' });
    const removed = await call<Outcome>({
      action: 'agent',
      workspace: W,
      agentId: 'x',
      commit: {
        baseRevision: 0,
        operationId: `${W}-rm`,
        operations: [
          {
            type: 'element.remove',
            pageId: 'p1',
            kind: 'nodes',
            elementId: 'a',
          },
        ],
      },
    });
    expect(removed).toMatchObject({ ok: true, revision: 1 });
    // The same agent's leased edit of the removed element, with supersede.
    const edit = await call<Outcome>({
      action: 'agent',
      workspace: W,
      agentId: 'x',
      commit: {
        baseRevision: 0,
        operationId: `${W}-edit`,
        operations: [patch('p1', 'a', { label: 'ghost' })],
        supersede: true,
      },
    });
    expect(edit).toMatchObject({ ok: false, code: 'conflict' });
    expect(edit.conflicts).toEqual([
      {
        target: 'page/p1/element/nodes/a/field/label',
        revision: 1,
        operationId: `${W}-rm`,
        author: { kind: 'agent', id: 'x' },
        operationType: 'element.remove',
      },
    ]);
  }, 30_000);
});

describe('display text limits are enforced at submit time (issue #277)', () => {
  const W = 'w-text-limits';
  const LABEL = 200;
  let seq = 0;
  const opId = () => `${W}-${++seq}`;

  type WritePath = 'propose' | 'agent' | 'user';
  const request = (path: WritePath, operations: unknown[]) => ({
    action: path,
    workspace: W,
    title: 'Overlong text',
    commit: { baseRevision: 0, operationId: opId(), operations },
  });
  /** Every write path the coordinator exposes, keyed by how a test names it. */
  const submit = (path: WritePath, operations: unknown[]) =>
    call(request(path, operations));
  /** The coordinator's thrown message, decoded from the harness's 400 body. */
  const refusal = async (path: WritePath, operations: unknown[]) => {
    const response = await dispatch(request(path, operations));
    expect(response.status).toBe(400);
    return ((await response.json()) as { error: string }).error;
  };

  const cases: Array<{ name: string; op: unknown; message: string }> = [
    {
      name: 'element.add label',
      op: {
        type: 'element.add',
        pageId: 'p1',
        kind: 'nodes',
        element: {
          id: 'c1',
          type: 'callout',
          x: 1,
          y: 1,
          label: 'L'.repeat(LABEL + 1),
        },
      },
      message: 'operations[0] element "c1" label exceeds 200 characters',
    },
    {
      name: 'element.patch label',
      op: patch('p1', 'a', { label: 'L'.repeat(LABEL + 1) }),
      message: 'operations[0] element "a" label exceeds 200 characters',
    },
    {
      name: 'element.upsert label',
      op: {
        type: 'element.upsert',
        pageId: 'p1',
        kind: 'nodes',
        source: { system: 'netbox', kind: 'device', id: 'core1' },
        element: {
          id: 'core1',
          type: 'router',
          x: 1,
          y: 1,
          label: 'L'.repeat(LABEL + 1),
        },
      },
      message: 'operations[0] element "core1" label exceeds 200 characters',
    },
    {
      name: 'page.patch name',
      op: {
        type: 'page.patch',
        pageId: 'p1',
        patch: { set: { name: 'N'.repeat(201) } },
      },
      message: 'operations[0] page "p1" name exceeds 200 characters',
    },
    {
      name: 'meta value',
      op: patch('p1', 'a', { meta: { serial: 'M'.repeat(2001) } }),
      message: 'operations[0] element "a" meta.serial exceeds 2000 characters',
    },
  ];
  const documentCase = {
    op: { type: 'document.patch', patch: { set: { title: 'T'.repeat(161) } } },
    message: 'operations[0] document title exceeds 160 characters',
  };

  it('refuses the whole batch on propose, leased apply and the browser commit path, naming the field', async () => {
    await call({
      action: 'initialize',
      workspace: W,
      document: { title: 'Text', customNodes: [], pages: [page('p1', 'a')] },
    });
    await call({ action: 'lease', workspace: W, pageId: 'p1' });

    for (const { op, message } of cases) {
      // A valid sibling op first proves the batch is refused as a whole.
      const batch = [op, patch('p1', 'a', { x: 99 })];
      expect(await refusal('propose', batch)).toBe(message);
      expect(await refusal('agent', batch)).toBe(message);
      expect(await refusal('user', batch)).toBe(message);
    }
    // document.patch is outside a page lease's scope, so the leased path is
    // not its route; the proposal and browser paths still refuse it.
    expect(await refusal('propose', [documentCase.op])).toBe(
      documentCase.message,
    );
    expect(await refusal('user', [documentCase.op])).toBe(documentCase.message);

    // Nothing was stored: no revision advanced and no proposal exists.
    const snapshot = await call<{
      revision: number;
      document: {
        title: string;
        pages: Array<{ nodes: Array<{ x: number }> }>;
      };
    }>({ action: 'snapshot', workspace: W });
    expect(snapshot.revision).toBe(0);
    expect(snapshot.document.pages[0]!.nodes[0]!.x).toBe(10);
    const changes = await call<{ changes: unknown[] }>({
      action: 'changes',
      workspace: W,
      since: 0,
    });
    expect(changes.changes).toHaveLength(0);
  }, 30_000);

  it('accepts text exactly at the cap on every path', async () => {
    const atCap = patch('p1', 'a', { label: 'L'.repeat(LABEL) });
    const proposed = await submit('propose', [atCap]);
    expect(proposed).toMatchObject({
      ok: true,
      proposal: { status: 'pending' },
    });
    const leased = await submit('agent', [atCap]);
    expect(leased).toMatchObject({ ok: true, revision: 1 });
    const snapshot = await call<{
      document: { pages: Array<{ nodes: Array<{ label: string }> }> };
    }>({ action: 'snapshot', workspace: W });
    expect(snapshot.document.pages[0]!.nodes[0]!.label).toHaveLength(LABEL);
  }, 30_000);
});

describe('assistant turns', () => {
  type Commit = {
    ok: boolean;
    revision: number;
    code?: string;
    message?: string;
  };
  type Checkpoint = { id: string; revision: number; assistant?: true };

  async function start(workspace: string) {
    await call({
      action: 'initialize',
      workspace,
      document: {
        title: 'Turns',
        customNodes: [],
        pages: [page('p1', 'a'), page('p2', 'b')],
      },
    });
  }

  const turn = (
    workspace: string,
    n: number,
    baseRevision: number,
    operations: unknown[],
    extra: Record<string, unknown> = {},
  ) =>
    call<Commit>({
      action: 'turn',
      workspace,
      checkpointId: `cp_${n}`,
      commit: { operationId: `chat_${n}`, baseRevision, operations, ...extra },
    });

  it('commits a two-page turn as one revision, without a page lease', async () => {
    const workspace = 'turn-two-pages';
    await start(workspace);
    const operations = [
      patch('p1', 'a', { label: 'A2' }),
      patch('p2', 'b', { label: 'B2' }),
    ];
    const first = await turn(workspace, 1, 0, operations);
    expect(first).toMatchObject({ ok: true, revision: 1 });
    // A retry of the same turn is the same revision.
    expect(await turn(workspace, 1, 0, operations)).toEqual(first);

    const changes = await call<{
      revision: number;
      changes: { source: string; actor: { id: string } }[];
    }>({ action: 'changes', workspace, since: 0 });
    expect(changes.revision).toBe(1);
    expect(changes.changes).toHaveLength(1);
    expect(changes.changes[0]).toMatchObject({
      source: 'in-ui-agent',
      actor: { id: '42:in-ui-assistant' },
    });
  });

  it('keeps the state before each of the last three turns, outside the checkpoint limit', async () => {
    const workspace = 'turn-checkpoints';
    await start(workspace);
    for (let i = 0; i < 12; i++)
      await call({ action: 'checkpoint', workspace, name: `Mine ${i}` });
    for (let n = 1; n <= 5; n++) {
      const result = await turn(workspace, n, n - 1, [
        patch('p1', 'a', { label: `turn ${n}` }),
      ]);
      expect(result).toMatchObject({ ok: true, revision: n });
    }
    const all = await call<Checkpoint[]>({ action: 'checkpoints', workspace });
    expect(all.filter((c) => !c.assistant)).toHaveLength(12);
    expect(
      all
        .filter((c) => c.assistant)
        .map((c) => [c.id, c.revision])
        .sort(),
    ).toEqual([
      ['cp_3', 2],
      ['cp_4', 3],
      ['cp_5', 4],
    ]);
    // It restores to what was there before that turn.
    await call({
      action: 'restoreCheckpoint',
      workspace,
      checkpointId: 'cp_4',
      operationId: 'undo-4',
    });
    const restored = await call<{
      document: { pages: { nodes: { label: string }[] }[] };
    }>({ action: 'snapshot', workspace });
    expect(restored.document.pages[0]!.nodes[0]!.label).toBe('turn 3');
  });

  it('refuses a stale turn without a trace, and keeps it as a proposal', async () => {
    const workspace = 'turn-conflict';
    await start(workspace);
    await call({
      action: 'user',
      workspace,
      commit: {
        operationId: 'mine',
        baseRevision: 0,
        operations: [patch('p1', 'a', { label: 'Mine' })],
      },
    });
    const operations = [patch('p1', 'a', { label: 'Theirs' })];
    const result = await turn(workspace, 1, 0, operations);
    expect(result).toMatchObject({ ok: false, code: 'conflict', revision: 1 });
    expect(
      await call<Checkpoint[]>({ action: 'checkpoints', workspace }),
    ).toEqual([]);

    const proposed = await call<{
      ok: boolean;
      proposal: { status: string };
    }>({
      action: 'proposeTurn',
      workspace,
      commit: { operationId: 'chat_1_proposal', baseRevision: 0, operations },
    });
    expect(proposed).toMatchObject({
      ok: true,
      proposal: { status: 'conflicted' },
    });
    const after = await call<{
      document: { pages: { nodes: { label: string }[] }[] };
    }>({ action: 'snapshot', workspace });
    expect(after.document.pages[0]!.nodes[0]!.label).toBe('Mine');
  });

  it('never supersedes, and a remote agent cannot supersede it', async () => {
    const workspace = 'turn-supersede';
    await start(workspace);
    await expect(
      turn(workspace, 1, 0, [patch('p1', 'a', { label: 'x' })], {
        supersede: true,
      }),
    ).rejects.toThrow('never supersede');
    await expect(
      call({
        action: 'turn',
        asUser: true,
        workspace,
        checkpointId: 'cp',
        commit: {
          operationId: 'as-user',
          baseRevision: 0,
          operations: [patch('p1', 'a', { label: 'x' })],
        },
      }),
    ).rejects.toThrow('require an agent actor');

    await turn(workspace, 2, 0, [patch('p1', 'a', { label: 'Assistant' })]);
    await call({ action: 'lease', workspace, pageId: 'p1' });
    const remote = await call<Commit>({
      action: 'agent',
      workspace,
      commit: {
        operationId: 'remote',
        baseRevision: 0,
        supersede: true,
        operations: [patch('p1', 'a', { label: 'Remote' })],
      },
    });
    expect(remote).toMatchObject({ ok: false, code: 'conflict' });
  });
});
