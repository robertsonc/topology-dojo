/**
 * Layout analysis + ground-truth guidelines for well-organized topologies.
 *
 * AI-generated topologies tend to overlap nodes, labels, and zones, which then
 * needs hand-tuning. This module is the "ground truth": a machine-readable set
 * of layout rules an agent can read up front (`layoutGuidelines`), plus a
 * geometric checker that flags the overlaps/crowding/out-of-bounds it should fix
 * (`analyzeLayout`). It is detection + guidance only — nothing is moved.
 *
 * DOM-free, so it runs in the browser, in Node, and behind the MCP server.
 */
import type { Page, TopologyDocument } from '../pages/model.js';
import type { NodeConfig, ZoneConfig } from '../vendor/topology-ds.js';
import { nodeBounds, type BoundsRect } from './geometry.js';
import { nodeLabelRect } from '../render/label-placement.js';
import { zoneBox } from '../render/zone-box.js';
import { collapsedView, nameDrawn } from '../render/collapse.js';
import type { Problem } from './validate.js';
import { PORT_PILL, portPills } from '../render/port-pills.js';
import { portTables } from '../render/port-table.js';
import { withDocumentHitBoxes } from '../render/hit-boxes.js';

/** The padded box the engine draws around a zone's members (render/zone-box). */
export { zoneBox };

/** Quantitative layout rules — the numbers the checker enforces and the agent should target. */
export const LAYOUT_RULES = {
  /** Recommended grid; snap node x/y to multiples of this. */
  gridStep: 20,
  /** Minimum clear space between two node footprints (icon + label). */
  minNodeGap: 24,
  /** Keep node footprints at least this far inside the page edges. */
  edgeMargin: 24,
  /** A zone auto-pads this far around its member nodes. */
  zonePadding: 40,
  /** Minimum clear space between two un-nested zones. */
  minZoneGap: 16,
  /** Approx. vertical space a label adds below a node. */
  labelHeight: 16,
  /** Approx. width per label character (monospace ~ this many px). */
  labelCharWidth: 6,
  /** Clear vertical space between two tier rows (room for the cable fan + pills). */
  tierGap: 140,
} as const;

export interface LayoutGuidelines {
  rules: typeof LAYOUT_RULES;
  /** Human-readable rules an LLM can follow while generating a topology. */
  guidance: string[];
}

/** The ground-truth layout guidelines (rules + prose) for agent consumption. */
export function layoutGuidelines(): LayoutGuidelines {
  const r = LAYOUT_RULES;
  return {
    rules: r,
    guidance: [
      `Place nodes on a ${r.gridStep}px grid — snap x and y to multiples of ${r.gridStep}.`,
      `Keep at least ${r.minNodeGap}px of clear space between node footprints (the icon plus its label, which renders below the node).`,
      `Keep node footprints at least ${r.edgeMargin}px inside the page edges (the viewBox).`,
      `A zone auto-sizes a ${r.zonePadding}px-padded box around its member nodes. Keep non-member nodes outside that box so a zone never visually swallows unrelated nodes.`,
      `Do not overlap two zones unless one is nested in the other (set the child's parentZone).`,
      `Give every node a short label and leave vertical room beneath it; long labels widen the footprint.`,
      `Lay flows out left→right or top→bottom and order waypoints so routes do not cross over nodes.`,
      `Prefer even spacing: align rows/columns and distribute nodes uniformly rather than clustering.`,
      `For a wiring sheet, declare tiers (define_tier: gateways / distribution / core, top → bottom), tag each node with its tier, and run layout_topology algorithm "tiered": rows are ${r.tierGap}px apart, each row is ordered to keep the cable fan from crossing itself, and mirror:true pairs -01/-02 devices about the page centre. Link only adjacent tiers; validate_topology warns on a link that skips one.`,
    ],
  };
}

/**
 * Analyze a document's layout and return overlap / crowding / out-of-bounds
 * problems (all warnings — layout is advisory and never blocks rendering).
 */
export function analyzeLayout(doc: TopologyDocument): Problem[] {
  return withDocumentHitBoxes(doc.customNodes, () =>
    analyzeLayoutUnscoped(doc),
  );
}

function analyzeLayoutUnscoped(doc: TopologyDocument): Problem[] {
  const problems: Problem[] = [];
  doc.pages.forEach((own, pi) => {
    const at = `page[${pi}] "${own.name}"`;
    // What is measured is what is drawn (proposal 0018): a node inside a
    // collapsed zone is not there to overlap what now sits in its space, and
    // the zone's card is. Findings name a card as its zone (`nameDrawn`).
    const view = collapsedView(own);
    const found: Problem[] = [];
    analyzePage(view.page, at, found);
    analyzePortTables(doc, view.page, at, found);
    for (const p of found)
      problems.push({ ...p, message: nameDrawn(view, p.message) });
  });
  return problems;
}

