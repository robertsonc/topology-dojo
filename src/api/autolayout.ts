/**
 * Auto-layout algorithms — *arrange* a topology from scratch, complementing
 * `tidy` (which only de-overlaps existing positions). Big lever for AI
 * generation: an agent can place nodes roughly (or pile them up) and ask for a
 * `hierarchical` / `grid` / `circular` / `force` layout.
 *
 * Pure + DOM-free; deterministic (no randomness — force-directed seeds from a
 * circle). Links inform structure (treated as directed from→to). Each algorithm
 * mutates node positions in place; a final `tidy` pass de-overlaps and clamps
 * into the page.
 */
import type { Page, TopologyDocument } from '../pages/model.js';
import type { NodeConfig } from '../vendor/topology-ds.js';
import {
  LAYOUT_RULES,
  nodeFootprint,
  parseViewBox,
  rectGap,
} from './layout.js';
import {
  carryAttachments,
  isLocked,
  scopedPages,
  tidyPage,
  type PageScope,
} from './tidy.js';
import {
  mirrorPairKey,
  pinPortsByTier,
  tierRank,
  tierZoneId,
  type TierDef,
} from './tiers.js';
import { layoutZones } from './zone-layout.js';
import { zoneBox } from '../render/zone-box.js';
import { portTableReserve } from '../render/port-table.js';
import { withDocumentHitBoxes } from '../render/hit-boxes.js';
import { pillBands, type PillBand } from '../render/port-pills.js';

export type LayoutAlgorithm =
  | 'grid'
  | 'hierarchical'
  | 'circular'
  | 'force'
  | 'tiered';

export interface AutoLayoutOptions {
  algorithm: LayoutAlgorithm;
  /** Hierarchical flow direction (default 'TB'). */
  direction?: 'TB' | 'LR';
  /** Gap between node footprints (default LAYOUT_RULES.minNodeGap * 1.5). */
  spacing?: number;
  /**
   * Run the tidy finisher (de-overlap + keep-in-bounds) after (default true).
   * On a page with zones it only separates nodes, within their own zone. With
   * or without zones, a page too small to hold the nodes apart grows.
   */
  tidy?: boolean;
  /**
   * Tiered layout (W2): the declared tiers, top → bottom. `layoutDocument`
   * fills this from `doc.tiers`; `layoutPage` callers pass it explicitly.
   */
  tiers?: TierDef[];
  /** Tiered: clear space between rows (default LAYOUT_RULES.tierGap). */
  tierGap?: number;
  /** Tiered: place -01 / -02 (a / b) pairs symmetric about the centre line. */
  mirror?: boolean;
  /** Tiered: emit / refresh one zone per tier, captioned at its bottom edge. */
  tierZones?: boolean;
  /**
   * Tiered: pin each tiered link end to the face that looks at the other
   * tier (south / north; east / west within a tier), leaving explicit ports
   * alone — so pills and slots sit on the long edges (default true).
   */
  pinPorts?: boolean;
  /**
   * Tiered: horizontal space (px) to keep free at the left / right page
   * edge, e.g. for derived port tables. Default 0.
   */
  reserveLeft?: number;
  reserveRight?: number;
}

export interface AutoLayoutResult {
  movedNodes: number;
}

/** Largest node footprint → a uniform cell the layout can step by. */
function cell(page: Page, spacing: number): { cw: number; ch: number } {
  let w = 0;
  let h = 0;
  for (const n of page.nodes) {
    const f = nodeFootprint(n);
    w = Math.max(w, f.w);
    h = Math.max(h, f.h);
  }
  return { cw: w + spacing, ch: h + spacing };
}

function gridLayout(page: Page, vb: number[], spacing: number): void {
  const [vx, vy, vw] = vb as [number, number, number, number];
  const m = LAYOUT_RULES.edgeMargin;
  const n = page.nodes.length;
  const { cw, ch } = cell(page, spacing);
  const cols = Math.max(1, Math.min(n, Math.ceil(Math.sqrt(n))));
  const totalW = cols * cw;
  const startX = Math.max(vx + m + cw / 2, vx + (vw - totalW) / 2 + cw / 2);
  const startY = vy + m + ch / 2;
  page.nodes.forEach((node, i) => {
    node.x = startX + (i % cols) * cw;
    node.y = startY + Math.floor(i / cols) * ch;
  });
}

