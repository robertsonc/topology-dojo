import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  isStillBlank,
  serializeDoc,
  parseDoc,
  saveLocal,
  loadLocal,
  clearLocal,
} from './persist.js';
import { sampleDocument, blankPage, type TopologyDocument } from './model.js';
import { TEXT_LIMITS } from '../api/text.js';
import { buildTemplate, listTemplates } from '../api/templates.js';

describe('persist', () => {
  it('round-trips a document through serialize → parse', () => {
    const doc = sampleDocument();
    const back = parseDoc(serializeDoc(doc));
    expect(back).not.toBeNull();
    expect(back!.pages).toHaveLength(doc.pages.length);
    expect(back!.pages[0]!.nodes).toHaveLength(doc.pages[0]!.nodes.length);
    expect(back!.pages[0]!.name).toBe(doc.pages[0]!.name);
  });

  it('drops references that are empty, and keeps the rest', () => {
    const doc = sampleDocument();
    const page = doc.pages[0]!;
    const node = page.nodes[0]!;
    node.layer = '';
    page.zones = [{ id: 'z', nodes: [node.id], parentZone: '', layer: 'ov' }];
    page.policyMarkers = [
      { id: 'm', nodeId: node.id, type: 'inspect', flowPathId: '' },
    ];
    const back = parseDoc(serializeDoc(doc))!.pages[0]!;
    expect(back.nodes[0]).not.toHaveProperty('layer');
    expect(back.zones).toEqual([{ id: 'z', nodes: [node.id], layer: 'ov' }]);
    expect(back.policyMarkers).toEqual([
      { id: 'm', nodeId: node.id, type: 'inspect' },
    ]);
  });

  it('rejects non-document input', () => {
    expect(parseDoc('not json')).toBeNull();
    expect(parseDoc('{}')).toBeNull();
    expect(parseDoc('{"pages":[]}')).toBeNull();
    expect(parseDoc(null)).toBeNull();
    expect(parseDoc(42)).toBeNull();
  });

  it('fills in missing fields defensively (corrupt/hand-edited)', () => {
    const doc = parseDoc(
      '{"pages":[{"nodes":[{"id":"a","type":"ec","x":1,"y":2}]}]}',
    );
    expect(doc).not.toBeNull();
    const page = doc!.pages[0]!;
    expect(page.id).toBeTypeOf('string');
    expect(page.name).toBeTypeOf('string');
    expect(page.viewBox).toBe('0 0 1050 700');
    expect(page.links).toEqual([]);
    expect(page.anchors).toEqual([]);
    expect(page.nodes).toHaveLength(1);
    expect(page.zones).toEqual([]);
    expect(page.flowPaths).toEqual([]);
    expect(page.policyMarkers).toEqual([]);
  });

  it('round-trips the annotation layer (zones / flow paths / markers)', () => {
    const doc = sampleDocument();
    const page0 = doc.pages[0]!;
    const back = parseDoc(serializeDoc(doc));
    const back0 = back!.pages[0]!;
    expect(back0.zones).toHaveLength(page0.zones.length);
    expect(back0.zones[0]!.nodes).toEqual(page0.zones[0]!.nodes);
    expect(back0.flowPaths[0]!.waypoints).toEqual(
      page0.flowPaths[0]!.waypoints,
    );
    expect(back0.policyMarkers[0]!.type).toBe(page0.policyMarkers[0]!.type);
  });

  it('round-trips node metadata', () => {
    const back = parseDoc(
      JSON.stringify({
        pages: [
          {
            nodes: [
              {
                id: 'a',
                type: 'ec',
                x: 1,
                y: 2,
                meta: { serial: 'SN1', ports: 48 },
              },
            ],
          },
        ],
      }),
    );
    expect(back!.pages[0]!.nodes[0]!.meta).toMatchObject({
      serial: 'SN1',
      ports: 48,
    });
  });

  it('round-trips reusable stencils (C.3) and drops malformed ones', () => {
    const doc = parseDoc({
      title: 'X',
      pages: [blankPage('F1')],
      stencils: [
        {
          id: 'st1',
          name: 'Branch',
          nodes: [{ id: 'a', type: 'ec', x: -100, y: 0 }],
          links: [{ id: 'l', type: 'line', from: 'a', to: 'a' }],
        },
        { id: 'bad', name: 'Empty', nodes: [] }, // dropped: no nodes
        { name: 'NoId', nodes: [{ id: 'z', type: 'ec', x: 0, y: 0 }] }, // dropped: no id
      ],
    });
    expect(doc!.stencils).toHaveLength(1);
    expect(doc!.stencils![0]!.name).toBe('Branch');
    // Survives a full serialize → parse cycle unchanged.
    const back = parseDoc(serializeDoc(doc!));
    expect(back!.stencils).toHaveLength(1);
    expect(back!.stencils![0]!.nodes[0]!.x).toBe(-100);
    expect(back!.stencils![0]!.links).toHaveLength(1);
  });

  it('omits the stencils key entirely when there are none', () => {
    const doc = sampleDocument();
    expect(JSON.parse(serializeDoc(doc)).stencils).toBeUndefined();
  });

  it('accepts an already-parsed object', () => {
    const doc = parseDoc({ title: 'X', pages: [blankPage('F1')] });
    expect(doc?.title).toBe('X');
    expect(doc?.pages[0]!.name).toBe('F1');
  });

  it('round-trips a brand palette and normalises hex colours (#7)', () => {
    const doc = parseDoc({
      title: 'Branded',
      pages: [blankPage('F1')],
      palette: {
        id: 'custom',
        name: 'Custom',
        accent: '#0A84FF',
        secondary: '#5ac8fa',
        chrome: '#102030',
      },
    });
    expect(doc!.palette).toEqual({
      id: 'custom',
      name: 'Custom',
      accent: '#0a84ff', // lower-cased
      secondary: '#5ac8fa',
      chrome: '#102030',
    });
    // Survives a full serialize → parse cycle.
    const back = parseDoc(serializeDoc(doc!));
    expect(back!.palette!.accent).toBe('#0a84ff');
  });

  it('drops an invalid palette (no valid accent) and invalid colour fields', () => {
    // Bad accent → whole palette dropped.
    const noAccent = parseDoc({
      pages: [blankPage('F1')],
      palette: { secondary: '#65aef9' },
    });
    expect(noAccent!.palette).toBeUndefined();
    // Valid accent, junk secondary → secondary dropped, accent kept.
    const partial = parseDoc({
      pages: [blankPage('F1')],
      palette: { accent: '#01a982', secondary: 'not-a-color' },
    });
    expect(partial!.palette).toEqual({ accent: '#01a982' });
  });

  it('omits the palette key entirely when there is none', () => {
    const doc = sampleDocument();
    expect(JSON.parse(serializeDoc(doc)).palette).toBeUndefined();
  });

  describe('untrusted-input sanitization (stored XSS)', () => {
    it('drops an attribute-breakout colour on import (node/link/zone/flow/marker)', () => {
      const evil = '#000"/><image href=x onerror=alert(1)/><rect fill="';
      const doc = parseDoc({
        pages: [
          {
            nodes: [{ id: 'n', type: 'ec', x: 1, y: 2, color: evil }],
            links: [{ id: 'l', type: 'line', from: 'n', to: 'n', color: evil }],
            zones: [{ id: 'z', label: 'Z', nodes: ['n'], color: evil }],
            flowPaths: [{ id: 'f', waypoints: ['n', 'n'], color: evil }],
            policyMarkers: [
              { id: 'm', nodeId: 'n', type: 'inspect', color: evil },
            ],
          },
        ],
      })!;
      const p = doc.pages[0]!;
      // The unsafe colour is stripped from every element that carried it.
      expect(
        (p.nodes[0] as unknown as Record<string, unknown>).color,
      ).toBeUndefined();
      expect(
        (p.links[0] as unknown as Record<string, unknown>).color,
      ).toBeUndefined();
      expect(
        (p.zones[0] as unknown as Record<string, unknown>).color,
      ).toBeUndefined();
      expect(
        (p.flowPaths[0] as unknown as Record<string, unknown>).color,
      ).toBeUndefined();
      expect(
        (p.policyMarkers[0] as unknown as Record<string, unknown>).color,
      ).toBeUndefined();
      // No serialized form still carries the payload.
      expect(serializeDoc(doc)).not.toContain('onerror');
    });

    it('keeps legitimate colours (hex, rgb/rgba, keyword) unchanged', () => {
      const doc = parseDoc({
        pages: [
          {
            nodes: [
              { id: 'a', type: 'ec', x: 0, y: 0, color: '#01a982' },
              { id: 'b', type: 'ec', x: 0, y: 0, color: 'rgba(1,2,3,.5)' },
              { id: 'c', type: 'ec', x: 0, y: 0, color: 'transparent' },
            ],
          },
        ],
      })!;
      const cols = doc.pages[0]!.nodes.map(
        (n) => (n as Record<string, unknown>).color,
      );
      expect(cols).toEqual(['#01a982', 'rgba(1,2,3,.5)', 'transparent']);
    });

    it('strips markup-unsafe characters from element types', () => {
      const doc = parseDoc({
        pages: [
          {
            nodes: [
              { id: 'n', type: '"><img src=x onerror=alert(1)>', x: 0, y: 0 },
            ],
          },
        ],
      })!;
      const type = String(
        (doc.pages[0]!.nodes[0] as Record<string, unknown>).type,
      );
      // Inert: the letters may survive but no attribute-breakout chars remain.
      expect(type).not.toMatch(/[<>"]/);
      expect(serializeDoc(doc)).not.toMatch(/[<>]/);
    });

    it('sanitizes custom node typeName + colours, dropping specs with no safe name', () => {
      const doc = parseDoc({
        pages: [blankPage('F1')],
        customNodes: [
          {
            typeName: 'x"/><image href=x onerror=alert(1) y="',
            colorStroke: '#65aef9',
            colorFill: 'red"/><script>',
          },
          { typeName: '<<<>>>', colorStroke: '#fff' }, // no safe chars → dropped
        ],
      })!;
      expect(doc.customNodes).toHaveLength(1);
      expect(doc.customNodes[0]!.typeName).not.toMatch(/[<>"]/);
      // Unsafe colorFill fell back to a safe default hex; safe stroke kept.
      expect(doc.customNodes[0]!.colorStroke).toBe('#65aef9');
      expect(doc.customNodes[0]!.colorFill).toMatch(/^#[0-9a-f]{3,8}$/i);
      // Inert: no attribute-breakout characters survive anywhere in the doc.
      expect(serializeDoc(doc)).not.toMatch(/[<>]/);
    });
  });

  describe('localStorage slots + failure reporting (#202/#203)', () => {
    let store: Map<string, string>;

    beforeEach(() => {
      store = new Map();
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('saveLocal reports success and loadLocal round-trips', () => {
      const doc = sampleDocument();
      expect(saveLocal(doc)).toBe(true);
      expect(loadLocal()?.title).toBe(doc.title);
    });

    it('saveLocal reports failure when storage throws (quota/policy)', () => {
      vi.stubGlobal('localStorage', {
        getItem: () => null,
        setItem: () => {
          throw new DOMException('quota', 'QuotaExceededError');
        },
        removeItem: () => {},
      });
      expect(saveLocal(sampleDocument())).toBe(false);
    });

    it('the shared slot never touches the local slot', () => {
      const mine = parseDoc({ title: 'Mine', pages: [blankPage('F1')] })!;
      const theirs = parseDoc({ title: 'Theirs', pages: [blankPage('F1')] })!;
      expect(saveLocal(mine)).toBe(true);
      expect(saveLocal(theirs, 'shared')).toBe(true);
      expect(loadLocal()?.title).toBe('Mine');
      expect(loadLocal('shared')?.title).toBe('Theirs');
      clearLocal('shared');
      expect(loadLocal('shared')).toBeNull();
      expect(loadLocal()?.title).toBe('Mine');
    });
  });

  describe('free-text bounds (#225)', () => {
    it('truncates overlong labels / captions / descriptions / meta values', () => {
      const doc = parseDoc({
        title: 'T'.repeat(TEXT_LIMITS.title + 20),
        pages: [
          {
            name: 'N'.repeat(TEXT_LIMITS.name + 5),
            caption: 'C'.repeat(TEXT_LIMITS.caption + 10),
            nodes: [
              {
                id: 'n',
                type: 'ec',
                x: 0,
                y: 0,
                label: 'L'.repeat(TEXT_LIMITS.label + 8),
                sublabel: 'S'.repeat(TEXT_LIMITS.sublabel + 8),
                meta: { serial: 'M'.repeat(TEXT_LIMITS.metaValue + 12) },
              },
            ],
            zones: [
              {
                id: 'z',
                nodes: ['n'],
                description: 'D'.repeat(TEXT_LIMITS.description + 15),
              },
            ],
          },
        ],
      })!;
      const page = doc.pages[0]!;
      const node = page.nodes[0]!;
      expect(doc.title).toBe('T'.repeat(TEXT_LIMITS.title));
      expect(page.name).toBe('N'.repeat(TEXT_LIMITS.name));
      expect(page.caption).toBe('C'.repeat(TEXT_LIMITS.caption));
      expect(node.label).toBe('L'.repeat(TEXT_LIMITS.label));
      expect(node.sublabel).toBe('S'.repeat(TEXT_LIMITS.sublabel));
      expect(node.meta!.serial).toBe('M'.repeat(TEXT_LIMITS.metaValue));
      expect(page.zones[0]!.description).toBe(
        'D'.repeat(TEXT_LIMITS.description),
      );
    });

    it('strips control characters and normalizes whitespace on import', () => {
      const doc = parseDoc({
        title: '  Hello\u0000\tWorld  ',
        pages: [
          {
            name: 'Frame\u0007 1',
            caption: 'line1\u0000\n\n\nline2',
            nodes: [
              {
                id: 'n',
                type: 'ec',
                x: 0,
                y: 0,
                label: '  Branch\u0000  A  ',
              },
            ],
          },
        ],
      })!;
      expect(doc.title).toBe('Hello World');
      expect(doc.pages[0]!.name).toBe('Frame 1');
      expect(doc.pages[0]!.caption).toBe('line1\n\nline2');
      expect(doc.pages[0]!.nodes[0]!.label).toBe('Branch A');
      expect(serializeDoc(doc)).not.toContain('\u0000');
      expect(serializeDoc(doc)).not.toContain('\u0007');
    });

    it('still parses existing fixtures and the sample document', () => {
      expect(parseDoc(serializeDoc(sampleDocument()))).not.toBeNull();
      const fixtures = [
        '../../fixtures/EdgeHA_before.json',
        '../../fixtures/EdgeHA_after.json',
      ];
      for (const rel of fixtures) {
        const text = readFileSync(
          fileURLToPath(new URL(rel, import.meta.url)),
          'utf8',
        );
        const doc = parseDoc(text);
        expect(doc, rel).not.toBeNull();
        expect(doc!.pages.length).toBeGreaterThan(0);
      }
    });
  });

  it('normalizes a non-array zone.nodes instead of throwing (corrupt/rehydrate)', () => {
    // A null-patched zone membership must not crash the defensive self-heal.
    const doc = parseDoc({
      pages: [
        {
          nodes: [{ id: 'n', type: 'ec', x: 0, y: 0 }],
          zones: [{ id: 'z', label: 'Z', nodes: null }],
        },
      ],
    });
    expect(doc).not.toBeNull();
    expect(doc!.pages[0]!.zones[0]!.nodes).toEqual([]);
  });
});

describe('isStillBlank (whether replacing a document loses anything)', () => {
  const blank = (): TopologyDocument => ({
    title: 'Untitled',
    pages: [{ ...blankPage('Frame 1'), linkAttach: { distribute: true } }],
    customNodes: [],
  });

  it('a new document is, also after a reload or a change taken back', () => {
    expect(isStillBlank(blank(), blank())).toBe(true);
    expect(isStillBlank(parseDoc(serializeDoc(blank()))!, blank())).toBe(true);
    const doc = blank();
    doc.layers = [];
    delete doc.pages[0]!.linkAttach;
    Object.assign(doc.pages[0]!, {
      caption: '',
      emphasis: [],
      linkAttach: { distribute: true },
    });
    expect(isStillBlank(doc, blank())).toBe(true);
  });

  it('one with content or a changed setting is not', () => {
    const palette = {
      id: 'custom',
      name: 'Custom',
      accent: '#112233',
      secondary: '#445566',
    };
    for (const change of [
      (d) => (d.palette = palette),
      (d) => (d.title = 'Branch refresh'),
      (d) => (d.layers = [{ id: 'underlay' }]),
      (d) => (d.legend = { show: true }),
      (d) => (d.pages[0]!.viewBox = '0 0 2000 1200'),
      (d) => (d.pages[0]!.name = 'Site A'),
      (d) => (d.pages[0]!.caption = 'Step one'),
      (d) => d.pages.push(blankPage('Frame 2')),
      (d) => d.pages[0]!.nodes.push({ id: 'n', type: 'ec', x: 0, y: 0 }),
    ] as ((d: TopologyDocument) => unknown)[]) {
      const doc = blank();
      change(doc);
      expect(isStillBlank(doc, blank()), String(change)).toBe(false);
    }
  });
});

describe('what a document loses on the way in', () => {
  const lostFrom = (raw: unknown): string[] => {
    const lost: string[] = [];
    expect(parseDoc(raw, lost)).not.toBeNull();
    return lost;
  };
  const page = (more: object = {}) => ({
    ...blankPage('HQ'),
    id: 'p1',
    ...more,
  });

  it('is nothing for the documents we make ourselves', () => {
    const made: unknown[] = [
      sampleDocument(),
      ...listTemplates().map((t) => buildTemplate(t.id)),
      ...['EdgeHA_after.json', 'venue-distribution-leaf.json'].map((name) =>
        JSON.parse(
          readFileSync(
            fileURLToPath(new URL(`../../fixtures/${name}`, import.meta.url)),
            'utf8',
          ),
        ),
      ),
      {
        title: 'All settings',
        pages: [page({ view: 'logical', duration: 0, emphasis: [] })],
        customNodes: [],
        layers: [{ id: 'overlay', name: 'Overlay' }],
        legend: { show: false },
        palette: { accent: '#ff8800' },
        linkStyles: [{ id: 'wan', color: '#ff8800', dash: 'solid' }],
        sheet: { size: 'A3', border: true },
        tiers: [{ id: 'core' }],
        bundles: [{ id: 'po1', kind: 'lag' }],
        catalogVersion: '0123456789ab',
        stencils: null,
      },
    ];
    expect(made.length).toBeGreaterThan(5);
    for (const doc of made) {
      expect(lostFrom(doc)).toEqual([]);
      expect(lostFrom(serializeDoc(parseDoc(doc)!))).toEqual([]);
    }
  });

  it('names fields it does not know, on the document and on a page', () => {
    expect(
      lostFrom({ title: 'T', futureSetting: { a: 1 }, pages: [page()] }),
    ).toEqual([
      '"futureSetting" is not a field Topology Dojo knows, so it was left out',
    ]);
    expect(
      lostFrom({
        title: 'T',
        pages: [page({ grid: 5 }), page({ id: 'p2', name: 'DC', grid: 5 })],
      }),
    ).toEqual([
      'page "HQ": "grid" is not a field Topology Dojo knows, so it was left out',
      'page "DC": "grid" is not a field Topology Dojo knows, so it was left out',
    ]);
  });

  it('keeps unknown fields of an element, and does not mention them', () => {
    const raw = {
      title: 'T',
      pages: [
        page({ nodes: [{ id: 'a', type: 'router', x: 1, y: 2, rack: 'R1' }] }),
      ],
    };
    expect(lostFrom(raw)).toEqual([]);
    expect(parseDoc(raw)!.pages[0]!.nodes[0]).toMatchObject({ rack: 'R1' });
  });

  it('counts the entries it could not read, and names what they are', () => {
    expect(
      lostFrom({
        title: 7,
        layers: 'overlay',
        palette: { secondary: '#fff' },
        tiers: [{ id: 'core' }, null],
        pages: [
          page({
            nodes: [
              { id: 'a', x: 0, y: 0 },
              { x: 1, y: 1 },
            ],
            links: [{ id: 'l1', from: 'a' }, null, 5],
            zones: [{ id: 'z', label: 'DMZ', nodes: ['a', 'gone'] }],
          }),
        ],
      }),
    ).toEqual([
      'the layers are not a list, so they were left out',
      '1 of 2 tiers could not be read, so it was left out',
      'the value of "title" could not be read, so it was left out',
      'the value of "palette" could not be read, so it was left out',
      '1 of 2 nodes could not be read, so it was left out',
      '3 of 3 links could not be read, so they were left out',
      'zone "DMZ" lists 1 member that is not on the page, so it was left out',
    ]);
  });
});
