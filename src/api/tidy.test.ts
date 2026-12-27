import { describe, it, expect } from 'vitest';
import type { Page } from '../pages/model.js';
import { createDocument } from './builder.js';
import { analyzeLayout } from './layout.js';
import {
  balanceLayout,
  balancePage,
  carryAttachments,
  tidyDocument,
  tidyLayout,
  tidyPage,
} from './tidy.js';

const overlapWarnings = (doc: Parameters<typeof analyzeLayout>[0]): number =>
  analyzeLayout(doc).filter((p) => /overlap|too close/.test(p.message)).length;

describe('tidy (auto-layout)', () => {
  it('separates overlapping nodes until the layout is clean', () => {
    const doc = createDocument()
      .page()
      .node({ id: 'a', type: 'ec', x: 300, y: 300, label: 'A' })
      .node({ id: 'b', type: 'ec', x: 305, y: 303, label: 'B' })
      .node({ id: 'c', type: 'ec', x: 298, y: 308, label: 'C' })
      .build();
    expect(overlapWarnings(doc)).toBeGreaterThan(0);
    const res = tidyDocument(doc);
    expect(res.before).toBeGreaterThan(0);
    expect(res.after).toBe(0);
    expect(res.movedNodes).toBeGreaterThan(0);
    expect(overlapWarnings(doc)).toBe(0);
  });

  it('settles a pile against the margin around a locked node', () => {
    // Every node is pushed, clamped and pushed again over many passes, so a
    // footprint left over from before a move would end somewhere else.
    const b = createDocument().page();
    for (let i = 0; i < 9; i++)
      b.node({
        id: `n${i}`,
        type: 'ec',
        x: 40 + (i % 3) * 31,
        y: 60 + Math.floor(i / 3) * 23,
        label: i % 2 ? `A long site label ${i}` : `S${i}`,
        ...(i === 4 ? { locked: true } : {}),
      });
    const page = b.build().pages[0]!;
    expect(tidyPage(page, { snapToGrid: false })).toBe(8);
    expect(page.nodes.map((n) => [n.x, n.y])).toEqual([
      [52, 42],
      [307, 42],
      [152, 42],
      [224, 271],
      [71, 83],
      [184, 118],
      [52, 160],
      [81, 237],
      [190, 195],
    ]);
  });

  it('pulls an off-page node back inside the margin', () => {
    const doc = createDocument()
      .page()
      .node({ id: 'edge', type: 'cloud', x: 8, y: 350, label: 'X' })
      .build();
    expect(
      analyzeLayout(doc).some((p) => /past the page edge/.test(p.message)),
    ).toBe(true);
    tidyDocument(doc);
    expect(
      analyzeLayout(doc).some((p) => /past the page edge/.test(p.message)),
    ).toBe(false);
  });

  it('leaves an already-clean, grid-aligned layout unchanged', () => {
    const doc = createDocument()
      .page()
      .node({ id: 'a', type: 'ec', x: 200, y: 200, label: 'A' })
      .node({ id: 'b', type: 'ec', x: 500, y: 200, label: 'B' })
      .node({ id: 'c', type: 'ec', x: 200, y: 460, label: 'C' })
      .build();
    expect(tidyDocument(doc).movedNodes).toBe(0);
  });

  it('snaps off-grid nodes onto the grid', () => {
    const doc = createDocument()
      .page()
      .node({ id: 'a', type: 'ec', x: 207, y: 193, label: 'A' })
      .build();
    tidyPage(doc.pages[0]!);
    expect(doc.pages[0]!.nodes[0]!.x % 20).toBe(0);
    expect(doc.pages[0]!.nodes[0]!.y % 20).toBe(0);
  });

  it('balance aligns nearly-shared rows and columns onto a common axis', () => {
    const doc = createDocument()
      .page()
      // a "row" of two ECs at almost-equal y; a third roughly under the first.
      .node({ id: 'a', type: 'ec', x: 300, y: 252 })
      .node({ id: 'b', type: 'ec', x: 600, y: 247 })
      .node({ id: 'c', type: 'ec', x: 303, y: 460 })
      .build();
    balancePage(doc.pages[0]!, { center: false });
    const [a, b, c] = doc.pages[0]!.nodes;
    expect(a!.y).toBe(b!.y); // the two near-equal y's snap to one row
    expect(a!.x).toBe(c!.x); // a and c snap to one column
    expect(c!.y).not.toBe(a!.y); // the far-apart row is left distinct
  });

  it('balance centres the layout’s bounding box in the page', () => {
    const doc = createDocument()
      .page() // default 1050×700 viewBox
      .node({ id: 'a', type: 'ec', x: 120, y: 120 })
      .node({ id: 'b', type: 'ec', x: 260, y: 240 })
      .build();
    balancePage(doc.pages[0]!);
    const xs = doc.pages[0]!.nodes.map((n) => n.x);
    const ys = doc.pages[0]!.nodes.map((n) => n.y);
    // The node-centre midpoint should land near the page centre (525,350).
    expect(
      Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - 525),
    ).toBeLessThan(40);
    expect(
      Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - 350),
    ).toBeLessThan(40);
  });

  it('balance does not collapse a transitive near-axis chain (x)', () => {
    const d = createDocument().page();
    // Each neighbour is within the default 26px tolerance, but the 80px span
    // is far beyond it; y steps keep the rows from clustering.
    for (let k = 0; k <= 10; k++)
      d.node({ id: `n${k}`, type: 'ec', x: 200 + 8 * k, y: 100 + 120 * k });
    const doc = d.build();
    const origXs = doc.pages[0]!.nodes.map((n) => n.x);
    balancePage(doc.pages[0]!, { center: false });
    const xs = doc.pages[0]!.nodes.map((n) => n.x);
    expect(new Set(xs).size).toBeGreaterThan(1); // not one giant column
    // Spread-bounded clusters keep every node within tolerance of its start.
    xs.forEach((x, k) =>
      expect(Math.abs(x - origXs[k]!)).toBeLessThanOrEqual(26),
    );
  });

  it('balance does not collapse a transitive near-axis chain (y)', () => {
    const d = createDocument().page();
    for (let k = 0; k <= 10; k++)
      d.node({ id: `n${k}`, type: 'ec', x: 100 + 120 * k, y: 200 + 8 * k });
    const doc = d.build();
    const origYs = doc.pages[0]!.nodes.map((n) => n.y);
    balancePage(doc.pages[0]!, { center: false });
    const ys = doc.pages[0]!.nodes.map((n) => n.y);
    expect(new Set(ys).size).toBeGreaterThan(1); // not one giant row
    ys.forEach((y, k) =>
      expect(Math.abs(y - origYs[k]!)).toBeLessThanOrEqual(26),
    );
  });

  it('balance skips a cluster whose snap would create a node overlap', () => {
    const doc = createDocument()
      .page()
      // Vertically clear of each other, but close enough horizontally that
      // snapping them onto one row would overlap the footprints.
      .node({ id: 'a', type: 'ec', x: 300, y: 300 })
      .node({ id: 'b', type: 'ec', x: 340, y: 344 })
      .build();
    const overlapCount = () =>
      analyzeLayout(doc).filter((p) => /" overlap/.test(p.message)).length;
    expect(overlapCount()).toBe(0);
    balancePage(doc.pages[0]!, { center: false, alignTolerance: 50 });
    const [a, b] = doc.pages[0]!.nodes;
    expect(overlapCount()).toBe(0); // the row snap was rejected
    expect(a!.x).toBe(b!.x); // the safe column snap still landed
    expect(a!.y).not.toBe(b!.y);
  });

  it('balanceLayout is pure and leaves no overlaps', () => {
    const doc = createDocument()
      .page()
      .node({ id: 'a', type: 'ec', x: 300, y: 300 })
      .node({ id: 'b', type: 'ec', x: 305, y: 302 })
      .node({ id: 'c', type: 'ec', x: 600, y: 300 })
      .build();
    const before = JSON.stringify(doc);
    const out = balanceLayout(doc);
    expect(JSON.stringify(doc)).toBe(before); // original untouched
    expect(overlapWarnings(out)).toBe(0);
  });

  it('tidyLayout is pure — it returns a clean copy, original untouched', () => {
    const doc = createDocument()
      .page()
      .node({ id: 'a', type: 'ec', x: 300, y: 300 })
      .node({ id: 'b', type: 'ec', x: 304, y: 301 })
      .build();
    const before = JSON.stringify(doc);
    const tidied = tidyLayout(doc);
    expect(JSON.stringify(doc)).toBe(before); // original unchanged
    expect(overlapWarnings(tidied)).toBe(0); // copy is clean
  });

  it('carryAttachments resolves movement by node id, not array position', () => {
    const doc = createDocument()
      .page()
      .node({ id: 'a', type: 'ec', x: 150, y: 150 })
      .node({ id: 'b', type: 'ec', x: 600, y: 200 })
      .anchor(178, 140, 'porta') // pinned against a (offset +28, −10)
      .link({
        id: 'l',
        type: 'line',
        from: 'a',
        to: 'b',
        waypoints: [{ x: 180, y: 170 }], // manual bend near a (+30, +20)
      })
      .build();
    const page = doc.pages[0]!;
    const orig = page.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));
    // A future algorithm may reorder the node array as well as move it — the
    // carry must attribute each delta to the right node regardless.
    page.nodes.reverse();
    const a = page.nodes.find((n) => n.id === 'a')!;
    a.x += 200;
    a.y += 100;
    carryAttachments(page, orig);
    expect(page.anchors[0]!).toMatchObject({ x: 378, y: 240 });
    expect(page.links[0]!.waypoints![0]!).toMatchObject({ x: 380, y: 270 });
  });
});

