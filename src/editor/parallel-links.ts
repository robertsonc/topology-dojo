/**
 * A further link between two nodes that are linked already: a protocol over
 * the physical link, a second member of a bundle. It takes the course of the
 * one that is there, so the two run side by side instead of crossing.
 *
 * Links without bends are spread apart by the renderer (`_parallelOffset`,
 * mirrored in render/link-attach). A link with bends is drawn through them as
 * they are, so a second one with the same bends would hide the first: its
 * bends are moved aside here, in the document.
 */
import type { LinkConfig } from '../vendor/topology-ds.js';

type Pt = { x: number; y: number };

/** How far apart the bends of neighbouring links are put, page units. */
export const BEND_LANE = 10;

/** What a link has that decides its course (its ends aside). */
type Course = Partial<
  Pick<
    LinkConfig,
    'lineStyle' | 'cornerRadius' | 'waypoints' | 'fromPort' | 'toPort'
  >
>;

const unit = (a: Pt, b: Pt): Pt => {
  const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return { x: (b.x - a.x) / d, y: (b.y - a.y) / d };
};

/**
 * The bends between `start` and `end` moved `by` units to the side, each
 * along the bisector of its corner, so every leg keeps the same distance.
 */
export function shiftBends(
  start: Pt,
  bends: readonly Pt[],
  end: Pt,
  by: number,
): Pt[] {
  const pts = [start, ...bends, end];
  return bends.map((p, i) => {
    const a = unit(pts[i]!, p);
    const b = unit(p, pts[i + 2]!);
    // The normals of the legs before and after the corner.
    const nx = -a.y - b.y;
    const ny = a.x + b.x;
    const len = Math.hypot(nx, ny);
    // A leg that doubles back has no bisector: move off its first leg.
    if (len < 0.2)
      return { x: Math.round(p.x - a.y * by), y: Math.round(p.y + a.x * by) };
    // Longer than `by` in a sharp corner, but never a spike.
    const reach = Math.min(2 / len, 2) * by;
    return {
      x: Math.round(p.x + (nx / len) * reach),
      y: Math.round(p.y + (ny / len) * reach),
    };
  });
}

const joins = (l: LinkConfig, a: string, b: string): boolean =>
  (l.from === a && l.to === b) || (l.from === b && l.to === a);

/**
 * The course for a new link `from` → `to` beside `model`, a link between the
 * same two ends (in either direction). `at` gives where an end is.
 */
export function courseBeside(
  model: LinkConfig,
  links: readonly LinkConfig[],
  from: string,
  to: string,
  at: (id: string) => Pt | null | undefined,
): Course {
  const back = model.from !== from;
  const course: Course = {};
  if (model.lineStyle !== undefined) course.lineStyle = model.lineStyle;
  if (model.cornerRadius !== undefined)
    course.cornerRadius = model.cornerRadius;
  const fromPort = back ? model.toPort : model.fromPort;
  const toPort = back ? model.fromPort : model.toPort;
  if (fromPort !== undefined) course.fromPort = fromPort;
  if (toPort !== undefined) course.toPort = toPort;

  const bends = (model.waypoints ?? []).map((p) => ({ x: p.x, y: p.y }));
  const start = at(model.from);
  const end = at(model.to);
  if (!bends.length || !start || !end) return course;
  const taken = links
    .filter((l) => joins(l, from, to) && l.waypoints?.length)
    .map((l) =>
      l.from === model.from ? l.waypoints! : [...l.waypoints!].reverse(),
    );
  // The first lane beside the model that no other link's bends are in.
  let lane = bends;
  for (let n = 1; n <= taken.length + 1; n++) {
    const free = [n, -n]
      .map((k) => shiftBends(start, bends, end, k * BEND_LANE))
      .find(
        (c) =>
          !taken.some(
            (t) =>
              t.length === c.length &&
              t.every(
                (p, i) =>
                  Math.hypot(p.x - c[i]!.x, p.y - c[i]!.y) < BEND_LANE / 2,
              ),
          ),
      );
    if (free) {
      lane = free;
      break;
    }
  }
  course.waypoints = back ? [...lane].reverse() : lane;
  return course;
}
