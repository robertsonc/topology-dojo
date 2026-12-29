/**
 * Copy, cut, paste and duplicate: where the copies land and what they carry.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Page, TopologyDocument } from '../pages/model.js';
import { nodeBounds } from '../api/geometry.js';
import { analyzeLayout } from '../api/layout.js';
import { validateDocument } from '../api/validate.js';
import { applyOperations, diffDocuments } from '../workspace/operations.js';
import {
  blankPage,
  expectPublished,
  harness,
  installEditorGlobals,
  type Harness,
} from './test-harness.js';

beforeAll(installEditorGlobals);

function twoNodes(id = 'p1'): Page {
  const page = blankPage(id);
  page.nodes.push(
    { id: 'a', type: 'ec', x: 100, y: 100, label: 'A' },
    { id: 'b', type: 'ec', x: 300, y: 100, label: 'B' },
  );
  page.links.push({ id: 'ab', type: 'line', from: 'a', to: 'b' });
  return page;
}

/** Where the copies of node `label` sit, oldest first (the original excluded). */
const copiesOf = (h: Harness, label: string): [number, number][] =>
  h.editor.page.nodes
    .filter((n) => n.label === label)
    .slice(1)
    .map((n) => [n.x, n.y]);

describe('repeated paste steps away from the last copy (LNK-16 / CAN-07)', () => {
  it('each paste of the same clipboard lands at the next clear place', () => {
    const h = harness(twoNodes());
    h.editor.selectAll();
    h.editor.copySelection();
    h.editor.paste();
    h.editor.paste();
    h.editor.paste();
    expect(copiesOf(h, 'A')).toEqual([
      [200, 200],
      [200, 120],
      [120, 200],
    ]);
    // The link between the two nodes came along each time.
    expect(h.editor.page.links).toHaveLength(4);
  });

  it('no copy is so close to a device that Problems speaks up (B02)', () => {
    const h = harness(twoNodes());
    h.editor.selectAll();
    h.editor.nudge(300, 300); // away from the page's corner
    h.editor.focusNode('a');
    h.editor.copySelection();
    for (let i = 0; i < 6; i++) h.editor.paste();
    expect(h.editor.page.nodes).toHaveLength(8);
    expect(
      analyzeLayout({
        title: 'T',
        customNodes: [],
        pages: [h.editor.page],
      }).map((p) => p.message),
    ).toEqual([]);
  });

  it('a fresh copy of the same node still goes past the earlier copies', () => {
    const h = harness(twoNodes());
    h.editor.selectAll();
    h.editor.copySelection();
    h.editor.paste();
    h.editor.paste();
    h.editor.focusNode('a');
    h.editor.copySelection();
    h.editor.paste();
    expect(copiesOf(h, 'A').at(-1)).toEqual([120, 200]);
  });

  it('once a copy has been moved away, its spot is free again', () => {
    const h = harness(twoNodes());
    h.editor.selectAll();
    h.editor.copySelection();
    h.editor.paste();
    h.editor.nudge(300, 200); // the pasted copies are selected
    h.editor.paste();
    expect(copiesOf(h, 'A')).toEqual([
      [500, 400],
      [200, 200],
    ]);
  });

  it('a paste onto another page starts at one step again', () => {
    const p1 = twoNodes('p1');
    const p2 = blankPage('p2');
    const h = harness(p1);
    h.editor.selectAll();
    h.editor.copySelection();
    h.editor.paste();
    h.editor.paste();
    h.editor.setPage(p2);
    h.editor.paste();
    h.editor.paste();
    expect(
      p2.nodes.filter((n) => n.label === 'A').map((n) => [n.x, n.y]),
    ).toEqual([
      [124, 124],
      [200, 200],
    ]);
  });

  it('undoing a paste lets the next paste reuse its spot', () => {
    const h = harness(twoNodes());
    h.editor.selectAll();
    h.editor.copySelection();
    h.editor.paste();
    h.editor.paste();
    h.editor.undo();
    h.editor.paste();
    expect(copiesOf(h, 'A')).toEqual([
      [200, 200],
      [200, 120],
    ]);
  });

  it('duplicate still cascades from the copies it just made', () => {
    const h = harness(twoNodes());
    h.editor.selectAll();
    h.editor.duplicateSelection();
    h.editor.duplicateSelection();
    h.editor.duplicateSelection();
    expect(copiesOf(h, 'A')).toEqual([
      [200, 200],
      [300, 300],
      [400, 400],
    ]);
  });

  it('a duplicate never lies on what it copies', () => {
    const h = harness(twoNodes());
    h.editor.selectAll();
    for (let i = 0; i < 4; i++) h.editor.duplicateSelection();
    const boxes = h.editor.page.nodes.map((n) => nodeBounds(n));
    boxes.forEach((a, i) =>
      boxes.slice(i + 1).forEach((b) => {
        const apart =
          a.x + a.w <= b.x ||
          b.x + b.w <= a.x ||
          a.y + a.h <= b.y ||
          b.y + b.h <= a.y;
        expect(apart).toBe(true);
      }),
    );
  });
});
/* ── anchors travel with the block ───────────────────────────────────────── */

