/**
 * Collapsed zones (proposal 0018): what the page is once they are applied,
 * and that the render draws it.
 */
import { describe, expect, it } from 'vitest';
import type { Page, TopologyDocument } from '../pages/model.js';
import type { LinkConfig, ZoneConfig } from '../vendor/topology-ds.js';
import { renderDocumentToSVG, renderPageToSVG } from '../server/render.js';
import {
  EXPAND_ALL_INNER_MAX,
  MIXED_LINE_COLOR,
  ZONE_CARD,
  cardNodeId,
  cardZoneOf,
  collapsedView,
  drawnEmphasis,
  expandAllIds,
  lineCounters,
  nameDrawn,
  withZoneStates,
  zoneCardsSVG,
  zoneChevronRect,
  zoneChevronsSVG,
  zoneClickStates,
  zoneHolds,
  zonesInside,
} from './collapse.js';
import { zoneBox } from './zone-box.js';
import { analyzeLayout } from '../api/layout.js';
import { inspectPage } from './inspect.js';

const page = (over: Partial<Page>): Page => ({
  id: 'p',
  name: 'P',
  viewBox: '0 0 1400 900',
  nodes: [],
  links: [],
  anchors: [],
  zones: [],
  flowPaths: [],
  policyMarkers: [],
  ...over,
});
const node = (id: string, x: number, y: number) => ({
  id,
  type: 'router',
  x,
  y,
  label: id,
});
const link = (
  id: string,
  from: string,
  to: string,
  over: Partial<LinkConfig> = {},
): LinkConfig => ({ id, type: 'line', from, to, ...over });

/**
 * A datacenter with two inner sites and a core of its own, a campus beside
 * it and one node outside every zone.
 *
 *   dc ⊃ { core, east ⊃ {e1, e2}, west ⊃ {w1, w2} }   campus ⊃ {c1}   out
 */
function datacenter(collapsed: string[] = []): Page {
  const zones: ZoneConfig[] = [
    {
      id: 'dc',
      label: 'DATACENTER',
      sublabel: 'Primary site',
      nodes: ['core'],
    },
    { id: 'east', label: 'EAST-DC', nodes: ['e1', 'e2'], parentZone: 'dc' },
    { id: 'west', label: 'WEST-DC', nodes: ['w1', 'w2'], parentZone: 'dc' },
    { id: 'campus', label: 'CAMPUS', nodes: ['c1'], color: '#65aef9' },
  ];
  for (const z of zones) if (collapsed.includes(z.id)) z.collapsed = true;
  return page({
    nodes: [
      node('core', 500, 150),
      node('e1', 250, 350),
      node('e2', 250, 500),
      node('w1', 750, 350),
      node('w2', 750, 500),
      node('c1', 1150, 400),
      node('out', 500, 800),
    ],
    links: [
      link('in-east', 'e1', 'e2'),
      link('in-west', 'w1', 'w2'),
      link('core-e1', 'core', 'e1'),
      link('core-e2', 'core', 'e2'),
      link('core-w1', 'core', 'w1'),
      link('dci-1', 'e1', 'w1', { color: '#deb146' }),
      link('dci-2', 'e2', 'w2', { color: '#deb146' }),
      link('repl', 'e2', 'w2', { type: 'tunnel' }),
      link('w1-c1', 'w1', 'c1'),
      link('e1-out', 'e1', 'out', { dashed: true }),
    ],
    zones,
  });
}
const ids = (all: readonly { id: string }[]): string[] => all.map((e) => e.id);

