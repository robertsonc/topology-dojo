/**
 * The Properties inspector: what a field stores is what it shows, and what it
 * shows keeps up with the canvas.
 */
import { expect, test, type Page } from '@playwright/test';
import {
  bootEditor,
  chooseSwatch,
  clickLink,
  clickNode,
  inspectorSection,
  inspectorTab,
  linkPoint,
  nodeBox,
  openFixture,
  savedDocument,
  savedElement,
} from './helpers.js';

const field = (page: Page, key: string) =>
  page.locator(`#inspector input[data-key="${key}"]`);

/** How strongly a node is drawn on the canvas (1 = fully opaque). */
const drawnOpacity = (page: Page, id: string): Promise<string> =>
  page.evaluate(
    (nodeId) =>
      getComputedStyle(
        document.querySelector(`#page-canvas [data-tds-node="${nodeId}"]`)!,
      ).opacity,
    id,
  );

test('clearing a number field removes the property instead of storing 0', async ({
  page,
}) => {
  await bootEditor(page);

  // A node's opacity: cleared, it is unset and the node is drawn in full.
  await clickNode(page, 'fw');
  await field(page, 'opacity').fill('0.5');
  expect((await savedElement(page, 'nodes', 'fw')).opacity).toBe(0.5);
  await field(page, 'opacity').fill('');
  expect(await savedElement(page, 'nodes', 'fw')).not.toHaveProperty('opacity');
  expect(await drawnOpacity(page, 'fw')).toBe('1');
  await expect(field(page, 'opacity')).toHaveValue('');

  // A link's stroke width and opacity.
  await clickLink(page, 'ec-fw');
  for (const key of ['strokeWidth', 'opacity']) {
    await field(page, key).fill('0.7');
    expect((await savedElement(page, 'links', 'ec-fw'))[key]).toBe(0.7);
    await field(page, key).fill('');
    expect(await savedElement(page, 'links', 'ec-fw')).not.toHaveProperty(key);
  }

  // A zone's padding, in the annotations list.
  await page.keyboard.press('Escape');
  await inspectorTab(page, 'page');
  await inspectorSection(page, 'Annotations');
  const zone = page.locator('#inspector details.anno[data-acol="zones"]');
  await zone.locator('summary').click();
  const zoneId = (await zone.getAttribute('data-aid'))!;
  const padding = zone.locator('input[data-akey="padding"]');
  await padding.fill('30');
  expect((await savedElement(page, 'zones', zoneId)).padding).toBe(30);
  await padding.fill('');
  expect(await savedElement(page, 'zones', zoneId)).not.toHaveProperty(
    'padding',
  );
});

test('a number outside what the field allows is clamped or refused', async ({
  page,
}) => {
  await bootEditor(page);
  await clickNode(page, 'fw');

  // Opacity is 0…1: the inputs say so, and a value outside is clamped.
  await expect(field(page, 'opacity')).toHaveAttribute('min', '0');
  await expect(field(page, 'opacity')).toHaveAttribute('max', '1');
  await field(page, 'opacity').fill('5');
  expect((await savedElement(page, 'nodes', 'fw')).opacity).toBe(1);
  await field(page, 'opacity').fill('-1');
  expect((await savedElement(page, 'nodes', 'fw')).opacity).toBe(0);
  // Leaving the field shows what was stored, not what was typed.
  await field(page, 'opacity').press('Tab');
  await expect(field(page, 'opacity')).toHaveValue('0');

  // Label width is 40…600 (it is under the label's Fine tune).
  await inspectorSection(page, 'Fine tune');
  await field(page, 'labelWidth').fill('99999');
  expect((await savedElement(page, 'nodes', 'fw')).labelWidth).toBe(600);
  await field(page, 'labelWidth').fill('-50');
  expect((await savedElement(page, 'nodes', 'fw')).labelWidth).toBe(40);
});

