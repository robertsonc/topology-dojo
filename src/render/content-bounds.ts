/**
 * Everything a page draws, as one bounding box — and the frame an export
 * needs to show all of it.
 *
 * A page's `viewBox` is its frame: exports render exactly that rectangle. A
 * frame fitted to node positions alone crops whatever extends past the
 * outermost nodes: zone boxes (padded, and nested ones padded again), and
 * labels placed outside a node. So "fit to content" measures with this, and
 * exports widen the frame when drawn content still pokes out of it.
 */
import type { Page } from '../pages/model.js';
import { nodeBounds, type BoundsRect } from '../api/geometry.js';
import { layerView, type LayerDef } from '../api/layers.js';
import { nodeLabelRect } from './label-placement.js';
import {
  labelLines,
  longestSegment,
  pillSize,
  polylineSegments,
  type Pt,
  type WireLabelKind,
} from './wire-labels.js';
import { zoneBox } from './zone-box.js';

/** Bounds of all drawn content (nodes, their labels, anchors, zone boxes),
 * or null for an empty page. */
export function pageContentBounds(page: Page): BoundsRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (r: BoundsRect | null): void => {
    if (!r) return;
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  };
  for (const node of page.nodes) {
    add(nodeBounds(node));
    add(nodeLabelRect(node));
  }
  for (const anchor of page.anchors) {
    add({ x: anchor.x - 4, y: anchor.y - 4, w: 8, h: 8 });
  }
  for (const zone of page.zones ?? []) add(zoneBox(page, zone));
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * About where a page's wires and their labels are: the bends of its links, and
 * the labels of links, flow paths and policy markers with the offsets they are
 * given. Near enough for a frame with a margin; what a route or a label shifts
 * by when it is drawn is within that.
 */
function wireBounds(page: Page): BoundsRect[] {
  const at = new Map<string, Pt>();
  for (const e of [...page.nodes, ...page.anchors])
    at.set(e.id, { x: e.x, y: e.y });
  const out: BoundsRect[] = [];
  const around = (p: Pt, halfW: number, halfH: number): void => {
    const r = { x: p.x - halfW, y: p.y - halfH, w: 2 * halfW, h: 2 * halfH };
    if (Object.values(r).every(Number.isFinite)) out.push(r);
  };
  const label = (
    kind: WireLabelKind,
    text: unknown,
    p: Pt | undefined,
    offset?: { x?: number; y?: number },
    width?: unknown,
    reach = 12,
  ): void => {
    if (!p || typeof text !== 'string' || !text) return;
    const { w, h } = pillSize(kind, labelLines(kind, text, width));
    const spot = { x: p.x + (offset?.x ?? 0), y: p.y + (offset?.y ?? 0) };
    around(spot, w / 2 + reach, h / 2 + reach);
  };
  for (const l of page.links) {
    const from = at.get(l.from);
    const to = at.get(l.to);
    if (!from || !to) continue;
    const bends = Array.isArray(l.waypoints) ? l.waypoints : [];
    for (const p of bends) around(p, 4, 4);
    if (l.lineStyle === 'curved' && !bends.length) {
      // A curve bows out by half its bulge (`_buildLinkPath` in the engine).
      const len = Math.hypot(to.x - from.x, to.y - from.y);
      const bow =
        Math.min(Math.abs(Number(l.cornerRadius) || 20), len * 0.15) / 2;
      around({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, bow, bow);
    }
    const run = longestSegment(polylineSegments([from, ...bends, to]));
    label('link', l.label, run?.mid, l.labelOffset);
    label('link', l.fromLabel, from, l.fromLabelOffset, undefined, 24);
    label('link', l.toLabel, to, l.toLabelOffset, undefined, 24);
  }
  for (const f of page.flowPaths) {
    // An imported path may lack its waypoints; it is then not drawn.
    const ids = Array.isArray(f.waypoints) ? f.waypoints : [];
    const pts = ids.flatMap((id) => at.get(id) ?? []);
    const run = longestSegment(polylineSegments(pts));
    label('flow', f.label, run?.mid, f.labelOffset, f.labelWidth);
  }
  for (const m of page.policyMarkers)
    label('marker', m.label, at.get(m.nodeId), undefined, m.labelWidth, 40);
  return out;
}

/**
 * The frame to present pages in that share one: their `viewBox` cut down to
 * what is drawn on them plus `margin`, so a diagram fills the screen instead
 * of sitting in the middle of an empty sheet. One frame for all of them: a
 * node that stays put from page to page must not jump. What a hidden layer
 * holds is not drawn, so it does not count. Null when there is nothing to
 * frame.
 */
export function presentFrame(
  pages: readonly Page[],
  layers: readonly LayerDef[] = [],
  margin = 40,
): string | null {
  const parts = pages[0]?.viewBox.trim().split(/\s+/).map(Number) ?? [];
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const all = pages.flatMap((page) => {
    const p: Page = {
      ...page,
      nodes: layerView(page.nodes, layers),
      links: layerView(page.links, layers),
      zones: layerView(page.zones, layers),
      flowPaths: layerView(page.flowPaths, layers),
      policyMarkers: layerView(page.policyMarkers, layers),
    };
    const content = pageContentBounds(p);
    return content ? [content, ...wireBounds(p)] : [];
  });
  if (!all.length) return null;
  const x0 = Math.floor(Math.min(...all.map((b) => b.x)) - margin);
  const y0 = Math.floor(Math.min(...all.map((b) => b.y)) - margin);
  const x1 = Math.ceil(Math.max(...all.map((b) => b.x + b.w)) + margin);
  const y1 = Math.ceil(Math.max(...all.map((b) => b.y + b.h)) + margin);
  // A handful of nodes is not blown up to poster size.
  const w = Math.max(x1 - x0, Math.min(parts[2]!, 600));
  const h = Math.max(y1 - y0, Math.min(parts[3]!, 340));
  return `${(x0 + x1 - w) / 2} ${(y0 + y1 - h) / 2} ${w} ${h}`;
}

/**
 * The page as an export should frame it: unchanged when its content sits
 * inside the viewBox, otherwise a copy whose viewBox is widened (never
 * narrowed) to include the content plus `margin`. A deliberate frame larger
 * than the content is kept as drawn.
 */
export function pageFramedForExport(page: Page, margin = 24): Page {
  const content = pageContentBounds(page);
  const parts = page.viewBox.trim().split(/\s+/).map(Number);
  if (!content || parts.length !== 4 || parts.some((n) => !Number.isFinite(n)))
    return page;
  const [vx, vy, vw, vh] = parts as [number, number, number, number];
  const x0 = Math.min(vx, Math.floor(content.x - margin));
  const y0 = Math.min(vy, Math.floor(content.y - margin));
  const x1 = Math.max(vx + vw, Math.ceil(content.x + content.w + margin));
  const y1 = Math.max(vy + vh, Math.ceil(content.y + content.h + margin));
  if (x0 === vx && y0 === vy && x1 === vx + vw && y1 === vy + vh) return page;
  return { ...page, viewBox: `${x0} ${y0} ${x1 - x0} ${y1 - y0}` };
}
