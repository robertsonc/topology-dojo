/**
 * Positions for devices the assistant adds without any.
 *
 * Working out coordinates costs the model tokens and is what it gets wrong
 * most, so it says what connects to what and, for something new, which row a
 * device belongs in. A page that holds nothing else is arranged as a whole.
 * Otherwise devices that belong together are laid out as one block, and each
 * block or single device gets the free spot that fits its links best. Nothing
 * that was there moves.
 *
 * A model writes coordinates anyway now and then, without seeing what is in
 * the way. `misplaced` finds those, and they are only a hint of where to look.
 */
import { layoutPage } from '../api/autolayout.js';
import {
  LAYOUT_RULES,
  nodeFootprint,
  parseViewBox,
  rectGap,
  zoneBox,
  zoneStrays,
} from '../api/layout.js';
import type { BoundsRect } from '../api/geometry.js';
import { mirrorPairKey } from '../api/tiers.js';
import type { Page } from '../pages/model.js';
import { segmentIntersectsRect } from '../render/inspect.js';
import type { NodeConfig } from '../vendor/topology-ds.js';
import { isSite } from './linking.js';

export interface Placing {
  /** The row the model gave, if it did. */
  row?: number;
  /** Put into the link between two others, so it goes between them. */
  between?: boolean;
  /** Where the model wanted it, when that spot was not free. */
  near?: { x: number; y: number };
}

/** Devices to place, by id. */
export type AutoPlaced = ReadonlyMap<string, Placing>;

/** Clear space between neighbours in a row: the widest that fits is used. */
const ROW_GAPS = [96, 64, 40];
/** Clear space around something put among others. */
const SPOT_GAP = 40;
/** Centre to centre, when there is nothing on the page to go by. */
const PITCH = 160;
/** Devices whose centres differ by less are in one row. */
const SAME_ROW = 60;
/** How far from the ideal spot to look, and in what steps. */
const REACH = 1_200;
const STEP = LAYOUT_RULES.gridStep;
/** What a flaw costs, in pixels of distance from the ideal spot. */
const FLAW = { offPage: 200, inZone: 400, linkThrough: 250, onLink: 160 };
/** A link this close to a device is drawn in a bend around it. */
const LINK_CLEARANCE = 16;

/**
 * Whether any of the devices `ids` stands where it should not: on or against
 * another, in the box of a zone it is not in, or off the page. The devices in
 * `auto` have no position of their own yet, so nothing is measured to them.
 */
export function misplaced(
  page: Page,
  ids: ReadonlySet<string>,
  auto: AutoPlaced,
): boolean {
  const seated: Page = {
    ...page,
    nodes: page.nodes.filter((node) => !auto.has(node.id)),
    zones: page.zones.map((zone) => ({
      ...zone,
      nodes: zone.nodes.filter((id) => !auto.has(id)),
    })),
  };
  const [vx, vy, vw, vh] = parseViewBox(page.viewBox);
  const rects = seated.nodes.map((node) => ({
    id: node.id,
    rect: nodeFootprint(node),
  }));
  return (
    rects.some(
      ({ id, rect }) =>
        ids.has(id) &&
        (rect.x < vx ||
          rect.y < vy ||
          rect.x + rect.w > vx + vw ||
          rect.y + rect.h > vy + vh ||
          rects.some(
            (other) =>
              other.id !== id &&
              rectGap(rect, other.rect) < LAYOUT_RULES.minNodeGap,
          )),
    ) ||
    seated.zones.some((zone) =>
      zoneStrays(seated, zone).some((node) => ids.has(node.id)),
    )
  );
}

