import { test, expect, type Page } from '@playwright/test';
import { menuCommand } from './helpers.js';
import { sampleDocument, type TopologyDocument } from '../src/pages/model.js';
import { applyOperations } from '../src/workspace/operations.js';
import type { CommitRequest } from '../src/workspace/model.js';

async function hosted(page: Page) {
  const writes: string[] = [];
  const create = (id: string, document: TopologyDocument) => ({
    id,
    document,
    revision: 0,
    archived: false,
    lease: null,
  });
  const rows = Array.from({ length: 22 }, (_, index) =>
    create('w_' + index, { ...sampleDocument(), title: 'Branch ' + index }),
  );
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const json = (value: unknown) => route.fulfill({ json: value });
      if (request.method() !== 'GET') writes.push(path);
      if (path === '/api/me') return json({ login: 'tester' });
      if (path === '/api/topology/example')
        return json({ ...sampleDocument(), title: 'Shared snapshot' });
      if (path === '/api/workspaces') {
        if (request.method() === 'POST') {
          const { document } = request.postDataJSON() as {
            document: TopologyDocument;
          };
          const row = create('w_' + rows.length, document);
          rows.push(row);
          return json(row);
        }
        return json(
          rows.map(({ id, document, revision, archived }, index) => ({
            id,
            title: document.title,
            pages: document.pages.length,
            archived,
            revision,
            migrated: true,
            updatedAt: new Date(1000 * index).toISOString(),
            thumbnail: '56,32|',
          })),
        );
      }
      const row = rows.find((r) => r.id === path.split('/')[3]);
      if (row) {
        if (path.endsWith('/manifest'))
          return json({
            id: row.id,
            revision: row.revision,
            pages: [],
            lease: null,
          });
        if (path.endsWith('/changes'))
          return json({ revision: row.revision, changes: [] });
        if (path.endsWith('/operations')) {
          const requestBody = request.postDataJSON() as CommitRequest;
          row.document = applyOperations(row.document, requestBody.operations);
          row.revision++;
          return json({
            ok: true,
            revision: row.revision,
            rebased: false,
            summary: {},
          });
        }
        if (path.endsWith('/archive')) {
          row.archived = request.postDataJSON().archived;
          return json({ archived: row.archived });
        }
        if (path.endsWith(row.id)) return json(row);
        if (path.endsWith('/checkpoints') || path.endsWith('/proposals'))
          return json([]);
      }
      return route.fulfill({ status: 404, json: { error: 'unexpected path' } });
    },
  );
  await page.goto('/');
  await expect(page.locator('#workspaceChip')).toBeVisible();
  return { rows, writes };
}

test('a signed-in local draft needs consent once and stays editable without a lease', async ({
  page,
}) => {
  const { rows, writes } = await hosted(page);
  await page.locator('#tHelp').click();
  await expect(
    page
      .locator('.help-row')
      .filter({ has: page.getByText('Ctrl/Cmd+S', { exact: true }) })
      .locator('.help-what'),
  ).toHaveText('Save to cloud');
  await page.keyboard.press('Escape');
  const key = 'Control+s';
  const label = page.locator('#workspaceLabel');
  page.once('dialog', (dialog) => void dialog.dismiss());
  await page.keyboard.press(key);
  await expect(label).toHaveText('Local only');
  expect(writes).toEqual([]);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.keyboard.press(key);
  await expect(label).toHaveText('Cloud · r0');
  await page.locator('#docTitle').fill('Kansas City');
  await page.locator('#docTitle').press('Enter');
  await page.keyboard.press(key);
  await expect(label).toHaveText('Cloud · r1');
  expect(rows.at(-1)?.document.title).toBe('Kansas City');
  const download = page.waitForEvent('download');
  await menuCommand(page, 'file.download');
  expect((await download).suggestedFilename()).toMatch(/\.json$/);
  expect(writes).toEqual([
    '/api/workspaces',
    '/api/workspaces/w_22/operations',
  ]);
});

test('new and save as use separate cloud IDs and leave a blank diagram blank', async ({
  page,
}) => {
  const { rows, writes } = await hosted(page);
  page.once('dialog', (dialog) => void dialog.accept('New fabric'));
  await menuCommand(page, 'file.newCloud');
  await expect(page.locator('#docTitle')).toHaveValue('New fabric');
  expect(rows.at(-1)?.document.pages[0]?.nodes).toHaveLength(0);
  page.once('dialog', (dialog) => void dialog.accept('Second fabric'));
  await menuCommand(page, 'file.saveAs');
  await expect(page.locator('#docTitle')).toHaveValue('Second fabric');
  expect(rows.slice(-2).map((r) => [r.id, r.document.title])).toEqual([
    ['w_22', 'New fabric'],
    ['w_23', 'Second fabric'],
  ]);
  expect(writes).toEqual(['/api/workspaces', '/api/workspaces']);
});

