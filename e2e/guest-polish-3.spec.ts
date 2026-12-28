import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  bootEditor,
  clickLink,
  clickNode,
  inspectorSection,
  inspectorTab,
  menuCommand,
  nodeBox,
  openFixture,
  savedDocument,
  statusCount,
} from './helpers.js';

/**
 * The third round of a first-time user's findings: names in every picker,
 * hidden layers that are really gone, flows that say when they are broken,
 * and playback with its captions and a Stop.
 */

const first = async (page: Page) => (await savedDocument(page)).pages[0]!;
const flow = async (page: Page) => (await first(page)).flowPaths![0]!;
const optionsOf = (select: Locator): Promise<string[]> =>
  select.locator('option').allTextContents();
const card = (page: Page, col: string, id: string): Locator =>
  page.locator(`#inspector [data-acol="${col}"][data-aid="${id}"]`);
const centre = async (page: Page, id: string) => {
  const b = await nodeBox(page, id);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** The Page tab, with one annotation's card open. */
async function openCard(page: Page, col: string, id: string): Promise<Locator> {
  await inspectorTab(page, 'page');
  await inspectorSection(page, 'Annotations');
  const c = card(page, col, id);
  if (!(await c.evaluate((d) => (d as HTMLDetailsElement).open)))
    await c.locator('> summary').click();
  return card(page, col, id);
}

/** Hide (or show) the document's one layer. */
async function toggleLayer(page: Page): Promise<void> {
  await inspectorTab(page, 'document');
  await inspectorSection(page, 'Layers');
  await page.locator('.layer-eye').first().click();
}

test.beforeEach(async ({ page }) => {
  page.on('dialog', (d) => {
    void d.dismiss();
    throw new Error(`native dialog: ${d.message()}`);
  });
  await bootEditor(page);
  await openFixture(page, 'named-elements.json');
});

test('nothing in the panel asks for, or shows, an internal id', async ({
  page,
}) => {
  const marker = await openCard(page, 'policyMarkers', 'mmy1');
  const onNode = marker.locator('[data-akey="nodeId"]');
  expect(await optionsOf(onNode)).toEqual([
    'Firewall',
    'Router #1',
    'Router #2',
    'Server',
  ]);
  await expect(onNode).toHaveValue('nmy6b');
  expect(await optionsOf(marker.locator('[data-akey="flowPathId"]'))).toEqual([
    'None',
    'Web',
  ]);
  expect(await optionsOf(marker.locator('[data-akey="layer"]'))).toEqual([
    'None',
    'Overlay',
  ]);
  await expect(marker.locator('summary')).toContainText('inspect on Router #2');

  const zone = await openCard(page, 'zones', 'zmy1');
  expect(await optionsOf(zone.locator('[data-akey="parentZone"]'))).toEqual([
    'None',
    'Branch',
  ]);
  // An internal id anywhere in the tab's text would be one of these.
  const ids = /(nmy6|kmy\d|amy6|zmy\d|fmy1|mmy1|lay9q)/;
  await expect(page.locator('#inspector')).not.toContainText(ids);

  // The link from the anchor: its ends by name, the anchor numbered.
  await clickLink(page, 'kmy5');
  await expect(page.locator('#i-from option:checked')).toHaveText('Anchor 1');
  await expect(page.locator('#i-to option:checked')).toHaveText('Server');
  await expect(page.locator('#inspector')).not.toContainText(ids);
});

test('the emphasis list tells parallel links apart and rings the one pointed at', async ({
  page,
}) => {
  await inspectorTab(page, 'page');
  await inspectorSection(page, 'Story');
  await page.locator('#p-emph-choose').click();
  const labels = await page.locator('.emph-row .emph-label').allTextContents();
  expect(new Set(labels).size).toBe(labels.length);
  expect(labels).toContain('Router #2 → Firewall');
  expect(labels).toContain('Anchor 1 → Server');
  expect(labels.join()).not.toMatch(/my\d/);

  const rings = page.locator('#overlay [data-spotlight]');
  await expect(rings).toHaveCount(0);
  await page.locator('.emph-row', { hasText: 'Anchor 1' }).hover();
  await expect(rings).not.toHaveCount(0);
});

test('clearing a marker’s flow leaves no empty field in the document', async ({
  page,
}) => {
  const marker = await openCard(page, 'policyMarkers', 'mmy1');
  await marker.locator('[data-akey="flowPathId"]').selectOption('');
  await expect
    .poll(async () => Object.keys((await first(page)).policyMarkers![0]!))
    .not.toContain('flowPathId');
});

test('a hidden layer leaves nothing to click, and Find says where it went', async ({
  page,
}) => {
  const at = await centre(page, 'nmy6c');
  await clickNode(page, 'nmy6c');
  await expect.poll(() => statusCount(page, 'selected')).toBe(1);
  await expect(page.locator('.mini-bar')).toBeVisible();

  await toggleLayer(page);
  await expect(
    page.locator('#page-canvas [data-tds-node="nmy6c"]'),
  ).toHaveCount(0);
  await expect.poll(() => statusCount(page, 'selected')).toBe(0);
  await expect(page.locator('.mini-bar')).toBeHidden();
  // Its links go with it: they used to run off to the corner of the page.
  await expect(page.locator('#page-canvas [data-tds-link="kmy2"]')).toHaveCount(
    0,
  );
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => statusCount(page, 'selected')).toBe(0);

  await page.keyboard.press('Control+f');
  await page.keyboard.type('fire');
  await page.keyboard.press('Enter');
  const note = page.locator('#canvas-note');
  await expect(note).toContainText('Firewall is on the layer “Overlay”');
  expect(await statusCount(page, 'selected')).toBe(0);
  await note.getByRole('button', { name: 'Show layer' }).click();
  await expect(note).toBeEmpty();
  await expect(
    page.locator('#page-canvas [data-tds-node="nmy6c"]'),
  ).toHaveCount(1);
  await expect.poll(() => statusCount(page, 'selected')).toBe(1);
});