/** Nodes on a circle inside the page; with `roomy`, on as wide a one as holds
 * them apart, clear of the page's left and top edges. */
function circularLayout(
  page: Page,
  vb: number[],
  spacing: number,
  roomy = false,
): void {
  const [vx, vy, vw, vh] = vb as [number, number, number, number];
  const n = page.nodes.length;
  const m = LAYOUT_RULES.edgeMargin;
  const { cw, ch } = cell(page, spacing);
  // radius from circumference need (n cells) and the page bounds.
  const need = (n * Math.max(cw, ch)) / (2 * Math.PI);
  const bound = Math.min(vw, vh) / 2 - m - Math.max(cw, ch) / 2;
  const within = roomy ? need : Math.min(need, bound);
  const r = n <= 1 ? 0 : Math.max(within, Math.max(cw, ch));
  const cx = vx + (roomy ? Math.max(vw / 2, m + r + cw / 2) : vw / 2);
  const cy = vy + (roomy ? Math.max(vh / 2, m + r + ch / 2) : vh / 2);
  page.nodes.forEach((node, i) => {
    const a = (i / n) * 2 * Math.PI - Math.PI / 2;
    node.x = cx + r * Math.cos(a);
    node.y = cy + r * Math.sin(a);
  });
}

/** Longest-path layering on the directed link graph (cycles are capped). */
function depths(page: Page): Map<string, number> {
  const ids = new Set(page.nodes.map((n) => n.id));
  const edges = page.links.filter((l) => ids.has(l.from) && ids.has(l.to));
  const depth = new Map<string, number>();
  for (const n of page.nodes) depth.set(n.id, 0);
  for (let pass = 0; pass < page.nodes.length; pass++) {
    let changed = false;
    for (const e of edges) {
      const d = depth.get(e.from)! + 1;
      if (d > depth.get(e.to)!) {
        depth.set(e.to, d);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return depth;
}

function hierarchicalLayout(
  page: Page,
  vb: number[],
  spacing: number,
  dir: 'TB' | 'LR',
): void {
  const [vx, vy, vw, vh] = vb as [number, number, number, number];
  const m = LAYOUT_RULES.edgeMargin;
  const { cw, ch } = cell(page, spacing);
  const depth = depths(page);
  const layers = new Map<number, NodeConfig[]>();
  for (const node of page.nodes) {
    const d = depth.get(node.id)!;
    const arr = layers.get(d) ?? [];
    arr.push(node);
    layers.set(d, arr);
  }
  const ds = [...layers.keys()].sort((a, b) => a - b);
  const along = dir === 'TB' ? cw : ch; // step within a layer
  const across = dir === 'TB' ? ch : cw; // step between layers
  const alongSpan = dir === 'TB' ? vw : vh;
  const alongOrigin = dir === 'TB' ? vx : vy;
  const acrossOrigin = dir === 'TB' ? vy : vx;
  const acrossExtent = dir === 'TB' ? vh : vw;
  const acrossStart =
    acrossOrigin +
    Math.max(m + across / 2, (acrossExtent - (ds.length - 1) * across) / 2);
  ds.forEach((d, li) => {
    const row = layers.get(d)!;
    const total = (row.length - 1) * along;
    const start =
      alongOrigin + Math.max(m + along / 2, (alongSpan - total) / 2);
    const acrossPos = acrossStart + li * across;
    row.forEach((node, i) => {
      const alongPos = start + i * along;
      if (dir === 'TB') {
        node.x = alongPos;
        node.y = acrossPos;
      } else {
        node.x = acrossPos;
        node.y = alongPos;
      }
    });
  });
}

/** How many cells' sides apart a roomy force layout aims to keep its nodes. */
const FORCE_ROOM = 1.25;

/** Force-directed inside the page; with `roomy`, inside one of the same shape
 * that is large enough for every node. */
function forceLayout(
  page: Page,
  vb: number[],
  spacing: number,
  roomy = false,
): void {
  const [vx, vy, pw, ph] = vb as [number, number, number, number];
  const m = LAYOUT_RULES.edgeMargin;
  const nodes = page.nodes;
  const n = nodes.length;
  const { cw, ch } = cell(page, spacing);
  const scale = roomy
    ? Math.max(1, FORCE_ROOM * Math.sqrt((n * cw * ch) / (pw * ph)))
    : 1;
  const vw = pw * scale;
  const vh = ph * scale;
  const ids = new Set(nodes.map((x) => x.id));
  const edges = page.links.filter((l) => ids.has(l.from) && ids.has(l.to));
  // Deterministic seed: a circle.
  circularLayout(page, [vx, vy, vw, vh], spacing);
  const k = Math.sqrt(((vw - 2 * m) * (vh - 2 * m)) / Math.max(1, n)) * 0.8;
  const idx = new Map(nodes.map((x, i) => [x.id, i]));
  let temp = Math.min(vw, vh) / 8;
  const cool = temp / 90;
  for (let iter = 0; iter < 90; iter++) {
    const dispX = new Array<number>(n).fill(0);
    const dispY = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = nodes[i]!.x - nodes[j]!.x;
        let dy = nodes[i]!.y - nodes[j]!.y;
        if (dx === 0 && dy === 0) {
          dx = (i - j) * 0.1 || 0.1; // deterministic nudge for coincident nodes
          dy = 0.1;
        }
        const dist = Math.hypot(dx, dy) || 0.01;
        const rep = (k * k) / dist;
        const ux = (dx / dist) * rep;
        const uy = (dy / dist) * rep;
        dispX[i]! += ux;
        dispY[i]! += uy;
        dispX[j]! -= ux;
        dispY[j]! -= uy;
      }
    }
    for (const e of edges) {
      const a = idx.get(e.from)!;
      const b = idx.get(e.to)!;
      const dx = nodes[a]!.x - nodes[b]!.x;
      const dy = nodes[a]!.y - nodes[b]!.y;
      const dist = Math.hypot(dx, dy) || 0.01;
      const att = (dist * dist) / k;
      const ux = (dx / dist) * att;
      const uy = (dy / dist) * att;
      dispX[a]! -= ux;
      dispY[a]! -= uy;
      dispX[b]! += ux;
      dispY[b]! += uy;
    }
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(dispX[i]!, dispY[i]!) || 0.01;
      nodes[i]!.x += (dispX[i]! / d) * Math.min(d, temp);
      nodes[i]!.y += (dispY[i]! / d) * Math.min(d, temp);
      nodes[i]!.x = Math.min(vx + vw - m, Math.max(vx + m, nodes[i]!.x));
      nodes[i]!.y = Math.min(vy + vh - m, Math.max(vy + m, nodes[i]!.y));
    }
    temp = Math.max(1, temp - cool);
  }
}