describe('collapsedView', () => {
  it('gives back the page itself when nothing is collapsed', () => {
    const p = datacenter();
    const view = collapsedView(p);
    expect(view.page).toBe(p);
    expect(view.cards).toEqual([]);
    expect(view.merged).toEqual([]);
  });

  it('draws a collapsed zone as a card at the centre of its expanded frame', () => {
    const p = datacenter(['east']);
    const { page: drawn, cards } = collapsedView(p);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    const frame = zoneBox(datacenter(), p.zones[1]!)!;
    expect(card.rect.x + card.rect.w / 2).toBeCloseTo(frame.x + frame.w / 2, 0);
    expect(card.rect.y + card.rect.h / 2).toBeCloseTo(frame.y + frame.h / 2, 0);
    expect(card.rect.h).toBe(ZONE_CARD.height);
    expect(card).toMatchObject({
      zoneId: 'east',
      label: 'EAST-DC',
      zones: 0,
      nodes: 2,
      holds: '2 nodes',
    });
    // Its members are gone, a stand-in of the card's size is there.
    expect(ids(drawn.nodes)).toEqual([
      'core',
      'w1',
      'w2',
      'c1',
      'out',
      cardNodeId('east'),
    ]);
    expect(drawn.nodes.at(-1)).toMatchObject({
      type: 'shape:rectangle',
      shapeWidth: card.rect.w,
      shapeHeight: card.rect.h,
    });
    // The collapsed zone is not a frame any more.
    expect(ids(drawn.zones)).toEqual(['dc', 'west', 'campus']);
  });

  it('draws each row of the lines table', () => {
    const {
      page: drawn,
      merged,
      hiddenLinks,
    } = collapsedView(datacenter(['east']));
    const east = cardNodeId('east');
    const byId = new Map(drawn.links.map((l) => [l.id, l]));
    // Both ends are nodes: the link, unchanged.
    expect(byId.get('in-west')).toEqual(link('in-west', 'w1', 'w2'));
    expect(byId.get('w1-c1')).toBeDefined();
    // Both ends in the same card: nothing.
    expect(byId.has('in-east')).toBe(false);
    expect(hiddenLinks.has('in-east')).toBe(true);
    // A card and a node: one line for all the links between those two ends.
    const toCore = merged.find((m) => m.to === 'core' || m.from === 'core')!;
    expect(toCore.linkIds).toEqual(['core-e1', 'core-e2']);
    expect(toCore.zoneIds).toEqual(['east']);
    expect(byId.get(toCore.id)).toMatchObject({ type: 'line' });
    expect([byId.get(toCore.id)!.from, byId.get(toCore.id)!.to].sort()).toEqual(
      ['core', east].sort(),
    );
    // One line per outside node, not per zone: w1 and w2 are separate ends.
    const toW1 = merged.find((m) => [m.from, m.to].includes('w1'))!;
    const toW2 = merged.find((m) => [m.from, m.to].includes('w2'))!;
    expect(toW1.linkIds).toEqual(['dci-1']);
    expect(toW2.linkIds).toEqual(['dci-2', 'repl']);
    // A line of one kind is drawn as that kind; a mixed one is neutral.
    expect(byId.get(toW1.id)).toMatchObject({ type: 'line', color: '#deb146' });
    expect(byId.get(toW2.id)).toMatchObject({
      type: 'line',
      color: MIXED_LINE_COLOR,
    });
    // A single link into a card keeps what it is drawn with.
    const toOut = merged.find((m) => [m.from, m.to].includes('out'))!;
    expect(byId.get(toOut.id)).toMatchObject({ type: 'line', dashed: true });
    // Every link is drawn as itself, in a line, or not at all: none twice.
    expect(drawn.links).toHaveLength(2 + merged.length + 1);
  });

  it('draws one line between two cards for all the links between the zones', () => {
    const { merged } = collapsedView(datacenter(['east', 'west']));
    const between = merged.find(
      (m) =>
        [m.from, m.to].sort().join() ===
        [cardNodeId('east'), cardNodeId('west')].sort().join(),
    )!;
    expect(between.linkIds).toEqual(['dci-1', 'dci-2', 'repl']);
    expect(between.zoneIds.sort()).toEqual(['east', 'west']);
    expect(between.kinds.map((k) => k.id)).toEqual(['dci-1', 'repl']);
  });

  it('draws nodes as the outermost collapsed zone and keeps inner state', () => {
    const p = datacenter(['dc', 'east']);
    const { page: drawn, cards, cardOf, hiddenZones } = collapsedView(p);
    expect(cards.map((c) => c.zoneId)).toEqual(['dc']);
    expect(cards[0]).toMatchObject({ zones: 2, nodes: 5 });
    expect(cards[0]!.holds).toBe('2 zones, 5 nodes');
    expect([...hiddenZones.keys()].sort()).toEqual(['east', 'west']);
    expect(cardOf.get('e1')).toBe('dc');
    expect(cardOf.get('core')).toBe('dc');
    expect(ids(drawn.zones)).toEqual(['campus']);
    // Every link inside the datacenter is gone; two cross its edge.
    expect(ids(drawn.links).sort()).toEqual(
      [
        `merged--c1--${cardNodeId('dc')}`,
        `merged--out--${cardNodeId('dc')}`,
      ].sort(),
    );
    // Nothing was written to the page: east is collapsed as it was.
    expect(p.zones.find((z) => z.id === 'east')!.collapsed).toBe(true);
    expect(p.zones.find((z) => z.id === 'west')!.collapsed).toBeUndefined();
  });

  it('shrinks the zone around a card to what is left', () => {
    const full = datacenter();
    const drawn = collapsedView(datacenter(['east', 'west'])).page;
    const before = zoneBox(full, full.zones[0]!)!;
    const dc = drawn.zones.find((z) => z.id === 'dc')!;
    expect(dc.nodes).toEqual(['core', cardNodeId('east'), cardNodeId('west')]);
    const after = zoneBox(drawn, dc)!;
    expect(after.h).toBeLessThan(before.h);
    expect(after.y).toBe(before.y);
    // The cards are inside it.
    for (const card of collapsedView(datacenter(['east', 'west'])).cards) {
      expect(card.rect.x).toBeGreaterThan(after.x);
      expect(card.rect.x + card.rect.w).toBeLessThan(after.x + after.w);
      expect(card.rect.y + card.rect.h).toBeLessThan(after.y + after.h);
    }
  });

  it('keeps a card where it is whatever the zones inside it do', () => {
    const a = collapsedView(datacenter(['dc'])).cards[0]!.rect;
    const b = collapsedView(datacenter(['dc', 'east', 'west'])).cards[0]!.rect;
    expect(b).toEqual(a);
  });

  it('hides a flow path through a hidden node and a marker on one', () => {
    const p = datacenter(['east']);
    p.flowPaths = [
      { id: 'through', waypoints: ['core', 'e1', 'out'] },
      { id: 'clear', waypoints: ['core', 'w1', 'c1'] },
    ];
    p.policyMarkers = [
      { id: 'on-hidden', nodeId: 'e2', type: 'inspect' },
      { id: 'on-shown', nodeId: 'w2', type: 'inspect' },
    ];
    const drawn = collapsedView(p).page;
    expect(ids(drawn.flowPaths)).toEqual(['clear']);
    expect(ids(drawn.policyMarkers)).toEqual(['on-shown']);
  });

  it('leaves a collapsed zone with nothing in it alone', () => {
    const p = datacenter();
    p.zones.push({ id: 'empty', label: 'EMPTY', nodes: [], collapsed: true });
    const view = collapsedView(p);
    expect(view.cards).toEqual([]);
    expect(view.page).toBe(p);
  });

  it('survives zones that are each other’s parent', () => {
    const p = datacenter(['east']);
    p.zones.find((z) => z.id === 'dc')!.parentZone = 'east';
    expect(() => collapsedView(p)).not.toThrow();
  });

  it('sizes a card to its text, within limits', () => {
    const p = datacenter(['east']);
    const east = p.zones.find((z) => z.id === 'east')!;
    const short = collapsedView(p).cards[0]!.rect.w;
    east.label = 'A VERY LONG NAME FOR A SMALL ZONE INDEED';
    const long = collapsedView(p).cards[0]!;
    expect(long.rect.w).toBeGreaterThan(short);
    expect(long.rect.w).toBeLessThanOrEqual(ZONE_CARD.maxWidth);
    expect(long.label.endsWith('…')).toBe(true);
    expect(short).toBeGreaterThanOrEqual(ZONE_CARD.minWidth);
  });
});

