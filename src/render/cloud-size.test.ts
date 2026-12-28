/**
 * A cloud's size, engine against mirror: what `renderPageToSVG` draws is what
 * the headless geometry says, and a cloud without a size draws as it always
 * did (the goldens pin that byte for byte).
 */
import { describe, expect, it } from 'vitest';
import { drawnBounds, drawnHalf, nodeHalf } from '../api/geometry.js';
import { drawnLinkColor } from '../api/link-styles.js';
import { LINK_TYPES } from '../api/builtins.js';
import type { Page } from '../pages/model.js';
import { hitTestNode } from '../editor/geometry.js';
import { renderPageToSVG } from '../server/render.js';
import { pageFramedForExport } from './content-bounds.js';
import type { NodeConfig } from '../vendor/topology-ds.js';
import { cloudSize } from './cloud-size.js';
import { nodeLabelPos } from './label-placement.js';

function page(nodes: NodeConfig[], links: Page['links'] = []): Page {
  return {
    id: 'p',
    name: 'P',
    viewBox: '0 0 1000 700',
    nodes,
    links,
    anchors: [],
    zones: [],
    flowPaths: [],
    policyMarkers: [],
  };
}
/** The outlined (stroked) ellipse of the only cloud drawn. */
function outline(n: NodeConfig): { rx: number; ry: number } {
  const svg = renderPageToSVG(page([n]));
  const tag = [...svg.matchAll(/<ellipse[^>]*>/g)]
    .map((m) => m[0])
    .find((t) => t.includes('stroke='))!;
  const num = (k: string): number =>
    Number(new RegExp(` ${k}="([^"]+)"`).exec(tag)![1]);
  return { rx: num('rx'), ry: num('ry') };
}

describe('cloud size', () => {
  for (const type of ['cloud', 'overlayCloud'])
    it(`${type}: drawn at the size given, and measured the same`, () => {
      const base: NodeConfig = { id: 'c', type, x: 400, y: 300, label: 'C' };
      for (const size of [
        {},
        { shapeWidth: 260, shapeHeight: 120 },
        { shapeWidth: 260 },
        { shapeHeight: 5 },
      ]) {
        const n = { ...base, ...size };
        const drawn = outline(n);
        expect(drawnHalf(n)).toEqual({ w: drawn.rx, h: drawn.ry });
      }
      expect(outline(base)).toEqual({ rx: 62, ry: 34 });
      expect(outline({ ...base, shapeWidth: 260 })).toEqual({
        rx: 130,
        ry: 34,
      });
      expect(outline({ ...base, shapeHeight: 5 }).ry).toBe(12);
    });

  it('saas grows, keeps its icon square, and its label moves clear', () => {
    const n: NodeConfig = {
      id: 'c',
      type: 'saas',
      x: 400,
      y: 300,
      label: 'Apps',
      shapeWidth: 204,
      shapeHeight: 80,
    };
    expect(outline(n)).toEqual({ rx: 102, ry: 40 });
    const svg = renderPageToSVG(page([n]));
    expect(svg).toContain('translate(400 296) scale(2)');
    const at = /<text x="400" y="([\d.]+)"[^>]*>(?:<[^>]*>)*Apps/.exec(svg);
    expect(Number(at?.[1])).toBe(nodeLabelPos(n).y);
    // Bottom of the outline: 296 + 40.
    expect(nodeLabelPos(n).y).toBeGreaterThan(336);
  });

  it('a tall saas is clicked and framed as it is drawn', () => {
    const n: NodeConfig = {
      id: 'c',
      type: 'saas',
      x: 400,
      y: 300,
      shapeHeight: 600,
    };
    const p = page([n]);
    const drawn = drawnBounds(n);
    expect(drawn).toMatchObject({ y: -4, h: 600 });
    expect(hitTestNode(p, 400, drawn.y + 1)).toBe('c');
    expect(hitTestNode(p, 400, drawn.y + drawn.h - 1)).toBe('c');
    const frame = pageFramedForExport(p);
    expect(Number(frame.viewBox.split(' ')[1])).toBeLessThan(drawn.y);
  });

  it('a link stops at the outline of a sized cloud', () => {
    const ends = (n: NodeConfig): number => {
      const svg = renderPageToSVG(
        page(
          [n, { id: 'r', type: 'router', x: 900, y: 300 }],
          [{ id: 'l', type: 'line', from: 'c', to: 'r' }],
        ),
      );
      const g = svg.slice(svg.indexOf('data-tds-link="l"'));
      return Number(/(?:x1="|d="M)\s*([\d.]+)/.exec(g)![1]);
    };
    const small = ends({ id: 'c', type: 'cloud', x: 300, y: 300 });
    const wide = ends({
      id: 'c',
      type: 'cloud',
      x: 300,
      y: 300,
      shapeWidth: 324,
    });
    expect(wide - small).toBeCloseTo(100, 0);
  });

  it('is not set for other types, or an overlay that spans nodes', () => {
    expect(cloudSize({ type: 'router', shapeWidth: 90 })).toBeNull();
    expect(cloudSize({ type: 'constructor' })).toBeNull();
    expect(
      cloudSize({ type: 'overlayCloud', spans: ['a', 'b'], shapeWidth: 90 }),
    ).toBeNull();
    // Layout keeps the estimate it always had for a cloud without a size.
    expect(nodeHalf({ id: 'c', type: 'cloud', x: 0, y: 0 })).toEqual({
      w: 55,
      h: 32,
    });
  });
});

it('drawnLinkColor names the colour the engine strokes each type with', () => {
  const ends: NodeConfig[] = [
    { id: 'a', type: 'text', x: 100, y: 200, label: 'a' },
    { id: 'b', type: 'text', x: 700, y: 200, label: 'b' },
  ];
  for (const type of LINK_TYPES)
    for (const color of [undefined, '#123456']) {
      const link = {
        id: 'l',
        type,
        from: 'a',
        to: 'b',
        ...(color && { color }),
      };
      const svg = renderPageToSVG(page(ends, [link]));
      const g = svg.slice(svg.indexOf('data-tds-link="l"')).slice(0, 1500);
      expect(g, `${type} ${color}`).toContain(
        `stroke="${drawnLinkColor(link, undefined)}"`,
      );
    }
});