/* ── tiered layout (W2) ────────────────────────────────────────────────
 * Rows by declared tier order; within a row, nodes are ordered by the
 * barycentre of their neighbours in the row above (one sweep down) and then
 * the row below (one sweep up), so a dual-homed fan-in does not cross
 * itself. Untiered nodes are left where they are. Optionally mirrors
 * -01/-02 pairs about the page centre and emits one zone per tier.
 */
function tieredLayout(page: Page, vb: number[], opts: AutoLayoutOptions): void {
  const [vx, vy, vw, vh] = vb as [number, number, number, number];
  const tiers = opts.tiers ?? [];
  if (!tiers.length) return;
  const m = LAYOUT_RULES.edgeMargin;
  const spacing = opts.spacing ?? LAYOUT_RULES.minNodeGap * 1.5;
  const tierGap = opts.tierGap ?? LAYOUT_RULES.tierGap;
  const left = vx + m + Math.max(0, opts.reserveLeft ?? 0);
  const right = vx + vw - m - Math.max(0, opts.reserveRight ?? 0);

  // Rows in tier order, members in page order (the stable fallback).
  const rows: NodeConfig[][] = tiers.map(() => []);
  for (const n of page.nodes) {
    const r = tierRank(tiers, n.tier);
    if (r >= 0) rows[r]!.push(n);
  }
  const nonEmpty = rows.map((r, i) => ({ r, i })).filter((x) => x.r.length);
  if (!nonEmpty.length) return;

  // Neighbour map over the page's links (either direction).
  const nbrs = new Map<string, string[]>();
  const add = (a: string, b: string): void => {
    (nbrs.get(a) ?? nbrs.set(a, []).get(a)!).push(b);
  };
  for (const l of page.links) {
    add(l.from, l.to);
    add(l.to, l.from);
  }

  // A row is ordered in UNITS: the nodes sharing a (non-tier) zone stay
  // together as one unit (a gateway group), everything else is a unit of
  // one. Units are ordered by the barycentre of their neighbours in the
  // adjacent rows; within a unit a -01 sits left of its -02.
  const zoneOf = new Map<string, string>();
  for (const z of page.zones ?? []) {
    if (z.id.startsWith('tier:')) continue;
    for (const id of z.nodes ?? []) if (!zoneOf.has(id)) zoneOf.set(id, z.id);
  }
  type Unit = { nodes: NodeConfig[]; zone?: string };
  const unitsOf = (row: NodeConfig[]): Unit[] => {
    const units: Unit[] = [];
    const byZone = new Map<string, Unit>();
    for (const n of row) {
      const z = zoneOf.get(n.id);
      if (!z) {
        units.push({ nodes: [n] });
        continue;
      }
      let u = byZone.get(z);
      if (!u) {
        u = { nodes: [], zone: z };
        byZone.set(z, u);
        units.push(u);
      }
      u.nodes.push(n);
    }
    for (const u of units)
      if (u.nodes.length > 1)
        u.nodes.sort(
          (a, b) =>
            (mirrorPairKey(String(a.label ?? a.id))?.side ?? 0) -
            (mirrorPairKey(String(b.label ?? b.id))?.side ?? 0),
        );
    return units;
  };
  const rowUnits = nonEmpty.map(({ r }) => unitsOf(r));
  const order = new Map<string, number>();
  const index = (units: Unit[]): void => {
    let i = 0;
    for (const u of units) for (const n of u.nodes) order.set(n.id, i++);
  };
  for (const units of rowUnits) index(units);
  const sweep = (units: Unit[], ref: Unit[]): void => {
    const refIds = new Set(ref.flatMap((u) => u.nodes.map((n) => n.id)));
    const nodeKey = (n: NodeConfig): number => {
      const ks = (nbrs.get(n.id) ?? [])
        .filter((id) => refIds.has(id))
        .map((id) => order.get(id)!);
      return ks.length
        ? ks.reduce((a, b) => a + b, 0) / ks.length
        : order.get(n.id)!;
    };
    const keyed = units.map((u, i) => ({
      u,
      k: u.nodes.reduce((a, n) => a + nodeKey(n), 0) / u.nodes.length,
      i,
    }));
    keyed.sort((a, b) => a.k - b.k || a.i - b.i);
    units.splice(0, units.length, ...keyed.map((x) => x.u));
    index(units);
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < rowUnits.length; i++)
      sweep(rowUnits[i]!, rowUnits[i - 1]!);
    for (let i = rowUnits.length - 2; i >= 0; i--)
      sweep(rowUnits[i]!, rowUnits[i + 1]!);
  }

  // Mirror: single-node -01 / -02 pairs go left / right of the centre line;
  // grouped units and unpaired nodes keep their swept order in the middle.
  if (opts.mirror) {
    for (const units of rowUnits) {
      const leftL: Unit[] = [];
      const mid: Unit[] = [];
      const rightL: Unit[] = [];
      const seen = new Set<Unit>();
      const keyOf = (u: Unit): ReturnType<typeof mirrorPairKey> =>
        u.nodes.length === 1
          ? (mirrorPairKey(String(u.nodes[0]!.label ?? u.nodes[0]!.id)) ??
            mirrorPairKey(u.nodes[0]!.id))
          : null;
      for (const u of units) {
        if (seen.has(u)) continue;
        const k = keyOf(u);
        const mate =
          k &&
          units.find((o) => {
            if (o === u || seen.has(o)) return false;
            const ok = keyOf(o);
            return !!ok && ok.prefix === k.prefix && ok.side !== k.side;
          });
        seen.add(u);
        if (k && mate) {
          seen.add(mate);
          const [a, b] = k.side === 0 ? [u, mate] : [mate, u];
          leftL.push(a);
          rightL.unshift(b);
        } else mid.push(u);
      }
      units.splice(0, units.length, ...leftL, ...mid, ...rightL);
    }
  }
  // Write the unit order back into the rows.
  nonEmpty.forEach(({ r }, ri) => {
    r.splice(0, r.length, ...rowUnits[ri]!.flatMap((u) => u.nodes));
  });

  // Row heights / widths from footprints; rows stacked from the top margin
  // (centred vertically when the stack fits), each row centred horizontally
  // in the usable span (or started at its left edge when wider). Two
  // neighbours in different zones keep room for both zone boxes between
  // them, so grouped rows never overlap. Placement runs twice: once to pin
  // ports (which fixes the side every pill sits on), then again with each
  // node's pill bands added to the gaps and row heights, so east / west
  // pills of neighbours and north / south pills between rows never touch.
  const zoneGap = LAYOUT_RULES.zonePadding * 2 + LAYOUT_RULES.minZoneGap;
  const place = (bands: Map<string, PillBand> | null): void => {
    const band = (n: NodeConfig): PillBand =>
      bands?.get(n.id) ?? { n: 0, s: 0, e: 0, w: 0 };
    const gapAfter = (a: NodeConfig, b: NodeConfig | undefined): number => {
      if (!b) return 0;
      const za = zoneOf.get(a.id);
      const zb = zoneOf.get(b.id);
      const base =
        (za || zb) && za !== zb ? Math.max(spacing, zoneGap) : spacing;
      return base + band(a).e + band(b).w;
    };
    const rowH = nonEmpty.map(({ r }) =>
      r.reduce(
        (h, n) => Math.max(h, nodeFootprint(n).h + band(n).n + band(n).s),
        0,
      ),
    );
    const totalH =
      rowH.reduce((a, b) => a + b, 0) + (nonEmpty.length - 1) * tierGap;
    let y = vy + Math.max(m, (vh - totalH) / 2);
    nonEmpty.forEach(({ r }, ri) => {
      const widths = r.map((n) => nodeFootprint(n).w);
      let totalW = 0;
      r.forEach((n, i) => {
        totalW += widths[i]! + gapAfter(n, r[i + 1]);
      });
      const span = right - left;
      let x = left + Math.max(0, (span - totalW) / 2);
      const cy = y + rowH[ri]! / 2;
      r.forEach((n, i) => {
        const f = nodeFootprint(n);
        n.x = x + (n.x - f.x); // keep the footprint's left edge at x
        n.y = cy + (n.y - f.y) - f.h / 2;
        x += widths[i]! + gapAfter(n, r[i + 1]);
      });
      y += rowH[ri]! + tierGap;
    });
  };
  place(null);

  // Pin link ends to the faces that look at the other tier (default on),
  // then re-place with the pill bands those sides carry.
  if (opts.pinPorts !== false) pinPortsByTier(tiers, page.nodes, page.links);
  const bands = pillBands(page);
  if (bands.size) place(bands);

  // One zone per tier with members, captioned at the bottom edge; an
  // existing tier zone keeps its styling and just refreshes membership.
  if (opts.tierZones) {
    page.zones ??= [];
    for (const { r, i } of nonEmpty) {
      const t = tiers[i]!;
      const id = tierZoneId(t.id);
      const ids = r.map((n) => n.id);
      const z = page.zones.find((zz) => zz.id === id);
      if (z) z.nodes = ids;
      else
        page.zones.push({
          id,
          label: t.name ?? t.id,
          nodes: ids,
          borderStyle: 'dashed',
          labelAlign: 'center',
          labelPosition: 'bottom',
        });
    }
  }
}

