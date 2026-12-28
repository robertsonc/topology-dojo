/**
 * The drawn size of the cloud types (`cloud`, `overlayCloud`, `saas`):
 * `shapeWidth` × `shapeHeight` where set, else the type's classic size. The
 * engine has the same rule (`_cloudHalf` in public/vendor/topology-ds.js):
 * keep the two in step. An overlay cloud that spans other nodes is sized by
 * them instead.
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

/** How far the middle of a cloud of height `h` stands above the node's point:
 * the SaaS outline is drawn a tenth of its height up, the others on it. */
export function cloudRise(n: CloudLike, h: number): number {
  return n.type === 'saas' ? h / 10 : 0;
}

/** The engine's hit half-extents of a sized cloud (`_getNodeAABB`), else null. */
export function sizedCloudHit(n: CloudLike): { rx: number; ry: number } | null {
  const size = cloudSize(n);
  if (!size?.sized) return null;
  const [dx, dy] = CLOUD_DEFAULTS[n.type]!.hit;
  return { rx: size.w / 2 + dx, ry: size.h / 2 + dy };
}
