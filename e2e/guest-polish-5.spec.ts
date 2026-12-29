import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  bootEditor,
  clickNode,
  inspectorSection,
  menuCommand,
  savedDocument,
  savedElement,
  statusCount,
} from './helpers.js';

/**
 * What the QA pass of December 29 found: another page's problems on the page
 * on show, a deep chain arranged into a pile, and a web link that could not be
 * taken off again.
 */

const node = (id: string, x: number, y: number) => ({
  id,
  type: 'router',
  x,
  y,
  label: id,
});
const line = (from: string, to: string) => ({
  id: `${from}-${to}`,
  type: 'line',
  from,
  to,
});

async function openDocument(page: Page, document: object): Promise<void> {
  await bootEditor(page);
  await page.evaluate(
    (json) => localStorage.setItem('topology-dojo:doc', json),
    JSON.stringify(document),
  );
  await page.reload();
}

const badges = (page: Page): Promise<string[]> =>
  page
    .locator('#overlay [data-badge-id]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-badge-id')!));
const chip = (page: Page, name: string): Locator =>
  page.locator('[data-page] .frame-sel', { hasText: name });

test.describe('problems belong to the page on show', () => {
  test.beforeEach(async ({ page }) => {
    await openDocument(page, {
      title: 'Two pages',
      pages: [
        {
          id: 'p1',
          name: 'Clean',
          nodes: [node('a', 300, 200), node('b', 600, 400)],
          links: [line('a', 'b')],
        },
        {
          id: 'p2',
          name: 'Stray',
          nodes: [
            node('c', 300, 200),
            node('d', 600, 400),
            node('orphan', 800, 150),
          ],
          links: [line('c', 'd')],
        },
      ],
    });
    await expect.poll(() => statusCount(page, 'nodes')).toBe(2);
  });

  test('when it is chosen, by its chip or by key', async ({ page }) => {
    const count = page.locator('#prob-count');
    const clean = async (): Promise<void> => {
      await expect(count).toHaveText('0');
      expect(await badges(page)).toEqual([]);
    };
    const stray = async (): Promise<void> => {
      await expect(count).toHaveText('1');
      expect(await badges(page)).toEqual(['orphan']);
    };
    await clean();
    await chip(page, 'Stray').click();
    await stray();
    await chip(page, 'Clean').click();
    await clean();
    await page.keyboard.press('ArrowRight');
    await stray();
    await page.keyboard.press('ArrowLeft');
    await clean();
    await page.reload();
    await clean();

    // Every page's problems can be listed, but only this page has badges.
    await page.locator('#problems-toggle').click();
    await page.locator('#prob-scope').selectOption('all');
    await expect(count).toHaveText('1');
    expect(await badges(page)).toEqual([]);
  });

  test('when a page before it goes', async ({ page }) => {
    await chip(page, 'Stray').click();
    page.once('dialog', (dialog) => void dialog.accept());
    await page.locator('[data-page="0"] [data-del]').click();
    await expect(page.locator('[data-page]')).toHaveCount(1);
    await expect(page.locator('#prob-count')).toHaveText('1');
    expect(await badges(page)).toEqual(['orphan']);
    await expect(page.locator('#prob-hidden-note')).not.toContainText('other');
  });

  test('and one that was hidden stays hidden when pages move or come back', async ({
    page,
  }) => {
    const count = page.locator('#prob-count');
    await chip(page, 'Stray').click();
    await page.locator('#problems-toggle').click();
    await page.locator('.prob-hide').click();
    await expect(count).toHaveText('0');

    // Deleted and brought back: the page before it, then the page itself.
    for (const at of [0, 1]) {
      page.once('dialog', (dialog) => void dialog.accept());
      await page.locator(`[data-page="${at}"] [data-del]`).click();
      await expect(page.locator('[data-page]')).toHaveCount(1);
      await page.locator('#undoDel').click();
      await chip(page, 'Stray').click();
      await expect(page.locator('#prob-hidden-note')).toContainText('1 hidden');
      await expect(count).toHaveText('0');
    }

    await page
      .locator('[data-page="1"]')
      .dragTo(page.locator('[data-page="0"]'));
    await expect(page.locator('[data-page="0"]')).toContainText('Stray');
    await page.reload();
    await expect(page.locator('#prob-hidden-note')).toContainText('hidden');
    await chip(page, 'Stray').click();
    await expect(count).toHaveText('0');
    expect(await badges(page)).toEqual([]);
  });

  test('a choice to hide one, saved before pages were known by id, holds', async ({
    page,
  }) => {
    await chip(page, 'Stray').click();
    await page.locator('#problems-toggle').click();
    await page.locator('.prob-hide').click();
    await page.evaluate(() => {
      const key = 'tds-problems-hidden';
      const [now] = JSON.parse(localStorage.getItem(key)!) as string[];
      const before = now!.replace(/^page#"p2"/, 'page[1] "Stray"');
      if (before === now) throw new Error(`not the key expected: ${now}`);
      localStorage.setItem(key, JSON.stringify([before]));
    });
    await page.reload();
    await chip(page, 'Stray').click();
    await expect(page.locator('#prob-count')).toHaveText('0');
    await expect(page.locator('#prob-hidden-note')).toContainText('1 hidden');
  });

  test('and one that was hidden says nothing about another document', async ({
    page,
  }) => {
    // Page ids repeat: every CSV and Mermaid import calls its page p1.
    const file = (title: string, name: string) => ({
      name: 'topology.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          title,
          customNodes: [],
          pages: [
            {
              id: 'p1',
              name,
              nodes: [
                node('a', 300, 200),
                node('b', 600, 400),
                node('fw', 800, 150),
              ],
              links: [line('a', 'b')],
            },
          ],
        }),
      ),
    });
    page.on('dialog', (dialog) => void dialog.accept());
    const count = page.locator('#prob-count');
    const input = page.locator('input[type=file]').first();
    const title = page.locator('#docTitle');
    await input.setInputFiles(file('Imported CSV', 'Imported data'));
    await expect(title).toHaveValue('Imported CSV');
    await page.locator('#problems-toggle').click();
    await page.locator('.prob-hide').click();
    await expect(count).toHaveText('0');

    // The same document again: still hidden. Another one: its problem shows.
    await input.setInputFiles(file('Imported CSV', 'Imported data'));
    await expect(page.locator('#prob-hidden-note')).toContainText('1 hidden');
    await input.setInputFiles(file('Imported Mermaid', 'Imported flowchart'));
    await expect(title).toHaveValue('Imported Mermaid');
    await expect(count).toHaveText('1');
    expect(await badges(page)).toEqual(['fw']);
  });
});

