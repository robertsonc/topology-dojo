/**
 * Auto-arrange with zones, on the boxes that are really drawn: whatever the
 * labels, padding and nesting, no zone lies over another or round a node that
 * is not its own.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Page } from '../pages/model.js';
import type { NodeConfig, ZoneConfig } from '../vendor/topology-ds.js';
import { zoneBox, zoneMemberIds } from '../render/zone-box.js';
import { layoutPage, type LayoutAlgorithm } from './autolayout.js';
import { drawnBounds, type BoundsRect } from './geometry.js';

const ALGORITHMS = ['hierarchical', 'grid', 'circular', 'force'] as const;

const page = (over: Partial<Page>): Page => ({
  id: 'p',
  name: 'P',
  viewBox: '0 0 1050 700',
  nodes: [],
  links: [],
  anchors: [],
  zones: [],
  flowPaths: [],
  policyMarkers: [],
  ...over,
});
const hit = (a: BoundsRect, b: BoundsRect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** What is wrong with a page's zones, in words; empty when nothing is. */
function zoneFaults(p: Page): string[] {
  const out: string[] = [];
  const inside = (a: ZoneConfig, b: ZoneConfig): boolean => {
    let at: ZoneConfig | undefined = a;
    for (let i = 0; at?.parentZone && i < 20; i++) {
      if (at.parentZone === b.id) return true;
      at = p.zones.find((z) => z.id === at!.parentZone);
    }
    return false;
  };
  const boxes = p.zones.flatMap((z) => {
    const box = zoneBox(p, z);
    return box ? [{ z, box, members: new Set(zoneMemberIds(p, z.id)) }] : [];
  });
  boxes.forEach((a, i) => {
    for (const b of boxes.slice(i + 1))
      if (
        !inside(a.z, b.z) &&
        !inside(b.z, a.z) &&
        ![...a.members].some((id) => b.members.has(id)) &&
        hit(a.box, b.box)
      )
        out.push(`${a.z.id} over ${b.z.id}`);
    for (const n of p.nodes)
      if (!a.members.has(n.id) && hit(a.box, drawnBounds(n)))
        out.push(`${n.id} in ${a.z.id}`);
  });
  const [x, y, w, h] = p.viewBox.split(' ').map(Number) as number[];
  for (const { z, box } of boxes)
    if (
      box.x < x! ||
      box.y < y! ||
      box.x + box.w > x! + w! ||
      box.y + box.h > y! + h!
    )
      out.push(`${z.id} off the page`);
  return out;
}

/** Pages that differ in everything a zone's box depends on. */
function randomPage(seed: number): Page {
  let s = seed * 7919 + 1;
  const rnd = (): number => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const types = ['router', 'switch', 'firewall', 'server', 'cloud', 'database'];
  const p = page({});
  const node = (id: string): void => {
    const n: NodeConfig = {
      id,
      type: types[Math.floor(rnd() * types.length)]!,
      x: rnd() * 1000,
      y: rnd() * 650,
      label: rnd() < 0.4 ? `a-long-hostname-${id}.site.example.net` : id,
    };
    if (rnd() < 0.3) n.sublabel = '10.20.30.40 / management';
    p.nodes.push(n);
  };
  const count = 2 + Math.floor(rnd() * 3);
  for (let z = 0; z < count; z++) {
    const ids = Array.from(
      { length: 1 + Math.floor(rnd() * 5) },
      (_, i) => `n${z}${i}`,
    );
    ids.forEach(node);
    const zone: ZoneConfig = { id: `z${z}`, label: `Zone ${z}`, nodes: ids };
    if (rnd() < 0.4) Object.assign(zone, { padding: 80, paddingLeft: 150 });
    if (z > 0 && rnd() < 0.4) zone.parentZone = `z${Math.floor(rnd() * z)}`;
    // Two zones that share a node.
    if (z > 0 && !zone.parentZone && rnd() < 0.2) zone.nodes.push('n00');
    p.zones.push(zone);
  }
  for (let i = 0; i < 3; i++) node(`free${i}`);
  p.nodes.forEach((n, i) => {
    const to = p.nodes[Math.floor(rnd() * p.nodes.length)]!;
    if (to !== n)
      p.links.push({ id: `l${i}`, type: 'line', from: n.id, to: to.id });
  });
  return p;
}

const at = (p: Page, id: string): NodeConfig =>
  p.nodes.find((n) => n.id === id)!;