function anchoredPage(): Page {
  const page = twoNodes();
  page.nodes.push({ id: 'c', type: 'ec', x: 200, y: 300, label: 'C' });
  page.anchors.push({ id: 'an1', x: 200, y: 420 });
  page.links.push(
    { id: 'bc', type: 'line', from: 'b', to: 'c' },
    { id: 'c-an', type: 'line', from: 'c', to: 'an1' },
  );
  return page;
}

/** Select by marquee, as a user does: nodes and anchors inside the rect. */
function marquee(
  h: Harness,
  from: { x: number; y: number },
  to: { x: number; y: number },
): void {
  h.drag(from, to);
}

const ids = (h: Harness) => ({
  nodes: h.editor.page.nodes.map((n) => n.id),
  anchors: h.editor.page.anchors.map((a) => a.id),
  links: h.editor.page.links.map((l) => `${l.from}>${l.to}`),
});

describe('copy / cut / paste / duplicate carry anchors (CODE-07)', () => {
  it('cut then paste brings back a selected anchor and the link ending on it', () => {
    const h = harness(anchoredPage());
    marquee(h, { x: 140, y: 250 }, { x: 260, y: 460 }); // node c + anchor an1
    expect(h.editor.selectionCount()).toBe(2);
    h.editor.cut();
    expect(ids(h)).toEqual({
      nodes: ['a', 'b'],
      anchors: [],
      links: ['a>b'],
    });
    h.editor.paste();
    const page = h.editor.page;
    expect(page.nodes).toHaveLength(3);
    expect(page.anchors).toHaveLength(1);
    const node = page.nodes[2]!;
    const anchor = page.anchors[0]!;
    expect(node).toMatchObject({ label: 'C', x: 224, y: 324 });
    expect(anchor).toMatchObject({ x: 224, y: 444 });
    expect(anchor.id).not.toBe('an1');
    expect(page.links.at(-1)).toMatchObject({ from: node.id, to: anchor.id });
  });

  it('copying a node brings the anchor its link ends on, selected or not', () => {
    const h = harness(anchoredPage());
    h.editor.focusNode('c');
    h.editor.copySelection();
    h.editor.paste();
    const page = h.editor.page;
    expect(page.anchors.map((a) => [a.x, a.y])).toEqual([
      [200, 420],
      [300, 520],
    ]);
    expect(page.links.at(-1)).toMatchObject({
      from: page.nodes.at(-1)!.id,
      to: page.anchors.at(-1)!.id,
    });
    // The link to node b is not carried: b was not copied.
    expect(page.links).toHaveLength(4);
  });

  it('cutting a node takes the anchor only that node’s link used', () => {
    const h = harness(anchoredPage());
    h.editor.focusNode('c');
    h.editor.cut();
    // The anchor would be left with no link at all: it goes with the cut.
    expect(ids(h)).toEqual({ nodes: ['a', 'b'], anchors: [], links: ['a>b'] });
    h.editor.paste();
    expect(h.editor.page.anchors).toHaveLength(1);
    expect(h.editor.page.links).toHaveLength(2);
  });

  it('cutting a node leaves an anchor other links still use', () => {
    const page = anchoredPage();
    page.links.push({ id: 'a-an', type: 'line', from: 'a', to: 'an1' });
    const h = harness(page);
    h.editor.focusNode('c');
    h.editor.cut();
    expect(ids(h)).toEqual({
      nodes: ['a', 'b'],
      anchors: ['an1'],
      links: ['a>b', 'a>an1'],
    });
  });

  it('an anchor on its own can be copied, pasted and duplicated', () => {
    const h = harness(anchoredPage());
    h.click(200, 420); // the anchor
    expect(h.editor.getSelectedAnchor()?.id).toBe('an1');
    h.editor.copySelection();
    expect(h.editor.canPaste()).toBe(true);
    h.editor.paste();
    h.editor.duplicateSelection();
    expect(h.editor.page.anchors.map((a) => [a.x, a.y])).toEqual([
      [200, 420],
      [224, 444],
      [248, 468],
    ]);
  });

  it('duplicate selects the copies only, so Delete removes just them', () => {
    const h = harness(anchoredPage());
    const before = ids(h);
    marquee(h, { x: 140, y: 250 }, { x: 260, y: 460 });
    h.editor.duplicateSelection();
    expect(h.editor.page.nodes).toHaveLength(4);
    expect(h.editor.page.anchors).toHaveLength(2);
    expect(h.editor.selectionCount()).toBe(2);
    h.editor.deleteSelected();
    expect(ids(h)).toEqual(before);
  });

  it('emits operations that reproduce the snapshot diff', () => {
    const wrap = (page: Page): TopologyDocument => ({
      title: 'T',
      customNodes: [],
      pages: [structuredClone(page)],
    });
    const runs: ((h: Harness) => void)[] = [
      (h) => h.editor.paste(),
      (h) => h.editor.duplicateSelection(),
      (h) => h.editor.cut(),
    ];
    for (const run of runs) {
      const h = harness(anchoredPage());
      marquee(h, { x: 140, y: 250 }, { x: 260, y: 460 });
      h.editor.copySelection();
      h.editor.takePendingOperations();
      const before = wrap(h.editor.page);
      run(h);
      const after = wrap(h.editor.page);
      const emitted = h.editor.takePendingOperations();
      expect(emitted.length).toBeGreaterThan(0);
      expect(applyOperations(before, emitted)).toEqual(
        applyOperations(before, diffDocuments(before, after)),
      );
    }
  });
});