describe('nesting three deep', () => {
  /** site ⊃ { s1, hall ⊃ { h1, rack ⊃ { r1, r2 } } }, and `out` outside. */
  function site(collapsed: string[]): Page {
    const zones: ZoneConfig[] = [
      { id: 'site', label: 'SITE', nodes: ['s1'] },
      { id: 'hall', label: 'HALL', nodes: ['h1'], parentZone: 'site' },
      { id: 'rack', label: 'RACK', nodes: ['r1', 'r2'], parentZone: 'hall' },
    ];
    for (const z of zones) if (collapsed.includes(z.id)) z.collapsed = true;
    return page({
      nodes: [
        node('s1', 200, 150),
        node('h1', 450, 300),
        node('r1', 700, 450),
        node('r2', 900, 600),
        node('out', 1200, 150),
      ],
      links: [
        link('s1-h1', 's1', 'h1'),
        link('h1-r1', 'h1', 'r1'),
        link('r1-r2', 'r1', 'r2'),
        link('out-r2', 'out', 'r2'),
        link('out-h1', 'out', 'h1'),
      ],
      zones,
      flowPaths: [{ id: 'f', waypoints: ['out', 'r2', 'r1'] }],
      policyMarkers: [{ id: 'm', nodeId: 'r1', type: 'inspect' }],
    });
  }

  it('draws each node as the outermost collapsed zone around it', () => {
    // The innermost only: its two nodes are the card.
    const inner = collapsedView(site(['rack']));
    expect(inner.cards.map((c) => [c.zoneId, c.holds])).toEqual([
      ['rack', '2 nodes'],
    ]);
    expect(ids(inner.page.links).sort()).toEqual([
      `merged--h1--${cardNodeId('rack')}`,
      `merged--out--${cardNodeId('rack')}`,
      'out-h1',
      's1-h1',
    ]);
    // The middle one: the rack's state no longer shows, and is kept.
    const middle = collapsedView(site(['hall', 'rack']));
    expect(middle.cards.map((c) => [c.zoneId, c.holds])).toEqual([
      ['hall', '1 zone, 3 nodes'],
    ]);
    // Two links from `out` reach into it, at two depths: one line, ×2.
    expect(
      middle.merged.find((m) => m.from === 'out' || m.to === 'out')!.linkIds,
    ).toEqual(['out-r2', 'out-h1']);
    // The outermost: everything but `out`, and the links into it merge.
    const outer = collapsedView(site(['site']));
    expect(outer.cards.map((c) => [c.zoneId, c.holds])).toEqual([
      ['site', '2 zones, 4 nodes'],
    ]);
    expect(ids(outer.page.nodes)).toEqual(['out', cardNodeId('site')]);
    expect(outer.merged.map((m) => m.linkIds)).toEqual([['out-r2', 'out-h1']]);
  });

  it('draws the flow path and the marker again once everything is open', () => {
    for (const shut of [['rack'], ['hall'], ['site']]) {
      const drawn = collapsedView(site(shut)).page;
      expect(drawn.flowPaths, shut.join()).toEqual([]);
      expect(drawn.policyMarkers, shut.join()).toEqual([]);
    }
    const open = site([]);
    expect(collapsedView(open).page.flowPaths).toHaveLength(1);
    expect(collapsedView(open).page.policyMarkers).toHaveLength(1);
  });
});