describe('auto-arrange with zones', () => {
  it.each(ALGORITHMS)(
    '%s keeps zones apart, with only their own nodes inside, on any page',
    (algorithm) => {
      for (let seed = 1; seed <= 40; seed++) {
        const p = randomPage(seed);
        layoutPage(p, { algorithm });
        expect(zoneFaults(p), `page ${seed}`).toEqual([]);
      }
    },
  );

  it('keeps nodes on a map where they stand on it, and moves the map', () => {
    const p = page({
      nodes: [
        { id: 'sea', type: 'server', x: 300, y: 200, label: 'Seattle' },
        { id: 'nyc', type: 'server', x: 760, y: 260, label: 'New York' },
        { id: 'mia', type: 'server', x: 740, y: 470, label: 'Miami' },
        { id: 'fw', type: 'firewall', x: 500, y: 350, label: 'FW' },
      ],
      zones: [
        { id: 'us', label: 'US', nodes: ['sea', 'nyc', 'mia'], backdrop: 'us' },
      ],
    });
    layoutPage(p, { algorithm: 'hierarchical' });
    const from = at(p, 'sea');
    const off = (id: string): number[] => [
      Math.round(at(p, id).x - from.x),
      Math.round(at(p, id).y - from.y),
    ];
    expect(off('nyc')).toEqual([460, 60]);
    expect(off('mia')).toEqual([440, 270]);
    // The firewall stood in the middle of the map without belonging to it.
    expect(zoneFaults(p)).toEqual([]);
  });

  it('puts a zone that shares a node with a map on the side of that node', () => {
    const cities = {
      west: [200, 300],
      mid: [500, 300],
      east: [800, 300],
      north: [500, 80],
      south: [500, 520],
    } as const;
    for (const algorithm of ALGORITHMS)
      for (const shared of ['west', 'east', 'north', 'south'] as const) {
        const p = page({
          nodes: [
            ...Object.entries(cities).map(([id, [x, y]]) => ({
              id,
              type: 'server',
              x,
              y,
              label: id,
            })),
            ...['c1', 'c2', 'c3'].map((id) => ({
              id,
              type: 'server',
              x: 500,
              y: 300,
              label: id,
            })),
          ],
          zones: [
            { id: 'map', nodes: Object.keys(cities), backdrop: 'us' },
            { id: 'cloud', nodes: [shared, 'c1', 'c2', 'c3'] },
          ],
        });
        layoutPage(p, { algorithm });
        expect(zoneFaults(p), `${algorithm} ${shared}`).toEqual([]);
        const from = at(p, 'mid');
        for (const [id, [x, y]] of Object.entries(cities)) {
          expect(at(p, id).x - from.x, id).toBeCloseTo(x - 500, 0);
          expect(at(p, id).y - from.y, id).toBeCloseTo(y - 300, 0);
        }
      }
  });

  it('keeps a zone on the far side of its neighbour, not across a shared node', () => {
    const nodes = ['m', 'n', 'p', 'x', 'y'].map((id, i) => ({
      id,
      type: 'server',
      x: 200 + i * 150,
      y: 300,
      label: id,
    }));
    const chain = [
      { id: 'b', nodes: ['m', 'n'] },
      { id: 'c', nodes: ['n', 'p'] },
    ];
    for (const algorithm of ALGORITHMS)
      for (const zones of [
        // Round a map, and round a node of three zones.
        [{ id: 'a', nodes: ['m'], backdrop: 'us' as const }, ...chain],
        [
          { id: 'a', nodes: ['m', 'x'] },
          { id: 'd', nodes: ['m', 'y'] },
          ...chain,
        ],
      ]) {
        const p = page({ nodes: structuredClone(nodes), zones });
        layoutPage(p, { algorithm });
        expect(zoneFaults(p), `${algorithm} ${zones.length}`).toEqual([]);
      }
  });

  it('puts several zones on one side of a map, next to each other', () => {
    const cities = [0, 1, 2, 3, 4, 5].map((i) => ({
      id: `m${i}`,
      type: 'server',
      x: 800 - 60 * (i % 2),
      y: 100 + 260 * i,
      label: `m${i}`,
    }));
    for (const algorithm of ALGORITHMS) {
      const p = page({
        nodes: [
          ...structuredClone(cities),
          ...cities.map((c, i) => ({ ...c, id: `n${i}`, x: 0, y: 0 })),
        ],
        zones: [
          { id: 'map', nodes: cities.map((c) => c.id), backdrop: 'us' },
          ...cities.map((c, i) => ({ id: `z${i}`, nodes: [c.id, `n${i}`] })),
        ],
      });
      layoutPage(p, { algorithm });
      expect(zoneFaults(p), algorithm).toEqual([]);
    }
  });

  it('keeps a zone behind another line clear of the padding at its end', () => {
    const spokes = ['n', 'p1', 'p2', 'p3', 'p4'];
    for (const algorithm of ALGORITHMS) {
      const p = page({
        nodes: ['m', ...spokes, 'q'].map((id) => ({
          id,
          type: 'server',
          x: 500,
          y: 300,
          label: id,
        })),
        zones: [
          { id: 'map', nodes: ['m'], backdrop: 'us' },
          ...spokes.map((id) => ({ id: `z-${id}`, nodes: ['m', id] })),
          { id: 'far', nodes: ['n', 'q'], padding: 300 },
        ],
      });
      layoutPage(p, { algorithm });
      // More zones than sides: one stands behind the line that ends in `far`.
      expect(
        zoneFaults(p).filter((f) => f.endsWith(' in far')),
        algorithm,
      ).toEqual([]);
    }
  });

  it('does not go through every zone for every two parts of a long row', () => {
    const count = 100;
    const ids = Array.from({ length: count + 1 }, (_, i) => `n${i}`);
    const p = page({
      nodes: ids.map((id) => ({ id, type: 'server', x: 0, y: 0, label: id })),
      zones: ids
        .slice(1)
        .map((id, i) => ({ id: `z${i}`, nodes: [ids[i]!, id] })),
    });
    // Each check whether a zone is one of a part's is a lookup in a set.
    const has = vi.spyOn(Set.prototype, 'has');
    layoutPage(p, { algorithm: 'grid' });
    const lookups = has.mock.calls.length;
    has.mockRestore();
    expect(zoneFaults(p)).toEqual([]);
    expect(lookups).toBeLessThan(count ** 3 / 2);
  });

  it('works out the port pills once per arrangement, not once per node', () => {
    let reads = 0;
    const ids = Array.from({ length: 60 }, (_, i) => `n${i}`);
    const p = page({
      nodes: ids.map((id, i) => ({
        id,
        type: 'server',
        x: 180 * (i % 10),
        y: 160 * Math.floor(i / 10),
        label: id,
      })),
      zones: [{ id: 'z', nodes: ['n0', 'n1'] }],
      links: [
        {
          id: 'l',
          type: 'line',
          from: 'n5',
          to: 'n6',
          get fromLabel() {
            reads++;
            return '1/1/1';
          },
        },
      ],
    });
    Object.assign(p, { portLabels: 'pill' });
    layoutPage(p, { algorithm: 'hierarchical' });
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThan(60);
  });

  it('hierarchical puts zones in the order of the links between them', () => {
    const linked = (direction: 'TB' | 'LR'): Page => {
      const p = page({
        nodes: ['s1', 's2', 'd1', 'd2', 'net'].map((id) => ({
          id,
          type: 'server',
          x: 100,
          y: 100,
          label: id,
        })),
        links: [
          { id: 'l1', type: 'line', from: 'net', to: 'd1' },
          { id: 'l2', type: 'line', from: 'd1', to: 's1' },
          { id: 'l3', type: 'line', from: 'd2', to: 's2' },
          // One link the other way does not turn the order round.
          { id: 'l4', type: 'line', from: 's2', to: 'd1' },
        ],
        zones: [
          { id: 'servers', nodes: ['s1', 's2'] },
          { id: 'dmz', nodes: ['d1', 'd2'] },
        ],
      });
      layoutPage(p, { algorithm: 'hierarchical', direction });
      return p;
    };
    const down = linked('TB');
    expect(at(down, 'net').y).toBeLessThan(at(down, 'd1').y);
    expect(at(down, 'd2').y).toBeLessThan(at(down, 's1').y);
    const across = linked('LR');
    expect(at(across, 'net').x).toBeLessThan(at(across, 'd1').x);
    expect(at(across, 'd2').x).toBeLessThan(at(across, 's1').x);
  });

  it('builds a zone round its locked node, clear of the others', () => {
    for (const algorithm of ALGORITHMS)
      for (let seed = 1; seed <= 20; seed++) {
        const p = randomPage(seed);
        for (const z of p.zones) z.nodes = z.nodes.filter((id) => id !== 'n00');
        p.zones[0]!.nodes.push('n00');
        const locked = at(p, 'n00');
        Object.assign(locked, { x: 640, y: 420, locked: true });
        layoutPage(p, { algorithm });
        expect(locked, algorithm).toMatchObject({ x: 640, y: 420 });
        expect(zoneFaults(p), `${algorithm} ${seed}`).toEqual([]);
      }
  });

  it('grows the page to every side round a node locked in its corner', () => {
    const p = page({
      nodes: ['a', 'b', 'c', 'd', 'e'].map((id) => ({
        id,
        type: 'server',
        x: 500,
        y: 300,
        label: id,
      })),
      zones: [{ id: 'z', nodes: ['a', 'b', 'c', 'd', 'e'] }],
    });
    Object.assign(at(p, 'e'), { x: 30, y: 30, locked: true });
    layoutPage(p, { algorithm: 'grid' });
    expect(at(p, 'e')).toMatchObject({ x: 30, y: 30 });
    expect(zoneFaults(p)).toEqual([]);
    const [x, y] = p.viewBox.split(' ').map(Number) as number[];
    expect(x).toBeLessThan(0);
    expect(y).toBeLessThan(0);
  });

  it('keeps the places on a map whose zone shares a node with another', () => {
    for (const algorithm of ALGORITHMS) {
      const p = page({
        nodes: [
          { id: 'sea', type: 'server', x: 300, y: 200, label: 'Seattle' },
          { id: 'nyc', type: 'server', x: 760, y: 260, label: 'New York' },
          { id: 'mia', type: 'server', x: 740, y: 470, label: 'Miami' },
          { id: 'c1', type: 'server', x: 500, y: 350, label: 'Cloud 1' },
          { id: 'c2', type: 'server', x: 520, y: 370, label: 'Cloud 2' },
        ],
        zones: [
          { id: 'us', nodes: ['sea', 'nyc', 'mia'], backdrop: 'us' },
          { id: 'cloud', nodes: ['nyc', 'c1', 'c2'] },
        ],
      });
      layoutPage(p, { algorithm });
      const from = at(p, 'sea');
      for (const [id, dx, dy] of [
        ['nyc', 460, 60],
        ['mia', 440, 270],
      ] as const) {
        expect(at(p, id).x - from.x, algorithm).toBeCloseTo(dx, 0);
        expect(at(p, id).y - from.y, algorithm).toBeCloseTo(dy, 0);
      }
      // What only the other zone holds is off the map.
      const map = zoneBox(p, p.zones[0]!)!;
      for (const id of ['c1', 'c2'])
        expect(hit(map, drawnBounds(at(p, id))), algorithm).toBe(false);
    }
  });

  it('takes the anchors of a zone along', () => {
    const p = page({
      nodes: [
        { id: 'a', type: 'server', x: 100, y: 100, label: 'A' },
        { id: 'b', type: 'server', x: 900, y: 600, label: 'B' },
      ],
      anchors: [{ id: 'jack', x: 140, y: 130 }],
      zones: [{ id: 'z', nodes: ['a', 'jack'] }],
    });
    layoutPage(p, { algorithm: 'grid' });
    expect(p.anchors[0]!.x - at(p, 'a').x).toBeCloseTo(40, 0);
    expect(p.anchors[0]!.y - at(p, 'a').y).toBeCloseTo(30, 0);
  });

  it('grows the page rather than squeezing zones into it', () => {
    const p = page({ viewBox: '0 0 400 300' });
    for (let z = 0; z < 4; z++) {
      p.nodes.push({ id: `n${z}`, type: 'server', x: 50, y: 50 });
      p.zones.push({ id: `z${z}`, nodes: [`n${z}`], padding: 80 });
    }
    layoutPage(p, { algorithm: 'grid' });
    expect(zoneFaults(p)).toEqual([]);
    const [, , w, h] = p.viewBox.split(' ').map(Number) as number[];
    expect(w).toBeGreaterThan(400);
    expect(h).toBeGreaterThan(300);
  });

  it('copes with zones that name each other as parent, and empty ones', () => {
    for (const algorithm of ALGORITHMS as readonly LayoutAlgorithm[]) {
      const p = page({
        nodes: ['a', 'b', 'c'].map((id) => ({
          id,
          type: 'server',
          x: 9,
          y: 9,
        })),
        zones: [
          { id: 'x', nodes: ['a'], parentZone: 'y' },
          { id: 'y', nodes: ['b'], parentZone: 'x' },
          { id: 'empty', nodes: [] },
          { id: 'gone', nodes: ['nobody'], parentZone: 'nowhere' },
        ],
      });
      layoutPage(p, { algorithm });
      expect(p.nodes.every((n) => Number.isFinite(n.x + n.y))).toBe(true);
      expect(new Set(p.nodes.map((n) => `${n.x},${n.y}`)).size).toBe(3);
    }
  });
});
