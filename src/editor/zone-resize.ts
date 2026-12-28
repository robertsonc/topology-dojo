/**
 * Resizing a zone from the canvas. A zone is always drawn around its members,
 * so its edges are not free: dragging one changes the padding on that side,
 * and it stops at the members. Pure geometry, no DOM.
 */
import type { BoundsRect } from '../api/geometry.js';
import type { ZonePadding } from '../render/zone-box.js';

/** An edge (`n`) or a corner (`ne`) of a zone's frame. */
export type ZoneEdge = 'n' | 'e' | 's' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** The edge or corner of `box` within `reach` of `p`, or null. */
export function zoneEdgeAt(
  box: BoundsRect,
  p: { x: number; y: number },
  reach: number,
): ZoneEdge | null {
  // Never more than a third of the box, so a small zone keeps an inside.
  const rx = Math.min(reach, box.w / 3);
  const ry = Math.min(reach, box.h / 3);
  const right = box.x + box.w;
  const bottom = box.y + box.h;
  if (
    p.x < box.x - reach ||
    p.x > right + reach ||
    p.y < box.y - reach ||
    p.y > bottom + reach
  )
    return null;
  const v = p.y <= box.y + ry ? 'n' : p.y >= bottom - ry ? 's' : '';
  const h = p.x <= box.x + rx ? 'w' : p.x >= right - rx ? 'e' : '';
  return ((v + h) as ZoneEdge) || null;
}

/** Where the handles are drawn: the corners and the middle of each edge. */
export function zoneHandlePoints(b: BoundsRect): [number, number][] {
  const xs = [b.x, b.x + b.w / 2, b.x + b.w];
  const ys = [b.y, b.y + b.h / 2, b.y + b.h];
  return ys.flatMap((y, j) =>
    xs.flatMap((x, i): [number, number][] =>
      i === 1 && j === 1 ? [] : [[x, y]],
    ),
  );
}

export function zoneEdgeCursor(edge: ZoneEdge): string {
  if (edge === 'n' || edge === 's') return 'ns-resize';
  if (edge === 'e' || edge === 'w') return 'ew-resize';
  return edge === 'nw' || edge === 'se' ? 'nwse-resize' : 'nesw-resize';
}

/** The padding fields an edge or corner sets. */
export function zoneSides(edge: ZoneEdge): (keyof ZonePadding)[] {
  const sides: (keyof ZonePadding)[] = [];
  if (edge.includes('n')) sides.push('paddingTop');
  if (edge.includes('s')) sides.push('paddingBottom');
  if (edge.includes('w')) sides.push('paddingLeft');
  if (edge.includes('e')) sides.push('paddingRight');
  return sides;
}

/**
 * The paddings after dragging `edge` by `d` from where the zone had `box` and
 * `padding`. `snap` rounds the dragged edge's coordinate as the editor's
 * grid does. No side goes below 0: the frame never cuts into its members.
 */
export function zonePaddingFor(
  edge: ZoneEdge,
  box: BoundsRect,
  padding: ZonePadding,
  d: { x: number; y: number },
  snap: (v: number) => number,
): Partial<ZonePadding> {
  const out: Partial<ZonePadding> = {};
  const set = (side: keyof ZonePadding, value: number): void => {
    out[side] = Math.max(0, Math.round(value));
  };
  for (const side of zoneSides(edge)) {
    const was = padding[side];
    if (side === 'paddingTop') set(side, was + box.y - snap(box.y + d.y));
    else if (side === 'paddingLeft') set(side, was + box.x - snap(box.x + d.x));
    else if (side === 'paddingBottom')
      set(side, was + snap(box.y + box.h + d.y) - (box.y + box.h));
    else set(side, was + snap(box.x + box.w + d.x) - (box.x + box.w));
  }
  return out;
}
