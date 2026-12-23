import { describe, expect, it } from 'vitest';
import { blankPage, type TopologyDocument } from '../pages/model.js';
import type { CommitRequest } from './model.js';
import {
  captureCanvas,
  grantPageAfterSync,
  reconcileCanvas,
  recoverSentTarget,
} from './reconcile.js';

function fixture(): TopologyDocument {
  const page = blankPage('Branch');
  page.nodes.push({ id: 'a', type: 'ec', x: 40, y: 40, label: 'A' });
  return { title: 'WAN', customNodes: [], pages: [page] };
}

describe('reconciling a browser commit (#304)', () => {
  it('uses the merged snapshot when the canvas has not changed since sending', () => {
    const sent = fixture();
    const canonical = structuredClone(sent);
    canonical.pages[0]!.nodes[0]!.y = 90;
    expect(reconcileCanvas(sent, structuredClone(sent), canonical)).toEqual(
      canonical,
    );
  });

  it('restores only the submitted batch and preserves newer gestures on another field', () => {
    const original = fixture();
    const request: CommitRequest = {
      operationId: 'pending',
      baseRevision: 2,
      operations: [
        { type: 'document.patch', patch: { set: { title: 'Sent' } } },
      ],
    };
    const sent = recoverSentTarget(original, 2, request)!;
    expect(sent.title).toBe('Sent');
    expect(original.title).toBe('WAN');
    const live = structuredClone(sent);
    live.pages[0]!.nodes[0]!.x = 60;
    const canonical = structuredClone(sent);
    canonical.pages[0]!.nodes[0]!.y = 90;
    const result = reconcileCanvas(sent, live, canonical);
    expect(result?.pages[0]!.nodes[0]).toMatchObject({ x: 60, y: 90 });
    expect(canonical.pages[0]!.nodes[0]!.x).toBe(40);
    expect(live.pages[0]!.nodes[0]!.y).toBe(40);
    expect(recoverSentTarget(canonical, 3, request)).toBeNull();
  });

  it('pauses for a concurrent edit or removal of the same field without damaging either copy', () => {
    const sent = fixture();
    const live = structuredClone(sent);
    live.pages[0]!.nodes[0]!.x = 120;
    const canonical = structuredClone(sent);
    canonical.pages[0]!.nodes[0]!.x = 300;
    expect(reconcileCanvas(sent, live, canonical)).toBeNull();
    canonical.pages[0]!.nodes = [];
    expect(reconcileCanvas(sent, live, canonical)).toBeNull();
    expect(live.pages[0]!.nodes[0]!.x).toBe(120);
    expect(canonical.pages[0]!.nodes).toEqual([]);
  });
});

describe('workspace actions in flight', () => {
  it('discards a delayed reload, acceptance or restore after the canvas or session changes', () => {
    const original = fixture();
    const workspace: { revision: number; pending: CommitRequest | null } = {
      revision: 1,
      pending: null,
    };
    let current = workspace;
    const unchanged = captureCanvas(
      workspace,
      () => current === workspace,
      () => original,
    );
    expect(unchanged()).toBe(true);
    original.pages[0]!.nodes[0]!.y += 5;
    expect(unchanged()).toBe(false);
    const stable = captureCanvas(
      workspace,
      () => current === workspace,
      () => original,
    );
    current = { ...workspace };
    expect(stable()).toBe(false);
    current = workspace;
    workspace.pending = {
      baseRevision: 1,
      operationId: 'next',
      operations: [],
    };
    expect(stable()).toBe(false);
    workspace.pending = null;
    workspace.revision++;
    expect(stable()).toBe(false);
  });

  it('grants the clicked page only after successful sync in the same workspace and page', async () => {
    let page: string | null = 'p1';
    const grants: string[] = [];
    const grant = async (pageId: string) => grants.push(pageId);
    for (const next of ['p2', null]) {
      page = 'p1';
      const attempt = grantPageAfterSync(
        () => page,
        async () => true,
        grant,
      );
      page = next;
      expect(await attempt).toBe(false);
    }
    page = 'p1';
    expect(
      await grantPageAfterSync(
        () => page,
        async () => false,
        grant,
      ),
    ).toBe(false);
    expect(grants).toEqual([]);
    expect(
      await grantPageAfterSync(
        () => page,
        async () => true,
        grant,
      ),
    ).toBe(true);
    expect(grants).toEqual(['p1']);
  });
});
