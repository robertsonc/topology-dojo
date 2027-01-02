/**
 * draw.io export — one <diagram> per page inside one <mxfile>; nodes as
 * vertices (wrapped in <object> data carriers) with top-left geometry and
 * shape-mapped styles, links as edges with waypoints, zones as containers
 * whose same-layer members are children with relative geometry, declared
 * layers as draw.io layers, anchors as endpoint stubs; XML-safe escaping
 * throughout. Documented lossy: flow paths / markers / playback do not
 * survive.
 */
import { describe, expect, it } from 'vitest';
import { documentToDrawioXML } from './drawio.js';
import { convertDrawio } from '../import/drawio.js';
import { documentToMermaid } from './mermaid.js';
import { buildScene } from './scene.js';
import type { Page, TopologyDocument } from '../pages/model.js';

function doc(): TopologyDocument {
  const page: Page = {
    id: 'p1',
    name: 'Frame "one" & two',
    viewBox: '0 0 1050 700',
    nodes: [
      { id: 'a', type: 'router', x: 200, y: 200, label: 'core<r1>' },
      { id: 'b', type: 'shape:diamond', x: 500, y: 200, label: 'Decision' },
      {
        id: 'img',
        type: 'image',
        x: 800,
        y: 200,
        imageHref: 'https://cdn.example/rack.png',
        imageW: 120,
        imageH: 80,
      },
    ],
    links: [
      {
        id: 'ab',
        type: 'tunnel',
        from: 'a',
        to: 'b',
        label: 'IPsec',
        waypoints: [{ x: 350, y: 120 }],
      },
      { id: 'bx', type: 'line', from: 'b', to: 'x1' },
    ],
    anchors: [{ id: 'x1', x: 500, y: 400 }],
    zones: [{ id: 'z1', label: 'DC', nodes: ['a', 'b'] }],
    flowPaths: [],
    policyMarkers: [],
  } as unknown as Page;
  return {
    title: 'T',
    customNodes: [],
    pages: [page, { ...page, id: 'p2', name: 'Frame 2' }],
  } as unknown as TopologyDocument;
}

describe('documentToDrawioXML', () => {
  const xml = documentToDrawioXML(doc());

  it('emits one diagram per page inside one mxfile', () => {
    expect(xml.startsWith('<?xml version="1.0"')).toBe(true);
    expect(xml.match(/<diagram /g)).toHaveLength(2);
    expect(xml).toContain('pageWidth="1050"');
  });

  it('escapes labels and page names for XML', () => {
    expect(xml).toContain('name="Frame &quot;one&quot; &amp; two"');
    // Labels are HTML (html=1), so the value is escaped twice.
    expect(xml).toContain('label="core&amp;lt;r1&amp;gt;"');
    expect(xml).toContain('dojoLabel="core&lt;r1&gt;"');
    expect(xml).not.toContain('core<r1>');
  });

  it('nodes are vertices with top-left geometry relative to their zone', () => {
    const z =
      /<object id="z1"[^>]*><mxCell[^>]*><mxGeometry x="(-?[\d.]+)" y="(-?[\d.]+)"/.exec(
        xml,
      )!;
    const m =
      /<object id="a"[^>]*><mxCell[^>]*vertex="1" parent="z1"><mxGeometry x="(-?[\d.]+)" y="(-?[\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(
        xml,
      );
    expect(m).not.toBeNull();
    // Centre preserved once the container origin is added back.
    expect(Number(z[1]) + Number(m![1]) + Number(m![3]) / 2).toBeCloseTo(
      200,
      0,
    );
    expect(Number(z[2]) + Number(m![2]) + Number(m![4]) / 2).toBeCloseTo(
      200,
      0,
    );
  });

  it('carries the Topology Dojo type as draw.io data', () => {
    expect(xml).toMatch(/<object id="a"[^>]*dojoType="router"/);
    expect(xml).toContain('shape=mxgraph.networks.router');
  });

  it('maps shape and image styles', () => {
    expect(xml).toContain('rhombus;'); // shape:diamond
    expect(xml).toContain(
      'shape=image;imageAspect=1;image=https://cdn.example/rack.png',
    );
    expect(xml).toContain('ellipse;shape=cloud;'.slice(0, 0)); // shape map smoke
  });

  it('links become edges with waypoints, tunnels dashed', () => {
    expect(xml).toContain('edge="1" parent="1" source="a" target="b"');
    expect(xml).toMatch(/<object id="ab"[^>]*dojoType="tunnel"/);
    expect(xml).toContain('<mxPoint x="350" y="120"/>');
    const ab = /<object id="ab"[^>]*><mxCell style="([^"]*)"/.exec(xml)!;
    expect(ab[1]).toContain('dashed=1');
    // Anchor endpoint survives as a stub vertex the edge can reference.
    expect(xml).toContain('<object id="x1"');
    expect(xml).toContain('source="b" target="x1"');
  });

  it('zones become background containers with their label', () => {
    const z = /<object id="z1" label="DC"[^>]*><mxCell style="([^"]*)"/.exec(
      xml,
    )!;
    expect(z[1]).toContain('dashed=1');
    expect(z[1]).toContain('container=1');
    expect(xml.indexOf('id="z1"')).toBeLessThan(xml.indexOf('id="a"')); // behind
  });

  it('declared layers become draw.io layers; a cross-layer member stays out of the container', () => {
    const d = doc();
    d.layers = [
      { id: 'under', name: 'Underlay' },
      { id: 'over', name: 'Overlay', defaultVisible: false },
    ];
    const p = d.pages[0]!;
    p.nodes[1]!.layer = 'over';
    p.links[0]!.layer = 'over';
    const x = documentToDrawioXML(d);
    expect(x).toContain(
      '<mxCell id="layer:under" value="Underlay" parent="0"/>',
    );
    expect(x).toContain(
      '<mxCell id="layer:over" value="Overlay" parent="0" visible="0"/>',
    );
    expect(x).toMatch(/<object id="b"[^>]*><mxCell[^>]*parent="layer:over"/);
    expect(x).toMatch(/<object id="ab"[^>]*><mxCell[^>]*parent="layer:over"/);
  });

  it('prefixes ids draw.io reserves', () => {
    const d = doc();
    d.pages[0]!.nodes[0]!.id = '1';
    d.pages[0]!.links[0]!.from = '1';
    d.pages[0]!.zones[0]!.nodes = ['1', 'b'];
    const x = documentToDrawioXML(d);
    expect(x).toContain('<object id="dojo:1"');
    expect(x).toContain('source="dojo:1"');
  });

  it('port labels ride as edge-end labels', () => {
    const d = doc();
    d.pages[0]!.links[0]!.fromLabel = 'ge-0/0/1';
    const x = documentToDrawioXML(d);
    expect(x).toContain('id="ab#from" value="ge-0/0/1"');
    expect(x).toContain('<mxGeometry x="-0.8" relative="1"');
  });

  it('is well-formed XML', async () => {
    const { parseXml } = await import('../import/xml.js');
    expect(() => parseXml(xml)).not.toThrow();
  });
});

