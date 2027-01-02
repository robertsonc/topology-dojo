import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  bootEditor,
  CONTEXT_MENU,
  menuCommand,
  openFixture,
  savedElement,
} from './helpers.js';

/**
 * Collapsible zones (proposal 0018), through the page a person uses: the
 * chevron and the card on the canvas, the key, the menus, and Present.
 *
 * Fixture: spine-leaf page with zone z1 ("Fabric") around s1, s2 and l1.
 * Seven links leave the zone: two each to l2, l3 and l4 (l4 and l3 and l2
 * each reach both spines), so a collapsed z1 draws three merged lines.
 */

const canvas = (page: Page) => page.locator('#page-canvas');
// The card's art and the line counters are drawn over the page, in the
// overlay; the merged lines under them are part of the page.
const card = (page: Page) => page.locator('#overlay .tds-zone-card');
const counters = (page: Page) => page.locator('#overlay .tds-line-counter');
const chevron = (page: Page) =>
  page.locator('#overlay [data-zone-chevron="z1"]');
const node = (page: Page, id: string) =>
  canvas(page).locator(`[data-tds-node="${id}"]`);
const mergedLines = (page: Page) =>
  canvas(page).locator('g[data-tds-link^="merged--"]');

/** Click the middle of something drawn in an SVG (the overlay takes the
 * pointer, so the click goes to the canvas at that point). */
async function clickAt(
  page: Page,
  target: Locator,
  options: { modifiers?: ('Alt' | 'Shift')[]; button?: 'left' | 'right' } = {},
): Promise<void> {
  const box = (await target.boundingBox())!;
  for (const key of options.modifiers ?? []) await page.keyboard.down(key);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, {
    button: options.button ?? 'left',
  });
  for (const key of options.modifiers ?? []) await page.keyboard.up(key);
}

async function expectCollapsed(page: Page): Promise<void> {
  await expect(card(page)).toHaveCount(1);
  await expect(card(page)).toContainText('Fabric');
  await expect(card(page)).toContainText('3 nodes');
  for (const id of ['s1', 's2', 'l1'])
    await expect(node(page, id)).toHaveCount(0);
  await expect(node(page, 'l4')).toHaveCount(1);
}

async function expectExpanded(page: Page): Promise<void> {
  await expect(card(page)).toHaveCount(0);
  for (const id of ['s1', 's2', 'l1'])
    await expect(node(page, id)).toHaveCount(1);
  await expect(mergedLines(page)).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await bootEditor(page);
  await openFixture(page, 'zone-orthogonal.json');
  await expect(node(page, 's1')).toHaveCount(1);
});

test('the chevron collapses a zone into a card, and a click on the card opens it', async ({
  page,
}) => {
  await expect(chevron(page)).toHaveCount(1);
  await clickAt(page, chevron(page));
  await expectCollapsed(page);
  // One line to each node outside, with how many it stands for.
  await expect(mergedLines(page)).toHaveCount(3);
  await expect(counters(page)).toHaveCount(3);
  await expect(counters(page).first()).toContainText('×2');
  expect(await savedElement(page, 'zones', 'z1')).toMatchObject({
    collapsed: true,
  });

  await clickAt(page, card(page));
  await expectExpanded(page);
  expect((await savedElement(page, 'zones', 'z1')).collapsed).not.toBe(true);
});

test('a collapse is one undo step', async ({ page }) => {
  await clickAt(page, chevron(page));
  await expectCollapsed(page);
  await page.keyboard.press('ControlOrMeta+z');
  await expectExpanded(page);
});

test('E collapses the selected zone and expands it again', async ({ page }) => {
  await clickAt(page, chevron(page));
  await expectCollapsed(page);
  // The chevron left the zone selected.
  await page.keyboard.press('e');
  await expectExpanded(page);
  await page.keyboard.press('e');
  await expectCollapsed(page);
});

test('View collapses and expands every zone', async ({ page }) => {
  await menuCommand(page, 'view.collapseAllZones');
  await expectCollapsed(page);
  await menuCommand(page, 'view.expandAllZones');
  await expectExpanded(page);
});

test('the card’s context menu expands the zone', async ({ page }) => {
  await clickAt(page, chevron(page));
  await expectCollapsed(page);
  await clickAt(page, card(page), { button: 'right' });
  const menu = page.locator(CONTEXT_MENU);
  await expect(menu).toBeVisible();
  // Right-click selects the card without opening it.
  await expect(card(page)).toHaveCount(1);
  await menu.locator('[data-command="zone.toggleCollapsed"]').click();
  await expectExpanded(page);
});

test('a click on a merged line opens its zone', async ({ page }) => {
  await clickAt(page, chevron(page));
  await expectCollapsed(page);
  const pt = await mergedLines(page)
    .first()
    .evaluate((g) => {
      const el = [...g.querySelectorAll<SVGGeometryElement>('path, line')].sort(
        (a, b) => b.getTotalLength() - a.getTotalLength(),
      )[0]!;
      // Off the middle, where the counter sits.
      const q = el.getPointAtLength(el.getTotalLength() * 0.8);
      const p = new DOMPoint(q.x, q.y).matrixTransform(el.getScreenCTM()!);
      return { x: p.x, y: p.y };
    });
  await page.mouse.click(pt.x, pt.y);
  await expectExpanded(page);
});

test('dragging a card moves what is inside it', async ({ page }) => {
  const before = await savedElementAfterEdit(page);
  const box = (await card(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  // A drag is not a click: the zone stays collapsed.
  await expectCollapsed(page);
  await expect
    .poll(async () => (await savedElement(page, 'nodes', 's1')).x)
    .toBeGreaterThan(before);
});

/** Collapse z1 and give back where s1 is saved. */
async function savedElementAfterEdit(page: Page): Promise<number> {
  await clickAt(page, chevron(page));
  await expectCollapsed(page);
  return (await savedElement(page, 'nodes', 's1')).x as number;
}

test('Present opens and closes a zone without changing the document', async ({
  page,
}) => {
  await clickAt(page, chevron(page));
  await expectCollapsed(page);
  await menuCommand(page, 'view.present');
  const stage = page.locator('#presentStage');
  await expect(stage.locator('.tds-zone-card')).toHaveCount(1);

  await stage.locator('.tds-zone-card').click();
  await expect(stage.locator('.tds-zone-card')).toHaveCount(0);
  await expect(stage.locator('[data-tds-node="s1"]')).toHaveCount(1);
  await stage.locator('[data-zone-chevron="z1"]').click();
  await expect(stage.locator('.tds-zone-card')).toHaveCount(1);
  await stage.locator('.tds-zone-card').click();
  await expect(stage.locator('.tds-zone-card')).toHaveCount(0);

  // The viewer left it open; the page still says collapsed.
  await page.keyboard.press('Escape');
  await expect(stage).toBeHidden();
  await expectCollapsed(page);
  expect(await savedElement(page, 'zones', 'z1')).toMatchObject({
    collapsed: true,
  });
});