describe('zoneHolds', () => {
  it('names zones only when there are some', () => {
    expect(zoneHolds(0, 5)).toBe('5 nodes');
    expect(zoneHolds(0, 1)).toBe('1 node');
    expect(zoneHolds(2, 12)).toBe('2 zones, 12 nodes');
    expect(zoneHolds(1, 1)).toBe('1 zone, 1 node');
  });
});

describe('drawnEmphasis', () => {
  it('spotlights the card of a hidden node and the line of a merged link', () => {
    const view = collapsedView(datacenter(['east']));
    const line = view.merged.find((m) => m.linkIds.includes('core-e1'))!;
    expect(drawnEmphasis(view, ['e1', 'core-e1', 'w1'])!.sort()).toEqual(
      [cardNodeId('east'), line.id, 'w1'].sort(),
    );
    expect(drawnEmphasis(view, [])).toEqual([]);
    expect(drawnEmphasis(view, undefined)).toBeUndefined();
  });
});

describe('counters and cards overlay', () => {
  it('counts only lines that stand for more than one link, mid-way along', () => {
    const view = collapsedView(datacenter(['east']));
    const counters = lineCounters(view);
    const texts = Object.fromEntries(
      counters.map((c) => [
        view.merged.find((m) => m.id === c.lineId)!.linkIds.join('+'),
        c,
      ]),
    );
    expect(Object.keys(texts).sort()).toEqual(
      ['core-e1+core-e2', 'dci-2+repl'].sort(),
    );
    expect(texts['core-e1+core-e2']!.text).toBe('×2');
    expect(texts['core-e1+core-e2']!.dots).toEqual([]);
    // Mixed kinds: a dot for each, in the colour it is drawn in.
    expect(texts['dci-2+repl']!.dots).toEqual(['#deb146', '#01a982']);
    expect(texts['dci-2+repl']!.stroke).toBe(MIXED_LINE_COLOR);
  });

  it('draws nothing when nothing is collapsed', () => {
    expect(zoneCardsSVG(collapsedView(datacenter()))).toBe('');
  });

  it('writes the label, the sub-label and what the zone holds', () => {
    const svg = zoneCardsSVG(collapsedView(datacenter(['dc'])));
    expect(svg).toContain('data-zone-id="dc"');
    expect(svg).toContain('>DATACENTER<');
    expect(svg).toContain('>Primary site<');
    expect(svg).toContain('>2 zones, 5 nodes<');
  });

  it('escapes what a document puts in a label', () => {
    const p = datacenter(['east']);
    p.zones.find((z) => z.id === 'east')!.label = '<b>&"';
    expect(zoneCardsSVG(collapsedView(p))).toContain('&lt;b&gt;&amp;&quot;');
  });
});