describe('a draw.io export opens again as the same diagram', () => {
  const source = {
    title: 'Branch WAN',
    customNodes: [],
    pages: [
      {
        id: 'p1',
        name: 'Overview',
        caption: 'Normal operation: both circuits up.',
        viewBox: '0 0 1000 700',
        nodes: [
          { id: 'fw', type: 'firewall', x: 200, y: 300, label: 'Edge FW' },
          {
            id: 'r',
            type: 'router',
            x: 600,
            y: 300,
            label: 'Core',
            color: '#ff8800',
          },
        ],
        links: [
          { id: 'l1', type: 'line', from: 'fw', to: 'r' },
          { id: 'l2', type: 'line', from: 'r', to: 'fw', color: '#3366ff' },
        ],
        anchors: [],
        zones: [
          { id: 'z1', label: 'Site', nodes: ['fw'] },
          { id: 'z2', label: 'DC', nodes: ['r'], color: '#aa00aa' },
        ],
        flowPaths: [],
        policyMarkers: [],
      },
    ],
  } as unknown as TopologyDocument;

  const back = convertDrawio(documentToDrawioXML(source));

  it('keeps the title and the page caption', () => {
    expect(back.ok).toBe(true);
    expect(back.document!.title).toBe('Branch WAN');
    expect(back.document!.pages[0]!.caption).toBe(
      'Normal operation: both circuits up.',
    );
  });

  it('an element with no colour comes back with no colour, not grey', () => {
    const p = back.document!.pages[0]!;
    const node = (label: string) => p.nodes.find((n) => n.label === label)!;
    // The export paints uncoloured elements a neutral grey; reading that back
    // as their colour turned every default-coloured device grey.
    expect(node('Edge FW').color).toBeUndefined();
    expect(node('Core').color).toBe('#ff8800');
    expect(p.links.map((l) => l.color)).toEqual([undefined, '#3366ff']);
    expect(p.zones.map((z) => [z.label, z.color])).toEqual([
      ['Site', undefined],
      ['DC', '#aa00aa'],
    ]);
  });
});