test('a size that is not positive is refused for a shape and a text node', async ({
  page,
}) => {
  await bootEditor(page);

  // A shape's size must be positive: zero and negatives are not stored.
  await page.locator('.pitem[data-type="shape:rectangle"]').first().click();
  await inspectorSection(page, 'Rectangle options');
  await field(page, 'shapeWidth').fill('80');
  const shapeId = (await savedDocument(page)).pages[0]!.nodes.at(-1)!.id;
  expect((await savedElement(page, 'nodes', shapeId)).shapeWidth).toBe(80);
  for (const bad of ['-50', '0']) {
    await field(page, 'shapeWidth').fill(bad);
    await field(page, 'shapeHeight').fill(bad);
  }
  await field(page, 'shapeHeight').press('Tab');
  // Something else is edited after, so the autosave is known to be current.
  await field(page, 'shapeSize').fill('40');
  const shape = await savedElement(page, 'nodes', shapeId);
  expect(shape.shapeSize).toBe(40);
  expect(shape.shapeWidth).toBe(80);
  expect(shape).not.toHaveProperty('shapeHeight');
  await expect(field(page, 'shapeWidth')).toHaveValue('80');
  await expect(field(page, 'shapeHeight')).toHaveValue('');

  // A text node's font size likewise.
  await page.keyboard.press('Escape');
  await page.locator('.pitem[data-type="text"]').first().click();
  await inspectorSection(page, 'Text options');
  await field(page, 'fontSize').fill('0');
  await field(page, 'fontSize').fill('-5');
  await field(page, 'padding').fill('4');
  const text = (await savedDocument(page)).pages[0]!.nodes.at(-1)!;
  expect(text.padding).toBe(4);
  expect(text).not.toHaveProperty('fontSize');
});

test('a required position keeps its value when its field is cleared', async ({
  page,
}) => {
  await bootEditor(page);
  await clickNode(page, 'fw');
  await page
    .locator('#inspector details[data-group="Position and order"] > summary')
    .click();
  await field(page, 'y').fill('310');
  const before = await savedElement(page, 'nodes', 'fw');
  expect(before.y).toBe(310);

  await field(page, 'x').fill('');
  await field(page, 'x').press('Tab');
  await expect(field(page, 'x')).toHaveValue(String(before.x));
  await field(page, 'y').fill('320');
  const after = await savedElement(page, 'nodes', 'fw');
  expect(after.y).toBe(320);
  expect(after.x).toBe(before.x);
});

test('a blank or non-positive canvas size is ignored', async ({ page }) => {
  await bootEditor(page);
  const width = page.locator('#p-w');
  const height = page.locator('#p-h');
  await width.fill('1200');
  await width.press('Tab');
  expect((await savedDocument(page)).pages[0]!.viewBox).toBe('0 0 1200 700');

  for (const bad of ['', '0', '-500']) {
    await width.fill(bad);
    await width.press('Tab');
    await expect(width).toHaveValue('1200');
    await height.fill(bad);
    await height.press('Tab');
    await expect(height).toHaveValue('700');
  }
  // A following valid edit saves, and shows the size never changed between.
  await height.fill('800');
  await height.press('Tab');
  expect((await savedDocument(page)).pages[0]!.viewBox).toBe('0 0 1200 800');
});

/* ── annotation editors (zones, flow paths, policy markers) ──────────────── */

/** The editor for the first annotation of a kind, opened. */
async function openAnnotation(page: Page, collection: string) {
  await inspectorSection(page, 'Annotations');
  const editor = page
    .locator(`#inspector details.anno[data-acol="${collection}"]`)
    .first();
  if (!(await editor.evaluate((d) => (d as HTMLDetailsElement).open)))
    await editor.locator('summary').click();
  return { editor, id: (await editor.getAttribute('data-aid'))! };
}

test('a boolean annotation field is a checkbox that stores a boolean', async ({
  page,
}) => {
  await bootEditor(page);
  const { editor, id } = await openAnnotation(page, 'flowPaths');
  const follow = editor.locator('[data-akey="followLinks"]');
  await expect(follow).toHaveAttribute('type', 'checkbox');
  // A flow path follows its links unless told not to: unset shows ticked.
  await expect(follow).toBeChecked();

  await follow.uncheck();
  expect((await savedElement(page, 'flowPaths', id)).followLinks).toBe(false);
  await follow.check();
  expect((await savedElement(page, 'flowPaths', id)).followLinks).toBe(true);
});

test('a zone map backdrop is "None" until one is chosen, and can go back', async ({
  page,
}) => {
  await bootEditor(page);
  const { editor, id } = await openAnnotation(page, 'zones');
  const backdrop = editor.locator('select[data-akey="backdrop"]');
  await expect(backdrop).toHaveValue('');
  await expect(backdrop.locator('option:checked')).toHaveText('None');

  await backdrop.selectOption('world');
  expect((await savedElement(page, 'zones', id)).backdrop).toBe('world');
  // (The editor stays open across the change, so the same select is there.)
  await backdrop.selectOption('');
  expect(await savedElement(page, 'zones', id)).not.toHaveProperty('backdrop');
});