function applyAlgorithm(
  page: Page,
  vb: number[],
  spacing: number,
  opts: AutoLayoutOptions,
  roomy = false,
): void {
  if (opts.algorithm === 'tiered') tieredLayout(page, vb, { ...opts, spacing });
  else if (opts.algorithm === 'grid') gridLayout(page, vb, spacing);
  else if (opts.algorithm === 'circular')
    circularLayout(page, vb, spacing, roomy);
  else if (opts.algorithm === 'force') forceLayout(page, vb, spacing, roomy);
  else hierarchicalLayout(page, vb, spacing, opts.direction ?? 'TB');
}

/* ── zone-aware layout (api/zone-layout) ─────────────────────────────── */

/** Arrange a cluster's members in a compact grid. */
function gridCluster(nodes: NodeConfig[], spacing: number): void {
  let cw = 0;
  let ch = 0;
  for (const n of nodes) {
    const f = nodeFootprint(n);
    cw = Math.max(cw, f.w);
    ch = Math.max(ch, f.h);
  }
  cw += spacing;
  ch += spacing;
  const cols = Math.max(1, Math.ceil(Math.sqrt(nodes.length)));
  nodes.forEach((n, i) => {
    n.x = (i % cols) * cw;
    n.y = Math.floor(i / cols) * ch;
  });
}

