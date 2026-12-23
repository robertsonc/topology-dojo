import { test, expect, type Page } from '@playwright/test';
import type { TopologyDocument } from '../src/pages/model.js';
import type { CommitRequest } from '../src/workspace/model.js';
import { applyOperations } from '../src/workspace/operations.js';

/** Another editor changes a node while this editor is renaming the document.
 * Hold the canonical read until the test edits the live canvas again. */
async function delayedMerge(page: Page, loseFirstRead: boolean) {
  const id = 'w_rebase';
  const commits: CommitRequest[] = [];
  let document: TopologyDocument;
  let revision = 0;
  let reads = 0;
  let readStarted!: () => void;
  const waiting = new Promise<void>((resolve) => {
    readStarted = resolve;
  });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (value: unknown) => route.fulfill({ json: value });
    const snapshot = () => ({ id, revision, document, lease: null });
    if (path === '/api/me') return json({ login: 'tester' });
    if (path === '/api/workspaces' && request.method() === 'POST') {
      document = request.postDataJSON().document;
      return json(snapshot());
    }
    if (path === '/api/workspaces') return json([]);
    if (path === '/api/workspaces/' + id) {
      const number = ++reads;
      const response = structuredClone(snapshot());
      if (number === 1) {
        readStarted();
        await hold;
        if (loseFirstRead) return route.abort();
      }
      return json(response);
    }
    if (path.endsWith('/operations')) {
      const commit = request.postDataJSON() as CommitRequest;
      commits.push(commit);
      if (commits.length === 1) {
        document.pages[0]!.nodes[0]!.label = 'CloudEdit';
        revision++;
      }
      if (
        commits.filter((c) => c.operationId === commit.operationId).length === 1
      ) {
        document = applyOperations(document, commit.operations);
        revision++;
      }
      return json({
        ok: true,
        revision,
        rebased: revision === 2,
        summary: {},
      });
    }
    if (path.endsWith('/manifest'))
      return json({ id, revision, pages: [], lease: null });
    if (path.endsWith('/changes')) return json({ revision, changes: [] });
    if (path.endsWith('/proposals') || path.endsWith('/checkpoints'))
      return json([]);
    return route.fulfill({ status: 404, json: { error: 'unknown path' } });
  });
  page.on('dialog', (dialog) => void dialog.accept());
  // Each test gets a fresh browser context already. A single navigation
  // also keeps the test independent of how reload recovery is implemented.
  await page.goto('/');
  await page.locator('#workspaceChip').click();
  await page.locator('#wsHandoff').click();
  await expect(page.locator('#workspaceLabel')).toContainText('r0');
  await page.keyboard.press('Escape');
  await page.locator('#docTitle').fill('First edit');
  await waiting;
  return {
    commits,
    release,
    advance() {
      document.title = 'Newer server revision';
      revision++;
    },
  };
}

test('a rebase shows the remote node and queues only edits made during the read (#304)', async ({
  page,
}) => {
  const { commits, release } = await delayedMerge(page, false);
  await page.locator('#docTitle').fill('Newer edit');
  release();
  await expect(page.locator('#workspaceLabel')).toContainText('r3');
  await expect(page.locator('#docTitle')).toHaveValue('Newer edit');
  await expect(page.locator('#page-canvas')).toContainText('CloudEdit');
  expect(commits).toHaveLength(2);
  expect(commits[1]).toMatchObject({
    baseRevision: 2,
    operations: [
      { type: 'document.patch', patch: { set: { title: 'Newer edit' } } },
    ],
  });
});

test('a failed canonical read keeps the pending id and retries the original save (#304)', async ({
  page,
}) => {
  const { commits, release } = await delayedMerge(page, true);
  release();
  await expect(page.locator('#workspaceChip')).toHaveClass(/conflict/);
  await expect(page.locator('#docTitle')).toHaveValue('First edit');
  await page.locator('#workspaceChip').click();
  await page.locator('#wsSync').click();
  await expect(page.locator('#workspaceLabel')).toContainText('r2');
  await expect(page.locator('#page-canvas')).toContainText('CloudEdit');
  expect(commits).toHaveLength(2);
  expect(commits[1]).toEqual(commits[0]);
});

test('a delayed merged response cannot undo a newer explicit server reload (#304)', async ({
  page,
}) => {
  const { advance, release } = await delayedMerge(page, false);
  advance();
  await page.locator('#workspaceChip').click();
  await page.locator('#wsReload').click();
  await expect(page.locator('#docTitle')).toHaveValue('Newer server revision');
  const lateResponse = page.waitForResponse('**/api/workspaces/w_rebase');
  release();
  await (await lateResponse).finished();
  // Give the resolved read and any resulting repaint a turn on the page.
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
  await expect(page.locator('#workspaceLabel')).toContainText('r3');
  await expect(page.locator('#docTitle')).toHaveValue('Newer server revision');
});
