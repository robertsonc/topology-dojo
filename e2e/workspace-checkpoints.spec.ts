import { test, expect, type Page } from '@playwright/test';
import { menuCommand } from './helpers.js';
import { sampleDocument } from '../src/pages/model.js';

interface Checkpoint {
  id: string;
  name: string;
  createdBy: { kind: string; id: string };
  createdAt: string;
  revision: number;
  pageCount: number;
}

/**
 * Two cloud diagrams with checkpoints. `hold()` makes the next history read
 * (`/changes`) wait until the function it returns is called, which is how a
 * slow refresh is reproduced (issue #370); `holdSave()` does the same for the
 * next checkpoint save.
 */
async function hosted(page: Page) {
  const rows = ['Branch 0', 'Branch 1'].map((title, index) => ({
    id: 'w_' + index,
    document: { ...sampleDocument(), title },
    revision: 0,
    archived: false,
    lease: null,
    checkpoints: [] as Checkpoint[],
  }));
  const saves: { workspace: string; name: string }[] = [];
  let historyReads = 0;
  let historyWaiting = false;
  const gate = () => {
    let release = () => {};
    const open = new Promise<void>((resolve) => (release = resolve));
    return { open, release };
  };
  let history: ReturnType<typeof gate> | null = null;
  let save: ReturnType<typeof gate> | null = null;
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const json = (value: unknown) => route.fulfill({ json: value });
      if (path === '/api/me') return json({ login: 'tester' });
      if (path === '/api/workspaces')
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
      const row = rows.find((r) => r.id === path.split('/')[3]);
      if (row) {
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
          if (held) historyWaiting = true;
          await held?.open;
          if (held) historyWaiting = false;
          historyReads++;
          return json({ revision: row.revision, changes: [] });
        }
        if (path.endsWith('/checkpoints')) {
          if (request.method() !== 'POST') return json(row.checkpoints);
          const { name } = request.postDataJSON() as { name: string };
          saves.push({ workspace: row.id, name });
          const held = save;
          save = null;
          await held?.open;
          const checkpoint = {
            id: 'cp_' + saves.length,
            name,
            createdBy: { kind: 'user', id: 'tester' },
            createdAt: new Date(0).toISOString(),
            revision: row.revision,
            pageCount: row.document.pages.length,
          };
          row.checkpoints.push(checkpoint);
          return json(checkpoint);
        }
        if (path.endsWith('/proposals')) return json([]);
        if (path.endsWith(row.id)) return json(row);
      }
      return route.fulfill({ status: 404, json: { error: 'unexpected path' } });
    },
  );
  await page.goto('/');
  await expect(page.locator('#workspaceChip')).toBeVisible();
  readCounts.set(page, () => historyReads);
  return {
    saves,
    /** Whether a history read is being held right now. */
    historyWaiting: () => historyWaiting,
    hold: () => (history = gate()).release,
    holdSave: () => (save = gate()).release,
  };
}

const readCounts = new WeakMap<Page, () => number>();
const historyReadsOf = (page: Page) => readCounts.get(page)!();

async function openDiagram(page: Page, title: string) {
  await menuCommand(page, 'file.diagrams');
  const row = page
    .getByRole('article')
    .filter({ has: page.getByText(title, { exact: true }) });
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('#docTitle')).toHaveValue(title);
  await expect(page.locator('#workspaceLabel')).toHaveText('Cloud · r0');
  // Opening reads the history too: let that finish, so that the next read
  // is the one the test asks for.
  await expect(async () => {
    const reads = historyReadsOf(page);
    expect(reads).toBeGreaterThan(0);
    await page.waitForTimeout(250);
    expect(historyReadsOf(page)).toBe(reads);
  }).toPass();
}

const nameField = (page: Page) =>
  page.getByRole('textbox', { name: 'Checkpoint name' });
const caret = (page: Page) =>
  nameField(page).evaluate((field: HTMLInputElement) => [
    field.selectionStart,
    field.selectionEnd,
  ]);

/**
 * Marks the name field as it is now, and returns a wait for the panel to have
 * been rendered again: that puts a new field, without the mark, in its place.
 */
async function rendersAgain(page: Page) {
  await nameField(page).evaluate((field) => (field.dataset.before = '1'));
  return () =>
    expect(page.locator('#wsCheckpointName:not([data-before])')).toBeVisible();
}

test('a name typed while history loads survives the refresh, caret and all', async ({
  page,
}) => {
  const api = await hosted(page);
  await openDiagram(page, 'Branch 0');

  const release = api.hold();
  await page.locator('#workspaceChip').click();
  const field = nameField(page);
  await field.click();
  await page.keyboard.type('Keep this checkpoint name');
  // Put the caret inside the text, where a rebuilt field would not leave it.
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  await expect(field).toHaveValue('Keep this checkpoint name');
  await expect.poll(api.historyWaiting).toBe(true);

  const rendered = await rendersAgain(page);
  release();
  await expect.poll(api.historyWaiting).toBe(false);
  await rendered();
  await expect(field).toHaveValue('Keep this checkpoint name');
  await expect(field).toBeFocused();
  expect(await caret(page)).toEqual([20, 20]);

  // Typing goes on where it was.
  await page.keyboard.type('d');
  await expect(field).toHaveValue('Keep this checkpointd name');
});

test('a name typed after history has loaded survives a later refresh, and saves once', async ({
  page,
}) => {
  const api = await hosted(page);
  await openDiagram(page, 'Branch 0');
  const release = api.hold();
  await page.locator('#workspaceChip').click();
  const field = nameField(page);
  let rendered = await rendersAgain(page);
  release();
  await rendered(); // the history read of opening the panel is shown

  await field.fill('Before the change window');
  // Refresh the panel again with the name in the field.
  rendered = await rendersAgain(page);
  await page.locator('#wsSync').click();
  await rendered();
  await expect(field).toHaveValue('Before the change window');

  // Saving twice in a row sends one checkpoint, with the exact name.
  const finishSave = api.holdSave();
  const saveButton = page.locator('#wsCheckpointCreate');
  await saveButton.click();
  await expect(saveButton).toBeDisabled();
  await saveButton.click({ force: true });
  finishSave();
  await expect(page.locator('.ws-checkpoint')).toHaveCount(1);
  await expect(page.locator('.ws-checkpoint .ws-v')).toHaveText(
    'Before the change window',
  );
  expect(api.saves).toEqual([
    { workspace: 'w_0', name: 'Before the change window' },
  ]);
  // The saved name is not left in the field to be saved a second time.
  await expect(field).toHaveValue('');
  await expect(saveButton).toBeEnabled();
});

test('an unsaved name does not follow the owner to another diagram', async ({
  page,
}) => {
  const api = await hosted(page);
  await openDiagram(page, 'Branch 0');
  await page.locator('#workspaceChip').click();
  await nameField(page).fill('Only for branch 0');
  await expect(nameField(page)).toHaveValue('Only for branch 0');

  await page.locator('#wsLibrary').click();
  const row = page
    .getByRole('article')
    .filter({ has: page.getByText('Branch 1', { exact: true }) });
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('#docTitle')).toHaveValue('Branch 1');
  if (!(await nameField(page).isVisible()))
    await page.locator('#workspaceChip').click();
  await expect(nameField(page)).toHaveValue('');
  expect(api.saves).toEqual([]);
});
