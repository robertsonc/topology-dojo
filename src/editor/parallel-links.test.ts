import { beforeAll, describe, expect, it } from 'vitest';
import type { Page } from '../pages/model.js';
import type { LinkConfig } from '../vendor/topology-ds.js';
import { linkEndpoints } from '../render/link-attach.js';
import { BEND_LANE, courseBeside, shiftBends } from './parallel-links.js';
import { blankPage, harness, installEditorGlobals } from './test-harness.js';

beforeAll(installEditorGlobals);

function pair(link: Partial<LinkConfig> = {}): Page {
  const page = blankPage();
  page.nodes = [
    { id: 'a', type: 'router', x: 200, y: 200, label: 'A' },
    { id: 'b', type: 'router', x: 600, y: 400, label: 'B' },
  ];
  page.links = [{ id: 'l', type: 'line', from: 'a', to: 'b', ...link }];
  return page;
}
const at =
  (page: Page) =>
  (id: string): { x: number; y: number } | undefined =>
    page.nodes.find((n) => n.id === id);

describe('a further link between linked nodes', () => {
  it('takes the routing of the one that is there, turned round when drawn back', () => {
    const page = pair({
      lineStyle: 'orthogonal',
      fromPort: 'e',
      toPort: 'n',
      cornerRadius: 12,
    });
    const model = page.links[0]!;
    expect(courseBeside(model, page.links, 'a', 'b', at(page))).toEqual({
      lineStyle: 'orthogonal',
      cornerRadius: 12,
      fromPort: 'e',
      toPort: 'n',
    });
    expect(courseBeside(model, page.links, 'b', 'a', at(page))).toMatchObject({
      fromPort: 'n',
      toPort: 'e',
    });
  });

  it('puts the bends one lane aside, and the next link in the next free lane', () => {
    const page = pair({ waypoints: [{ x: 600, y: 200 }] });
    const model = page.links[0]!;
    const lanes: { x: number; y: number }[] = [{ x: 600, y: 200 }];
    for (let i = 0; i < 3; i++) {
      const { waypoints } = courseBeside(model, page.links, 'a', 'b', at(page));
      page.links.push({ ...model, id: `l${i}`, waypoints: waypoints! });
      lanes.push(waypoints![0]!);
    }
    lanes.forEach((p, i) =>
      lanes
        .slice(i + 1)
        .forEach((q) =>
          expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThanOrEqual(
            BEND_LANE,
          ),
        ),
    );
  });

  it('keeps every leg the same distance from the one it follows', () => {
    const [p] = shiftBends(
      { x: 0, y: 0 },
      [{ x: 100, y: 0 }],
      { x: 100, y: 100 },
      10,
    );
    expect(p).toEqual({ x: 90, y: 10 });
  });
});

describe('Duplicate on a selected link', () => {
  for (const [name, link] of [
    ['straight', {}],
    ['orthogonal', { lineStyle: 'orthogonal' }],
    ['curved', { lineStyle: 'curved' }],
    ['bent', { waypoints: [{ x: 600, y: 200 }] }],
  ] as [string, Partial<LinkConfig>][])
    it(`adds a second ${name} link beside it, selected, in one undo step`, () => {
      const h = harness(pair({ ...link, label: '10G', color: '#0072ce' }));
      h.editor.focusLink('l');
      h.editor.duplicateSelection();
      const { links } = h.editor.page;
      expect(links).toHaveLength(2);
      expect(links[1]).toMatchObject({
        from: 'a',
        to: 'b',
        label: '10G',
        color: '#0072ce',
      });
      expect(links[1]!.id).not.toBe('l');
      expect(h.editor.getSelectedLink()?.id).toBe(links[1]!.id);
      // Drawn apart: other ends, or other bends.
      const [e0, e1] = links.map((l) => linkEndpoints(h.editor.page, l)!);
      expect([e0, links[0]!.waypoints]).not.toEqual([e1, links[1]!.waypoints]);
      h.editor.undo();
      expect(h.editor.page.links).toHaveLength(1);
    });
});

describe('parallel links as drawn', () => {
  it('orthogonal siblings keep their distance on both legs', () => {
    const page = pair({ lineStyle: 'orthogonal' });
    page.links.push({ ...page.links[0]!, id: 'm' });
    const [a, b] = page.links.map((l) => linkEndpoints(page, l)!);
    // The first leg runs level, the last one upright.
    expect(Math.abs(a!.from.y - b!.from.y)).toBeGreaterThan(8);
    expect(Math.abs(a!.to.x - b!.to.x)).toBeGreaterThan(8);
  });
});
