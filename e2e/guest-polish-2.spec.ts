import { test, expect, type Page } from '@playwright/test';
import {
  bootEditor,
  clickLink,
  clickNode,
  inspectorSection,
  inspectorTab,
  linkPoint,
  nodeBox,
  openFixture,
  savedDocument,
  statusCount,
} from './helpers.js';

/**
 * The second round of a first-time user's findings: a second link between
 * linked nodes, page links by name, zones that move and resize, notes, and
 * colours beyond the palette.
 */

const first = async (page: Page) => (await savedDocument(page)).pages[0]!;

/** Drag from one screen point to another. */
async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}
const centre = async (page: Page, id: string) => {
  const b = await nodeBox(page, id);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test.beforeEach(async ({ page }) => {
  // Nothing in this round may answer with a native dialog.
  page.on('dialog', (d) => {
    void d.dismiss();
    throw new Error(`native dialog: ${d.message()}`);
  });
  await bootEditor(page);
  await openFixture(page, 'layers-and-zones.json');
});

test('a second link between linked nodes: by the Draw link tool and by Duplicate', async ({
  page,
}) => {
  await page.keyboard.press('l');
  await drag(page, await centre(page, 'd'), await centre(page, 'e'));
  await expect.poll(() => statusCount(page, 'links')).toBe(2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  await clickLink(page, 'phy');
  await page.keyboard.press('Control+d');
  await expect.poll(() => statusCount(page, 'links')).toBe(3);
  // Each on a course of its own.
  const { links } = await first(page);
  const points = await Promise.all(
    links.map((l) => linkPoint(page, l.id, 0.5)),
  );
  const xs = points.map((p) => p.x).sort((p, q) => p - q);
  expect(xs[1]! - xs[0]!).toBeGreaterThan(4);
  expect(xs[2]! - xs[1]!).toBeGreaterThan(4);
  // The copy is what the panel now edits.
  await expect(page.locator('#mbType')).toBeVisible();
  await page.locator('#mbType').selectOption('tunnel');
  const after = (await first(page)).links;
  expect(after.map((l) => l.type).sort()).toEqual(['line', 'line', 'tunnel']);
  expect(after.find((l) => l.id === 'phy')!.type).toBe('line');
});

test('dragging the body of a link bends it', async ({ page }) => {
  const p = await linkPoint(page, 'phy', 0.3);
  await page.mouse.click(p.x, p.y);
  await drag(page, p, { x: p.x + 90, y: p.y });
  const phy = (await first(page)).links.find((l) => l.id === 'phy')!;
  expect(phy.waypoints).toHaveLength(1);
});

test('a page link is picked by name and followed in Present mode', async ({
  page,
}) => {
  await clickNode(page, 'a');
  await inspectorSection(page, 'Data');
  const kind = page.locator('[data-link-kind]');
  await kind.selectOption({ label: 'Page 2: Region A' });
  expect((await first(page)).nodes.find((n) => n.id === 'a')!.href).toBe(
    '#page=pg-region',
  );
  // Each choice is an undo step, also without leaving the list in between.
  const href = async () =>
    (await first(page)).nodes.find((n) => n.id === 'a')!.href;
  await kind.selectOption({ label: 'Page 1: Overview (this page)' });
  await expect.poll(href).not.toBe('#page=pg-region');
  await page.locator('#tUndo').click();
  await expect.poll(href).toBe('#page=pg-region');

  // Typed by its number, it finds the page all the same.
  await kind.selectOption('web');
  const address = page.locator('[data-link-text] input');
  await address.fill('#page=2');
  await address.press('Tab');
  await expect(kind).toHaveValue('#page=pg-region');
  await expect(address).toBeHidden();

  await inspectorTab(page, 'page');
  await expect(page.locator('#p-id')).toHaveValue('pg-home');

  await page.locator('#tPresent').click();
  const node = page.locator('#presentStage [data-tds-node="a"]').first();
  await expect(node).toHaveCSS('cursor', 'pointer');
  await node.click();
  await expect(page.locator('#presentName')).toHaveText('Region A');
});

test('the layer is picked from the ones the document declares', async ({
  page,
}) => {
  await clickLink(page, 'phy');
  await inspectorSection(page, 'Data');
  const layer = page.locator('select[data-key="layer"]');
  await layer.selectOption({ label: 'Physical' });
  expect((await first(page)).links[0]!.layer).toBe('phy');
  await layer.selectOption({ label: 'None' });
  expect((await first(page)).links[0]!.layer).toBeUndefined();
});

test('a duplicated page is a named copy and does not double the problems', async ({
  page,
}) => {
  const count = page.locator('#prob-count');
  await expect(count).not.toHaveText('0');
  const before = await count.innerText();
  await page.locator('#dupPage').click();
  await expect(
    page.locator('.strip [data-page].on, [data-page].on'),
  ).toContainText('Overview copy');
  await expect(count).toHaveText(before);
  await expect(page.locator('#prob-hidden-note')).toContainText(
    'on other pages',
  );
  await page.locator('#problems-toggle').click();
  await page.locator('#prob-scope').selectOption('all');
  await expect(page.locator('.prob-page')).toHaveText([
    'Overview',
    'Overview copy',
  ]);
});

test('a zone shows who belongs to it, takes in a stray, and moves whole', async ({
  page,
}) => {
  const a = await centre(page, 'a');
  // Clear of the nodes and of the arrows a hovered node offers.
  const inside = { x: a.x + 60, y: a.y + 40 };
  await page.mouse.click(inside.x, inside.y);
  await expect(page.locator('#overlay [data-zone-member]')).toHaveCount(2);
  await expect(page.locator('#overlay [data-zone-stray]')).toHaveCount(1);
  await expect(page.locator('.zone-strays')).toContainText('S stands inside');
  await page.locator('[data-azadopt]').click();
  await expect(page.locator('#overlay [data-zone-member]')).toHaveCount(3);
  await expect(page.locator('.zone-strays')).toHaveCount(0);

  const at = async () =>
    Object.fromEntries(
      (await first(page)).nodes.map((n) => [n.id, [n.x, n.y] as number[]]),
    );
  const before = await at();
  await drag(page, inside, { x: inside.x + 60, y: inside.y + 80 });
  const after = await at();
  const dy = after.a![1]! - before.a![1]!;
  expect(dy).toBeGreaterThan(20);
  for (const id of ['a', 's', 'b'])
    expect(after[id]![1]! - before[id]![1]!).toBe(dy);
  expect(after.d).toEqual(before.d);
});

test('a zone is resized by its handles', async ({ page }) => {
  const a = await centre(page, 'a');
  await page.mouse.click(a.x + 60, a.y + 40);
  const handles = page.locator('#overlay [data-zone-handle]');
  await expect(handles).toHaveCount(8);
  const boxes = await Promise.all(
    (await handles.all()).map(async (h) => (await h.boundingBox())!),
  );
  const corner = boxes.sort((p, q) => q.x + q.y - (p.x + p.y))[0]!;
  const p = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 };
  await page.mouse.move(p.x, p.y);
  await expect(page.locator('#overlay')).toHaveCSS('cursor', 'nwse-resize');
  await drag(page, p, { x: p.x + 40, y: p.y + 60 });
  const zone = (await first(page)).zones[0]!;
  expect(zone.paddingBottom).toBeGreaterThan(50);
  expect(zone.paddingRight).toBeGreaterThan(50);
  expect(zone.paddingTop).toBeUndefined();
  await expect(page.locator('input[data-akey="paddingBottom"]')).toHaveValue(
    String(zone.paddingBottom),
  );
});

test('a note is added and typed into; a marker without a node says what it needs', async ({
  page,
}) => {
  await inspectorTab(page, 'page');
  await inspectorSection(page, 'Annotations');
  await page.locator('[data-add="policyMarker"]').click();
  await expect(page.locator('.anno-need')).toContainText('Select a node');
  await page.locator('[data-add="note"]').click();
  await page.keyboard.type('Cut over at 02:00');
  await page.keyboard.press('Enter');
  const note = (await first(page)).nodes.find((n) => n.type === 'text')!;
  expect(note.label).toBe('Cut over at 02:00');
  expect(note.fill).toMatch(/^#/);
});

test('a problem badge says what the problem is on hover', async ({ page }) => {
  const badge = page.locator('#overlay [data-badge-id="s"]');
  const b = (await badge.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.locator('.canvas-host')).toHaveAttribute(
    'title',
    /unconnected node/,
  );
});

test('colours: a TIA-598 preset, then any colour at all, in one undo step', async ({
  page,
}) => {
  await clickLink(page, 'phy');
  await page.locator('#mbColour').click();
  const panel = page.locator('.colour-pop.floating');
  await panel.locator('[data-colour-palette]').selectOption('tia598');
  await panel.getByRole('button', { name: 'Color 10 Violet' }).click();
  await expect(panel).toHaveCount(0);
  const colour = async () => (await first(page)).links[0]!.color;
  expect(await colour()).toBe('#8246af');
  // The bar offers the chosen palette from now on.
  await expect(page.locator('.mb-sw')).toHaveCount(12);

  await page.locator('#mbColour').click();
  const hue = panel.locator('[data-colour-slider="h"]');
  await hue.focus();
  const start = Number(await hue.inputValue());
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  // Still open after the first step, and so is it while a hex value is typed.
  await expect(hue).toHaveValue(String(start + 5));
  await panel.locator('input.hex').fill('');
  await panel.locator('input.hex').pressSequentially('#3a7bd5');
  await expect(panel.locator('input.hex')).toHaveValue('#3a7bd5');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  const fine = await colour();
  expect(fine).toBe('#3a7bd5');
  expect(fine).toMatch(/^#[0-9a-f]{6}$/);
  expect(fine).not.toBe('#8246af');
  await page.keyboard.press('Control+z');
  await expect.poll(colour).toBe('#8246af');

  // The panel's own control offers it again, for a node as for a link.
  await clickNode(page, 'd');
  const ctl = page.locator('.colour-ctl', {
    has: page.locator('[data-swatch="color"]'),
  });
  await ctl.locator('[data-colour-open]').click();
  await ctl
    .locator(`[data-colour-recent] [data-color="${String(fine)}"]`)
    .click();
  expect((await first(page)).nodes.find((n) => n.id === 'd')!.color).toBe(fine);
});