/** The page as if only `members` and the links between them were on it. */
function clusterPage(page: Page, members: NodeConfig[]): Page {
  const ids = new Set(members.map((n) => n.id));
  return {
    ...page,
    nodes: members,
    links: page.links.filter((l) => ids.has(l.from) && ids.has(l.to)),
    anchors: [],
    zones: [],
    flowPaths: [],
    policyMarkers: [],
  };
}

/** Push nodes of one zone apart where they overlap, nothing else. */
function separateCluster(page: Page, members: NodeConfig[]): void {
  // No links: their bends are carried once, by `layoutPage`.
  tidyPage(
    { ...clusterPage(page, members), links: [] },
    { snapToGrid: false, keepInBounds: false },
  );
}

/**
 * Arrange one zone's members with the chosen algorithm, compactly. The
 * algorithm sees only this zone: its members and the links between them, on a
 * frame just large enough to hold them.
 */
function arrangeCluster(
  page: Page,
  members: NodeConfig[],
  spacing: number,
  opts: AutoLayoutOptions,
): void {
  if (
    opts.algorithm === 'grid' ||
    (members.length < 3 && opts.algorithm !== 'hierarchical')
  )
    gridCluster(members, spacing);
  else {
    const sub = clusterPage(page, members);
    const { cw, ch } = cell(sub, spacing);
    const side =
      Math.ceil(Math.sqrt(members.length)) * Math.max(cw, ch) * 2 +
      2 * LAYOUT_RULES.edgeMargin;
    applyAlgorithm(sub, [0, 0, side, side], spacing, opts);
  }
  if (opts.tidy !== false) separateCluster(page, members);
}

