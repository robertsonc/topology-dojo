import { deflateSync, crc32 } from 'node:zlib';
import { test, expect, type Page } from '@playwright/test';
import { bootEditor, clickNode, savedDocument } from './helpers.js';

/**
 * What the browser QA pass of December 29 found in the Library and history
 * section: cut and paste dropped the flows, badges and zone memberships of
 * what was cut (B10), and no picture could be uploaded (B15). The dev server
 * sends the policy the Worker sends (worker/csp.ts), which is what blocked the
 * pictures.
 */

const node = (id: string, x: number, y: number) => ({
  id,
  type: 'router',
  x,
  y,
  label: id.toUpperCase(),
});

async function open(page: Page): Promise<void> {
  await bootEditor(page);
  await page.evaluate(
    (json) => localStorage.setItem('topology-dojo:doc', json),
    JSON.stringify({
      title: 'Cut',
      customNodes: [],
      pages: [
        {
          id: 'p1',
          name: 'One',
          viewBox: '0 0 1050 700',
          nodes: [
            node('a', 250, 300),
            node('b', 500, 300),
            node('c', 750, 300),
          ],
          links: [
            { id: 'ab', type: 'line', from: 'a', to: 'b' },
            { id: 'bc', type: 'line', from: 'b', to: 'c' },
          ],
          anchors: [],
          zones: [{ id: 'z', label: 'Branch', nodes: ['a', 'b'] }],
          flowPaths: [{ id: 'f', label: 'Voice', waypoints: ['a', 'b', 'c'] }],
          policyMarkers: [
            { id: 'm', type: 'allow', nodeId: 'b', flowPathId: 'f' },
          ],
        },
      ],
    }),
  );
  await page.reload();
  await expect(page.locator('#page-canvas [data-tds-node="a"]')).toBeVisible();
}

/** How much of each kind the saved page holds. */
const counts = async (page: Page) => {
  const p = (await savedDocument(page)).pages[0]! as unknown as Record<
    string,
    { nodes?: string[]; waypoints?: string[] }[]
  >;
  return {
    nodes: p.nodes!.length,
    links: p.links!.length,
    members: p.zones!.map((z) => z.nodes!.length),
    stops: p.flowPaths!.map((f) => f.waypoints!.length),
    markers: p.policyMarkers!.length,
  };
};
const WHOLE = { nodes: 3, links: 2, members: [2], stops: [3], markers: 1 };

test('everything cut and pasted keeps its flow, badge and zone', async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+x');
  await expect
    .poll(() => counts(page))
    .toEqual({ nodes: 0, links: 0, members: [0], stops: [], markers: 0 });
  await page.keyboard.press('Control+v');
  await expect.poll(() => counts(page)).toEqual(WHOLE);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect.poll(() => counts(page)).toEqual(WHOLE);
  expect((await savedDocument(page)).pages[0]!.nodes.map((n) => n.id)).toEqual([
    'a',
    'b',
    'c',
  ]);
});

test('a link on its own can be cut and pasted back', async ({ page }) => {
  await open(page);
  const at = await page.evaluate(() => {
    const mid = (id: string) => {
      const r = document
        .querySelector(`#page-canvas [data-tds-node="${id}"]`)!
        .getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };
    const [b, c] = [mid('b'), mid('c')];
    return { x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 };
  });
  await page.mouse.click(at.x, at.y);
  await page.keyboard.press('Control+x');
  await expect.poll(async () => (await counts(page)).links).toBe(1);
  await page.keyboard.press('Control+v');
  await expect.poll(() => counts(page)).toEqual(WHOLE);
});

test('a paste says when a selected link had to be left out', async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press('Control+a');
  await page.keyboard.down('Shift');
  await clickNode(page, 'c');
  await page.keyboard.up('Shift');
  await page.keyboard.press('Control+x'); // a, b and both links
  await page.locator('#addPage').click();
  await page.keyboard.press('Control+v');
  await expect(page.locator('#canvas-note')).toContainText(
    'One link was not pasted',
  );
});

/** A small, valid PNG in one colour. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits a channel, RGB
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.alloc(width * 3, Buffer.from([1, 169, 130])),
  ]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const upload = (page: Page, name: string, mimeType: string, buffer: Buffer) =>
  page
    .locator('input[type=file][accept="image/*"]')
    .setInputFiles({ name, mimeType, buffer });

test('a picture can be uploaded under the policy visitors get', async ({
  page,
}) => {
  const said: string[] = [];
  page.on('dialog', (d) => {
    said.push(d.message());
    void d.accept();
  });
  await open(page);
  const policy = (await page.request.get('/')).headers()[
    'content-security-policy'
  ];
  expect(policy).toContain("img-src 'self' data:;");

  await upload(page, 'logo.png', 'image/png', png(64, 40));
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#01a982"/></svg>';
  await upload(page, 'mark.svg', 'image/svg+xml', Buffer.from(svg));
  const images = async () =>
    (await savedDocument(page)).pages[0]!.nodes.filter(
      (n) => n.type === 'image',
    );
  await expect.poll(async () => (await images()).length).toBe(2);
  expect(said).toEqual([]);
  expect((await images()).map((n) => [n.label, n.imageW, n.imageH])).toEqual([
    ['logo', 64, 40],
    ['mark', 80, 40],
  ]);
  for (const n of await images())
    expect(n.imageHref).toMatch(/^data:image\/png;base64,/);
  // It is drawn, not only stored.
  await expect(page.locator('#page-canvas image')).toHaveCount(2);

  // What is not a picture is still refused, in words.
  await upload(page, 'notes.png', 'image/png', Buffer.from('not a picture'));
  await expect.poll(() => said.join()).toContain('not a readable image file');
});