describe('render', () => {
  const doc = (p: Page): TopologyDocument => ({
    title: 't',
    pages: [p],
    customNodes: [],
  });

  it('renders a page with nothing collapsed exactly as before the field', () => {
    const p = datacenter();
    const withField = datacenter();
    for (const z of withField.zones) z.collapsed = false;
    expect(renderPageToSVG(withField)).toBe(renderPageToSVG(p));
  });

  it('draws the card and the counters, and not what is inside', () => {
    const svg = renderDocumentToSVG(doc(datacenter(['east'])));
    expect(svg).toContain('class="tds-zone-card" data-zone-id="east"');
    expect(svg).toContain('>EAST-DC<');
    expect(svg).toContain('>2 nodes<');
    expect(svg).toContain('class="tds-line-counter"');
    // The members' labels are not drawn; a node outside still is.
    expect(svg).not.toContain('>e1<');
    expect(svg).not.toContain('>e2<');
    expect(svg).toContain('>w1<');
    // The zone is not a frame; the zones around and beside it are.
    expect(svg).not.toContain('class="tds-zone" data-zone-id="east"');
    expect(svg).toContain('class="tds-zone" data-zone-id="dc"');
    expect(svg).toContain('class="tds-zone" data-zone-id="west"');
  });

  it('draws the frame round a card as the mirror measures it', () => {
    const p = datacenter(['east', 'west']);
    const svg = renderPageToSVG(p);
    const m = new RegExp(
      '<g class="tds-zone" data-zone-id="dc"><rect x="([-\\d.]+)" y="([-\\d.]+)" width="([-\\d.]+)" height="([-\\d.]+)"',
    ).exec(svg)!;
    const drawn = collapsedView(p).page;
    expect({ x: +m[1]!, y: +m[2]!, w: +m[3]!, h: +m[4]! }).toEqual(
      zoneBox(drawn, drawn.zones.find((z) => z.id === 'dc')!),
    );
  });

  it('renders in the light theme', () => {
    const svg = renderDocumentToSVG(doc(datacenter(['dc'])), 0, {
      theme: 'light',
    });
    expect(svg).toContain('>DATACENTER<');
    // The card's surface and text went through the theme's remap.
    expect(svg).not.toContain('#1d1f27" stroke=');
  });
});

describe('what hides an element', () => {
  it('names the card that stands for a node, a link and a zone', () => {
    const view = collapsedView(datacenter(['dc', 'east']));
    expect(cardZoneOf(view, 'node', 'e1')).toBe('dc');
    expect(cardZoneOf(view, 'node', 'out')).toBeNull();
    expect(cardZoneOf(view, 'link', 'in-east')).toBe('dc');
    expect(cardZoneOf(view, 'link', 'e1-out')).toBe('dc');
    expect(cardZoneOf(view, 'zone', 'east')).toBe('dc');
    // The card itself is drawn: nothing hides it.
    expect(cardZoneOf(view, 'zone', 'dc')).toBeNull();
    expect(cardZoneOf(view, 'zone', 'campus')).toBeNull();
  });

  it('hides an anchor that is a member, and the link that ends on it', () => {
    const p = datacenter(['east']);
    p.anchors.push(
      { id: 'a-in', x: 300, y: 420 },
      { id: 'a-out', x: 60, y: 60 },
    );
    p.zones.find((z) => z.id === 'east')!.nodes!.push('a-in');
    p.links.push(link('to-anchor', 'e1', 'a-in'), link('stub', 'out', 'a-out'));
    const view = collapsedView(p);
    expect(ids(view.page.anchors)).toEqual(['a-out']);
    expect(cardZoneOf(view, 'anchor', 'a-in')).toBe('east');
    // Both ends in the card: not drawn. The free anchor's link is untouched.
    expect(ids(view.page.links)).not.toContain('to-anchor');
    expect(ids(view.page.links)).toContain('stub');
    // An anchor is not a node: the count is of nodes.
    expect(view.cards[0]!.holds).toBe('2 nodes');
  });
});

