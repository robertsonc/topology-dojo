/**
 * What a render draws when a layer is hidden: nothing of what is on it, and
 * nothing of the rest running off to where a hidden node is not.
 */
import { describe, expect, it } from 'vitest';
import type { TopologyDocument } from '../pages/model.js';
import { renderDocumentToSVG } from '../server/render.js';

function doc(): TopologyDocument {
  return {
    title: 'T',
    customNodes: [],
    layers: [{ id: 'ov', name: 'Overlay' }],
    pages: [
      {
        id: 'p',
        name: 'P',
        viewBox: '0 0 1000 600',
        portLabels: 'pill',
        nodes: [
          { id: 'a', type: 'router', x: 300, y: 300, label: 'A' },
          { id: 'b', type: 'router', x: 500, y: 300, label: 'B' },
          { id: 'c', type: 'router', x: 700, y: 300, label: 'C', layer: 'ov' },
          { id: 'd', type: 'router', x: 900, y: 300, label: 'D' },
        ],
        links: [
          { id: 'ab', type: 'line', from: 'a', to: 'b' },
          { id: 'bc', type: 'line', from: 'b', to: 'c', fromLabel: 'Eth7' },
          { id: 'cd', type: 'line', from: 'c', to: 'd' },
        ],
        anchors: [],
        zones: [],
        flowPaths: [{ id: 'f', waypoints: ['a', 'b', 'c', 'd'] }],
        policyMarkers: [],
      },
    ],
  };
}

const flowPath = (svg: string): string =>
  /data-tds-flowpath="f"[\s\S]*?\sd="([^"]+)"/.exec(svg)![1]!;
const points = (d: string): [number, number][] =>
  [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [+m[1]!, +m[2]!]);

describe('a hidden layer in a render', () => {
  it('draws neither the node on it, nor the links to that node, nor their pills', () => {
    const all = renderDocumentToSVG(doc(), 0);
    expect(all).toContain('Eth7');
    const svg = renderDocumentToSVG(doc(), 0, { visibleLayers: [] });
    expect(svg).toContain('data-tds-link="ab"');
    expect(svg).not.toContain('data-tds-link="bc"');
    expect(svg).not.toContain('data-tds-node="c"');
    expect(svg).not.toContain('Eth7');
  });

  it('leaves out the legs of a flow to a stop that is not there', () => {
    expect(
      Math.max(
        ...points(flowPath(renderDocumentToSVG(doc()))).map((p) => p[0]),
      ),
    ).toBeGreaterThan(800);
    const hidden = points(
      flowPath(renderDocumentToSVG(doc(), 0, { visibleLayers: [] })),
    );
    // It used to run on to 0,0, the corner of the page.
    for (const [x, y] of hidden) {
      expect(x).toBeGreaterThanOrEqual(300);
      expect(x).toBeLessThanOrEqual(500);
      expect(y).toBeGreaterThan(250);
    }
  });
});