test('an annotation editor stays open through its own swatch, compass and chip clicks', async ({
  page,
}) => {
  await bootEditor(page);
  const isOpen = (collection: string): Promise<boolean> =>
    page
      .locator(`#inspector details.anno[data-acol="${collection}"]`)
      .first()
      .evaluate((d) => (d as HTMLDetailsElement).open);

  const flow = await openAnnotation(page, 'flowPaths');
  await chooseSwatch(
    flow.editor.locator('[data-aswatch="color"] [data-color="#7764fc"]'),
  );
  expect((await savedElement(page, 'flowPaths', flow.id)).color).toBe(
    '#7764fc',
  );
  expect(await isOpen('flowPaths')).toBe(true);

  await page
    .locator('#inspector details.anno[data-acol="flowPaths"]')
    .first()
    .locator('.compass [data-cval="n"]')
    .click();
  expect(await isOpen('flowPaths')).toBe(true);

  await page
    .locator('#inspector details.anno[data-acol="flowPaths"]')
    .first()
    .locator('.refchip [data-refmove="1"]')
    .first()
    .click();
  expect(await isOpen('flowPaths')).toBe(true);

  const marker = await openAnnotation(page, 'policyMarkers');
  await chooseSwatch(
    marker.editor.locator('[data-aswatch="color"] [data-color="#01a982"]'),
  );
  expect(await isOpen('policyMarkers')).toBe(true);
  // The flow path's editor, opened earlier, was not shut by that either.
  expect(await isOpen('flowPaths')).toBe(true);

  // A collapsed group stays collapsed too.
  const group = page.locator(
    '#inspector details.anno-group[data-agroup="zones"]',
  );
  await group.locator('> summary').click();
  await chooseSwatch(
    page
      .locator('#inspector details.anno[data-acol="policyMarkers"]')
      .first()
      .locator('[data-aswatch="color"] [data-color="#65aef9"]'),
  );
  expect(await group.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(
    false,
  );
});

/* ── Properties keeps up with the canvas ─────────────────────────────────── */

test('bending a link on the canvas shows in Properties without reselecting', async ({
  page,
}) => {
  await bootEditor(page);
  await clickLink(page, 'ec-fw');
  const waypoints = page
    .locator('#inspector .insp-row', { hasText: 'Waypoints' })
    .locator('.insp-val');
  await expect(waypoints).toHaveText('0 pt');
  await expect(page.locator('#i-straighten')).toHaveCount(0);

  // Drag the link's midpoint handle: that adds a bend.
  const mid = await linkPoint(page, 'ec-fw', 0.5);
  await page.mouse.move(mid.x, mid.y);
  await page.mouse.down();
  await page.mouse.move(mid.x + 10, mid.y + 40, { steps: 4 });
  await page.mouse.move(mid.x + 20, mid.y + 70, { steps: 4 });
  await page.mouse.up();

  await expect(waypoints).toHaveText('1 pt');
  await expect(page.locator('#i-straighten')).toBeVisible();
  // …and straightening it is reflected the same way.
  await page.locator('#i-straighten').click();
  await expect(waypoints).toHaveText('0 pt');
  await expect(page.locator('#i-straighten')).toHaveCount(0);
});

test('dragging a node updates its position in Properties', async ({ page }) => {
  await bootEditor(page);
  await clickNode(page, 'fw');
  await page
    .locator('#inspector details[data-group="Position and order"] > summary')
    .click();
  const x = Number(await field(page, 'x').inputValue());

  const box = await nodeBox(page, 'fw');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 40, cy, { steps: 4 });
  await page.mouse.move(cx + 80, cy, { steps: 4 });
  await page.mouse.up();

  await expect
    .poll(async () => Number(await field(page, 'x').inputValue()))
    .toBeGreaterThan(x);
  // The section the user had opened is still open after the refresh.
  await expect(field(page, 'x')).toBeVisible();
});

test('ticking "Show key" reveals the key options at once', async ({ page }) => {
  await bootEditor(page);
  await inspectorTab(page, 'document');
  await expect(page.locator('#p-legend-cols')).toHaveCount(0);
  await page.locator('#p-legend').click();
  await expect(page.locator('#p-legend')).toBeChecked();
  await expect(page.locator('#p-legend-cols')).toBeVisible();
  await expect(page.locator('#p-legend-title')).toBeVisible();
  await page.locator('#p-legend').click();
  await expect(page.locator('#p-legend-cols')).toHaveCount(0);
});