describe('which zones a command opens', () => {
  const z = (id: string, parentZone?: string): ZoneConfig => ({
    id,
    nodes: [],
    ...(parentZone ? { parentZone } : {}),
  });

  it('lists the zones inside a zone at every depth', () => {
    const zones = [z('a'), z('b', 'a'), z('c', 'b'), z('d', 'a'), z('e')];
    expect(zonesInside(zones, 'a').sort()).toEqual(['b', 'c', 'd']);
    expect(zonesInside(zones, 'c')).toEqual([]);
    // Each other's parent: each is inside the other, once.
    expect(zonesInside([z('x', 'y'), z('y', 'x')], 'x')).toEqual(['y']);
  });

  it('expands the zones inside an outer zone of three or fewer', () => {
    expect(EXPAND_ALL_INNER_MAX).toBe(3);
    // Three inside, at two depths: all open.
    const three = [z('a'), z('b', 'a'), z('c', 'b'), z('d', 'a')];
    expect(expandAllIds(three).sort()).toEqual(['a', 'b', 'c', 'd']);
    // Four inside: the outer zone opens, the inner ones are left alone.
    const four = [...three, z('e', 'c')];
    expect(expandAllIds(four)).toEqual(['a']);
    // Counted once, at the outer zone: an inner zone of one does not open
    // its own when the outer zone holds more than three.
    const mixed = [...four, z('m'), z('n', 'm')];
    expect(expandAllIds(mixed).sort()).toEqual(['a', 'm', 'n']);
  });

  it('treats a zone whose parent is not on the page as an outer zone', () => {
    expect(expandAllIds([z('a', 'gone'), z('b', 'a')]).sort()).toEqual([
      'a',
      'b',
    ]);
    // Zones that are each other's parent have no outer zone: both open.
    expect(expandAllIds([z('x', 'y'), z('y', 'x')]).sort()).toEqual(['x', 'y']);
  });

  it('turns a click into the zones it opens and closes', () => {
    const p = datacenter(['east', 'west']);
    const states = (c: Parameters<typeof zoneClickStates>[1], inside = false) =>
      Object.fromEntries(zoneClickStates(p, c, inside));
    expect(states({ chevron: 'dc' })).toEqual({ dc: true });
    expect(states({ chevron: 'dc' }, true)).toEqual({
      dc: true,
      east: true,
      west: true,
    });
    expect(states({ card: 'east' })).toEqual({ east: false });
    // The line between the two cards opens both; one to a node opens one.
    expect(
      states({ line: `merged--${cardNodeId('east')}--${cardNodeId('west')}` }),
    ).toEqual({ east: false, west: false });
    expect(states({ line: `merged--core--${cardNodeId('east')}` })).toEqual({
      east: false,
    });
    expect(states({ card: 'nowhere' })).toEqual({});
    expect(states({ line: 'core-e1' })).toEqual({});
  });
});

describe('a view that opens zones without changing the page', () => {
  it('shows zones as the reader left them and leaves the page alone', () => {
    const p = datacenter(['east']);
    expect(withZoneStates(p, new Map())).toBe(p);
    expect(withZoneStates(p, new Map([['nowhere', true]]))).toBe(p);
    const seen = withZoneStates(
      p,
      new Map([
        ['east', false],
        ['campus', true],
        ['west', false],
      ]),
    );
    const collapsed = (q: Page): string[] =>
      ids(q.zones.filter((zone) => zone.collapsed === true));
    expect(collapsed(seen)).toEqual(['campus']);
    expect(seen.zones.find((zone) => zone.id === 'east')).not.toHaveProperty(
      'collapsed',
    );
    // A zone that is already that way is the same object.
    expect(seen.zones.find((zone) => zone.id === 'west')).toBe(
      p.zones.find((zone) => zone.id === 'west'),
    );
    expect(collapsed(p)).toEqual(['east']);
  });
});