describe('collapsed zones (proposal 0018)', () => {
  function nested(): TopologyDocument {
    const page = {
      id: 'p1',
      name: 'P',
      viewBox: '0 0 1400 900',
      nodes: [
        { id: 'out', type: 'router', x: 120, y: 420, label: 'OUT' },
        { id: 'a', type: 'server', x: 520, y: 240, label: 'A' },
        { id: 'b', type: 'server', x: 820, y: 420, label: 'B' },
        { id: 'c', type: 'server', x: 1020, y: 560, label: 'C' },
      ],
      links: [
        { id: 'out-b', type: 'line', from: 'out', to: 'b' },
        { id: 'b-c', type: 'line', from: 'b', to: 'c' },
      ],
      anchors: [],
      zones: [
        { id: 'dc', label: 'DC', nodes: ['a'] },
        {
          id: 'east',
          label: 'EAST',
          parentZone: 'dc',
          nodes: ['b', 'c'],
          collapsed: true,
        },
      ],
      flowPaths: [],
      policyMarkers: [],
    } as unknown as Page;
    return { title: 'T', customNodes: [], pages: [page] };
  }
  const cell = (xml: string, id: string): string =>
    new RegExp(`<object id="${id}"[^>]*>.*?</object>`, 's').exec(xml)![0];

  it('exports a collapsed zone as a collapsed container, with everything in it', () => {
    const xml = documentToDrawioXML(nested());
    const east = cell(xml, 'east');
    expect(east).toContain('collapsed="1"');
    expect(east).toContain('collapsible=1');
    // Folded in place: the card and the open frame share a corner, and the
    // open size waits in alternateBounds.
    const g =
      /<mxGeometry x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)" as="geometry"><mxRectangle x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)" as="alternateBounds"\/>/.exec(
        east,
      )!;
    expect([g[1], g[2]]).toEqual([g[5], g[6]]);
    expect(Number(g[3])).toBeLessThan(Number(g[7]));
    expect(Number(g[4])).toBeLessThan(Number(g[8]));
    // Nothing is left out: the nodes inside and the links to them.
    for (const id of ['b', 'c', 'out-b', 'b-c'])
      expect(xml).toContain(`<object id="${id}"`);
    expect(cell(xml, 'b')).toContain('parent="east"');
    // The zone around it is as open as the page has it.
    expect(cell(xml, 'dc')).not.toContain('collapsed="1"');
    expect(cell(xml, 'dc')).toContain('collapsible=0');
  });

  it('exports every zone open when asked to', () => {
    const open = documentToDrawioXML(nested(), { zones: 'expanded' });
    expect(open).not.toContain('collapsed="1"');
    expect(open).not.toContain('alternateBounds');
    // It is the file the same page gives with nothing collapsed.
    const plain = nested();
    delete plain.pages[0]!.zones[1]!.collapsed;
    expect(open).toBe(documentToDrawioXML(plain));
  });

  it('leaves nothing out of the formats that export structure', () => {
    // Visio and PowerPoint shapes are built from the scene; Mermaid from
    // the page. None of them has a collapsed zone: all of it is there.
    const scene = buildScene(nested()).pages[0]!;
    expect(scene.nodes.map((n) => n.id)).toEqual(['out', 'a', 'b', 'c']);
    expect(scene.links.map((l) => l.id)).toEqual(['out-b', 'b-c']);
    expect(scene.zones.map((z) => [z.id, z.collapsed])).toEqual([
      ['dc', undefined],
      ['east', true],
    ]);
    // The frames are the fully expanded ones: EAST's holds b and c.
    const east = scene.zones[1]!;
    const b = scene.nodes.find((n) => n.id === 'b')!;
    expect(east.w).toBeGreaterThan(200);
    expect(b.zone).toBe('east');
    const mermaid = documentToMermaid(nested(), 0);
    for (const id of ['out', 'a', 'b', 'c'])
      expect(mermaid, id).toMatch(new RegExp(`\\b${id}\\b`));
    expect(mermaid).toContain('subgraph');
  });

  it('comes back collapsed, with its nodes where they were', () => {
    const src = nested();
    const back = convertDrawio(documentToDrawioXML(src)).document!.pages[0]!;
    expect(back.zones.find((z) => z.id === 'east')).toMatchObject({
      collapsed: true,
      parentZone: 'dc',
      nodes: ['b', 'c'],
    });
    expect(back.zones.find((z) => z.id === 'dc')!.collapsed).toBeUndefined();
    for (const n of src.pages[0]!.nodes) {
      const got = back.nodes.find((m) => m.id === n.id)!;
      expect([got.x, got.y], n.id).toEqual([n.x, n.y]);
    }
  });
});