/* ── source references ───────────────────────────────────────────────────── */

/** A document whose zone, flow path and marker each mirror an object in
 * another system (their `source` is an object, not text). */
const SOURCED_DOCUMENT = {
  title: 'Imported fabric',
  pages: [
    {
      id: 'p-src',
      name: 'Fabric',
      viewBox: '0 0 1050 700',
      nodes: [
        { id: 'a', type: 'router', x: 300, y: 300, label: 'A' },
        { id: 'b', type: 'router', x: 520, y: 300, label: 'B' },
      ],
      links: [{ id: 'a-b', type: 'line', from: 'a', to: 'b' }],
      anchors: [],
      zones: [
        {
          id: 'z1',
          label: 'Site',
          nodes: ['a', 'b'],
          source: { system: 'edgeconnect', kind: 'site', id: '42' },
        },
      ],
      flowPaths: [
        {
          id: 'f1',
          label: 'Flow',
          waypoints: ['a', 'b'],
          source: { system: 'edgeconnect', kind: 'flow', id: 'f-9' },
        },
      ],
      policyMarkers: [
        {
          id: 'm1',
          nodeId: 'a',
          type: 'inspect',
          source: { system: 'edgeconnect', kind: 'policy', id: 'p-7' },
        },
      ],
    },
  ],
  customNodes: [],
};

test('an annotation source reference is shown, never edited as text', async ({
  page,
}) => {
  page.on('dialog', (d) => void d.accept());
  await bootEditor(page);
  await page.locator('#fInput').setInputFiles({
    name: 'sourced.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(SOURCED_DOCUMENT)),
  });
  await expect(page.locator('#page-canvas [data-tds-node]')).toHaveCount(2);

  for (const [collection, id, ref] of [
    ['zones', 'z1', 'edgeconnect · site · 42'],
    ['flowPaths', 'f1', 'edgeconnect · flow · f-9'],
    ['policyMarkers', 'm1', 'edgeconnect · policy · p-7'],
  ] as const) {
    const { editor } = await openAnnotation(page, collection);
    // Nothing in the editor shows an object as text…
    await expect(editor).not.toContainText('[object Object]');
    for (const input of await editor.locator('input').all())
      expect(await input.inputValue()).not.toContain('[object');
    // …the reference is shown, and there is no field to type over it.
    await expect(editor.locator('[data-asource]')).toHaveText(ref);
    await expect(editor.locator('[data-akey="source"]')).toHaveCount(0);

    // Editing something else in the editor leaves the reference whole.
    await chooseSwatch(
      editor.locator('[data-aswatch="color"] [data-color="#7764fc"]'),
    );
    const saved = await savedElement(page, collection, id);
    expect(saved.color).toBe('#7764fc');
    expect(saved.source).toEqual(
      SOURCED_DOCUMENT.pages[0]![collection][0]!.source,
    );
  }
});

test('an annotation without a source reference shows no source row', async ({
  page,
}) => {
  await bootEditor(page);
  const { editor } = await openAnnotation(page, 'zones');
  await expect(editor.locator('[data-akey="source"]')).toHaveCount(0);
  await expect(editor.locator('[data-asource]')).toHaveCount(0);
});

/* ── anchors in a flow's waypoints ───────────────────────────────────────── */

