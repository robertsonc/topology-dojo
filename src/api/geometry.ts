/**
 * Pure node geometry — approximate axis-aligned bounds for each node type,
 * ported from the legacy editor's getNodeBounds. DOM-free, so it's shared by the
 * editor (hit-testing/selection) and the layout analyzer (overlap detection).
 *
 * Node art is drawn by the vendored engine centered on (x, y); these are the
 * half-extents (from the center) of the drawn glyph — labels are accounted for
 * separately by the layout analyzer's footprint.
 */
import type { NodeConfig } from '../vendor/topology-ds.js';
import { cloudRise, cloudSize } from '../render/cloud-size.js';
import { registeredHitBoxes } from '../render/hit-boxes.js';

/** Half-width / half-height per node type (extent from the node's center). */
const HALF: Record<string, { w: number; h: number }> = {
  ec: { w: 28, h: 18 },
  switch: { w: 22, h: 8 },
  switchEnterprise: { w: 44, h: 16 },
  cloud: { w: 55, h: 32 },
  host: { w: 14, h: 18 },
  connector: { w: 16, h: 16 },
  apps: { w: 26, h: 22 },
  saas: { w: 18, h: 18 },
  server: { w: 14, h: 22 },
  router: { w: 18, h: 18 },
  firewall: { w: 20, h: 18 },
  database: { w: 16, h: 20 },
  idcard: { w: 97, h: 37 },
  ap: { w: 18, h: 16 },
  text: { w: 40, h: 10 },
  custom: { w: 20, h: 20 },
  'shape:arrow': { w: 24, h: 12 },
  'shape:square': { w: 18, h: 18 },
  'shape:rectangle': { w: 28, h: 16 },
  'shape:triangle': { w: 20, h: 18 },
  'shape:circle': { w: 18, h: 18 },
  'shape:ellipse': { w: 26, h: 16 },
  'shape:diamond': { w: 20, h: 20 },
  'shape:pentagon': { w: 20, h: 20 },
  'shape:hexagon': { w: 22, h: 20 },
  'shape:star': { w: 22, h: 22 },
  'shape:cross': { w: 18, h: 18 },
};

/** Number to use when a config field is a positive number, else undefined. */
function posNum(v: unknown): number | undefined {
  return typeof v === 'number' && v > 0 ? v : undefined;
}

/**
 * Estimated line count for a text node's label/sublabel, mirroring the engine's
 * greedy word-wrap (~0.6em per glyph; explicit newlines respected).
 */
function wrappedLines(text: string, width: number, fontSize: number): number {
  const maxChars = Math.max(1, Math.floor(width / (fontSize * 0.6)));
  let count = 0;
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const word of words) {
      const cand = line ? `${line} ${word}` : word;
      if (cand.length <= maxChars || !line) line = cand;
      else {
        count++;
        line = word;
      }
    }
    count++;
  }
  return count;
}

export function nodeHalf(node: NodeConfig): { w: number; h: number } {
  if (node.type === 'text') {
    // Mirror the engine's text-box metrics (renderText in
    // public/vendor/topology-ds.js): wrap width, padding, main + body +
    // sublabel blocks — so selection and overlap checks track the box. Keep
    // the constants in lockstep with the renderer.
    const fontSize = posNum(node.fontSize) ?? 14;
    const padding = posNum(node.padding) ?? 8;
    const width = posNum(node.width);
    const label =
      typeof node.label === 'string' && node.label ? node.label : 'Text';
    const body = typeof node.body === 'string' ? node.body : '';
    const sublabel = typeof node.sublabel === 'string' ? node.sublabel : '';
    const innerW = width
      ? Math.max(8, width - padding * 2)
      : Number.MAX_SAFE_INTEGER;
    const lines = width
      ? wrappedLines(label, innerW, fontSize)
      : label.split('\n').length;
    const bodySize = fontSize * 0.9;
    const bodyLines = body
      ? width
        ? wrappedLines(body, innerW, bodySize)
        : body.split('\n').length
      : 0;
    const subSize = Math.max(8, fontSize * 0.7);
    const subLines = sublabel
      ? width
        ? wrappedLines(sublabel, innerW, subSize)
        : sublabel.split('\n').length
      : 0;
    // Body lines share the label's line height, set off by a gap above and
    // (when a sublabel follows) below; without a body the sublabel keeps its
    // classic gap.
    const bodyGap = fontSize * 0.4;
    const blockH =
      lines * fontSize * 1.3 +
      (bodyLines ? bodyGap + bodyLines * fontSize * 1.3 : 0) +
      (subLines
        ? subLines * subSize * 1.4 + (bodyLines ? bodyGap : subSize * 0.3)
        : 0);
    // Unsized boxes grow to their longest line (label, or a body paragraph).
    const longestBody = body
      ? Math.max(...body.split('\n').map((l) => l.length)) * bodySize * 0.6
      : 0;
    const estW =
      width ??
      Math.max(
        50,
        Math.max(label.length * fontSize * 0.6, longestBody) + padding * 2,
      );
    return { w: estW / 2, h: (blockH + padding * 2) / 2 };
  }
  if (node.type === 'callout') {
    // Mirror the engine's renderCallout box (public/vendor/topology-ds.js):
    // wrapped label (+body +sublabel) block plus padding, at the declared
    // width. Keep the constants in lockstep with the renderer.
    const fontSize = posNum(node.fontSize) ?? 12;
    const padding = posNum(node.padding) ?? 10;
    const width = Math.max(60, posNum(node.width) ?? 160);
    const innerW = Math.max(8, width - padding * 2);
    const label =
      typeof node.label === 'string' && node.label ? node.label : 'Note';
    const lines = wrappedLines(label, innerW, fontSize);
    const body = typeof node.body === 'string' ? node.body : '';
    const bodyLines = body ? wrappedLines(body, innerW, fontSize) : 0;
    const subSize = Math.max(7, fontSize * 0.8);
    const sublabel = typeof node.sublabel === 'string' ? node.sublabel : '';
    const subLines = sublabel ? wrappedLines(sublabel, innerW, subSize) : 0;
    const bodyGap = fontSize * 0.4;
    const blockH =
      lines * fontSize * 1.35 +
      (bodyLines ? bodyGap + bodyLines * fontSize * 1.35 : 0) +
      (subLines
        ? subLines * subSize * 1.35 + (bodyLines ? bodyGap : subSize * 0.4)
        : 0);
    return { w: width / 2, h: (blockH + padding * 2) / 2 };
  }
  if (node.type === 'image') {
    // Mirror the engine's renderImage box (default 96×72, min 16).
    const w = Math.max(16, posNum(node.imageW) ?? 96);
    const h = Math.max(16, posNum(node.imageH) ?? 72);
    return { w: w / 2, h: h / 2 };
  }
  if (node.type.startsWith('shape:')) {
    // Honor explicit sizing (shapeSize, or shapeWidth/shapeHeight where the
    // renderer supports them) so bounds track the drawn shape.
    const base = HALF[node.type] ?? HALF.custom!;
    const size = posNum(node.shapeSize);
    // Only rectangle/ellipse render independent width/height; the rest are
    // uniform shapes driven by shapeSize alone.
    const wh = node.type === 'shape:rectangle' || node.type === 'shape:ellipse';
    const w = (wh ? posNum(node.shapeWidth) : undefined) ?? size;
    const h = (wh ? posNum(node.shapeHeight) : undefined) ?? size;
    return {
      w: w !== undefined ? w / 2 : base.w,
      h: h !== undefined ? h / 2 : base.h,
    };
  }
  // A cloud given a size fills it; one without keeps the classic estimate.
  const cloud = cloudSize(node);
  if (cloud?.sized) return { w: cloud.w / 2, h: cloud.h / 2 };
  if (HALF[node.type]) return HALF[node.type]!;
  // Stock pack + registered custom types size like the engine's plugin hit
  // box (render/hit-boxes); an unregistered custom type keeps the default.
  const hb = registeredHitBoxes().get(node.type);
  if (hb) return { w: hb.rx, h: hb.ry };
  return HALF.custom!;
}

