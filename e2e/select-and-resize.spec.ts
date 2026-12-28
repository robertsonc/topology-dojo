import { test, expect, type Page } from '@playwright/test';
import {
  bootEditor,
  clickLink,
  clickNode,
  menuCommand,
  nodeBox,
  openFixture,
  savedDocument,
  statusCount,
} from './helpers.js';

/**
 * Select all and Edit ▸ Select with links, and resizing by the corner
 * handles, in the real browser: the highlight follows the drawn routes, and a
 * handle is found where it is drawn.
 */

const highlights = (page: Page) => page.locator('#overlay path[data-link-sel]');
const handles = (page: Page) => page.locator('#overlay rect[data-resize]');

/** Drag a corner handle by an offset in screen pixels. */
async function dragHandle(
  page: Page,
  corner: 'nw' | 'ne' | 'sw' | 'se',
  dx: number,
  dy: number,
): Promise<void> {
  const box = (await page
    .locator(`#overlay rect[data-resize="${corner}"]`)
    .boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await expect(page.locator('#overlay')).toHaveCSS('cursor', /resize$/);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 });
  await page.mouse.move(x + dx, y + dy, { steps: 3 });
  await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
  await bootEditor(page);
  await openFixture(page, 'clouds-and-links.json');
});

test('Select all takes the links, and Delete then removes everything', async ({
  page,
}) => {
  await clickNode(page, 'r1');
  await page.keyboard.press('Control+a');
  await expect.poll(() => statusCount(page, 'selected')).toBe(8);
  await expect(highlights(page)).toHaveCount(4);
  await expect(page.locator('#inspector')).toContainText('4 nodes, 4 links');
  await page.keyboard.press('Delete');
  await expect.poll(() => statusCount(page, 'links')).toBe(0);
  await page.keyboard.press('Control+z');
  await expect.poll(() => statusCount(page, 'links')).toBe(4);
});

test('Same type, Same color and Connected nodes work from a link', async ({
  page,
}) => {
  await clickLink(page, 'r1-ovl');
  await expect.poll(() => statusCount(page, 'selected')).toBe(1);
  await menuCommand(page, 'selection.sameType');
  await expect.poll(() => statusCount(page, 'selected')).toBe(2);

  await page.keyboard.press('Escape');
  await clickLink(page, 'r1-inet');
  await menuCommand(page, 'selection.sameColor');
  await expect.poll(() => statusCount(page, 'selected')).toBe(2);

  await page.keyboard.press('Escape');
  await clickLink(page, 'r1-inet');
  await menuCommand(page, 'selection.growConnected');
  await expect.poll(() => statusCount(page, 'selected')).toBe(3);
  await expect(page.locator('#inspector')).toContainText('2 nodes, 1 link');
});

for (const id of ['inet', 'ovl'])
  test(`dragging a corner resizes the cloud "${id}"`, async ({ page }) => {
    await clickNode(page, id);
    await expect(handles(page)).toHaveCount(4);
    const before = await nodeBox(page, id);
    await dragHandle(page, 'se', 80, 50);
    const after = await nodeBox(page, id);
    expect(after.width).toBeGreaterThan(before.width + 50);
    expect(after.height).toBeGreaterThan(before.height + 25);
    // Still selected, and the panel shows the size it was given.
    await expect.poll(() => statusCount(page, 'selected')).toBe(1);
    const saved = (await savedDocument(page)).pages[0]!.nodes.find(
      (n) => n.id === id,
    )!;
    expect(saved.shapeWidth).toBeGreaterThan(124);
    await expect(page.locator('input[data-key="shapeWidth"]')).toHaveValue(
      String(saved.shapeWidth),
    );
    await page.keyboard.press('Control+z');
    await expect
      .poll(async () => (await nodeBox(page, id)).width)
      .toBeCloseTo(before.width, 0);
  });

test('a router has no resize handles', async ({ page }) => {
  await clickNode(page, 'r1');
  await expect.poll(() => statusCount(page, 'selected')).toBe(1);
  await expect(handles(page)).toHaveCount(0);
});