test('a deep chain is arranged one below the other, and taken back in one step', async ({
  page,
}) => {
  const ids = Array.from({ length: 20 }, (_, i) => `n${i}`);
  await openDocument(page, {
    title: 'Chain',
    pages: [
      {
        id: 'p1',
        name: 'Chain',
        viewBox: '0 0 1100 400',
        nodes: ids.map((id, i) =>
          node(id, 80 + (i % 10) * 104, i < 10 ? 100 : 280),
        ),
        links: ids.slice(1).map((id, i) => line(ids[i]!, id)),
      },
    ],
  });
  await expect.poll(() => statusCount(page, 'nodes')).toBe(20);
  const count = page.locator('#prob-count');
  await expect(count).toHaveText('0');

  await menuCommand(page, 'arrange.layout.hierarchical');
  await expect(count).toHaveText('0');
  const arranged = (await savedDocument(page)).pages[0]!;
  const ys = arranged.nodes.map((n) => n.y as number);
  expect(ys).toEqual([...ys].sort((a, b) => a - b));
  expect(new Set(ys).size).toBe(20);
  const [, , , height] = String(arranged.viewBox).split(' ').map(Number);
  expect(height).toBeGreaterThan(ys.at(-1)!);

  await page.keyboard.press('ControlOrMeta+z');
  await expect
    .poll(async () => (await savedDocument(page)).pages[0]!.viewBox)
    .toBe('0 0 1100 400');
  expect((await savedElement(page, 'nodes', 'n19')).y).toBe(280);
});

test('a web link that is cleared is gone, and no problem is left', async ({
  page,
}) => {
  await bootEditor(page);
  const problem = page.locator('#problems .prob', {
    hasText: 'not an http(s) URL',
  });
  await page.locator('#problems-toggle').click();
  await clickNode(page, 'fw');
  await inspectorSection(page, 'Data');
  const kind = page.locator('#inspector [data-link-kind]');
  const href = page.locator('#inspector [data-key="href"]');
  const wrong = async (): Promise<void> => {
    await kind.selectOption('web');
    await href.fill('ftp://example.invalid/fw');
    await href.press('Enter');
    await expect(problem).toHaveCount(1);
  };
  const gone = async (): Promise<void> => {
    await expect(problem).toHaveCount(0);
    expect(await savedElement(page, 'nodes', 'fw')).not.toHaveProperty('href');
  };

  await wrong();
  await kind.selectOption({ label: 'None' });
  await gone();

  await wrong();
  await href.fill('');
  await href.press('Enter');
  await gone();
});
