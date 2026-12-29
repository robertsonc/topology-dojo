import { test, expect, type Page } from '@playwright/test';
import { bootEditor, clickNode, savedDocument } from './helpers.js';

/**
 * QA case C08: double-clicking a port name drawn as a pill added two connected
 * routers, one per click, instead of opening the name for editing. The arrow
 * that adds a connected node lay on the pill.
 */

const router = (id: string, x: number, y: number) => ({
  id,
  type: 'router',
  x,
  y,
  label: id,
});

test.beforeEach(async ({ page }) => {
  await bootEditor(page);
  await page.evaluate(
    (json) => localStorage.setItem('topology-dojo:doc', json),
    JSON.stringify({
      title: 'Pills',
      customNodes: [],
      pages: [
        {
          id: 'p1',
          name: 'One',
          viewBox: '0 0 1050 700',
          portLabels: 'pill',
          linkAttach: { distribute: true },
          nodes: [
            router('top', 500, 180),
            router('bottom', 500, 520),
            router('left', 180, 180),
          ],
          links: [
            {
              id: 'down',
              type: 'line',
              from: 'top',
              to: 'bottom',
              fromLabel: 'Gi0/1',
              toLabel: 'Gi0/2',
            },
            {
              id: 'across',
              type: 'line',
              from: 'left',
              to: 'top',
              toLabel: 'Te1/2',
            },
          ],
          anchors: [],
          zones: [],
          flowPaths: [],
          policyMarkers: [],
        },
      ],
    }),
  );
  await page.reload();
});

/** The middle of the pill at one end of a link, on screen. */
async function pill(
  page: Page,
  link: string,
  end: 'from' | 'to',
): Promise<{ x: number; y: number }> {
  const box = (await page
    .locator(
      `.tds-port-pills g[data-link-id="${link}"][data-end="${end}"] rect`,
    )
    .boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

for (const [link, end, was, next] of [
  ['down', 'from', 'Gi0/1', 'Gi0/0'],
  ['down', 'to', 'Gi0/2', 'Gi0/3'],
  ['across', 'to', 'Te1/2', 'Te1/0/1'],
] as const)
  test(`double-clicking the pill ${was} edits that port`, async ({ page }) => {
    const at = await pill(page, link, end);
    await page.mouse.move(at.x, at.y, { steps: 6 });
    await page.mouse.dblclick(at.x, at.y);
    await expect(page.locator('input:focus')).toHaveValue(was);
    await page.keyboard.press('Control+a');
    await page.keyboard.type(next);
    await page.keyboard.press('Enter');

    const saved = async () => (await savedDocument(page)).pages[0]!;
    await expect
      .poll(async () => {
        const l = (await saved()).links.find((x) => x.id === link)!;
        return end === 'from' ? l.fromLabel : l.toLabel;
      })
      .toBe(next);
    expect((await saved()).nodes).toHaveLength(3);
    expect((await saved()).links).toHaveLength(2);
  });

test('the arrow that adds a node is clear of the pill and still works', async ({
  page,
}) => {
  await clickNode(page, 'top');
  const arrow = (await page
    .locator('#overlay [data-qc="s"] path')
    .boundingBox())!;
  const name = (await page
    .locator('.tds-port-pills g[data-link-id="down"][data-end="from"] rect')
    .boundingBox())!;
  expect(arrow.y).toBeGreaterThanOrEqual(name.y + name.height);
  await page.mouse.click(arrow.x + arrow.width / 2, arrow.y + arrow.height / 2);
  await expect
    .poll(async () => (await savedDocument(page)).pages[0]!.nodes.length)
    .toBe(4);
});