/* ── a callout's pointer ─────────────────────────────────────────────────── */

function calloutPage(id = 'p1'): Page {
  const page = twoNodes(id);
  page.nodes.push({
    id: 'note',
    type: 'callout',
    x: 300,
    y: 300,
    label: 'Note',
    target: 'b',
  });
  return page;
}

describe('a copied callout keeps a pointer that leads somewhere', () => {
  const callouts = (page: Page) =>
    page.nodes.filter((n) => n.type === 'callout');

  it('copied with its target, the copy points at the copied target', () => {
    for (const run of [
      (h: Harness) => {
        h.editor.copySelection();
        h.editor.paste();
      },
      (h: Harness) => h.editor.duplicateSelection(),
    ]) {
      const h = harness(calloutPage());
      h.editor.selectAll();
      run(h);
      const page = h.editor.page;
      const copyOfB = page.nodes.filter((n) => n.label === 'B')[1]!;
      expect(callouts(page).map((n) => n.target)).toEqual(['b', copyOfB.id]);
    }
  });

  it('copied on its own, it still points at the original on the same page', () => {
    const h = harness(calloutPage());
    h.editor.focusNode('note');
    h.editor.copySelection();
    h.editor.paste();
    expect(callouts(h.editor.page).map((n) => n.target)).toEqual(['b', 'b']);
  });

  it('pasted onto a page without its target, the pointer is dropped', () => {
    const p2 = blankPage('p2');
    const h = harness(calloutPage());
    h.editor.focusNode('note');
    h.editor.copySelection();
    h.editor.setPage(p2);
    h.editor.paste();
    expect(p2.nodes).toHaveLength(1);
    expect('target' in p2.nodes[0]!).toBe(false);
  });

  it('a stamped stencil never points outside itself', () => {
    const h = harness(calloutPage());
    h.editor.stampStencil(
      [
        { id: 's', type: 'router', x: -60, y: 0, label: 'S' },
        { id: 'in', type: 'callout', x: 60, y: 0, label: 'In', target: 's' },
        // Captured with a target that was not part of the stencil; an
        // element with that id happens to exist on this page.
        { id: 'out', type: 'callout', x: 60, y: 80, label: 'Out', target: 'b' },
      ],
      [],
    );
    const stamped = h.editor.page.nodes.slice(-3);
    expect(stamped[1]!.target).toBe(stamped[0]!.id);
    expect('target' in stamped[2]!).toBe(false);
  });
});