test('search past 20 and recover the displaced local canvas after reload', async ({
  page,
}) => {
  const { writes } = await hosted(page);
  const title = page.locator('#docTitle');
  await title.fill('Unsynced design');
  await menuCommand(page, 'file.diagrams');
  const list = page.locator('.my-diagrams');
  await expect(list.locator('article')).toHaveCount(20);
  await expect(list.locator('article').first()).toContainText('Branch 21');
  await list.getByRole('searchbox').fill('Branch 0');
  await list.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(title).toHaveValue('Branch 0');
  await page.reload();
  await expect(page.locator('#workspaceLabel')).toHaveText('Cloud · r0');
  await page.locator('#workspaceChip').click();
  await page.locator('#wsLibrary').click();
  await list.locator('select').selectOption('local');
  await list.getByRole('button', { name: 'Restore draft' }).click();
  await expect(title).toHaveValue('Unsynced design');
  await expect(page.locator('#workspaceLabel')).toHaveText('Local only');
  await page.reload();
  await expect(title).toHaveValue('Unsynced design');
  expect(writes).toEqual([]);
});

test('an unwritable browser draft cancels the switch', async ({ page }) => {
  await hosted(page);
  await page.locator('#docTitle').fill('Keep this');
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith('topology-dojo:recovery:'))
        throw new DOMException('Full', 'QuotaExceededError');
      write.call(this, key, value);
    };
  });
  await menuCommand(page, 'file.diagrams');
  const list = page.locator('.my-diagrams');
  await list.getByRole('button', { name: 'Open', exact: true }).first().click();
  await expect(list.getByRole('status')).toContainText(
    'protect this browser draft',
  );
  await expect(page.locator('#docTitle')).toHaveValue('Keep this');
  await expect(page.locator('#workspaceLabel')).toHaveText('Local only');
});

test('a public snapshot cannot restore or update the parked workspace', async ({
  page,
}) => {
  const { writes } = await hosted(page);
  page.once('dialog', (dialog) => void dialog.accept('Parked design'));
  await menuCommand(page, 'file.newCloud');
  await expect(page.locator('#docTitle')).toHaveValue('Parked design');
  await page.goto('/v/example');
  await expect(page.locator('#docTitle')).toHaveValue('Shared snapshot');
  await expect(page.locator('#workspaceLabel')).toHaveText('Local only');
  await page.locator('#tHelp').click();
  await expect(
    page
      .locator('.help-row')
      .filter({ has: page.getByText('Ctrl/Cmd+S', { exact: true }) })
      .locator('.help-what'),
  ).toHaveText('Download as JSON');
  await page.keyboard.press('Escape');
  await page.locator('#docTitle').fill('Private changes to snapshot');
  await expect(page.locator('#saved')).toContainText('shared copy');
  await page.reload();
  await expect(page.locator('#docTitle')).toHaveValue(
    'Private changes to snapshot',
  );
  await expect(page.locator('#workspaceLabel')).toHaveText('Local only');
  expect(writes).toEqual(['/api/workspaces']);
});

test('rename, duplicate, archive and restore without replacing the canvas', async ({
  page,
}) => {
  const { rows } = await hosted(page);
  const title = await page.locator('#docTitle').inputValue();
  await menuCommand(page, 'file.diagrams');
  const list = page.locator('.my-diagrams');
  const card = (name: string) =>
    list
      .locator('article')
      .filter({ has: page.getByText(name, { exact: true }) });
  page.once('dialog', (dialog) => void dialog.accept('Design A'));
  await card('Branch 21').getByRole('button', { name: 'Rename' }).click();
  await expect(card('Design A')).toContainText('r1');
  page.once('dialog', (dialog) => void dialog.accept('Design B'));
  await card('Design A').getByRole('button', { name: 'Duplicate' }).click();
  await card('Design B').getByRole('button', { name: 'Archive' }).click();
  await expect(card('Design B')).toHaveCount(0);
  await list.locator('select').selectOption('archived');
  await card('Design B').getByRole('button', { name: 'Restore' }).click();
  await expect(list.getByRole('status')).toContainText('No archived diagrams');
  await list.locator('select').selectOption('recent');
  await expect(card('Design B')).toHaveCount(1);
  await expect(page.locator('#docTitle')).toHaveValue(title);
  expect(rows.at(-1)?.archived).toBe(false);
  expect(rows.at(-1)?.document.pages).toEqual(rows.at(-2)?.document.pages);
});