/** Arrange a page around its zones; the page grows when they do not fit. */
function zoneAwareLayout(
  page: Page,
  vb: number[],
  spacing: number,
  opts: AutoLayoutOptions,
): Set<string> {
  const [vx, vy, vw, vh] = vb as [number, number, number, number];
  const m = LAYOUT_RULES.edgeMargin;
  const carried = layoutZones(
    page,
    {
      x: vx + m,
      y: vy + m,
      w: Math.max(1, vw - 2 * m),
      h: Math.max(1, vh - 2 * m),
    },
    {
      gap: spacing,
      ranked: opts.algorithm === 'hierarchical',
      direction: opts.direction ?? 'TB',
      arrange: (nodes) => arrangeCluster(page, nodes, spacing, opts),
      separate: (nodes) => separateCluster(page, nodes),
    },
  );
  let left = vx;
  let top = vy;
  let right = vx + vw;
  let bottom = vy + vh;
  for (const r of [
    ...page.nodes.map(nodeFootprint),
    ...page.zones.map((z) => zoneBox(page, z)),
  ]) {
    if (!r) continue;
    right = Math.max(right, Math.ceil(r.x + r.w + m));
    bottom = Math.max(bottom, Math.ceil(r.y + r.h + m));
    // Blocks are placed from the left and the top; only a zone built round a
    // locked node can reach out there.
    if (r.x < vx) left = Math.min(left, Math.floor(r.x - m));
    if (r.y < vy) top = Math.min(top, Math.floor(r.y - m));
  }
  if (left < vx || top < vy || right > vx + vw || bottom > vy + vh)
    page.viewBox = `${left} ${top} ${right - left} ${bottom - top}`;
  return carried;
}