/* ── what is drawn on the block ──────────────────────────────────────────── */

/** a — b — c in one zone, a flow along them, a badge on b, and d outside. */
function annotatedPage(id = 'p1'): Page {
  const page = blankPage(id);
  page.nodes.push(
    { id: 'a', type: 'router', x: 100, y: 100, label: 'A' },
    { id: 'b', type: 'router', x: 300, y: 100, label: 'B' },
    { id: 'c', type: 'router', x: 500, y: 100, label: 'C' },
    { id: 'd', type: 'router', x: 500, y: 400, label: 'D' },
  );
  page.links.push(
    { id: 'ab', type: 'line', from: 'a', to: 'b' },
    { id: 'bc', type: 'line', from: 'b', to: 'c' },
    { id: 'cd', type: 'line', from: 'c', to: 'd' },
  );
  page.zones.push(
    { id: 'outer', nodes: ['a', 'b', 'c', 'd'], label: 'Campus' },
    { id: 'z', nodes: ['a', 'b', 'c'], label: 'Branch', parentZone: 'outer' },
  );
  page.flowPaths.push({
    id: 'f',
    waypoints: ['a', 'b', 'c'],
    label: 'Voice',
    hops: [{ ref: 'b', linkId: 'ab', meta: { ms: 4 } }, { ref: 'c' }],
    source: { system: 'x', kind: 'flow', id: '1' },
  });
  page.policyMarkers.push({
    id: 'm',
    nodeId: 'b',
    type: 'allow',
    flowPathId: 'f',
  });
  return page;
}

/** A page's annotations by label, which survives the new ids of a paste. */
function drawn(page: Page): unknown {
  const name = new Map<string, unknown>(page.nodes.map((n) => [n.id, n.label]));
  const link = new Map(
    page.links.map((l) => [l.id, `${name.get(l.from)}-${name.get(l.to)}`]),
  );
  return {
    links: [...link.values()].sort(),
    zones: page.zones.map((z) => [
      z.label,
      z.nodes.map((id) => name.get(id)).sort(),
      page.zones.find((p) => p.id === z.parentZone)?.label,
    ]),
    flows: page.flowPaths.map((f) => [
      f.label,
      f.waypoints.map((id) => name.get(id)),
      (f.hops ?? []).map((h) => [
        name.get(h.ref),
        h.linkId && link.get(h.linkId),
      ]),
      f.gaps,
    ]),
    markers: page.policyMarkers.map((m) => [
      name.get(m.nodeId),
      page.flowPaths.find((f) => f.id === m.flowPathId)?.label,
    ]),
  };
}

const errors = (page: Page): string[] =>
  validateDocument({ title: 'T', customNodes: [], pages: [page] } as never)
    .filter((i) => /missing|unknown|duplicate/i.test(i.message))
    .map((i) => i.message);

