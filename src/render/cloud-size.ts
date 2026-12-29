/**
 * The drawn size of the cloud types (`cloud`, `overlayCloud`, `saas`):
 * `shapeWidth` × `shapeHeight` where set, else the type's classic size. The
 * engine has the same rule (`_cloudHalf` in public/vendor/topology-ds.js):
 * keep the two in step. An overlay cloud that spans other nodes is sized by
 * them instead.
 *
 * Also the size of a basic shape (`shape:*`) or an image the document gives
 * one, which the engine has as `_shapeHalf`.
 */

interface CloudDefaults {
  w: number;
  h: number;
  /** What the engine's hit box adds to the drawn half-size on each axis. */
  hit: readonly [number, number];
}

const CLOUD_DEFAULTS: Readonly<Record<string, CloudDefaults>> = {
  cloud: { w: 124, h: 68, hit: [2, 2] },
  overlayCloud: { w: 124, h: 68, hit: [2, 2] },
  saas: { w: 68, h: 40, hit: [2, 2] },
};
/** The engine never draws a cloud smaller than this on either axis. */
export const CLOUD_MIN_SIZE = 24;

interface CloudLike {
  type: string;
  shapeWidth?: unknown;
  shapeHeight?: unknown;
  spans?: unknown;
}

export interface CloudSize {
  w: number;
  h: number;
  /** Whether the document gives a size (either axis). */
  sized: boolean;
}

/** A cloud's drawn size; null for other types and for a spanning overlay. */
export function cloudSize(n: CloudLike): CloudSize | null {
  const base = Object.hasOwn(CLOUD_DEFAULTS, n.type)
    ? CLOUD_DEFAULTS[n.type]
    : undefined;
  if (!base) return null;
  if (
    n.type === 'overlayCloud' &&
    Array.isArray(n.spans) &&
    n.spans.length >= 2
  )
    return null;
  const axis = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v > 0
      ? Math.max(CLOUD_MIN_SIZE, v)
      : undefined;
  const w = axis(n.shapeWidth);
  const h = axis(n.shapeHeight);
  return {
    w: w ?? base.w,
    h: h ?? base.h,
    sized: w !== undefined || h !== undefined,
  };
}

/** How far the middle of a cloud stands above the node's point: the SaaS
 * outline is drawn 4 up at every size, the others on it. */
export function cloudRise(n: CloudLike): number {
  return n.type === 'saas' ? 4 : 0;
}

/** The engine's hit half-extents of a sized cloud (`_getNodeAABB`), else null. */
export function sizedCloudHit(n: CloudLike): { rx: number; ry: number } | null {
  const size = cloudSize(n);
  if (!size?.sized) return null;
  const [dx, dy] = CLOUD_DEFAULTS[n.type]!.hit;
  return { rx: size.w / 2 + dx, ry: size.h / 2 + dy };
}

/** The basic shapes with a size of their own on each axis, and their classic
 * size; the others go by `shapeSize` alone. */
const TWO_AXIS_SHAPES: Readonly<Record<string, readonly [number, number]>> = {
  'shape:rectangle': [52, 30],
  'shape:ellipse': [52, 32],
};
const ONE_AXIS_SHAPES: ReadonlySet<string> = new Set([
  'shape:square',
  'shape:triangle',
  'shape:circle',
  'shape:diamond',
  'shape:pentagon',
  'shape:hexagon',
  'shape:star',
  'shape:cross',
]);

/**
 * The half-extents of a basic shape or image the document gives a size, else
 * null: one without keeps the engine's 20 × 20 box, which existing drawings are laid out
 * on. `_shapeHalf` in public/vendor/topology-ds.js is the same rule.
 */
export function sizedShapeHalf(
  n: CloudLike & { shapeSize?: unknown; imageW?: unknown; imageH?: unknown },
): { rx: number; ry: number } | null {
  const half = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v / 2 : 0;
  if (n.type === 'image') {
    // As the engine draws it: 96 × 72 unless given, 16 at least.
    const rx = half(n.imageW);
    const ry = half(n.imageH);
    return rx || ry
      ? { rx: Math.max(8, rx || 48), ry: Math.max(8, ry || 36) }
      : null;
  }
  const base = Object.hasOwn(TWO_AXIS_SHAPES, n.type)
    ? TWO_AXIS_SHAPES[n.type]
    : undefined;
  if (base) {
    const rx = half(n.shapeWidth);
    const ry = half(n.shapeHeight);
    return rx || ry ? { rx: rx || base[0] / 2, ry: ry || base[1] / 2 } : null;
  }
  const r = ONE_AXIS_SHAPES.has(n.type) ? half(n.shapeSize) : 0;
  return r ? { rx: r, ry: r } : null;
}