test('an anchor waypoint is named in words, and picked from its own group', async ({
  page,
}) => {
  page.on('dialog', (d) => void d.accept());
  await bootEditor(page);
  await page.locator('#fInput').setInputFiles({
    name: 'anchored.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        title: 'Anchored flow',
        pages: [
          {
            id: 'p-anchor',
            name: 'Edge',
            viewBox: '0 0 1050 700',
            nodes: [
              { id: 'a', type: 'router', x: 300, y: 300, label: 'Core' },
              { id: 'b', type: 'router', x: 520, y: 300 },
            ],
            links: [{ id: 'a-b', type: 'line', from: 'a', to: 'b' }],
            anchors: [
              { id: 'a1', x: 700, y: 220 },
              { id: 'a2', x: 700, y: 380 },
            ],
            zones: [],
            flowPaths: [{ id: 'f1', label: 'Flow', waypoints: ['a', 'a1'] }],
            policyMarkers: [],
          },
        ],
        customNodes: [],
      }),
    ),
  });
  await expect(page.locator('#page-canvas [data-tds-node]')).toHaveCount(2);
  const { editor } = await openAnnotation(page, 'flowPaths');

  // A node's chip shows and says its label. An anchor's shows the anchor
  // icon and its number, and its buttons say "Anchor" in words: the icon is
  // hidden from a screen reader, and no symbol is read out in its place.
  const node = editor.locator('.refchip[data-id="a"]');
  await expect(node.locator('.reflbl')).toHaveText('Core');
  await expect(node.locator('.icon')).toHaveCount(3);
  await expect(node.getByRole('button')).toHaveText(['', '', '']);
  expect(
    await node
      .getByRole('button')
      .evaluateAll((buttons) => buttons.map((b) => b.ariaLabel)),
  ).toEqual(['Move Core earlier', 'Move Core later', 'Remove Core']);

  const anchor = editor.locator('.refchip[data-id="a1"]');
  await expect(anchor.locator('.reflbl')).toHaveText('Anchor 1');
  await expect(anchor.locator('.reflbl .icon use')).toHaveAttribute(
    'href',
    '#i-anchor',
  );
  await expect(
    anchor.getByRole('button', { name: 'Move Anchor 1 earlier' }),
  ).toHaveAttribute('title', 'Move earlier');
  await expect(
    anchor.getByRole('button', { name: 'Move Anchor 1 later' }),
  ).toHaveAttribute('title', 'Move later');
  await expect(
    anchor.getByRole('button', { name: 'Remove Anchor 1' }),
  ).toHaveAttribute('title', 'Remove');

  // The picker lists nodes by label (else type), then the anchors by number
  // under a heading of their own: an option cannot hold an icon to mark them.
  // The stop the route ends on cannot be added right after itself.
  const picker = editor.locator('select.refadd');
  await expect(picker).toHaveAttribute('title', 'Add by node');
  await expect(picker.locator('> option')).toHaveText([
    'add…',
    'Core',
    'Router',
  ]);
  await expect(picker.locator('optgroup')).toHaveCount(1);
  const anchors = picker.locator('optgroup[label="Anchors"] > option');
  await expect(anchors).toHaveText(['Anchor 1 (last stop)', 'Anchor 2']);
  await expect(anchors.first()).toBeDisabled();
  expect(
    await anchors.evaluateAll((options) =>
      options.map((o) => (o as HTMLOptionElement).value),
    ),
  ).toEqual(['a1', 'a2']);

  // Picked from the group, an anchor joins the route like a node does.
  await picker.selectOption('a2');
  await expect
    .poll(async () => (await savedElement(page, 'flowPaths', 'f1')).waypoints)
    .toEqual(['a', 'a1', 'a2']);
  await expect(
    page
      .locator('#inspector details.anno[data-acol="flowPaths"]')
      .getByRole('button', { name: 'Remove Anchor 2' }),
  ).toBeVisible();

  // On a page without anchors there is no empty group.
  await bootEditor(page);
  const plain = (await openAnnotation(page, 'flowPaths')).editor;
  await expect(plain.locator('select.refadd > option').first()).toHaveText(
    'add…',
  );
  await expect(plain.locator('select.refadd optgroup')).toHaveCount(0);
});

/* ── the name in the header ──────────────────────────────────────────────── */

test('the header follows a name while it is typed, and the field keeps the caret', async ({
  page,
}) => {
  await bootEditor(page);
  await clickNode(page, 'fw');
  const title = page.locator('#inspector .insp-title');
  const label = page.locator('#inspector input[data-key="label"]');
  await label.fill('');
  await label.pressSequentially('Edge <1>');
  await expect(title).toHaveText('Edge <1>');
  await expect(title).toHaveAttribute('title', 'Edge <1> (fw)');
  await expect(label).toBeFocused();
  await expect(label).toHaveValue('Edge <1>');

  // Without a label the node goes by its id, as when it is selected again.
  await label.fill('');
  const unnamed = await title.innerText();
  await clickLink(page, 'ec-fw');
  await clickNode(page, 'fw');
  await expect(title).toHaveText(unnamed);
});

/* ── the Type dropdown ───────────────────────────────────────────────────── */