describe('cut and paste loses nothing that is drawn on the block (B10)', () => {
  const pick = (h: Harness, ...ids: string[]): void => {
    (h.editor as unknown as { setSelection(s: object): void }).setSelection({
      nodes: ids,
    });
  };

  it('everything cut and pasted is the same diagram, a step further', () => {
    const h = harness(annotatedPage());
    const before = drawn(h.editor.page);
    const original = structuredClone(h.editor.page);
    h.editor.selectAll();
    expectPublished(h.editor, () => h.editor.cut());
    expect(h.editor.page.nodes).toEqual([]);
    expect(h.editor.page.flowPaths).toEqual([]);
    expect(h.editor.page.policyMarkers).toEqual([]);
    expectPublished(h.editor, () => h.editor.paste());
    expect(drawn(h.editor.page)).toEqual(before);
    expect(errors(h.editor.page)).toEqual([]);
    expect(h.editor.page.flowPaths[0]!.source).toEqual({
      system: 'x',
      kind: 'flow',
      id: '1',
    });
    // One undo step each, back to exactly what it was.
    h.editor.undo();
    h.editor.undo();
    expect(h.editor.page).toEqual(original);
  });

  it('a part cut out goes back into the zones it came from', () => {
    const h = harness(annotatedPage());
    pick(h, 'a');
    h.editor.cut();
    expect(h.editor.page.zones.map((z) => z.nodes)).toEqual([
      ['b', 'c', 'd'],
      ['b', 'c'],
    ]);
    h.editor.paste();
    const pasted = h.editor.page.nodes.at(-1)!.id;
    expect(h.editor.page.zones.map((z) => z.nodes)).toEqual([
      ['b', 'c', 'd', pasted],
      ['b', 'c', pasted],
    ]);
  });

  it('a copy takes the flow and the badge along, and joins no zone', () => {
    for (const run of [
      (h: Harness) => {
        h.editor.copySelection();
        h.editor.paste();
      },
      (h: Harness) => h.editor.duplicateSelection(),
    ]) {
      const h = harness(annotatedPage());
      pick(h, 'a', 'b', 'c');
      expectPublished(h.editor, () => run(h));
      const { zones, flowPaths, policyMarkers, nodes } = h.editor.page;
      const copies = nodes.slice(4).map((n) => n.id);
      expect(flowPaths).toHaveLength(2);
      expect(flowPaths[1]!.waypoints).toEqual(copies);
      expect(policyMarkers[1]).toMatchObject({
        nodeId: copies[1],
        flowPathId: flowPaths[1]!.id,
      });
      // The original keeps its identity for the next import.
      expect(flowPaths.map((f) => !!f.source)).toEqual([true, false]);
      expect(zones.map((z) => z.nodes.length)).toEqual([4, 3]);
      expect(errors(h.editor.page)).toEqual([]);
    }
  });

  it('a flow that leaves the block stays behind, and a badge keeps naming it', () => {
    const h = harness(annotatedPage());
    pick(h, 'a', 'b');
    h.editor.copySelection();
    h.editor.paste();
    expect(h.editor.page.flowPaths).toHaveLength(1);
    expect(h.editor.page.policyMarkers[1]!.flowPathId).toBe('f');
  });

  it('on another page, a zone comes along when all of it was taken', () => {
    const h = harness(annotatedPage());
    const p2 = blankPage('p2');
    pick(h, 'a', 'b', 'c');
    h.editor.cut();
    h.editor.setPage(p2);
    expectPublished(h.editor, () => h.editor.paste());
    // "Campus" also holds d, which stayed: only "Branch" moves.
    expect(p2.zones).toHaveLength(1);
    expect(p2.zones[0]).toMatchObject({
      label: 'Branch',
      nodes: p2.nodes.map((n) => n.id),
    });
    expect('parentZone' in p2.zones[0]!).toBe(false);
    expect(p2.flowPaths).toHaveLength(1);
    expect(errors(p2)).toEqual([]);
  });

  it('on another page, zones inside a zone keep their place in it', () => {
    const page = annotatedPage();
    page.zones[0]!.nodes = []; // "Campus" holds only "Branch"
    const h = harness(page);
    const p2 = blankPage('p2');
    h.editor.selectAll();
    h.editor.cut();
    h.editor.setPage(p2);
    expectPublished(h.editor, () => h.editor.paste());
    expect(p2.zones.map((z) => [z.label, z.nodes.length])).toEqual([
      ['Campus', 0],
      ['Branch', 3],
    ]);
    expect(p2.zones[1]!.parentZone).toBe(p2.zones[0]!.id);
  });

  it('a zone whose inner zone stays behind does not come along', () => {
    const page = annotatedPage();
    page.zones[0]!.nodes = ['d']; // "Campus": d itself, and all of "Branch"
    const h = harness(page);
    const p2 = blankPage('p2');
    pick(h, 'd');
    h.editor.copySelection();
    h.editor.setPage(p2);
    h.editor.paste();
    expect(p2.nodes).toHaveLength(1);
    expect(p2.zones).toEqual([]);
  });

  it('does not make an anchor a zone member, which only a node can be', () => {
    const page = annotatedPage();
    page.anchors.push({ id: 'an', x: 100, y: 300 });
    page.zones[1]!.nodes.push('an'); // as an older document can have it
    const h = harness(page);
    h.editor.selectAll();
    h.editor.cut();
    const p2 = blankPage('p2');
    h.editor.setPage(p2);
    h.editor.paste();
    expect(p2.anchors).toHaveLength(1);
    const ids = new Set(p2.nodes.map((n) => n.id));
    expect(p2.zones.map((z) => z.label)).toEqual(['Campus', 'Branch']);
    for (const z of p2.zones)
      expect(z.nodes.filter((id) => !ids.has(id))).toEqual([]);
  });

  describe('an outer zone, where the inner one is there already', () => {
    const pasteOnto = (inner: { parentZone?: string }, others: Zone[] = []) => {
      const page = annotatedPage();
      page.zones[0]!.nodes = []; // "Campus" holds only "Branch"
      const [campus, branch] = page.zones.map((z) => z.id);
      const h = harness(page);
      const p2 = blankPage('p2');
      p2.zones = [{ id: branch!, label: 'Branch', nodes: [], ...inner }];
      p2.zones.push(...others);
      h.editor.selectAll();
      h.editor.cut();
      h.editor.setPage(p2);
      expectPublished(h.editor, () => h.editor.paste());
      return { p2, campus, branch };
    };
    type Zone = ReturnType<typeof annotatedPage>['zones'][number];

    it('takes the inner one in', () => {
      const { p2 } = pasteOnto({});
      expect(p2.zones.map((z) => [z.label, z.nodes.length])).toEqual([
        ['Branch', 3],
        ['Campus', 0],
      ]);
      expect(p2.zones[0]!.parentZone).toBe(p2.zones[1]!.id);
    });

    /** Paste zones, each inside the next, onto a page that has some of them. */
    const pasteChain = (chain: string[][], there: Zone[]) => {
      const page = annotatedPage();
      page.zones = chain.flatMap((ids) =>
        ids.map((id, i) => ({
          id,
          label: id,
          nodes: i === 0 ? page.nodes.map((n) => n.id) : [],
          ...(ids[i + 1] ? { parentZone: ids[i + 1]! } : {}),
        })),
      );
      const h = harness(page);
      const p2 = blankPage('p2');
      p2.zones = there;
      h.editor.selectAll();
      h.editor.copySelection();
      h.editor.setPage(p2);
      expectPublished(h.editor, () => h.editor.paste());
      const parent = new Map(p2.zones.map((z) => [z.id, z.parentZone]));
      for (const z of p2.zones) {
        const seen = [z.id];
        for (let up = z.parentZone; up; up = parent.get(up)) {
          expect(seen, `zones inside each other: ${seen}`).not.toContain(up);
          seen.push(up);
        }
      }
    };

    it('never ends up inside the zone it holds', () => {
      pasteChain(
        [['c', 'b', 'a', 'r']],
        [
          { id: 'c', nodes: [] },
          { id: 'r', nodes: [], parentZone: 'c' },
        ],
      );
    });

    it('nor do two of them that would each be fine alone', () => {
      pasteChain(
        [
          ['c', 'b', 'x'],
          ['d', 'e', 'y'],
        ],
        [
          { id: 'c', nodes: [] },
          { id: 'd', nodes: [] },
          { id: 'x', nodes: [], parentZone: 'd' },
          { id: 'y', nodes: [], parentZone: 'c' },
        ],
      );
    });

    it('is left out when the inner one is inside another zone here', () => {
      const { p2 } = pasteOnto({ parentZone: 'x' }, [
        { id: 'x', label: 'Region', nodes: [] },
      ]);
      expect(p2.zones.map((z) => z.label)).toEqual(['Branch', 'Region']);
      expect(p2.zones[0]!.parentZone).toBe('x');
      expect(p2.zones[0]!.nodes).toHaveLength(3);
    });
  });

  it('on another page that has the same zone, the nodes join it', () => {
    const h = harness(annotatedPage());
    const p2 = blankPage('p2');
    p2.zones.push({ id: 'z', nodes: [], label: 'Branch' });
    pick(h, 'a');
    h.editor.copySelection();
    h.editor.setPage(p2);
    h.editor.paste();
    expect(p2.zones).toEqual([
      { id: 'z', nodes: [p2.nodes[0]!.id], label: 'Branch' },
    ]);
  });

  it('in another document, an equal id is not the same thing', () => {
    const h = harness(annotatedPage());
    pick(h, 'b');
    h.editor.cut();
    h.editor.leaveDocument();
    const other = annotatedPage(); // same page id, same zone and flow ids
    h.editor.setPage(other);
    h.editor.paste();
    expect(other.zones.map((z) => z.nodes.length)).toEqual([4, 3]);
    expect('flowPathId' in other.policyMarkers[1]!).toBe(false);
  });

  it('puts back what a cut took out of the spotlight', () => {
    const page = annotatedPage();
    page.emphasis = ['a', 'ab', 'd'];
    const h = harness(page);
    pick(h, 'a', 'b');
    h.editor.cut();
    expect(h.editor.page.emphasis).toEqual(['d']);
    expectPublished(h.editor, () => h.editor.paste());
    expect(new Set(h.editor.page.emphasis)).toEqual(
      new Set([
        'd',
        h.editor.page.nodes.at(-2)!.id,
        h.editor.page.links.at(-1)!.id,
      ]),
    );
    // Cleared since the cut: a paste does not bring it back.
    h.editor.clearEmphasis();
    h.editor.paste();
    expect(h.editor.page.emphasis).toBeUndefined();
  });
});

