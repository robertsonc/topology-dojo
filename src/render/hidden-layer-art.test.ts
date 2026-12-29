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

  it('sizes a zone by the pills that show, as Present frames it', () => {
    const d = doc();
    const page = d.pages[0]!;
    page.zones = [{ id: 'z', label: 'Z', nodes: ['b'] }];
    page.links[1]!.fromLabel = 'TenGigabitEthernet1/0/48';
    page.links[1]!.layer = 'ov';
    page.nodes[2]!.layer = undefined;
    const box = (svg: string): string =>
      /data-zone-id="z"[\s\S]*?<rect ([^>]*)>/.exec(svg)![1]!;
    const hidden = renderDocumentToSVG(d, 0, { visibleLayers: [] });
    // Hidden, the link's long port name takes no room: as if it had none.
    delete page.links[1]!.fromLabel;
    expect(box(hidden)).toBe(
      box(renderDocumentToSVG(d, 0, { visibleLayers: [] })),
    );
    page.links[1]!.fromLabel = 'TenGigabitEthernet1/0/48';
    expect(box(renderDocumentToSVG(d, 0))).not.toBe(box(hidden));
  });
});

describe('the key goes by what is drawn (D11)', () => {
  const keyed = (): TopologyDocument => {
    const d = doc();
    d.legend = { show: true };
    d.pages[0]!.nodes.push(
      { id: 'db', type: 'database', x: 700, y: 450, label: 'DB', layer: 'ov' },
      { id: 'fw', type: 'firewall', x: 300, y: 450, label: 'FW' },
    );
    d.pages[0]!.policyMarkers.push({ id: 'm', type: 'deny', nodeId: 'db' });
    return d;
  };
  const key = (svg: string): string[] => {
    const from = svg.indexOf('class="tds-legend"');
    return [...svg.slice(from).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(
      (m) => m[1]!,
    );
  };
  it('lists a layer and what is on it while it shows', () => {
    const rows = key(renderDocumentToSVG(keyed(), 0));
    expect(rows).toEqual([
      'Router',
      'Database',
      'Firewall',
      'deny marker',
      'Overlay',
    ]);
  });

  it('and not while it is hidden, by the document or by the render', () => {
    const d = keyed();
    const view = renderDocumentToSVG(d, 0, { visibleLayers: [] });
    expect(key(view)).toEqual(['Router', 'Firewall']);
    d.layers![0]!.defaultVisible = false;
    expect(key(renderDocumentToSVG(d, 0))).toEqual(['Router', 'Firewall']);
    // A render that shows the layer anyway has it in the key again.
    const shown = renderDocumentToSVG(d, 0, { visibleLayers: ['ov'] });
    expect(key(shown)).toContain('Overlay');
  });
});