/** Port tables (W5): a table must stay on the page and off the diagram. */
function analyzePortTables(
  doc: TopologyDocument,
  page: Page,
  at: string,
  out: Problem[],
): void {
  const tables = portTables(doc, page);
  if (!tables.length) return;
  const [vx, vy, vw, vh] = parseViewBox(page.viewBox);
  const warn = (message: string): void => {
    out.push({ level: 'warning', message, where: at });
  };
  for (const t of tables) {
    const r = t.rect;
    if (r.x < vx || r.x + r.w > vx + vw || r.y < vy || r.y + r.h > vy + vh)
      warn(
        `port table of "${t.nodeId}" (${Math.round(r.w)}×${Math.round(r.h)}px) runs past the page edge — widen the page (set_sheet) or move the table to the other margin`,
      );
    for (const n of page.nodes)
      if (rectGap(r, nodeFootprint(n)) < 0)
        warn(
          `port table of "${t.nodeId}" overlaps node "${n.id}" — leave a ${Math.round(r.w)}px margin on its ${t.side === 'w' ? 'left' : 'right'} (layout_topology "tiered" reserves it)`,
        );
  }
}

function analyzePage(page: Page, at: string, out: Problem[]): void {
  const warn = (message: string): void => {
    out.push({ level: 'warning', message, where: at });
  };
  const [vx, vy, vw, vh] = parseViewBox(page.viewBox);

  const fps = new Map<string, BoundsRect>();
  for (const n of page.nodes) fps.set(n.id, nodeFootprint(n));

  // 1. Out-of-bounds / edge crowding.
  const m = LAYOUT_RULES.edgeMargin;
  for (const n of page.nodes) {
    const f = fps.get(n.id)!;
    if (f.x < vx || f.y < vy || f.x + f.w > vx + vw || f.y + f.h > vy + vh)
      warn(`node "${n.id}" extends past the page edge`);
    else if (
      f.x < vx + m ||
      f.y < vy + m ||
      f.x + f.w > vx + vw - m ||
      f.y + f.h > vy + vh - m
    )
      warn(`node "${n.id}" is within ${m}px of the page edge`);
  }

  // 2. Node–node overlap / crowding (footprints include labels).
  for (let i = 0; i < page.nodes.length; i++) {
    for (let j = i + 1; j < page.nodes.length; j++) {
      const a = page.nodes[i]!,
        b = page.nodes[j]!;
      const gap = rectGap(fps.get(a.id)!, fps.get(b.id)!);
      if (gap < 0) warn(`nodes "${a.id}" and "${b.id}" overlap`);
      else if (gap < LAYOUT_RULES.minNodeGap)
        warn(
          `nodes "${a.id}" and "${b.id}" are too close (<${LAYOUT_RULES.minNodeGap}px apart)`,
        );
    }
  }

  // 2b. Port pills (W4): pills on one node side must not overlap each other
  // (too many ports for the side, or no distribute), nor land on another
  // node's footprint.
  const pills = portPills(page);
  for (let i = 0; i < pills.length; i++) {
    const a = pills[i]!;
    for (let j = i + 1; j < pills.length; j++) {
      const b = pills[j]!;
      if (rectGap(a.rect, b.rect) < PORT_PILL.gap)
        warn(
          a.nodeId === b.nodeId
            ? `port pills "${a.label}" and "${b.label}" overlap on node "${a.nodeId}" (${a.side} side) — too many ports for that side, or linkAttach.distribute is off`
            : `port pill "${a.label}" on "${a.nodeId}" overlaps pill "${b.label}" on "${b.nodeId}"`,
        );
    }
    for (const n of page.nodes) {
      if (n.id === a.nodeId) continue;
      if (rectGap(a.rect, fps.get(n.id)!) < 0)
        warn(
          `port pill "${a.label}" on "${a.nodeId}" lands on node "${n.id}" — move the nodes apart or route the link from another side`,
        );
    }
  }

  // 3. Zones swallowing non-member nodes.
  for (const zone of page.zones ?? []) {
    for (const n of zoneStrays(page, zone)) {
      warn(`zone "${zone.id}" visually contains non-member node "${n.id}"`);
    }
  }

  // 4. Un-nested zones overlapping each other.
  const zones = page.zones ?? [];
  for (let i = 0; i < zones.length; i++) {
    for (let j = i + 1; j < zones.length; j++) {
      const za = zones[i]!,
        zb = zones[j]!;
      if (zoneRelated(page, za.id, zb.id)) continue; // nesting is fine
      const ba = zoneBox(page, za),
        bb = zoneBox(page, zb);
      if (ba && bb && intersects(ba, bb))
        warn(
          `zones "${za.id}" and "${zb.id}" overlap — nest one (parentZone) or move them apart`,
        );
    }
  }
}

