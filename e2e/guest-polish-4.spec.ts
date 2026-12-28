import { test, expect, type Page } from '@playwright/test';
import {
  bootEditor,
  inspectorSection,
  inspectorTab,
  nodeBox,
  statusCount,
} from './helpers.js';

/**
 * What was left of the first-time user's findings when they checked again:
 * marks of a hidden node that stayed on the canvas, and a second link drawn
 * by dragging that never came.
 */

async function openDocument(page: Page, document: object): Promise<void> {
  await bootEditor(page);
  await page.evaluate(
    (json) => localStorage.setItem('topology-dojo:doc', json),
    JSON.stringify(document),
  );
  await page.reload();
  await expect.poll(() => statusCount(page, 'nodes')).toBe(2);
}

const centre = async (page: Page, id: string) => {
  const b = await nodeBox(page, id);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, half: b.width / 2 };
};

test('a hidden layer takes the marks of its nodes along', async ({ page }) => {
  await openDocument(page, {
    title: 'Layers',
    layers: [{ id: 'ov', name: 'Overlay' }],
    pages: [
      {
        id: 'p1',
        name: 'Page 1',
        nodes: [
          { id: 'a', type: 'router', x: 300, y: 300, label: 'A' },
          // A tier nobody declared: a problem, so the node has a badge.
          {
            id: 'b',
            type: 'switch',
            x: 640,
            y: 300,
            label: 'B',
            layer: 'ov',
            tier: 'nowhere',
          },
        ],
        links: [],
      },
    ],
  });
  const badge = page.locator('#overlay [data-badge-id="b"]');
  const dots = page.locator('#minimap .mm-node');
  const eye = page.locator('.layer-eye').first();
  // The connection dots of a hovered node are the overlay's accent circles.
  const marks = page.locator('#overlay > circle');
  const at = await centre(page, 'b');
  await expect(badge).toHaveCount(1);
  await expect(dots).toHaveCount(2);
  await page.mouse.move(at.x, at.y);
  await expect(marks).not.toHaveCount(0);

  await inspectorTab(page, 'document');
  await inspectorSection(page, 'Layers');
  await eye.click();
  await expect(page.locator('#page-canvas [data-tds-node="b"]')).toHaveCount(0);
  await expect(badge).toHaveCount(0);
  await expect(dots).toHaveCount(1);
  // Over its old spot and outwards, past its dots and its arrows.
  for (let off = 0; off <= at.half + 40; off += 6) {
    await page.mouse.move(at.x + off, at.y);
    await expect(marks).toHaveCount(0);
  }

  await eye.click();
  await expect(badge).toHaveCount(1);
  await expect(dots).toHaveCount(2);
});

test('links between the same two nodes can be dragged out one after another', async ({
  page,
}) => {
  await openDocument(page, {
    title: 'Parallel',
    pages: [
      {
        id: 'p1',
        name: 'Page 1',
        nodes: [
          { id: 'a', type: 'router', x: 300, y: 300, label: 'A' },
          { id: 'b', type: 'switch', x: 640, y: 300, label: 'B' },
        ],
        links: [{ id: 'l', type: 'line', from: 'a', to: 'b' }],
      },
    ],
  });
  const a = await centre(page, 'a');
  const b = await centre(page, 'b');
  await page.locator('#tLink').click();
  for (const [from, to, links] of [
    [a, b, 2],
    [a, b, 3],
    [b, a, 4],
  ] as const) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => statusCount(page, 'links')).toBe(links);
    await expect(page.locator('#statusbar .sb-hint')).toContainText(
      'drag from one node to another',
    );
  }
  // The browser had taken the drag for one of the text it had selected.
  expect(await page.evaluate(() => getSelection()!.toString())).toBe('');
});