/** Place `auto` on the page (mutates it). Ids no longer there are ignored. */
export function placeNodes(page: Page, auto: AutoPlaced): void {
  const added = page.nodes.filter((node) => auto.has(node.id));
  if (!added.length) return;
  if (added.length < page.nodes.length || page.anchors.length) {
    fitIn(page, added, auto);
    return;
  }
  const [vx, vy, vw, vh] = parseViewBox(page.viewBox);
  const margin = LAYOUT_RULES.edgeMargin;
  const box = layOut(page, auto, vw - 2 * margin);
  const width = Math.max(vw, Math.ceil(box.w + 2 * margin));
  const height = Math.max(vh, Math.ceil(box.h + 2 * margin));
  shift(
    page.nodes,
    vx + (width - box.w) / 2 - box.x,
    vy + (height - box.h) / 2 - box.y,
  );
  page.viewBox =
    width > vw || height > vh ? `${vx} ${vy} ${width} ${height}` : page.viewBox;
}

function shift(nodes: readonly NodeConfig[], dx: number, dy: number): void {
  for (const node of nodes) {
    node.x = Math.round(node.x + dx);
    node.y = Math.round(node.y + dy);
  }
}

function grown(rect: BoundsRect, by: number): BoundsRect {
  return {
    x: rect.x - by,
    y: rect.y - by,
    w: rect.w + 2 * by,
    h: rect.h + 2 * by,
  };
}

function bounds(rects: readonly BoundsRect[]): BoundsRect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    w: Math.max(...rects.map((r) => r.x + r.w)) - x,
    h: Math.max(...rects.map((r) => r.y + r.h)) - y,
  };
}

/** Rows from the links, upper end first. A pair such as core-1 and core-2 is
 * one row, whichever way the link between them was drawn. */
function rowsFromLinks(page: Page): Map<string, number> {
  const names = new Map(
    page.nodes.map((n) => [n.id, mirrorPairKey(String(n.label ?? n.id))]),
  );
  const row = new Map(page.nodes.map((n) => [n.id, 0]));
  const down = page.links.filter((link) => {
    if (!row.has(link.from) || !row.has(link.to)) return false;
    const a = names.get(link.from);
    const b = names.get(link.to);
    return !(a && b && a.prefix === b.prefix);
  });
  // One pass per node is enough without a loop in the links, and an end to
  // it with one.
  for (let pass = 0; pass < page.nodes.length; pass++) {
    let moved = false;
    for (const { from, to } of down)
      if (row.get(to)! <= row.get(from)!) {
        row.set(to, row.get(from)! + 1);
        moved = true;
      }
    if (!moved) break;
  }
  return row;
}

/** Whether every zone's box holds its own devices only, clear of the others. */
function zonesFit(page: Page): boolean {
  const boxes = page.zones.flatMap((zone) => {
    const box = zoneBox(page, zone);
    return box ? [{ zone, box }] : [];
  });
  return boxes.every(
    ({ zone, box }, index) =>
      !zoneStrays(page, zone).length &&
      boxes
        .slice(index + 1)
        .every(
          (other) =>
            other.zone.parentZone === zone.id ||
            zone.parentZone === other.zone.id ||
            rectGap(box, other.box) >= LAYOUT_RULES.minZoneGap,
        ),
  );
}

/** Arrange every device of a page in rows, or around its zones where rows
 * would run them into each other. Where on the page that ends up is for the
 * caller; the box around it is returned. */