/**
 * Half-extents of what is drawn, for the editor's outline, handles and
 * hit-testing. The same as `nodeHalf` but for a cloud or basic shape without a
 * size, where `nodeHalf` keeps an estimate that existing layouts depend on.
 */
export function drawnHalf(node: NodeConfig): { w: number; h: number } {
  const cloud = cloudSize(node);
  if (cloud) return { w: cloud.w / 2, h: cloud.h / 2 };
  const shape = Object.hasOwn(SHAPE_SIZE, node.type)
    ? SHAPE_SIZE[node.type]
    : undefined;
  if (!shape) return nodeHalf(node);
  if (shape.length === 1) {
    const half = (posNum(node.shapeSize) ?? shape[0]) / 2;
    return { w: half, h: half };
  }
  return {
    w: (posNum(node.shapeWidth) ?? shape[0]) / 2,
    h: (posNum(node.shapeHeight) ?? shape[1]) / 2,
  };
}

/**
 * The size the engine draws a basic shape at when the document gives none:
 * [shapeSize], or [shapeWidth, shapeHeight] (`renderShape*` in
 * public/vendor/topology-ds.js).
 */
const SHAPE_SIZE: Readonly<
  Record<string, readonly [number] | readonly [number, number]>
> = {
  'shape:square': [32],
  'shape:rectangle': [52, 30],
  'shape:triangle': [36],
  'shape:circle': [36],
  'shape:ellipse': [52, 32],
  'shape:diamond': [36],
  'shape:pentagon': [36],
  'shape:hexagon': [40],
  'shape:star': [40],
  'shape:cross': [36],
};

/**
 * True for node types whose label is drawn inside (or not at all by) the
 * glyph rather than as the classic below-node label the engine wraps at
 * 24 chars: text boxes and callouts word-wrap at their width, cloud / idcard /
 * overlayCloud render their own text, and basic shapes centre a wrapped label
 * inside the shape unless an explicit placement moves it outside. Shared by
 * the layout analyzer and the render inspector so neither grows a phantom
 * below-node label for these types.
 */
export function drawsOwnLabel(node: NodeConfig): boolean {
  const t = node.type;
  if (
    t === 'text' ||
    t === 'callout' ||
    t === 'cloud' ||
    t === 'idcard' ||
    t === 'overlayCloud'
  )
    return true;
  return (
    t.startsWith('shape:') && node.labelOffset == null && !node.labelPlacement
  );
}

export interface BoundsRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Axis-aligned bounds rect (top-left origin) for a node. */
export function nodeBounds(node: NodeConfig): BoundsRect {
  const h = nodeHalf(node);
  return { x: node.x - h.w, y: node.y - h.h, w: h.w * 2, h: h.h * 2 };
}

/** The box of what is drawn (see `drawnHalf`). */
export function drawnBounds(node: NodeConfig): BoundsRect {
  const h = drawnHalf(node);
  const y = node.y - h.h - cloudRise(node, h.h * 2);
  return { x: node.x - h.w, y, w: h.w * 2, h: h.h * 2 };
}