test('the Type dropdown lists types by label, grouped like the node library', async ({
  page,
}) => {
  await bootEditor(page);
  await clickNode(page, 'fw');
  const type = page.locator('#i-type');
  await expect(type.locator('option:checked')).toHaveText('Firewall');
  await expect(type).toHaveValue('firewall');

  // The same headings, in the same order, as the library beside it.
  const headings = await page
    .locator('#palette-list .palette-h')
    .allInnerTexts();
  const groups = await type
    .locator('optgroup')
    .evaluateAll((els) => els.map((el) => (el as HTMLOptGroupElement).label));
  expect(groups.map((g) => g.toUpperCase())).toEqual(
    headings.map((h) => h.toUpperCase()),
  );

  // Picking by label changes the type.
  await type.selectOption({ label: 'Router' });
  await expect
    .poll(async () => (await savedElement(page, 'nodes', 'fw')).type)
    .toBe('router');
  await expect(page.locator('#i-type option:checked')).toHaveText('Router');

  // A link's types have no categories: labels, no groups.
  await clickLink(page, 'ec-fw');
  await expect(page.locator('#i-type optgroup')).toHaveCount(0);
  const linkType = await page.locator('#i-type').inputValue();
  const shown = await page.locator('#i-type option:checked').innerText();
  expect(shown.toLowerCase().replace(/\s+/g, '')).toBe(linkType.toLowerCase());
  expect(shown[0]).toBe(shown[0]!.toUpperCase());
});

/* ── The colour popover and keyboard focus ───────────────────────────────── */

test('a colour popover at the foot of a scrolled panel stays open', async ({
  page,
}) => {
  await bootEditor(page);
  // The flow path's colour button, at the panel's lower edge: moving focus
  // into its popover used to scroll the panel, and that scroll shut it (or
  // left it beside nothing).
  const flow = await openAnnotation(page, 'flowPaths');
  const button = flow.editor
    .locator('.colour-ctl')
    .first()
    .locator('[data-colour-open]');
  const panel = page.locator('#inspector');
  const before = await button.evaluate((el) => {
    const panel = el.closest('.inspector')!;
    const gap =
      el.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom;
    panel.scrollTop += gap - 4;
    (el as HTMLElement).focus({ preventScroll: true });
    return panel.scrollTop;
  });
  await page.keyboard.press('Enter');
  const pop = flow.editor.locator('.colour-pop').first();
  await expect(pop).toBeVisible();
  await page.waitForTimeout(300);
  await expect(pop).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(await panel.evaluate((el) => el.scrollTop)).toBe(before);
  // The panel scrolled by hand still closes it.
  await panel.evaluate((el) => el.scrollBy({ top: -40, behavior: 'instant' }));
  await expect(pop).toBeHidden();
});

test('the selected swatch and the focused one look different', async ({
  page,
}) => {
  await bootEditor(page);
  const flow = await openAnnotation(page, 'flowPaths');
  const control = flow.editor.locator('.colour-ctl').first();
  await control.locator('[data-colour-open]').focus();
  await page.keyboard.press('Enter');
  const selected = control.locator('.sw.on');
  await expect(selected).toBeFocused();
  const ring = (el: Element): string => {
    const s = getComputedStyle(el);
    return `${s.outlineStyle} ${s.outlineColor} ${s.boxShadow}`;
  };
  const focus = await page.evaluate(() =>
    getComputedStyle(document.documentElement)
      .getPropertyValue('--focus')
      .trim(),
  );
  // Focused and selected: the focus ring, and the selected marker inside.
  const both = await selected.evaluate(ring);
  expect(both).toContain('solid');
  expect(both).toContain('inset');
  // Tab on: the next swatch has the focus ring only, and the selected one
  // keeps its marker and loses the ring.
  await page.keyboard.press('Tab');
  const next = control.locator('.sw:focus');
  await expect(next).not.toHaveClass(/\bon\b/);
  const nextRing = await next.evaluate(ring);
  expect(nextRing).toContain('solid');
  expect(nextRing).not.toContain('inset');
  expect(await selected.evaluate(ring)).toMatch(/^none .*inset/);
  expect(
    await next.evaluate((el, colour) => {
      const probe = document.createElement('i');
      probe.style.color = colour;
      document.body.append(probe);
      const want = getComputedStyle(probe).color;
      probe.remove();
      return getComputedStyle(el).outlineColor === want;
    }, focus),
  ).toBe(true);
});