/* ── a link on its own ───────────────────────────────────────────────────── */

describe('a link can be cut, copied and pasted on its own (B10)', () => {
  const pickLink = (h: Harness, id: string): void => {
    h.editor.selectElement('link', id);
  };

  it('cut takes it off the page and paste puts it back as it was', () => {
    const page = annotatedPage();
    page.links[0]!.waypoints = [{ x: 200, y: 40 }];
    const h = harness(page);
    const original = structuredClone(page.links[0]!);
    pickLink(h, 'ab');
    expectPublished(h.editor, () => h.editor.cut());
    expect(h.editor.page.links.map((l) => l.id)).toEqual(['bc', 'cd']);
    expect(h.editor.canPaste()).toBe(true);
    const depth = h.editor.historyDepth();
    expectPublished(h.editor, () => h.editor.paste());
    expect(h.editor.historyDepth()).toBe(depth + 1);
    expect(h.editor.page.links.at(-1)).toEqual(original);
    expect(h.editor.selectedLinkIds()).toEqual(['ab']);
    // The flow that rides it is whole again, and its hop names the link.
    expect(errors(h.editor.page)).toEqual([]);
    h.editor.undo();
    h.editor.undo();
    expect(h.editor.page.links.map((l) => l.id)).toEqual(['ab', 'bc', 'cd']);
  });

  it('copied, it becomes a second link beside the first', () => {
    const page = annotatedPage();
    page.links[0]!.waypoints = [{ x: 200, y: 40 }];
    page.links[0]!.locked = true;
    const h = harness(page);
    pickLink(h, 'ab');
    h.editor.copySelection();
    h.editor.paste();
    const [first, copy] = [
      h.editor.page.links[0]!,
      h.editor.page.links.at(-1)!,
    ];
    expect(copy).toMatchObject({ from: 'a', to: 'b' });
    expect(copy.id).not.toBe('ab');
    expect(copy.waypoints).not.toEqual(first.waypoints);
    expect('locked' in copy).toBe(false);
  });

  it('cannot be pasted where its ends are not', () => {
    const h = harness(annotatedPage());
    pickLink(h, 'ab');
    h.editor.cut();
    const p2 = blankPage('p2');
    h.editor.setPage(p2);
    expect(h.editor.canPaste()).toBe(false);
    h.editor.paste();
    expect(p2.links).toEqual([]);
    expect(h.editor.canUndo()).toBe(false);
  });

  it('says how many links it had to leave out of a block', () => {
    const h = harness(annotatedPage());
    const select = h.editor as unknown as { setSelection(s: object): void };
    select.setSelection({ nodes: ['a'], links: ['ab', 'cd'] });
    h.editor.cut();
    const p2 = blankPage('p2');
    h.editor.setPage(p2);
    expect(h.editor.paste()).toBe(2);
    expect([p2.nodes.length, p2.links.length]).toEqual([1, 0]);
    // They are still on the clipboard, and fit where they came from.
    const home = annotatedPage();
    home.links = home.links.filter((l) => l.id === 'bc');
    h.editor.setPage(home);
    expect(h.editor.paste()).toBe(0);
    expect(home.links.map((l) => l.id)).toEqual(['bc', 'ab', 'cd']);
  });

  it('gives up its source identity to a link that already has it', () => {
    const source = { system: 'x', kind: 'tunnel', id: '7' };
    const page = annotatedPage();
    page.links[0]!.source = source;
    const h = harness(page);
    pickLink(h, 'ab');
    h.editor.copySelection();
    const p2 = annotatedPage('p2');
    p2.links = [{ id: 'other', type: 'line', from: 'a', to: 'b', source }];
    h.editor.setPage(p2);
    h.editor.paste();
    expect(p2.links.map((l) => [l.id, !!l.source])).toEqual([
      ['other', true],
      ['ab', false],
    ]);
  });

  it('cut together with one of its ends, it is joined to the copy', () => {
    const h = harness(annotatedPage());
    (h.editor as unknown as { setSelection(s: object): void }).setSelection({
      nodes: ['d'],
      links: ['cd'],
    });
    h.editor.cut();
    h.editor.paste();
    const { nodes, links } = h.editor.page;
    expect(links).toHaveLength(3);
    expect(links.at(-1)).toMatchObject({ from: 'c', to: nodes.at(-1)!.id });
  });

  it('a locked link stays where it is', () => {
    const page = annotatedPage();
    page.links[0]!.locked = true;
    const h = harness(page);
    pickLink(h, 'ab');
    h.editor.cut();
    expect(h.editor.page.links).toHaveLength(3);
    expect(h.editor.canUndo()).toBe(false);
  });
});