function layOut(page: Page, auto: AutoPlaced, maxWidth: number): BoundsRect {
  const place = (copy: Page): BoundsRect => {
    const at = new Map(copy.nodes.map((node) => [node.id, node]));
    for (const node of page.nodes) {
      node.x = at.get(node.id)!.x;
      node.y = at.get(node.id)!.y;
    }
    return bounds([
      ...page.nodes.map(nodeFootprint),
      ...page.zones.flatMap((zone) => zoneBox(page, zone) ?? []),
    ]);
  };
  const given = page.nodes.every((n) => auto.get(n.id)?.row !== undefined);
  const derived = given ? null : rowsFromLinks(page);
  const rowOf = (id: string): number =>
    (derived ? derived.get(id) : auto.get(id)?.row) ?? 0;
  const tiers = [...new Set(page.nodes.map((node) => rowOf(node.id)))]
    .sort((a, b) => a - b)
    .map((row) => ({ id: `row ${row}` }));
  let box!: BoundsRect;
  // On copies: rows and page size are only means here.
  for (const spacing of ROW_GAPS) {
    const copy = structuredClone(page);
    // Room for any row, or a long one would start at the edge, off centre.
    copy.viewBox = '0 0 100000 100000';
    for (const node of copy.nodes) {
      node.tier = `row ${rowOf(node.id)}`;
      // The layout puts names that end in 2 last within a zone, for its pairs
      // of gateways; leaf 2 of four stays second. Same length, same size.
      if (node.label) node.label = node.label.replace(/[12ab]$/i, '0');
    }
    layoutPage(copy, {
      algorithm: 'tiered',
      tiers,
      spacing,
      pinPorts: false,
      tidy: false,
    });
    box = place(copy);
    if (box.w <= maxWidth) break;
  }
  if (zonesFit(page)) return box;
  const copy = structuredClone(page);
  layoutPage(copy, { algorithm: 'hierarchical', spacing: 64 });
  return place(copy);
}

/** One new device, or several that are linked to each other, laid out around
 * the origin. `box` is what they take up there. */
interface Unit {
  nodes: NodeConfig[];
  box: BoundsRect;
}

function unitOf(page: Page, nodes: NodeConfig[], auto: AutoPlaced): Unit {
  const [only] = nodes;
  if (nodes.length === 1) {
    only!.x = 0;
    only!.y = 0;
    return { nodes, box: nodeFootprint(only!) };
  }
  const ids = new Set(nodes.map((node) => node.id));
  const box = layOut(
    {
      ...page,
      nodes,
      links: page.links.filter((l) => ids.has(l.from) && ids.has(l.to)),
      zones: page.zones.filter(
        (zone) => zone.nodes.length && zone.nodes.every((id) => ids.has(id)),
      ),
    },
    auto,
    parseViewBox(page.viewBox)[2] - 2 * LAYOUT_RULES.edgeMargin,
  );
  const [dx, dy] = [-(box.x + box.w / 2), -(box.y + box.h / 2)];
  shift(nodes, dx, dy);
  return { nodes, box: { ...box, x: box.x + dx, y: box.y + dy } };
}

/** The new devices, those linked to each other together, in page order. */
function groups(page: Page, added: readonly NodeConfig[]): NodeConfig[][] {
  const group = new Map(added.map((node) => [node.id, [node]]));
  for (const { from, to } of page.links) {
    const [a, b] = [group.get(from), group.get(to)];
    if (!a || !b || a === b) continue;
    a.push(...b);
    for (const node of b) group.set(node.id, a);
  }
  return [...new Set(group.values())].map((nodes) =>
    added.filter((node) => nodes.includes(node)),
  );
}

type Neighbours = ReadonlyMap<string, ReadonlySet<string>>;
type Placed = ReadonlyMap<string, NodeConfig>;

