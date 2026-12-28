import { test, expect, type Page } from '@playwright/test';
import type { TopologyDocument } from '../src/pages/model.js';
import type { CommitRequest } from '../src/workspace/model.js';
import { applyOperations } from '../src/workspace/operations.js';
import { readAutosave } from './helpers.js';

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
  const lateResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/workspaces/w_rebase',
  );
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

/** Fail the first tab's operation until the editor has fully unloaded.
 * Keep the same browser context, including its localStorage and IndexedDB. */
async function pendingSave(page: Page, local?: Page) {
  const context = page.context();
  const id = 'w_pending';
  let document: TopologyDocument;
  let revision = 0;
  let offline = true;
  const attempts: CommitRequest[] = [];
  const accepted: CommitRequest[] = [];
  await context.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (value: unknown) => route.fulfill({ json: value });
    const snapshot = () => ({ id, revision, document, lease: null });
    if (path === '/api/me') return json({ login: 'tester' });
    if (path === '/api/workspaces' && request.method() === 'POST') {
      document = request.postDataJSON().document;
      return json(snapshot());
    }
    if (path === '/api/workspaces/' + id) return json(snapshot());
    if (path.endsWith('/operations')) {
      const batch = request.postDataJSON() as CommitRequest;
      attempts.push(batch);
      if (offline) return route.abort();
      accepted.push(batch);
      document = applyOperations(document, batch.operations);
      return json({
        ok: true,
        revision: ++revision,
        rebased: false,
        summary: {},
      });
    }
    if (path.endsWith('/manifest'))
      return json({ id, revision, pages: [], lease: null });
    if (path.endsWith('/changes')) return json({ revision, changes: [] });
    return json([]);
  });

  for (const tab of local ? [page, local] : [page]) {
    await tab.goto('/');
    await expect(tab.locator('#workspaceChip')).toBeVisible();
  }
  page.once('dialog', (dialog) => void dialog.accept());
  await page.keyboard.press('Control+s');
  await expect(page.locator('#workspaceLabel')).toContainText('r0');
  await page.locator('#docTitle').fill('Pending cloud edit');
  await expect(page.locator('#workspaceChip')).toHaveClass(/conflict/);
  expect(attempts.length).toBeGreaterThan(0);
  return {
    original: attempts[0],
    accepted,
    async reopen() {
      await page.goto('about:blank');
      offline = false;
      await page.goto('/');
      await expect(page.locator('#workspaceChip')).toBeVisible();
    },
  };
}

test('reopening a pending save never uploads another tab’s local draft', async ({
  page,
  context,
}) => {
  // Both tabs start local. Only the first one agrees to cloud storage.
  const local = await context.newPage();
  const { reopen, accepted } = await pendingSave(page, local);

  // The autosave belongs to the second tab, but the first tab unloads last.
  await local.locator('#docTitle').fill('Private draft');
  await expect
    .poll(async () => (await readAutosave(local))?.title)
    .toBe('Private draft');
  await local.close();
  await reopen();
  await expect(page.locator('#docTitle')).toHaveValue('Private draft');
  await page.locator('#docTitle').fill('Still private');
  await page.locator('#docTitle').press('Enter');
  await expect
    .poll(async () => (await readAutosave(page))?.title)
    .toBe('Still private');
  await expect(page.locator('#workspaceLabel')).toHaveText('Local only');
  let consent = '';
  page.once('dialog', (dialog) => {
    consent = dialog.message();
    void dialog.dismiss();
  });
  await page.keyboard.press('Control+s');
  expect(consent).toContain('Save this diagram');
  await page.locator('#workspaceChip').click();
  await page.locator('#wsLibrary').click();
  const list = page.locator('.my-diagrams');
  await list.locator('select').selectOption('local');
  await list
    .locator('article')
    .filter({ hasText: 'Pending cloud edit' })
    .getByRole('button', { name: 'Restore draft' })
    .click();
  await expect(page.locator('#docTitle')).toHaveValue('Pending cloud edit');
  await expect(page.locator('#workspaceLabel')).toHaveText('Local only');
  expect(accepted).toEqual([]);
});

test('reopening the same tab’s pending save replays its ID and preserves later edits', async ({
  page,
}) => {
  const { original, reopen, accepted } = await pendingSave(page);
  await page.locator('#docTitle').fill('Later edit');
  await expect
    .poll(async () => (await readAutosave(page))?.title)
    .toBe('Later edit');
  await reopen();
  await expect(page.locator('#workspaceLabel')).toHaveText('Cloud · r2');
  await expect(page.locator('#docTitle')).toHaveValue('Later edit');
  expect(accepted).toHaveLength(2);
  expect(accepted[0]).toEqual(original);
  expect(accepted[1]).toMatchObject({
    baseRevision: 1,
    operations: [
      { type: 'document.patch', patch: { set: { title: 'Later edit' } } },
    ],
  });
});
