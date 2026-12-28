/**
 * Auto-layout ("tidy") — active prevention to complement the layout analyzer.
 *
 * Where `analyzeLayout` *detects* overlaps/crowding/off-page nodes, `tidyPage`
 * *resolves* them: snap to the grid, iteratively push apart nodes whose
 * footprints overlap or sit closer than the minimum gap, and keep everything
 * inside the page. So an agent can generate roughly, then call `tidy_topology`
 * to land a clean diagram — or a human can hit "Tidy" in the editor.
 *
 * Node-positioning only: zones auto-size around their (now de-overlapped)
 * members, so spacing the nodes also relaxes most zone crowding. Pure +
 * deterministic (no randomness), so it runs anywhere and is unit-testable.
 */
import type { TopologyDocument, Page } from '../pages/model.js';
import {
  analyzeLayout,
  nodeFootprint,
  parseViewBox,
  rectGap,
  LAYOUT_RULES,
} from './layout.js';
import type { BoundsRect } from './geometry.js';
import type { NodeConfig } from '../vendor/topology-ds.js';
import { withDocumentHitBoxes } from '../render/hit-boxes.js';

export interface TidyOptions {
  /** Snap node coordinates onto the grid first (default true). */
  snapToGrid?: boolean;
  /** Target minimum clear gap between node footprints (default LAYOUT_RULES.minNodeGap). */
  minGap?: number;
  /** Keep node footprints within the page margin (default true). */
  keepInBounds?: boolean;
  /** Max separation passes (default 120). */
  iterations?: number;
}

export interface BalanceOptions {
  /** Centres on an axis snap when nodes are within this many px (default ≈ grid×1.3). */
  alignTolerance?: number;
  /** Centre the whole layout's bounding box in the page (default true). */
  center?: boolean;
}

export interface TidyResult {
  /** How many nodes ended up at a new position. */
  movedNodes: number;
  /** Layout-warning count before / after (from analyzeLayout). */
  before: number;
  after: number;
}

function clampTo(v: number, lo: number, hi: number, fallback: number): number {
  return lo <= hi ? Math.min(Math.max(v, lo), hi) : fallback;
}

/**
 * Carry a layout pass's node movement over to the things pinned to the diagram
 * but not themselves nodes: free-floating anchors (which model device ports,
 * placed against a node) and link waypoints (manual bend points). Without this a
 * pass that shifts nodes leaves ports detached and routes bending back through
 * stale waypoints — stray lines across the canvas. An anchor follows the delta
 * of the node nearest its pre-move position; a link waypoint follows the nearer
 * of its own endpoint nodes (any node only when neither endpoint is one), so
 * bends stay coherent with the route they belong to even when the pass shuffles
 * unrelated nodes past them. `origNodes` snapshots `{ id, x, y }` captured
 * before the pass moved the nodes; movement resolves by node ID (never array
 * position), so a pass that reorders `page.nodes` cannot mis-attribute deltas.
 * Snapshots whose node no longer exists are ignored; a no-op with no nodes.
 * A pass that calls this must cover exactly its own movement — chained passes
 * (e.g. a layout algorithm, then the tidy finisher) each carry their own delta.
 */
export interface NodeSnapshot {
  id: string;
  x: number;
  y: number;
}

export function carryAttachments(
  page: Page,
  origNodes: NodeSnapshot[],
  /** Anchors the pass has moved itself (with the zone they belong to). */
  skipAnchors?: ReadonlySet<string>,
): void {
  if (!page.nodes.length) return;
  const current = new Map(page.nodes.map((n) => [n.id, n]));
  const all = origNodes.filter((o) => current.has(o.id));
  if (!all.length) return;
  const byId = new Map(all.map((o) => [o.id, o]));
  const delta = (
    x: number,
    y: number,
    pool: NodeSnapshot[],
  ): { dx: number; dy: number } => {
    let best: NodeSnapshot | null = null;
    let bestD = Infinity;
    for (const o of pool) {
      const d = (x - o.x) ** 2 + (y - o.y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = o;
      }
    }
    if (!best) return { dx: 0, dy: 0 };
    const now = current.get(best.id)!;
    return { dx: now.x - best.x, dy: now.y - best.y };
  };
  const shift = (pt: { x: number; y: number }, pool: NodeSnapshot[]): void => {
    const { dx, dy } = delta(pt.x, pt.y, pool);
    pt.x = Math.round(pt.x + dx);
    pt.y = Math.round(pt.y + dy);
  };
  for (const a of page.anchors ?? [])
    if (!skipAnchors?.has(a.id)) shift(a, all);
  for (const l of page.links ?? []) {
    const ends = [byId.get(l.from), byId.get(l.to)].filter(
      (o): o is NodeSnapshot => o !== undefined,
    );
    const pool = ends.length ? ends : all;
    for (const w of l.waypoints ?? []) shift(w, pool);
  }
}