describe('the chevron of an expanded zone', () => {
  const frame = { x: 100, y: 200, w: 300, h: 160 };
  const inside = (r: { x: number; y: number; w: number; h: number }): boolean =>
    r.x >= frame.x &&
    r.y >= frame.y &&
    r.x + r.w <= frame.x + frame.w &&
    r.y + r.h <= frame.y + frame.h;

  it('sits in the title strip, at the end the title leaves free', () => {
    const right = zoneChevronRect(frame);
    expect(inside(right)).toBe(true);
    // The title is written from the left edge: the chevron is at the right.
    expect(right.x).toBeGreaterThan(frame.x + frame.w / 2);
    expect(right.y).toBeLessThan(frame.y + 10);
    const left = zoneChevronRect(frame, { labelAlign: 'right' });
    expect(left.x).toBeLessThan(frame.x + 10);
    const bottom = zoneChevronRect(frame, { labelPosition: 'bottom' });
    expect(inside(bottom)).toBe(true);
    expect(bottom.y).toBeGreaterThan(frame.y + frame.h / 2);
  });

  it('is drawn on every frame that shows, and is not part of the render', () => {
    const p = datacenter(['east']);
    const art = zoneChevronsSVG(collapsedView(p).page);
    expect(art.match(/data-zone-chevron="([^"]+)"/g)).toEqual([
      'data-zone-chevron="dc"',
      'data-zone-chevron="west"',
      'data-zone-chevron="campus"',
    ]);
    const doc: TopologyDocument = { title: 'T', customNodes: [], pages: [p] };
    expect(renderDocumentToSVG(doc, 0, {})).not.toContain('data-zone-chevron');
  });
});

describe('the analyzers measure what is drawn', () => {
  /** EAST holds two nodes far apart; `x` sits on one of them, off the card. */
  function crowded(collapsed: boolean, x = { x: 262, y: 350 }): Page {
    const p = datacenter(collapsed ? ['east'] : []);
    p.nodes.push(node('x', x.x, x.y));
    return p;
  }
  const layout = (p: Page): string[] =>
    analyzeLayout({ title: 'T', customNodes: [], pages: [p] }).map(
      (problem) => problem.message,
    );

  it('does not report a hidden node as overlapping what sits in its space', () => {
    expect(layout(crowded(false))).toContain('nodes "e1" and "x" overlap');
    const shut = layout(crowded(true));
    expect(shut.join('\n')).not.toMatch(/"e1"|"e2"|zone-card--/);
  });

  it('reports the card, by the name of its zone', () => {
    const card = collapsedView(datacenter(['east'])).cards[0]!.rect;
    const on = { x: card.x + card.w / 2, y: card.y + card.h / 2 };
    const found = layout(crowded(true, on)).filter((m) => m.includes('"x"'));
    expect(found.some((m) => m.includes('"east" (collapsed zone)'))).toBe(true);
    expect(found.join('\n')).not.toContain('zone-card--');
  });

  it('inspects the card and the merged lines, not what they stand for', () => {
    const p = datacenter(['east', 'west']);
    const report = inspectPage(p);
    const text = JSON.stringify(report);
    expect(text).not.toContain('zone-card--');
    expect(text).not.toContain('merged--');
    expect(text).not.toMatch(/"(e1|e2|w1|w2)\\"/);
    // The content it frames is the drawn one: it holds both cards, and is
    // not the frame the open page has.
    const b = report.contentBounds!;
    for (const card of collapsedView(p).cards) {
      expect(card.rect.x).toBeGreaterThanOrEqual(b.x);
      expect(card.rect.x + card.rect.w).toBeLessThanOrEqual(b.x + b.w);
    }
    expect(b).not.toEqual(inspectPage(datacenter()).contentBounds);
  });

  it('names a merged line by the ends it joins', () => {
    const view = collapsedView(datacenter(['east', 'west']));
    const between = `merged--${cardNodeId('east')}--${cardNodeId('west')}`;
    expect(
      nameDrawn(view, `link "${between}" crosses node "${cardNodeId('east')}"`),
    ).toBe(
      'link "east ↔ west" (merged line) crosses node "east" (collapsed zone)',
    );
    expect(nameDrawn(collapsedView(datacenter()), 'node "core"')).toBe(
      'node "core"',
    );
  });
});