/* ── pages without zones ─────────────────────────────────────────────── */

/** Run the algorithm. A locked node stays exactly where it was: the others are
 * arranged, and the finisher moves them clear of it. */
function arrangeNodes(
  page: Page,
  vb: number[],
  spacing: number,
  opts: AutoLayoutOptions,
  roomy: boolean,
): void {
  const locked = page.nodes
    .filter(isLocked)
    .map((node) => ({ node, x: node.x, y: node.y }));
  applyAlgorithm(page, vb, spacing, opts, roomy);
  for (const { node, x, y } of locked) Object.assign(node, { x, y });
}

/**
 * Whether the page is too small: arranged and tidied inside it, some of the
 * nodes would end up on top of each other, or nearly.
 */
function needsRoom(
  page: Page,
  vb: number[],
  spacing: number,
  opts: AutoLayoutOptions,
): boolean {
  const [, , vw, vh] = vb as [number, number, number, number];
  let area = 0;
  for (const n of page.nodes) {
    const f = nodeFootprint(n);
    area += f.w * f.h;
  }
  if (area > vw * vh) return true;
  const trial: Page = {
    ...page,
    nodes: page.nodes.map((n) => ({ ...n })),
    links: structuredClone(page.links),
    anchors: [],
    // A tiered row keeps the members of a zone together.
    zones: structuredClone(page.zones ?? []),
  };
  arrangeNodes(trial, vb, spacing, opts, false);
  tidyPage(trial, { snapToGrid: false });
  return crowded(trial);
}

/** Whether two nodes that could be moved apart are closer than they should be. */
function crowded(page: Page): boolean {
  const boxes = page.nodes.map(nodeFootprint);
  return page.nodes.some((a, i) =>
    page.nodes.some(
      (b, j) =>
        j > i &&
        !(isLocked(a) && isLocked(b)) &&
        rectGap(boxes[i]!, boxes[j]!) < LAYOUT_RULES.minNodeGap,
    ),
  );
}

/**
 * Grow the page to hold its nodes with a margin; it never shrinks. A locked
 * node is where its owner put it, on the page or off it, and does not count.
 * `reserveRight` stays free at that edge too (a tiered page's port table).
 */
function growPage(page: Page, reserveRight = 0): void {
  const m = LAYOUT_RULES.edgeMargin;
  const [vx, vy, vw, vh] = parseViewBox(page.viewBox);
  let [left, top, right, bottom] = [vx, vy, vx + vw, vy + vh];
  for (const n of page.nodes) {
    if (isLocked(n)) continue;
    const f = nodeFootprint(n);
    left = Math.min(left, Math.floor(f.x - m));
    top = Math.min(top, Math.floor(f.y - m));
    right = Math.max(right, Math.ceil(f.x + f.w + m + reserveRight));
    bottom = Math.max(bottom, Math.ceil(f.y + f.h + m));
  }
  if (left < vx || top < vy || right > vx + vw || bottom > vy + vh)
    page.viewBox = `${left} ${top} ${right - left} ${bottom - top}`;
}

