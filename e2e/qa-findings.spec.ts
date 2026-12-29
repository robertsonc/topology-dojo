import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import {
  bootEditor,
  clickNode,
  inspectorTab,
  menuCommand,
  newFromTemplate,
  nodeBox,
  savedDocument,
  statusText,
} from './helpers.js';

/** Small findings of the browser QA pass, each named by its case. */
const node = (id: string, x: number, y: number, more: object = {}): object => ({
  id,
  type: 'router',
  x,
  y,
  label: id.toUpperCase(),
  ...more,
});

async function open(
  page: Page,
  content: object,
  more: object[] = [],
): Promise<void> {
  await bootEditor(page);
  await page.evaluate(
    (json) => localStorage.setItem('topology-dojo:doc', json),
    JSON.stringify({
      title: 'QA',
      customNodes: [],
      pages: [
        {
          id: 'p1',
          name: 'One',
          viewBox: '0 0 1050 700',
          links: [],
          anchors: [],
          zones: [],
          flowPaths: [],
          policyMarkers: [],
          ...content,
        },
        ...more,
      ],
    }),
  );
  await page.reload();
  await expect(page.locator('#docTitle')).toHaveValue('QA');
}
const first = async (page: Page) => (await savedDocument(page)).pages[0]!;

test('A10: a value that is no colour is marked, and the last one stays', async ({
  page,
}) => {
  await open(page, { nodes: [node('nqa1', 400, 300, { color: '#ff8800' })] });
  await clickNode(page, 'nqa1');
  const button = page.getByRole('button', { name: /^Color: / });
  await button.click();
  const hex = page.locator('.colour-pop:not([hidden]) input.hex');
  const colour = async () => (await first(page)).nodes[0]!.color;

  await hex.fill('#12zz');
  await expect(hex).toHaveAttribute('aria-invalid', 'true');
  await expect(
    page.locator('.colour-pop:not([hidden]) [data-colour-error]'),
  ).toContainText('Not a color');
  await expect(button).toContainText('#ff8800');
  // Five digits are on the way to six: not a value of their own.
  await hex.fill('#12345');
  await expect(hex).toHaveAttribute('aria-invalid', 'true');
  await page.keyboard.press('Escape');
  await expect(hex).toHaveCount(0);
  // Nothing was changed: there is nothing to undo.
  await expect(page.getByRole('button', { name: /^Undo/ })).toBeDisabled();

  await button.click();
  await expect(hex).toHaveValue('#ff8800');
  await hex.fill('#123456');
  await expect(hex).not.toHaveAttribute('aria-invalid', /.*/);
  await expect.poll(colour).toBe('#123456');
  await hex.fill('');
  await expect.poll(colour).toBeFalsy();
});

test('A12: Escape in Find gives the focus back', async ({ page }) => {
  await open(page, { nodes: [node('nqa1', 400, 300)] });
  const tool = page.getByRole('button', { name: 'Hand / pan tool' });
  await tool.focus();
  await page.keyboard.press('Control+f');
  await expect(page.locator('.find-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.find')).toHaveCount(0);
  await expect(tool).toBeFocused();
});

test('B04: hovering a caption that is cut short shows it whole', async ({
  page,
}) => {
  const label = 'SPINE-CORE-01-VERY-LONG-HOSTNAME-BUILDING-NORTH-HALL-2';
  const sublabel =
    'a second line that is far too long for the two lines a caption may take';
  await open(page, { nodes: [node('nqa1', 400, 300, { label, sublabel })] });
  const box = await nodeBox(page, 'nqa1');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.canvas-host')).toHaveAttribute(
    'title',
    `${label}\n${sublabel}`,
  );
});

test('D02, D10: only nodes are offered as members, and Problems uses names', async ({
  page,
}) => {
  await open(page, {
    nodes: [node('nqa1', 300, 300), node('nqa2', 312, 306)],
    anchors: [{ id: 'aqa1', x: 600, y: 300 }],
    zones: [{ id: 'zqa1', label: 'Core', nodes: ['nqa1', 'aqa1'] }],
  });
  await inspectorTab(page, 'page');
  const add = page.locator('[data-refkey="nodes"] select.refadd');
  await expect(add.locator('option')).toHaveText(['add…', 'NQA2']);

  await page.locator('#problems-toggle').click();
  const overlap = page.locator('.prob-go', { hasText: 'overlap' });
  await expect(overlap).toHaveAttribute('title', /“NQA1” and “NQA2” overlap/);
  for (const row of await page.locator('.prob-go').all())
    expect(await row.getAttribute('title')).not.toContain('qa1"');
});