describe('a device and a link that leads out of the selection', () => {
  /** a – b – c, with a and the link b – c, or a and its own link, selected. */
  const picked = (link: string): Harness => {
    const page = twoNodes();
    page.nodes.push({ id: 'c', type: 'ec', x: 500, y: 100, label: 'C' });
    page.links.push({ id: 'bc', type: 'line', from: 'b', to: 'c' });
    const h = harness(page);
    h.click(100, 100);
    h.click(link === 'ab' ? 200 : 400, 100, { shiftKey: true });
    expect(h.editor.selectedLinkIds()).toEqual([link]);
    return h;
  };
  const added = (h: Harness): string[][] => {
    const copy = h.editor.page.nodes.at(-1)!;
    return h.editor.page.links
      .slice(2)
      .map((l) => [l.from, l.to].map((id) => (id === copy.id ? 'copy' : id)));
  };
  const ways: [string, (h: Harness) => void][] = [
    ['copy', (h) => (h.editor.copySelection(), h.editor.paste())],
    ['duplicate', (h) => h.editor.duplicateSelection()],
  ];
  for (const [name, run] of ways) {
    it(`${name}: its own link runs from the copy to the same place`, () => {
      const h = picked('ab');
      expectPublished(h.editor, () => run(h));
      expect(h.editor.page.nodes).toHaveLength(4);
      expect(added(h)).toEqual([['copy', 'b']]);
    });
    it(`${name}: a link between two others gets a second one beside it`, () => {
      const h = picked('bc');
      expectPublished(h.editor, () => run(h));
      expect(added(h)).toEqual([['b', 'c']]);
      // The copies are selected, the link among them.
      expect(h.editor.selectedLinkIds()).toEqual([
        h.editor.page.links.at(-1)!.id,
      ]);
    });
  }
});

describe('a paste lands in sight', () => {
  it('zoomed in so far that no clear place is in view', () => {
    const h = harness(twoNodes());
    h.editor.focusNode('a');
    h.editor.copySelection();
    h.editor.zoomTo(12);
    h.editor.panTo(100, 100);
    const v = h.editor.getView();
    h.editor.paste();
    const [x, y] = copiesOf(h, 'A').at(-1)!;
    expect([x, y]).not.toEqual([100, 100]);
    expect(x).toBeGreaterThanOrEqual(v.x);
    expect(x).toBeLessThanOrEqual(v.x + v.w);
    expect(y).toBeGreaterThanOrEqual(v.y);
    expect(y).toBeLessThanOrEqual(v.y + v.h);
  });
});
