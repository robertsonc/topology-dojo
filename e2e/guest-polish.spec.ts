import { test, expect, type Page } from '@playwright/test';
import {
  bootEditor,
  confirmReplace,
  inspectorTab,
  menuCommand,
  statusCount,
  statusText,
} from './helpers.js';

/* What a guest ran into on three first visits: a template, the SD-WAN
 * generator and a diagram drawn from scratch. */

const tile = (page: Page, name: string) =>
  page.locator('.pitem', {
    has: page.locator(`.plabel:text-is("${name}")`),
  });

/** Where the page's node `i` is on screen (its centre). */
async function nodeAt(
  page: Page,
  i: number,
): Promise<{ x: number; y: number }> {
  await expect(page.locator('#saved')).toHaveText('✓ saved');
  return page.evaluate((i) => {
    const doc = JSON.parse(localStorage.getItem('topology-dojo:doc')!) as {
      pages: { nodes: { x: number; y: number }[] }[];
    };
    const n = doc.pages[0]!.nodes[i]!;
    const svg = document.querySelector('#overlay') as SVGSVGElement;
    const p = new DOMPoint(n.x, n.y).matrixTransform(svg.getScreenCTM()!);
    return { x: p.x, y: p.y };
  }, i);
}

test('replacing asks only when there is work to lose, in one dialog', async ({
  page,
}) => {
  const native: string[] = [];
  page.on('dialog', (d) => {
    native.push(d.message());
    void d.dismiss();
  });
  await bootEditor(page);
  const question = page.getByRole('alertdialog');
  // The untouched sample, then the blank page that came in its place.
  await menuCommand(page, 'file.new');
  await expect.poll(() => statusCount(page, 'nodes')).toBe(0);
  await menuCommand(page, 'file.new');
  await expect(question).toHaveCount(0);

  // A blank page with a brand colour of one's own is work too.
  await inspectorTab(page, 'document');
  await page.locator('#dpAccent').evaluate((el: HTMLInputElement) => {
    el.value = '#aa3366';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await menuCommand(page, 'file.new');
  await expect(question).toContainText('Replace the current diagram?');
  await confirmReplace(page);
  await menuCommand(page, 'file.new');
  await expect(question).toHaveCount(0);

  await tile(page, 'Router').click();
  await expect.poll(() => statusCount(page, 'nodes')).toBe(1);
  await menuCommand(page, 'file.new');
  await expect(question).toContainText('Replace the current diagram?');
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  expect(await statusCount(page, 'nodes')).toBe(1);
  await menuCommand(page, 'file.new');
  await confirmReplace(page);
  await expect.poll(() => statusCount(page, 'nodes')).toBe(0);
  expect(native).toEqual([]);
});

test('a reload keeps the zoom, and the place, that was on screen', async ({
  page,
}) => {
  await bootEditor(page);
  await menuCommand(page, 'file.new');
  await expect.poll(() => statusCount(page, 'nodes')).toBe(0);
  // Never zoomed: a page that was blank at the last fit must not jump either.
  await tile(page, 'Router').click();
  const opened = await statusText(page, 'zoom');
  await expect(page.locator('#saved')).toHaveText('✓ saved');
  const router = page.locator('#page-canvas [data-tds-node]');
  const before = (await router.boundingBox())!.x;
  await page.reload();
  await expect.poll(() => statusCount(page, 'nodes')).toBe(1);
  await expect.poll(() => statusText(page, 'zoom')).toBe(opened);
  await expect
    .poll(async () => Math.abs((await router.boundingBox())!.x - before))
    .toBeLessThan(1);

  await menuCommand(page, 'view.zoomIn');
  const zoomed = await statusText(page, 'zoom');
  expect(zoomed).not.toBe(opened);
  await page.reload();
  await expect.poll(() => statusText(page, 'zoom')).toBe(zoomed);
});

test('three library clicks leave the Problems panel nothing to say', async ({
  page,
}) => {
  await bootEditor(page);
  await menuCommand(page, 'file.new');
  for (const name of ['Firewall', 'L3 Switch', 'Router'])
    await tile(page, name).click();
  await expect.poll(() => statusCount(page, 'nodes')).toBe(3);
  await expect(page.locator('#problems')).not.toContainText(/too close/);
  await expect(page.locator('#sb-problems')).not.toHaveClass(/has-/);
});

test('the link tool draws by dragging, and its hint says how', async ({
  page,
}) => {
  await bootEditor(page);
  await menuCommand(page, 'file.new');
  for (const name of ['Firewall', 'Router']) await tile(page, name).click();
  const a = await nodeAt(page, 0);
  const b = await nodeAt(page, 1);
  await page.locator('#tLink').click();
  const hint = page.locator('#statusbar .sb-hint');
  await expect(hint).toContainText('drag from one node to another');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await expect(hint).toContainText('now click the node to link to');
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => statusCount(page, 'links')).toBe(1);
});

test('the bar of a vertical link leaves the nodes at its ends in view', async ({
  page,
}) => {
  await bootEditor(page);
  await page.evaluate(() =>
    localStorage.setItem(
      'topology-dojo:doc',
      JSON.stringify({
        title: 'Vertical',
        pages: [
          {
            id: 'p1',
            name: 'Page 1',
            nodes: [
              { id: 'r', type: 'router', x: 500, y: 200, label: 'R1' },
              { id: 's', type: 'switch', x: 500, y: 420, label: 'S1' },
            ],
            links: [{ id: 'l', type: 'line', from: 'r', to: 's' }],
          },
        ],
      }),
    ),
  );
  await page.reload();
  await expect.poll(() => statusCount(page, 'links')).toBe(1);
  const box = async (sel: string) => (await page.locator(sel).boundingBox())!;
  const r = await box('#page-canvas [data-tds-node="r"]');
  const s = await box('#page-canvas [data-tds-node="s"]');
  await page.mouse.click(r.x + r.width / 2, (r.y + r.height + s.y) / 2 + 9);
  await expect(page.locator('#mbStyle')).toBeVisible();
  const bar = await box('.mini-bar');
  for (const n of [r, s])
    expect(
      bar.x < n.x + n.width &&
        n.x < bar.x + bar.width &&
        bar.y < n.y + n.height &&
        n.y < bar.y + bar.height,
    ).toBe(false);
});

test('a refused link width says why', async ({ page }) => {
  await bootEditor(page);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Escape');
  const line = page.locator('#page-canvas [data-tds-link]').first();
  const id = await line.getAttribute('data-tds-link');
  await page.evaluate((id) => {
    const p = document.querySelector<SVGGeometryElement>(
      `#page-canvas [data-tds-link="${id}"] :is(path, line)`,
    )!;
    p.setAttribute('data-e2e', '1');
  }, id);
  const at = await page.locator('[data-e2e="1"]').evaluate((el) => {
    const g = el as SVGGeometryElement;
    const m = g.getPointAtLength(g.getTotalLength() * 0.4);
    const p = new DOMPoint(m.x, m.y).matrixTransform(g.getScreenCTM()!);
    return { x: p.x, y: p.y };
  });
  await page.mouse.click(at.x, at.y);
  await inspectorTab(page, 'selection');
  const width = page.locator('#inspector [data-key="strokeWidth"]');
  await width.fill('-5');
  await width.press('Tab');
  await expect(width).toHaveValue('');
  await expect(page.locator('.insp-field-note')).toHaveText(
    /^.*width: Must be more than 0\.$/i,
  );
  await width.fill('3');
  await expect(page.locator('.insp-field-note')).toHaveCount(0);
});

test('passing over the menu bar does not switch menus; resting on it does', async ({
  page,
}) => {
  await bootEditor(page);
  const top = (key: string) => page.locator(`#menubar [data-menu="${key}"]`);
  await top('file').click();
  const from = (await top('file').boundingBox())!;
  const to = (await top('help').boundingBox())!;
  const y = from.y + from.height / 2;
  await page.mouse.move(to.x + to.width + 40, y, { steps: 6 });
  await page.waitForTimeout(300);
  await expect(top('file')).toHaveAttribute('aria-expanded', 'true');
  await top('view').hover();
  await expect(top('view')).toHaveAttribute('aria-expanded', 'true');
});

test('a device has an IP address field, kept as metadata', async ({ page }) => {
  await bootEditor(page);
  await menuCommand(page, 'file.new');
  await tile(page, 'Router').click();
  await page.locator('#inspector summary', { hasText: 'Data' }).click();
  await page.getByLabel('IP address').fill('10.1.2.3/24');
  await expect(page.locator('#saved')).toHaveText('✓ saved');
  const meta = await page.evaluate(
    () =>
      (
        JSON.parse(localStorage.getItem('topology-dojo:doc')!) as {
          pages: { nodes: { meta?: unknown }[] }[];
        }
      ).pages[0]!.nodes[0]!.meta,
  );
  expect(meta).toEqual({ ip: '10.1.2.3/24' });
});

test('a guest load asks who is signed in without an error', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.route(
    (url) => url.pathname === '/api/me',
    (route) =>
      route.fulfill(
        new URL(route.request().url()).searchParams.get('optional') === '1'
          ? { json: { login: null } }
          : { status: 401, json: {} },
      ),
  );
  await bootEditor(page);
  await expect(page.locator('#userChip')).toHaveText(/Sign in/);
  expect(errors).toEqual([]);
});