/** True if the document has no layout warnings. */
export function isWellLaidOut(doc: TopologyDocument): boolean {
  return analyzeLayout(doc).length === 0;
}

/* ── geometry helpers ─────────────────────────────────────────────── */

/** A node's footprint: its drawn glyph plus the classic label block at the
 * placement actually drawn (label + sublabel lines, wrapped width — see
 * render/node-labels), keeping `labelHeight` of clear space under the glyph
 * as a floor. Types that draw their label inside the glyph (text boxes,
 * callouts, basic shapes, …) already size it in `nodeBounds`; widening them
 * by the raw label length would ignore their wrap width and invent overlaps
 * (#253). */
export function nodeFootprint(n: NodeConfig): BoundsRect {
  const b = nodeBounds(n);
  const lr = nodeLabelRect(n);
  if (!lr) return b;
  const x0 = Math.min(b.x, lr.x),
    y0 = Math.min(b.y, lr.y);
  const x1 = Math.max(b.x + b.w, lr.x + lr.w);
  const y1 = Math.max(b.y + b.h + LAYOUT_RULES.labelHeight, lr.y + lr.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** All node ids belonging to a zone and its descendant zones. */
/** Nodes that stand inside a zone's frame without belonging to it. */
export function zoneStrays(page: Page, zone: ZoneConfig): NodeConfig[] {
  const box = zoneBox(page, zone);
  if (!box) return [];
  const members = new Set(allZoneNodeIds(page, zone.id));
  return page.nodes.filter(
    (n) => !members.has(n.id) && intersects(box, nodeFootprint(n)),
  );
}

function allZoneNodeIds(page: Page, zoneId: string): string[] {
  const zones = page.zones ?? [];
  const zone = zones.find((z) => z.id === zoneId);
  if (!zone) return [];
  const ids = [...(zone.nodes ?? [])];
  for (const child of zones)
    if (child.parentZone === zoneId)
      ids.push(...allZoneNodeIds(page, child.id));
  return ids;
}

/** True if one zone is an ancestor of the other (so overlap is intentional nesting). */
function zoneRelated(page: Page, a: string, b: string): boolean {
  const zones = page.zones ?? [];
  const isAncestor = (anc: string, node: string): boolean => {
    let cur = zones.find((z) => z.id === node)?.parentZone;
    while (cur) {
      if (cur === anc) return true;
      cur = zones.find((z) => z.id === cur)?.parentZone;
    }
    return false;
  };
  return isAncestor(a, b) || isAncestor(b, a);
}

function intersects(a: BoundsRect, b: BoundsRect): boolean {
  return !(
    a.x + a.w <= b.x ||
    b.x + b.w <= a.x ||
    a.y + a.h <= b.y ||
    b.y + b.h <= a.y
  );
}

/** Separation between two boxes: negative = penetration depth (overlap), 0 = touching. */
export function rectGap(a: BoundsRect, b: BoundsRect): number {
  const dx = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), 0);
  const dy = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h), 0);
  if (dx === 0 && dy === 0) {
    const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return -Math.min(ox, oy);
  }
  return Math.hypot(dx, dy);
}

/**
 * A page's viewBox as text that is safe to write into an attribute: the
 * stored string when it holds nothing but numbers and separators (so normal
 * output is unchanged, byte for byte), otherwise rebuilt from its parsed
 * numbers. `parseDoc` already stores the canonical form; this is the guard at
 * the place the string is written out.
 */
export function viewBoxAttr(vb: unknown): string {
  if (typeof vb === 'string' && /^[\d\s.,eE+-]+$/.test(vb)) return vb;
  return parseViewBox(typeof vb === 'string' ? vb : '').join(' ');
}

export function parseViewBox(vb: string): [number, number, number, number] {
  const p = vb.split(/\s+/).map(Number);
  // `?? ` alone doesn't guard NaN (Number('800px') is NaN, which is not
  // nullish), so a malformed viewBox would flow NaN width/height into every
  // clamp/centre computation and turn node coordinates into NaN. Fall back
  // per-component to finite defaults; width/height must additionally be > 0.
  const finite = (v: number | undefined, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const positive = (v: number | undefined, fallback: number): number => {
    const n = finite(v, fallback);
    return n > 0 ? n : fallback;
  };
  return [
    finite(p[0], 0),
    finite(p[1], 0),
    positive(p[2], 1050),
    positive(p[3], 700),
  ];
}

/** True when a viewBox is exactly 4 finite numbers with positive width/height. */
export function isValidViewBox(vb: string): boolean {
  const p = vb.trim().split(/\s+/);
  if (p.length !== 4) return false;
  const n = p.map(Number);
  return (
    n.every((x) => Number.isFinite(x)) &&
    (n[2] as number) > 0 &&
    (n[3] as number) > 0
  );
}
