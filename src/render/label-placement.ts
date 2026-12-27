/**
 * Node label placement — the TypeScript mirror of the vendored engine's
 * `_nodeLabelPos` (public/vendor/topology-ds.js). Headless code (inspect,
 * layout metrics) uses this to estimate where a node's label is drawn; the
 * engine is the source of truth for pixels, so keep the two in step.
 *
 * `labelPlacement` is a compass code; absent = `'s'`, the classic centred
 * label below the node (baseline y + 24). `labelOffsetX` / `labelOffset` are
 * ABSOLUTE offsets from the node centre that override the placement's default
 * distances, so pre-placement documents render unchanged.
 */
import { cloudSize } from './cloud-size.js';
import { designerHitBox } from './hit-boxes.js';
import type { NodeConfig } from '../vendor/topology-ds.js';
import type { BoundsRect } from '../api/geometry.js';
import {
  NODE_LABEL,
  hasClassicLabel,
  nodeLabelBlockSize,
  nodeLabelDescent,
  nodeLabelLines,
} from './node-labels.js';

export type LabelPlacement = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';

export type LabelAnchor = 'start' | 'middle' | 'end';

export interface NodeLabelPos {
  /** Baseline anchor point of the label text (page coordinates). */
  x: number;
  y: number;
  anchor: LabelAnchor;
}

/** Half-extents the engine uses for placement (its `_STATUS_HALF` table). */
const HALF: Record<string, [number, number]> = {
  ec: [28, 18],
  switch: [22, 8],
  switchEnterprise: [44, 16],
  cloud: [55, 32],
  host: [14, 18],
  connector: [16, 16],
  apps: [26, 22],
  saas: [18, 18],
  server: [14, 22],
  router: [18, 18],
  firewall: [20, 18],
  database: [16, 20],
  idcard: [97, 37],
  ap: [18, 16],
  text: [40, 10],
};

const CODES = new Set<string>(['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']);

/** The node's placement code, normalised (unknown / absent → `'s'`). */
export function labelPlacementOf(n: NodeConfig): LabelPlacement {
  const p = String(n.labelPlacement ?? 's').toLowerCase();
  return (CODES.has(p) ? p : 's') as LabelPlacement;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Where the engine draws the node's label baseline, and its text anchor. */
export function nodeLabelPos(n: NodeConfig): NodeLabelPos {
  const p = labelPlacementOf(n);
  const image = n.type === 'image';
  let hw = 22;
  let hh = 18;
  if (image) {
    hw = Math.max(16, finiteOr(n.imageW, 96)) / 2;
    hh = Math.max(16, finiteOr(n.imageH, 72)) / 2;
  } else if (HALF[n.type]) {
    [hw, hh] = HALF[n.type]!;
  }
  // Node Designer types (stock pack + custom) fill their hit box, which is
  // often larger than the 22×18 default: measure every placement from it, or
  // a north / east / west label lands on the glyph (engine mirror).
  const hb = image ? undefined : designerHitBox(n.type);
  if (hb) {
    if (hb.rx > 0) hw = Math.max(hw, hb.rx);
    if (hb.ry > 0) hh = Math.max(hh, hb.ry);
  }
  // A sized cloud: its own half-size, so the label clears the outline.
  const size = cloudSize(n);
  const cloud = size?.sized ? size : null;
  if (cloud) {
    hw = cloud.w / 2;
    hh = cloud.h / 2;
  }
  const north = p === 'n' || p === 'ne' || p === 'nw';
  const south = p === 's' || p === 'se' || p === 'sw';
  const east = p === 'e' || p === 'ne' || p === 'se';
  const west = p === 'w' || p === 'nw' || p === 'sw';
  let dx = 0;
  let anchor: LabelAnchor = 'middle';
  if (east) {
    dx = hw + 6;
    anchor = 'start';
  } else if (west) {
    dx = -(hw + 6);
    anchor = 'end';
  }
  let dy: number;
  // North: lift the block by its descent (the extra label lines and the
  // sublabel lines) so its last baseline sits just above the glyph.
  if (north) dy = -(hh + 6) - nodeLabelDescent(nodeLabelLines(n));
  else if (south) {
    dy = image ? hh + 14 : 24;
    // Node Designer types fill their hit box: clear it (engine mirror).
    if (hb && hb.ry > 0) dy = Math.max(24, hb.ry + 14);
    // The SaaS outline ends 2/3 down its half-height (engine mirror).
    if (cloud)
      dy =
        n.type === 'saas'
          ? Math.round((cloud.h / 3) * 100) / 100 + 8
          : cloud.h / 2 + 14;
  } else dy = 4;
  const x = n.x + finiteOr(n.labelOffsetX, dx);
  const labelY = finiteOr((n as { labelY?: unknown }).labelY, NaN);
  const y = Number.isFinite(labelY)
    ? labelY
    : n.y + finiteOr(n.labelOffset, dy);
  return { x, y, anchor };
}

/**
 * The rect of the classic label block (label + sublabel lines at their real
 * wrapped width and line count), or null for nodes that draw their own label
 * or have none. Metrics come from `render/node-labels`; the baseline and
 * anchor from `nodeLabelPos`. The box starts `NODE_LABEL.ascent` above the
 * first baseline and extends from the anchor per text-anchor.
 */
export function nodeLabelRect(n: NodeConfig): BoundsRect | null {
  if (!hasClassicLabel(n)) return null;
  const { w, h } = nodeLabelBlockSize(nodeLabelLines(n));
  const lp = nodeLabelPos(n);
  const x =
    lp.anchor === 'start'
      ? lp.x
      : lp.anchor === 'end'
        ? lp.x - w
        : lp.x - w / 2;
  return { x, y: lp.y - NODE_LABEL.ascent, w, h };
}