function fitIn(
  page: Page,
  added: readonly NodeConfig[],
  auto: AutoPlaced,
): void {
  const near = new Map<string, Set<string>>();
  for (const { from, to } of page.links) {
    (near.get(from) ?? near.set(from, new Set()).get(from)!).add(to);
    (near.get(to) ?? near.set(to, new Set()).get(to)!).add(from);
  }
  const fresh = new Set(added);
  const placed = new Map(
    page.nodes.filter((n) => !fresh.has(n)).map((n) => [n.id, n]),
  );
  const waiting = new Set(
    groups(page, added).map((nodes) => unitOf(page, nodes, auto)),
  );
  /** Each link from the unit to something in place. */
  const linksOf = (unit: Unit): { node: NodeConfig; end: NodeConfig }[] =>
    unit.nodes.flatMap((node) =>
      [...(near.get(node.id) ?? [])].flatMap((id) => {
        const end = placed.get(id);
        return end ? [{ node, end }] : [];
      }),
    );
  while (waiting.size) {
    // The one with the most neighbours in place knows best where it belongs.
    let next!: Unit;
    let most = -1;
    for (const unit of waiting) {
      const count = linksOf(unit).length;
      if (count > most) [next, most] = [unit, count];
    }
    waiting.delete(next);
    const links = linksOf(next);
    const ends = [...new Set(links.map((link) => link.end))];
    const ideal = idealSpot(page, next, ends, near, placed, auto);
    // A fifth leaf belongs to the zones the four are in, but a branch office
    // not to those of the spokes in its row.
    const [first] = next.nodes;
    const row = ideal.inLine?.filter((other) => other.type === first!.type);
    if (row?.length && !page.zones.some((z) => z.nodes.includes(first!.id)))
      for (const zone of page.zones.filter((z) =>
        row.every((other) => z.nodes.includes(other.id)),
      ))
        zone.nodes = [...zone.nodes, first!.id];
    putNear(page, next, ideal, links, [...placed.values()]);
    for (const node of next.nodes) placed.set(node.id, node);
  }
}

interface Spot {
  x: number;
  y: number;
  /** The others of its kind it is in line with, which is worth a longer page
   * or a link behind a device. */
  inLine?: readonly NodeConfig[];
}

function idealSpot(
  page: Page,
  { nodes }: Unit,
  ends: readonly NodeConfig[],
  near: Neighbours,
  placed: Placed,
  auto: AutoPlaced,
): Spot {
  const wanted = nodes.flatMap((node) => auto.get(node.id)?.near ?? []);
  const wantedSpot = wanted.length
    ? {
        x: wanted.reduce((sum, at) => sum + at.x, 0) / wanted.length,
        y: wanted.reduce((sum, at) => sum + at.y, 0) / wanted.length,
      }
    : null;
  if (!ends.length) {
    const [x, y, w, h] = parseViewBox(page.viewBox);
    return wantedSpot ?? { x: x + w / 2, y: y + h / 2 };
  }
  const x = ends.reduce((sum, n) => sum + n.x, 0) / ends.length;
  const y = ends.reduce((sum, n) => sum + n.y, 0) / ends.length;
  if (nodes.some((node) => auto.get(node.id)?.between)) return { x, y };
  const inLine =
    nodes.length === 1 ? nextInLine(nodes[0]!, ends, near, placed) : null;
  if (inLine) return inLine;
  if (wantedSpot) return wantedSpot;

  // Between a core and an edge, but under two spines.
  const lowest = Math.max(...ends.map((n) => n.y));
  const oneRow =
    lowest - Math.min(...ends.map((n) => n.y)) < SAME_ROW &&
    ends.every((n) => n.type === ends[0]!.type);
  return ends.length > 1 && !oneRow
    ? { x, y }
    : { x, y: lowest + PITCH - Math.min(...nodes.map((n) => n.y)) };
}

/** One more of a kind (a fifth leaf) continues the line the others are in. */
function nextInLine(
  node: NodeConfig,
  ends: readonly NodeConfig[],
  near: Neighbours,
  placed: Placed,
): Spot | null {
  const beside = [...placed.values()].filter(
    (other) =>
      !ends.includes(other) &&
      ends.every((end) => near.get(other.id)?.has(end.id)),
  );
  const ofType = beside.filter((other) => other.type === node.type);
  // A branch office goes on with the row of spokes.
  const alike = ofType.length || !isSite(node) ? ofType : beside.filter(isSite);
  if (!alike.length) return null;
  const spread = (axis: 'x' | 'y'): number =>
    Math.max(...alike.map((n) => n[axis])) -
    Math.min(...alike.map((n) => n[axis]));
  const axis = spread('y') > spread('x') ? 'y' : 'x';
  const line = [...alike].sort((a, b) => a[axis] - b[axis]);
  const last = line.at(-1)!;
  const before = line.at(-2);
  const step = before ? last[axis] - before[axis] : PITCH;
  return {
    x: last.x,
    y: last.y,
    [axis]: last[axis] + (step || PITCH),
    inLine: alike,
  };
}