/** A node its owner locked in place: no layout pass may move it. */
export function isLocked(n: NodeConfig): boolean {
  return (n as { locked?: boolean }).locked === true;
}

/** Tidy a single page's node positions in place; returns the count of nodes moved. */
export function tidyPage(page: Page, opts: TidyOptions = {}): number {
  const grid = LAYOUT_RULES.gridStep;
  const minGap = opts.minGap ?? LAYOUT_RULES.minNodeGap;
  const iterations = opts.iterations ?? 120;
  const snap = opts.snapToGrid ?? true;
  const keepInBounds = opts.keepInBounds ?? true;
  const margin = LAYOUT_RULES.edgeMargin;
  const [vx, vy, vw, vh] = parseViewBox(page.viewBox);
  const nodes = page.nodes;
  const orig = nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));

  const clampNode = (n: NodeConfig, f: BoundsRect): void => {
    const hw = f.w / 2;
    const topOff = n.y - f.y; // center → footprint top
    const botOff = f.y + f.h - n.y; // center → footprint bottom
    const cx = (vx + margin + (vx + vw - margin)) / 2;
    const cy = (vy + margin + (vy + vh - margin)) / 2;
    n.x = clampTo(n.x, vx + margin + hw, vx + vw - margin - hw, cx);
    n.y = clampTo(n.y, vy + margin + topOff, vy + vh - margin - botOff, cy);
  };

  // A locked node is where its owner put it: it is never snapped, pushed or
  // clamped. Its neighbours make all the room instead.
  if (snap)
    for (const n of nodes) {
      if (isLocked(n)) continue;
      n.x = Math.round(n.x / grid) * grid;
      n.y = Math.round(n.y / grid) * grid;
    }

  // Measuring a footprint wraps the node's label, so it is far dearer than the
  // pair check that uses it. Keep each one until its node moves.
  const footprints: (BoundsRect | undefined)[] = new Array<undefined>(
    nodes.length,
  );
  const footprintAt = (k: number): BoundsRect =>
    (footprints[k] ??= nodeFootprint(nodes[k]!));

  for (let it = 0; it < iterations; it++) {
    let moved = false;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i]!,
          b = nodes[j]!;
        const aLocked = isLocked(a);
        const bLocked = isLocked(b);
        if (aLocked && bLocked) continue; // neither may move
        const gap = rectGap(footprintAt(i), footprintAt(j));
        if (gap >= minGap) continue;
        // Split the separation between the two, or give it all to the one
        // that may move.
        const need = minGap - gap + 1;
        const pushA = aLocked ? 0 : bLocked ? need : need / 2;
        const pushB = bLocked ? 0 : aLocked ? need : need / 2;
        let dx = a.x - b.x,
          dy = a.y - b.y;
        if (dx === 0 && dy === 0) {
          dx = 1; // deterministic nudge for coincident nodes
          dy = 0;
        }
        const len = Math.hypot(dx, dy) || 1;
        a.x += (dx / len) * pushA;
        a.y += (dy / len) * pushA;
        b.x -= (dx / len) * pushB;
        b.y -= (dy / len) * pushB;
        if (pushA) footprints[i] = undefined;
        if (pushB) footprints[j] = undefined;
        moved = true;
      }
    }
    if (keepInBounds)
      nodes.forEach((n, k) => {
        if (isLocked(n)) return;
        const { x, y } = n;
        clampNode(n, footprintAt(k));
        if (n.x !== x || n.y !== y) footprints[k] = undefined;
      });
    if (!moved) break;
  }

  let movedCount = 0;
  nodes.forEach((n, k) => {
    n.x = Math.round(n.x);
    n.y = Math.round(n.y);
    if (n.x !== orig[k]!.x || n.y !== orig[k]!.y) movedCount++;
  });
  carryAttachments(page, orig);
  return movedCount;
}