test('keyboard focus stays on the control after the panel redraws', async ({
  page,
}) => {
  await bootEditor(page);
  await clickNode(page, 'fw');
  const lock = page.locator('#inspector [data-head="lock"]');
  const more = page.locator('#inspector [data-head="more"]');

  // The lock toggle, twice: focus stays on it, so the second press reaches it.
  await page.locator('#i-type').focus();
  await page.keyboard.press('Tab');
  await expect(lock).toBeFocused();
  await page.keyboard.press('Space');
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  await expect(lock).toBeFocused();
  await page.keyboard.press('Space');
  await expect(lock).toHaveAttribute('aria-pressed', 'false');
  await expect(lock).toBeFocused();

  // A command from the "more" menu: back on the menu's button.
  await page.keyboard.press('Tab');
  await expect(more).toBeFocused();
  await page.keyboard.press('Enter');
  await page
    .locator('.menu-item', { hasText: 'Bring to front' })
    .first()
    .focus();
  await page.keyboard.press('Enter');
  await expect(more).toBeFocused();

  // A swatch: back on the colour button, which shows the new colour.
  const colour = page.locator('#inspector .colour-btn').first();
  await colour.focus();
  await page.keyboard.press('Enter');
  // Back from the hex field: the colour picker, the three sliders, the swatches.
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#inspector .colour-pop .sw:focus')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page.locator('#inspector .colour-btn').first()).toBeFocused();
  await expect(page.locator('#inspector .colour-pop:visible')).toHaveCount(0);

  // Delete from the menu: the element is gone, focus goes to the tab shown.
  await more.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(page.locator('#page-canvas [data-tds-node="fw"]')).toHaveCount(
    0,
  );
  await expect(page.locator('#insp-tab-page')).toBeFocused();
});

test('a zone picked on the canvas is edited on the panel grid, without a card', async ({
  page,
}) => {
  await bootEditor(page);
  await openFixture(page, 'zone-orthogonal.json');
  const z = await page.evaluate(() => {
    const svg = document.querySelector('#overlay') as SVGSVGElement;
    const p = new DOMPoint(400, 280).matrixTransform(svg.getScreenCTM()!);
    return { x: p.x, y: p.y };
  });
  await page.mouse.click(z.x, z.y);
  await expect(page.locator('#insp-tab-selection')).toHaveText('Zone');
  await expect(page.locator('#inspector details.anno')).toHaveCount(0);
  const editor = page.locator('#inspector .anno-solo[data-acol="zones"]');
  await expect(editor).toHaveCount(1);
  // Its fields still write the zone.
  const label = editor.locator('input[data-akey="label"]');
  await label.fill('Core');
  expect((await savedElement(page, 'zones', 'z1')).label).toBe('Core');
  // Its controls start where the panel's do: after the 96px label column
  // and its 8px gap.
  const offset = await editor
    .locator('label.insp-row > :nth-child(2)')
    .first()
    .evaluate(
      (el) =>
        el.getBoundingClientRect().left -
        document.querySelector('#inspector')!.getBoundingClientRect().left,
    );
  expect(Math.round(offset)).toBe(104);
});

test('a link’s “more” menu steps it backward and forward', async ({ page }) => {
  await bootEditor(page);
  await clickLink(page, 'ec-fw');
  await page.locator('#inspector [data-head="more"]').click();
  await expect(page.locator('.menu-item')).toContainText([
    'Bring to front',
    'Bring forward',
    'Send backward',
    'Send to back',
  ]);
  // The canvas draws links in the document's order.
  const order = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('#page-canvas g[data-tds-link]')].map(
        (g) => (g as SVGGElement).dataset.tdsLink,
      ),
    );
  const before = await order();
  expect(before.indexOf('ec-fw')).toBeGreaterThan(0);
  await page.locator('.menu-item', { hasText: 'Send backward' }).click();
  await expect
    .poll(async () => (await order()).indexOf('ec-fw'))
    .toBe(before.indexOf('ec-fw') - 1);
  await expect
    .poll(async () =>
      (await savedDocument(page)).pages[0]!.links.map((l) => l.id),
    )
    .toEqual(await order());
});