/** Offsets to try, nearest first. */
const OFFSETS: readonly { dx: number; dy: number; far: number }[] = (() => {
  const out: { dx: number; dy: number; far: number }[] = [];
  for (let dx = -REACH; dx <= REACH; dx += STEP)
    for (let dy = -REACH; dy <= REACH; dy += STEP)
      out.push({ dx, dy, far: Math.hypot(dx, dy) });
  return out.sort((a, b) => a.far - b.far);
})();

/** Put a unit in the free spot nearest to where it should go. */
function putNear(
  page: Page,
  { nodes, box }: Unit,
  ideal: Spot,
  links: readonly { node: NodeConfig; end: NodeConfig }[],
  others: readonly NodeConfig[],
): void {
  const [vx, vy, vw, vh] = parseViewBox(page.viewBox);
  const margin = LAYOUT_RULES.edgeMargin;
  const rects = others.map((other) => ({
    id: other.id,
    rect: nodeFootprint(other),
  }));
  const obstacles = rects.map(({ id, rect }) => ({
    id,
    rect: grown(rect, LINK_CLEARANCE),
  }));
  const at = new Map(others.map((other) => [other.id, other]));
  const passing = page.links.flatMap((link) => {
    const from = at.get(link.from);
    const to = at.get(link.to);
    return from && to ? [{ from, to }] : [];
  });
  const zones = page.zones
    .filter((zone) => !nodes.some((node) => zone.nodes.includes(node.id)))
    .flatMap((zone) => zoneBox(page, zone) ?? []);

  let best: Spot | undefined;
  let cost = Infinity;
  for (const { dx, dy, far } of OFFSETS) {
    if (far >= cost) break;
    const x = Math.round(ideal.x + dx);
    const y = Math.round(ideal.y + dy);
    const rect = { x: box.x + x, y: box.y + y, w: box.w, h: box.h };
    // The page can grow to the right and down, not to the left or up.
    if (rect.x < vx + margin || rect.y < vy + margin) continue;
    if (rects.some((other) => rectGap(rect, other.rect) < SPOT_GAP)) continue;
    let total = far;
    if (zones.some((zone) => rectGap(rect, zone) < LAYOUT_RULES.minZoneGap))
      total += FLAW.inZone;
    if (!ideal.inLine) {
      const around = grown(rect, LINK_CLEARANCE);
      if (
        rect.x + rect.w > vx + vw - margin ||
        rect.y + rect.h > vy + vh - margin
      )
        total += FLAW.offPage;
      total +=
        FLAW.onLink *
        passing.filter((l) => segmentIntersectsRect(l.from, l.to, around))
          .length;
      for (const { node, end } of links)
        if (
          obstacles.some(
            (other) =>
              other.id !== end.id &&
              segmentIntersectsRect(
                { x: node.x + x, y: node.y + y },
                end,
                other.rect,
              ),
          )
        )
          total += FLAW.linkThrough;
    }
    if (total < cost) {
      best = { x, y };
      cost = total;
    }
  }
  if (!best) {
    // A crowded page: below everything.
    const all = bounds(rects.map(({ rect }) => rect));
    best = {
      x: Math.max(ideal.x, vx + margin - box.x),
      y: Math.ceil(all.y + all.h + SPOT_GAP - box.y),
    };
  }
  shift(nodes, best.x, best.y);
  const right = Math.ceil(box.x + best.x + box.w + margin);
  const bottom = Math.ceil(box.y + best.y + box.h + margin);
  if (right > vx + vw || bottom > vy + vh)
    page.viewBox = `${vx} ${vy} ${Math.max(vw, right - vx)} ${Math.max(vh, bottom - vy)}`;
}