interface AxisCluster {
  /** Node indices whose axis values snap together. */
  indices: number[];
  /** The rounded mean the cluster snaps to. */
  mean: number;
}

/**
 * Cluster node centres on one axis so nodes that *almost* share a row (y) or
 * column (x) can line up exactly. Greedy over the sorted values; a cluster is
 * bounded by TOTAL spread (max − min ≤ `tol`), not consecutive gaps —
 * neighbour-gap chaining is transitive and would collapse an arbitrarily wide
 * span of closely-stepped values onto one mean. Singletons are omitted (nothing
 * to align).
 */
function alignAxis(values: number[], tol: number): AxisCluster[] {
  const order = values
    .map((_v, i) => i)
    .sort((a, b) => values[a]! - values[b]!);
  const clusters: AxisCluster[] = [];
  let i = 0;
  while (i < order.length) {
    let j = i + 1;
    while (j < order.length && values[order[j]!]! - values[order[i]!]! <= tol)
      j++;
    const group = order.slice(i, j);
    if (group.length > 1)
      clusters.push({
        indices: group,
        mean: Math.round(
          group.reduce((s, k) => s + values[k]!, 0) / group.length,
        ),
      });
    i = j;
  }
  return clusters;
}

/**
 * Balance + symmetry pass. Aligns nodes that nearly share a row/column onto a
 * common axis (so rows and columns are crisp), then centres the whole layout's
 * bounding box within the page — a deterministic nudge toward the balanced,
 * symmetric arrangement a clean topology wants. Assumes a non-overlapping
 * input (run `tidyPage` first if needed); returns how many nodes moved.
 *
 * Never worsens overlap: a cluster whose snap would add an overlapping node
 * pair is reverted, degrading to fewer aligned axes rather than a broken
 * layout (movedNodes reports only the moves that were kept).
 *
 * Pure node-positioning, like tidy — zones auto-size around their members.
 */
export function balancePage(page: Page, opts: BalanceOptions = {}): number {
  const nodes = page.nodes;
  if (nodes.length === 0) return 0;
  const grid = LAYOUT_RULES.gridStep;
  const tol = opts.alignTolerance ?? grid * 1.3;
  const orig = nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));

  // Overlapping footprint pairs — the metric no cluster may increase.
  const overlapPairs = (): number => {
    const fps = nodes.map(nodeFootprint);
    let count = 0;
    for (let i = 0; i < fps.length; i++)
      for (let j = i + 1; j < fps.length; j++)
        if (rectGap(fps[i]!, fps[j]!) < 0) count++;
    return count;
  };

  // Align rows (shared y) and columns (shared x), one cluster at a time.
  const applyAxis = (axis: 'x' | 'y'): void => {
    const clusters = alignAxis(
      nodes.map((n) => n[axis]),
      tol,
    );
    for (const c of clusters) {
      const prev = c.indices.map((k) => nodes[k]![axis]);
      // A locked member is the row/column the others join; two locked
      // members that disagree leave the cluster as it is.
      const pinned = new Set(
        c.indices
          .filter((k) => isLocked(nodes[k]!))
          .map((k) => nodes[k]![axis]),
      );
      if (pinned.size > 1) continue;
      const target = pinned.size === 1 ? [...pinned][0]! : c.mean;
      const before = overlapPairs();
      for (const k of c.indices) nodes[k]![axis] = target;
      if (overlapPairs() > before)
        c.indices.forEach((k, ci) => {
          nodes[k]![axis] = prev[ci]!;
        });
    }
  };
  applyAxis('y');
  applyAxis('x');

  // Centre the layout's footprint bounding box within the page margins — a
  // uniform shift, so pairwise gaps (and the overlap guarantee) are preserved.
  // (A uniform shift moves every node, so it is skipped when one is locked.)
  if ((opts.center ?? true) && !nodes.some(isLocked)) {
    const [vx, vy, vw, vh] = parseViewBox(page.viewBox);
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const n of nodes) {
      const f = nodeFootprint(n);
      minX = Math.min(minX, f.x);
      minY = Math.min(minY, f.y);
      maxX = Math.max(maxX, f.x + f.w);
      maxY = Math.max(maxY, f.y + f.h);
    }
    const dx = Math.round((vx + vw / 2 - (minX + maxX) / 2) / grid) * grid;
    const dy = Math.round((vy + vh / 2 - (minY + maxY) / 2) / grid) * grid;
    for (const n of nodes) {
      n.x += dx;
      n.y += dy;
    }
  }

  let movedCount = 0;
  nodes.forEach((n, k) => {
    n.x = Math.round(n.x);
    n.y = Math.round(n.y);
    if (n.x !== orig[k]!.x || n.y !== orig[k]!.y) movedCount++;
  });
  carryAttachments(page, orig);
  return movedCount;
}

