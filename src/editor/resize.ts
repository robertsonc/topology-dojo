/**
 * Resizing a node by its corner handles: which types can be resized, which
 * document fields hold the size, and the geometry of a drag. Pure; the editor
 * owns the gesture.
 */
import { drawnBounds, type BoundsRect } from '../api/geometry.js';
import { cloudRise, cloudSize, CLOUD_MIN_SIZE } from '../render/cloud-size.js';
import type { NodeConfig } from '../vendor/topology-ds.js';

export type Corner = 'nw' | 'ne' | 'sw' | 'se';
export const CORNERS: readonly Corner[] = ['nw', 'ne', 'sw', 'se'];

export interface ResizeSpec {
  /**
   * `box`: width and height are separate fields. `uniform`: one field sizes
   * both. `width`: only the width is set, the height follows the text.
   */
  mode: 'box' | 'uniform' | 'width';
  /** The fields written: [width, height], [size] or [width]. */
  keys: readonly string[];
  min: number;
}

/** Basic shapes drawn from `shapeSize` alone. (`shape:arrow` has no size.) */
const UNIFORM_SHAPES: ReadonlySet<string> = new Set([
  'shape:square',
  'shape:triangle',
  'shape:circle',
  'shape:diamond',
  'shape:pentagon',
  'shape:hexagon',
  'shape:star',
  'shape:cross',
]);

/** How a node is resized, or null for one drawn at a fixed size. */
export function resizeSpec(n: NodeConfig): ResizeSpec | null {
  if (cloudSize(n))
    return {
      mode: 'box',
      keys: ['shapeWidth', 'shapeHeight'],
      min: CLOUD_MIN_SIZE,
    };
  if (n.type === 'shape:rectangle' || n.type === 'shape:ellipse')
    return { mode: 'box', keys: ['shapeWidth', 'shapeHeight'], min: 12 };
  if (UNIFORM_SHAPES.has(n.type))
    return { mode: 'uniform', keys: ['shapeSize'], min: 12 };
  if (n.type === 'image')
    return { mode: 'box', keys: ['imageW', 'imageH'], min: 16 };
  if (n.type === 'text') return { mode: 'width', keys: ['width'], min: 40 };
  if (n.type === 'callout') return { mode: 'width', keys: ['width'], min: 60 };
  return null;
}

/** The corner point of a box. */
export function cornerOf(
  b: BoundsRect,
  corner: Corner,
): { x: number; y: number } {
  return {
    x: corner.endsWith('w') ? b.x : b.x + b.w,
    y: corner.startsWith('n') ? b.y : b.y + b.h,
  };
}

export interface ResizeResult {
  x: number;
  y: number;
  /** The size fields and their new values. */
  size: Record<string, number>;
}

/**
 * The node's position and size once `corner` has been dragged to `to`. The
 * opposite corner stays where it is; with `fromCentre` the middle does.
 * `keepRatio` holds the proportions `start` had: the corner then follows the
 * pointer's place along the diagonal, so either axis alone grows or shrinks
 * the box. Values are whole numbers.
 */
export function resizeTo(
  node: NodeConfig,
  spec: ResizeSpec,
  start: BoundsRect,
  corner: Corner,
  to: { x: number; y: number },
  opts: { keepRatio?: boolean; fromCentre?: boolean } = {},
): ResizeResult {
  const sx = corner.endsWith('w') ? -1 : 1;
  const sy = corner.startsWith('n') ? -1 : 1;
  const mid = { x: start.x + start.w / 2, y: start.y + start.h / 2 };
  const fixed = opts.fromCentre
    ? mid
    : { x: mid.x - (sx * start.w) / 2, y: mid.y - (sy * start.h) / 2 };
  const reach = opts.fromCentre ? 2 : 1;
  // Never through the fixed point: the box stops at its smallest size.
  let w = sx * (to.x - fixed.x) * reach;
  let h = sy * (to.y - fixed.y) * reach;
  if (spec.mode === 'uniform') w = h = (w + h) / 2;
  else if (
    spec.mode === 'box' &&
    opts.keepRatio &&
    start.w > 0 &&
    start.h > 0
  ) {
    const k = Math.max(
      (w * start.w + h * start.h) / (start.w ** 2 + start.h ** 2),
      spec.min / start.w,
      spec.min / start.h,
    );
    w = start.w * k;
    h = start.h * k;
  }
  w = Math.max(spec.min, w);
  h = Math.max(spec.min, h);
  w = Math.round(w);
  h = Math.round(h);
  const centre = (at: number, sign: number, size: number): number =>
    Math.round(opts.fromCentre ? at : at + (sign * size) / 2);
  return {
    x: centre(fixed.x, sx, w),
    // A SaaS cloud stands a little above its node's own point.
    y:
      spec.mode === 'width'
        ? node.y
        : Math.round(
            (opts.fromCentre ? fixed.y : fixed.y + (sy * h) / 2) +
              cloudRise(node, h),
          ),
    size: Object.fromEntries(spec.keys.map((key, i) => [key, i === 0 ? w : h])),
  };
}

/** The box handles are drawn around and a resize starts from. */
export function resizeBox(node: NodeConfig): BoundsRect {
  return drawnBounds(node);
}