test('controls the panel shows more than once have names of their own', async ({
  page,
}) => {
  await bootEditor(page);
  // The Story buttons say what they act on; the count describes Choose….
  const choose = page.locator('#p-emph-choose');
  await expect(choose).toHaveAccessibleName('Choose emphasized elements');
  await expect(choose).toHaveText('Choose…');
  await expect(choose).toHaveAccessibleDescription(/^\d+ of \d+$/);
  await expect(page.locator('#p-emph-clear')).toHaveAccessibleName(
    'Clear emphasis',
  );
  // Each annotation editor is a group named for its annotation.
  await inspectorSection(page, 'Annotations');
  for (const editor of await page.locator('#inspector details.anno').all())
    await expect(editor).toHaveAccessibleName(
      /^(Zone|Flow path|Policy marker) /,
    );

  // Two nodes: the format buttons, across their section with no row label.
  await clickNode(page, 'fw');
  await page.keyboard.down('Shift');
  await clickNode(page, 'ec');
  await page.keyboard.up('Shift');
  await expect(page.locator('#i-copyfmt')).toHaveAccessibleName('Copy format');
  await expect(page.locator('#i-pastefmt')).toHaveAccessibleName(
    'Paste format',
  );
  await expect(
    page.locator('#inspector details[data-group="Format"] .insp-row'),
  ).toHaveCount(0);
  await expect(
    page.locator('#inspector details[data-group="Arrange"]'),
  ).toContainText('Select three or more nodes to distribute.');

  // A node's metadata fields are named for what they hold.
  await page.keyboard.press('Escape');
  await clickNode(page, 'fw');
  await inspectorSection(page, 'Data');
  await expect(page.locator('#inspector .meta-nk')).toHaveAccessibleName(
    'New metadata key',
  );
  await expect(page.locator('#inspector .meta-nv')).toHaveAccessibleName(
    'New metadata value',
  );
});

test('the Data count shows only once a value is set', async ({ page }) => {
  await bootEditor(page);
  // A new node from the library: nothing in its Data section is set.
  await page.locator('.pitem').first().click();
  const data = page.locator('#inspector details[data-group="Data"]');
  await expect(data).toHaveCount(1);
  await expect(data.locator('.insp-count')).toHaveCount(0);
  await inspectorSection(page, 'Data');
  const tooltip = data.locator('input[data-key="tooltip"]');
  await tooltip.fill('core firewall');
  await tooltip.press('Tab');
  // Drawn again for the node, the section counts the value.
  const id = (await page
    .locator('#page-canvas [data-tds-node]')
    .last()
    .getAttribute('data-tds-node'))!;
  await page.keyboard.press('Escape');
  await clickNode(page, id);
  await expect(data.locator('.insp-count')).toHaveText('1');
});

test('a link’s two sides take the row under their label', async ({ page }) => {
  await bootEditor(page);
  await clickLink(page, 'ec-fw');
  const from = page.locator('#inspector select[data-key="fromPort"]');
  const row = page.locator('#inspector .insp-row.col', {
    has: page.locator('select[data-key="fromPort"]'),
  });
  await expect(row).toHaveCount(1);
  await expect(row.locator('select[data-key="toPort"]')).toHaveCount(1);
  await expect(from).toHaveAccessibleName('From side');
  // The automatic choice in short; its value, and so what it writes, is the
  // same.
  const auto = from.locator('option[value=""]');
  await expect(auto).toHaveText('Auto (facing)');
  await expect(auto).toHaveAttribute('title', 'Auto (facing other end)');
  // Nothing of the shown choice is cut off.
  expect(
    await from.evaluate((el) => {
      const s = el as HTMLSelectElement;
      const probe = document.createElement('span');
      probe.style.font = getComputedStyle(s).font;
      probe.textContent = s.selectedOptions[0]!.text;
      document.body.append(probe);
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      const cs = getComputedStyle(s);
      const room =
        s.clientWidth -
        parseFloat(cs.paddingLeft) -
        parseFloat(cs.paddingRight);
      return width <= room;
    }),
  ).toBe(true);
  await from.selectOption('n');
  await expect
    .poll(async () => (await savedElement(page, 'links', 'ec-fw')).fromPort)
    .toBe('n');
});

test('a Problems label with warnings is readable in the light theme', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('topology-dojo:theme', 'light'),
  );
  await bootEditor(page);
  await expect(page.locator('html')).toHaveClass(/light/);
  await page.locator('.pitem').first().click();
  await page.keyboard.press('Control+d');
  await expect(page.locator('#problems-dock')).toHaveClass(/has-warn/);
  // The label is in the warning colour for text, not the fill colour. Its
  // colour changes over a short transition, so the value is read until it
  // settles.
  const token = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--status-warn-fg)';
    document.body.append(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return want;
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          getComputedStyle(
            document.querySelector('#problems-toggle .pt-label')!,
          ).color,
      ),
    )
    .toBe(token);
});