/** Arrange a page with the given algorithm (mutates); returns count moved. */
export function layoutPage(page: Page, opts: AutoLayoutOptions): number {
  if (page.nodes.length < 2) return 0;
  const vb = parseViewBox(page.viewBox);
  const spacing = opts.spacing ?? LAYOUT_RULES.minNodeGap * 1.5;
  const orig = page.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));

  // Tiered rows are the structure a wiring sheet's zones follow (tier
  // bands), so the zone-aware packer must not override them.
  const zoned = opts.algorithm !== 'tiered' && (page.zones?.length ?? 0) > 0;
  const roomy =
    !zoned && opts.tidy !== false && needsRoom(page, vb, spacing, opts);
  let carried = new Set<string>();
  if (zoned) {
    carried = zoneAwareLayout(page, vb, spacing, opts);
    // As in `arrangeNodes`: what is locked stays exactly where it was.
    const origById = new Map(orig.map((o) => [o.id, o]));
    for (const n of page.nodes) {
      const o = origById.get(n.id);
      if (o && isLocked(n)) Object.assign(n, { x: o.x, y: o.y });
    }
  } else arrangeNodes(page, vb, spacing, opts, roomy);

  // Anchors and manual waypoints must follow the algorithm's wholesale node
  // movement, keyed by the positions captured before it ran — the tidy
  // finisher's own carry covers only the incremental tidy delta, so each
  // attachment is shifted once per pass, never twice.
  carryAttachments(page, orig, carried);

  // With zones everything is in place already, on a page that holds it; the
  // finisher knows nothing of zones and would push nodes across their borders.
  if (!zoned) {
    if (roomy) growPage(page, opts.reserveRight);
    else if (opts.tidy === false) growPage(page);
    if (opts.tidy !== false) tidyPage(page, { snapToGrid: false });
    if (roomy && crowded(page)) {
      // Something locked is in the way: make room outside the page. A pixel
      // more than the rule, as rounding the positions may take one.
      tidyPage(page, {
        snapToGrid: false,
        keepInBounds: false,
        minGap: LAYOUT_RULES.minNodeGap + 1,
      });
      growPage(page);
    }
  }

  // Moved-count resolves by id, like carryAttachments — an algorithm that
  // reorders page.nodes must not mis-count (or worse, mis-carry) movement.
  const before = new Map(orig.map((o) => [o.id, o]));
  let moved = 0;
  for (const n of page.nodes) {
    n.x = Math.round(n.x);
    n.y = Math.round(n.y);
    const o = before.get(n.id);
    if (!o || n.x !== o.x || n.y !== o.y) moved++;
  }
  return moved;
}

/** Arrange a document's pages (all, or `scope.pageIndex`); returns how many
 * nodes moved. */
export function layoutDocument(
  doc: TopologyDocument,
  opts: AutoLayoutOptions,
  scope: PageScope = {},
): AutoLayoutResult {
  return withDocumentHitBoxes(doc.customNodes, () =>
    layoutDocumentUnscoped(doc, opts, scope),
  );
}

function layoutDocumentUnscoped(
  doc: TopologyDocument,
  opts: AutoLayoutOptions,
  scope: PageScope = {},
): AutoLayoutResult {
  let movedNodes = 0;
  for (const page of scopedPages(doc, scope)) {
    let o = opts;
    if (opts.algorithm === 'tiered') {
      // Fill in the document's tiers and keep the margins the page's
      // derived port tables need clear.
      const reserve = portTableReserve(doc, page);
      o = {
        ...opts,
        tiers: opts.tiers ?? doc.tiers ?? [],
        reserveLeft: opts.reserveLeft ?? reserve.left,
        reserveRight: opts.reserveRight ?? reserve.right,
      };
    }
    movedNodes += layoutPage(page, o);
  }
  return { movedNodes };
}

/** Pure variant: arrange a deep copy and return it. */
export function autoLayout(
  doc: TopologyDocument,
  opts: AutoLayoutOptions,
): TopologyDocument {
  const next = structuredClone(doc);
  layoutDocument(next, opts);
  return next;
}