test('A03: a generated page that fits at half size opens whole', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await bootEditor(page);
  await newFromTemplate(page, 'spine-leaf');
  const spines = page.locator('.sdw-q', {
    has: page.locator('.sdw-label:text-is("Spines")'),
  });
  await spines.getByRole('button', { name: '4', exact: true }).click();
  await page.getByLabel('Leaves').fill('12');
  await page.getByRole('button', { name: 'Create diagram' }).click();
  await expect(page.locator('.tpw-card')).toHaveCount(0);
  const zoom = async () => parseInt(await statusText(page, 'zoom'), 10);
  await expect.poll(zoom).toBeLessThan(60);
  const opened = await zoom();
  expect(opened).toBeGreaterThanOrEqual(50);
  await menuCommand(page, 'view.fit');
  await expect.poll(zoom).toBe(opened);
});

test('F03: the arrow keys go on after a page link was followed in Present', async ({
  page,
}) => {
  const blank = (id: string, name: string): object => ({
    id,
    name,
    viewBox: '0 0 1050 700',
    nodes: [node(`n${id}`, 500, 350)],
    links: [],
    anchors: [],
    zones: [],
    flowPaths: [],
    policyMarkers: [],
  });
  await open(page, { nodes: [node('nqa1', 400, 300, { href: '#page=p2' })] }, [
    blank('p2', 'West Site'),
    blank('p3', 'East Site'),
  ]);
  const count = page.locator('#presentCount');
  const present = async () => {
    await page.locator('#tPresent').click();
    await expect(count).toHaveText('1 / 3');
  };
  await present();
  await page.locator('#presentStage [data-present-page]').click();
  await expect(count).toHaveText('2 / 3');
  await page.keyboard.press('ArrowRight');
  await expect(count).toHaveText('3 / 3');
  await page.keyboard.press('ArrowLeft');
  await expect(count).toHaveText('2 / 3');
  // After a click on the empty stage too, and with the link opened by key.
  await page.locator('#presentStage').click({ position: { x: 8, y: 8 } });
  await page.keyboard.press('ArrowLeft');
  await expect(count).toHaveText('1 / 3');
  await page.locator('#presentStage [data-present-page]').focus();
  await page.keyboard.press('Enter');
  await expect(count).toHaveText('2 / 3');
  await page.keyboard.press('ArrowRight');
  await expect(count).toHaveText('3 / 3');
  await page.keyboard.press('Escape');
  await expect(count).toHaveCount(0);
  await expect(page.locator('#tPresent')).toBeFocused();
});

test('F06: an edit is kept when the tab is closed at once', async ({
  page,
  context,
}) => {
  await open(page, { nodes: [node('nqa1', 400, 300)] });
  await expect(page.locator('#saved')).not.toHaveText('…');
  await page.evaluate(() => {
    const title = document.querySelector<HTMLInputElement>('#docTitle')!;
    title.value = 'Last words';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    title.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // Without the page's `beforeunload`, as when the system closes a tab.
  await page.close({ runBeforeUnload: false });
  const next = await context.newPage();
  await next.goto('/');
  await expect(next.locator('#docTitle')).toHaveValue('Last words');
});

test('F07: with storage full the page says so, and a download keeps the work', async ({
  page,
}) => {
  await open(page, { nodes: [node('nqa1', 400, 300)] });
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await clickNode(page, 'nqa1');
  await page.keyboard.press('Control+d');
  const chip = page.locator('#saved');
  await expect(chip).toContainText('not saved');
  const download = page.waitForEvent('download');
  await chip.click();
  const file = await (await download).path();
  // It holds the last edit, and opens in a browser that never saw it.
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  expect(saved.pages[0].nodes).toHaveLength(2);
  const other = await page.context().browser()!.newContext();
  const fresh = await other.newPage();
  await bootEditor(fresh);
  await fresh.locator('#fInput').setInputFiles({
    name: 'recovered.json',
    mimeType: 'application/json',
    buffer: fs.readFileSync(file),
  });
  await expect(fresh.locator('#docTitle')).toHaveValue('QA');
  await expect.poll(() => statusText(fresh, 'nodes')).toContain('2');
  await other.close();
});

test('F07: with no storage at all the editor starts, and says so', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('denied', 'SecurityError');
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('#page-canvas')).toBeVisible();
  await page.locator('#docTitle').fill('No storage');
  await page.locator('#docTitle').press('Tab');
  await expect(page.locator('#saved')).toContainText('not saved');
});