test('deleting a node in the middle of a flow is reported, and leads to the flow', async ({
  page,
}) => {
  await clickNode(page, 'nmy6c');
  await page.keyboard.press('Delete');
  await expect
    .poll(async () => (await flow(page)).waypoints)
    .toEqual(['nmy6a', 'nmy6b', 'nmy6d']);

  await page.locator('#problems-toggle').click();
  const problem = page
    .locator('#problems .prob-go')
    .filter({ hasText: 'the way from “Router #2” to “Server” was deleted' });
  await expect(problem).toContainText('draw a link between them');
  await problem.click();
  await expect(card(page, 'flowPaths', 'fmy1')).toHaveAttribute('open', '');
  await expect(card(page, 'flowPaths', 'fmy1')).toBeInViewport();
});

test('a flow does not stop twice in a row at the same place', async ({
  page,
}) => {
  const c = await openCard(page, 'flowPaths', 'fmy1');
  const add = c.locator('select.refadd');
  // The stop it ends on cannot be added again.
  await expect(add.locator('option', { hasText: 'Server' })).toBeDisabled();
  await add.selectOption({ label: 'Firewall' });
  await expect
    .poll(async () => (await flow(page)).waypoints)
    .toEqual(['nmy6a', 'nmy6b', 'nmy6c', 'nmy6d', 'nmy6c']);
  // Taking out the server puts the firewall next to itself: once is enough.
  await c.locator('[data-refdel]').nth(3).click();
  await expect
    .poll(async () => (await flow(page)).waypoints)
    .toEqual(['nmy6a', 'nmy6b', 'nmy6c']);
  await expect(c.locator('[data-flow-note]')).toContainText(
    'Firewall came twice in a row',
  );
});

test('the anchor tool says what an anchor is for', async ({ page }) => {
  await page.locator('#tAnchor').click();
  await expect(page.locator('#statusbar')).toContainText(
    'click where a link should end without a device',
  );
  const svg = (await page.locator('#page-canvas').boundingBox())!;
  await page.mouse.click(svg.x + svg.width / 2, svg.y + svg.height * 0.6);
  await expect.poll(() => statusCount(page, 'anchors')).toBe(2);
  await page.keyboard.press('Escape');
  await page.mouse.click(svg.x + svg.width / 2, svg.y + svg.height * 0.6);
  const panel = page.locator('#inspector');
  await expect(panel).toContainText('a wall jack, a provider handoff');
  await expect(panel).toContainText('Nothing ends on this one yet');
});

test('playback shows each caption, pauses in place and stops where it began', async ({
  page,
}) => {
  const caption = page.locator('#overlay .tds-caption');
  const canvas = page.locator('#canvas-area');
  const inside = async (): Promise<boolean> => {
    const [c, a] = [await caption.boundingBox(), await canvas.boundingBox()];
    return !!c && !!a && c.y >= a.y && c.y + c.height <= a.y + a.height;
  };
  const play = page.locator('#playFlip');
  const stop = page.locator('#stopFlip');
  const at = page.locator('#frames-ind');
  await expect(stop).toBeHidden();

  // Zoomed in on a node the caption is out of sight: playing shows it.
  await clickNode(page, 'nmy6a');
  await menuCommand(page, 'view.zoomToSelection');
  await play.click();
  await expect(caption).toHaveText('The first step');
  expect(await inside()).toBe(true);
  await expect(stop).toBeVisible();
  await expect(at).toHaveText('2/2', { timeout: 5000 });
  await expect(caption).toHaveText('The second step');
  expect(await inside()).toBe(true);

  await play.click();
  await expect(play).toHaveAttribute('aria-label', 'Play');
  await expect(at).toHaveText('2/2');
  await expect(stop).toBeVisible();

  await stop.focus();
  await page.keyboard.press('Enter');
  await expect(at).toHaveText('1/2');
  await expect(stop).toBeHidden();
  await expect(play).toBeFocused();
  // Nothing plays on by itself.
  await page.waitForTimeout(1300);
  await expect(at).toHaveText('1/2');
});

test('auto-arrange keeps zones apart with their own nodes inside', async ({
  page,
}) => {
  await menuCommand(page, 'arrange.layout.hierarchical');
  const box = async (sel: string) =>
    (await page.locator(sel).first().boundingBox())!;
  const dc = await box('#page-canvas [data-zone-id="zmy1"]');
  const branch = await box('#page-canvas [data-zone-id="zmy2"]');
  const apart = (a: typeof dc, b: typeof dc): boolean =>
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y;
  expect(apart(dc, branch)).toBe(true);
  for (const id of ['nmy6b', 'nmy6c', 'nmy6d'])
    expect(apart(dc, await nodeBox(page, id)), id).toBe(true);
  for (const id of ['nmy6a', 'nmy6b', 'nmy6c'])
    expect(apart(branch, await nodeBox(page, id)), id).toBe(true);
});