describe('a locked node is never moved by a layout pass', () => {
  /** Three nodes piled on one spot; `b` is locked off-grid. */
  const pile = (): Page =>
    ({
      id: 'p',
      name: 'F',
      viewBox: '0 0 1000 700',
      nodes: [
        { id: 'a', type: 'router', x: 500, y: 300 },
        { id: 'b', type: 'router', x: 503, y: 297, locked: true },
        { id: 'c', type: 'router', x: 506, y: 303 },
      ],
      links: [],
      anchors: [],
      zones: [],
      flowPaths: [],
      policyMarkers: [],
    }) as unknown as Page;

  it('tidy separates the others around it', () => {
    const p = pile();
    tidyPage(p);
    expect(p.nodes[1]).toMatchObject({ x: 503, y: 297 }); // not even snapped
    // Piled up they overlap; after the pass the other two have made room.
    expect(
      overlapWarnings({ title: 't', customNodes: [], pages: [pile()] }),
    ).toBeGreaterThan(0);
    expect(overlapWarnings({ title: 't', customNodes: [], pages: [p] })).toBe(
      0,
    );
  });

  it('tidy leaves two locked nodes that overlap alone', () => {
    const p = pile();
    (p.nodes[0] as { locked?: boolean }).locked = true;
    tidyPage(p);
    expect(p.nodes[0]).toMatchObject({ x: 500, y: 300 });
    expect(p.nodes[1]).toMatchObject({ x: 503, y: 297 });
  });

  it('balance aligns a row onto its locked member and does not re-centre', () => {
    const p = pile();
    p.nodes[0]!.x = 200;
    p.nodes[0]!.y = 301;
    p.nodes[2]!.x = 800;
    p.nodes[2]!.y = 294;
    balancePage(p);
    // The locked node's row (y 297) is the row the other two join.
    expect(p.nodes.map((n) => n.y)).toEqual([297, 297, 297]);
    expect(p.nodes[1]).toMatchObject({ x: 503, y: 297 });
    // No uniform shift: the outer nodes keep their x.
    expect(p.nodes.map((n) => n.x)).toEqual([200, 503, 800]);
  });
});