/** Tidy (separate) then balance (align + centre) — the editor's "Balance" action. */
export function balanceLayout(
  doc: TopologyDocument,
  opts: BalanceOptions = {},
): TopologyDocument {
  return withDocumentHitBoxes(doc.customNodes, () =>
    balanceLayoutUnscoped(doc, opts),
  );
}

function balanceLayoutUnscoped(
  doc: TopologyDocument,
  opts: BalanceOptions = {},
): TopologyDocument {
  const next = structuredClone(doc);
  for (const page of next.pages) {
    tidyPage(page);
    balancePage(page, opts);
  }
  return next;
}

/**
 * Which pages a document-level layout pass touches: one page, or (the
 * default) all of them. A hand-arranged page must not be rearranged because
 * another page needed tidying.
 */
export interface PageScope {
  /** 0-based page to arrange; omit for every page. */
  pageIndex?: number;
}

/** The pages in scope. Throws when `pageIndex` names no page. */
export function scopedPages(
  doc: TopologyDocument,
  scope: PageScope = {},
): Page[] {
  if (scope.pageIndex === undefined) return doc.pages;
  const page = doc.pages[scope.pageIndex];
  if (!page)
    throw new Error(
      `no page at index ${scope.pageIndex} (the document has ${doc.pages.length})`,
    );
  return [page];
}

/** Tidy a document's pages in place; returns a before/after summary. */
export function tidyDocument(
  doc: TopologyDocument,
  opts: TidyOptions = {},
  scope: PageScope = {},
): TidyResult {
  return withDocumentHitBoxes(doc.customNodes, () =>
    tidyDocumentUnscoped(doc, opts, scope),
  );
}

function tidyDocumentUnscoped(
  doc: TopologyDocument,
  opts: TidyOptions = {},
  scope: PageScope = {},
): TidyResult {
  const pages = scopedPages(doc, scope);
  const before = analyzeLayout(doc).length;
  let movedNodes = 0;
  for (const page of pages) movedNodes += tidyPage(page, opts);
  const after = analyzeLayout(doc).length;
  return { movedNodes, before, after };
}

/** Pure variant: tidy a deep copy and return it (the original is untouched). */
export function tidyLayout(
  doc: TopologyDocument,
  opts: TidyOptions = {},
): TopologyDocument {
  const next = structuredClone(doc);
  tidyDocument(next, opts);
  return next;
}

/**
 * Balance every page of a document IN PLACE (tidy → de-overlap, then align
 * rows/columns onto shared axes and centre the layout) and return a before/after
 * summary. The crisp second pass `balanceLayout` runs, mutating the stored doc —
 * the headless/MCP counterpart of the editor's Balance button.
 */
export function balanceDocument(
  doc: TopologyDocument,
  opts: BalanceOptions = {},
  scope: PageScope = {},
): TidyResult {
  return withDocumentHitBoxes(doc.customNodes, () =>
    balanceDocumentUnscoped(doc, opts, scope),
  );
}

function balanceDocumentUnscoped(
  doc: TopologyDocument,
  opts: BalanceOptions = {},
  scope: PageScope = {},
): TidyResult {
  const pages = scopedPages(doc, scope);
  const before = analyzeLayout(doc).length;
  let movedNodes = 0;
  for (const page of pages) {
    const orig = page.nodes.map((n) => ({ x: n.x, y: n.y }));
    tidyPage(page);
    balancePage(page, opts);
    movedNodes += page.nodes.filter(
      (n, i) => n.x !== orig[i]!.x || n.y !== orig[i]!.y,
    ).length;
  }
  const after = analyzeLayout(doc).length;
  return { movedNodes, before, after };
}
