import { test, expect, type Page } from '@playwright/test';
import { menuCommand } from './helpers.js';
import { sampleDocument } from '../src/pages/model.js';

interface Accept {
  proposal: string;
  selectedOperationIndices?: number[];
}

/**
 * One cloud diagram with a pending proposal of three operations. `hold()`
 * makes the next history read (`/changes`) wait until the function it returns
 * is called, which is how a refresh arriving late is reproduced (issue #371).
 * An accept takes the chosen operations out of the proposal and leaves the
 * rest under the same id, as the coordinator does.
 */
async function hosted(page: Page) {
  const row = {
    id: 'w_0',
    document: { ...sampleDocument(), title: 'Branch 0' },
    revision: 0,
    archived: false,
    lease: null,
  };
  let lines = ['Rename the core', 'Delete the firewall', 'Add a branch'];
  const accepts: Accept[] = [];
  let historyReads = 0;
  let history: { open: Promise<void>; release: () => void } | null = null;
  const proposals = () =>
    lines.length
      ? [
          {
            id: 'p_1',
            title: 'Tidy the core',
            baseRevision: 0,
            createdAt: new Date(0).toISOString(),
            updatedAt: new Date(0).toISOString(),
            createdBy: { kind: 'agent', id: 'agent' },
            status: 'pending',
            operations: lines.map((line) => ({
              type: 'document.patch',
              patch: { set: { description: line } },
            })),
            summary: {
              count: lines.length,
              byType: { 'document.patch': lines.length },
              affectedPageIds: [],
              affectedElementIds: [],
              descriptions: lines,
            },
          },
        ]
      : [];
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const json = (value: unknown) => route.fulfill({ json: value });
      if (path === '/api/me') return json({ login: 'tester' });
      if (path === '/api/workspaces')
        return json([
          {
            id: row.id,
            title: row.document.title,
            pages: row.document.pages.length,
            archived: false,
            revision: row.revision,
            migrated: true,
            updatedAt: new Date(0).toISOString(),
            thumbnail: '56,32|',
          },
        ]);
      if (path.split('/')[3] !== row.id)
        return route.fulfill({ status: 404, json: { error: 'unexpected' } });
      if (path.endsWith('/manifest'))
        return json({
          id: row.id,
          revision: row.revision,
          pages: [],
          lease: null,
        });
      if (path.endsWith('/changes')) {
        const held = history;
        history = null;
        await held?.open;
        historyReads++;
        return json({ revision: row.revision, changes: [] });
      }
      if (path.endsWith('/accept')) {
        const body = request.postDataJSON() as Omit<Accept, 'proposal'>;
        accepts.push({
          proposal: path.split('/')[5]!,
          ...(body.selectedOperationIndices
            ? { selectedOperationIndices: body.selectedOperationIndices }
            : {}),
        });
        const taken = body.selectedOperationIndices;
        lines = taken ? lines.filter((_, i) => !taken.includes(i)) : [];
        row.revision++;
        return json({
          ok: true,
          revision: row.revision,
          rebased: false,
          summary: {},
        });
      }
      if (path.endsWith('/proposals')) return json(proposals());
      if (path.endsWith('/checkpoints')) return json([]);
      if (path.endsWith(row.id)) return json(row);
      return route.fulfill({ status: 404, json: { error: 'unexpected' } });
    },
  );
  await page.goto('/');
  await expect(page.locator('#workspaceChip')).toBeVisible();

  await menuCommand(page, 'file.diagrams');
  await page
    .getByRole('article')
    .filter({ has: page.getByText('Branch 0', { exact: true }) })
    .getByRole('button', { name: 'Open', exact: true })
    .click();
  // "Cloud · r0" until the proposal is read, then "Cloud · 1 proposal".
  await expect(page.locator('#workspaceLabel')).toHaveText(/^Cloud · /);
  // Opening reads the history too: let that finish, so that the next read
  // is the one the test asks for.
  await expect(async () => {
    const reads = historyReads;
    expect(reads).toBeGreaterThan(0);
    await page.waitForTimeout(250);
    expect(historyReads).toBe(reads);
  }).toPass();

  return {
    accepts,
    hold: () => {
      let release = () => {};
      const open = new Promise<void>((resolve) => (release = resolve));
      history = { open, release };
      return release;
    },
  };
}

const operation = (page: Page, index: number) =>
  page.locator(`.ws-op-check[data-op-index="${index}"]`);

/**
 * Marks the checkboxes as they are now, and returns a wait for the panel to
 * have been rendered again: that puts new ones, without the mark, in place.
 */
async function rendersAgain(page: Page) {
  await page
    .locator('.ws-op-check')
    .evaluateAll((checks: HTMLElement[]) =>
      checks.forEach((check) => (check.dataset.before = '1')),
    );
  return () =>
    expect(
      page.locator('.ws-op-check:not([data-before])').first(),
    ).toBeVisible();
}

test('an operation unticked while history loads stays out of what is accepted', async ({
  page,
}) => {
  const api = await hosted(page);
  const release = api.hold();
  await page.locator('#workspaceChip').click();
  await expect(page.locator('.ws-op-check')).toHaveCount(3);

  // By keyboard, so that focus is on the box when the panel renders again.
  await operation(page, 1).focus();
  await page.keyboard.press('Space');
  await expect(operation(page, 1)).not.toBeChecked();

  const rendered = await rendersAgain(page);
  release();
  await rendered();
  await expect(operation(page, 0)).toBeChecked();
  await expect(operation(page, 1)).not.toBeChecked();
  await expect(operation(page, 2)).toBeChecked();
  await expect(operation(page, 1)).toBeFocused();

  await page.locator('.ws-accept-selected').click();
  await expect
    .poll(() => api.accepts)
    .toEqual([{ proposal: 'p_1', selectedOperationIndices: [0, 2] }]);

  // What is left comes back under the same id as a new list of one: the
  // choice made in the old list is not carried to it.
  await expect(page.locator('.ws-op-check')).toHaveCount(1);
  await expect(page.locator('.ws-op-jump')).toHaveText('Delete the firewall');
  await expect(operation(page, 0)).toBeChecked();
});

test('a choice survives a refresh that the owner asks for', async ({
  page,
}) => {
  const api = await hosted(page);
  await page.locator('#workspaceChip').click();
  await expect(page.locator('.ws-op-check')).toHaveCount(3);
  await operation(page, 0).uncheck();
  await operation(page, 2).uncheck();

  const rendered = await rendersAgain(page);
  await page.locator('#wsSync').click();
  await rendered();
  await expect(operation(page, 0)).not.toBeChecked();
  await expect(operation(page, 1)).toBeChecked();
  await expect(operation(page, 2)).not.toBeChecked();

  await page.locator('.ws-accept-selected').click();
  await expect
    .poll(() => api.accepts)
    .toEqual([{ proposal: 'p_1', selectedOperationIndices: [1] }]);
});
