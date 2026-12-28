/**
 * Auto-arrange for a page with zones: every zone is one block, sized by the
 * box it is really drawn with (`zoneBox`: labels, port pills, the padding of
 * each side), and blocks are placed clear of each other. So a zone never ends
 * up over another one or around a node that is not its own, and what is drawn
 * inside it (a map) stays under its own members.
 *
 * - The members of a zone are arranged by the chosen algorithm; zones inside
 *   it are blocks within it, at any depth.
 * - A zone with a map backdrop keeps its members where they stand on the map:
 *   only the zone as a whole moves.
 * - Zones that share nodes stand side by side, or on the four sides of what
 *   they share, so each still holds only its own. A map stays in one piece:
 *   what shares a node with it goes to the side where that node is, and only
 *   a node in the thick of the map leaves its zone reaching over others.
 * - A zone with a locked member stays with that member; the rest go round it.
 *
 * Where it does not all fit, the page has to grow (`layoutPage` does that):
 * squeezing the nodes back in is what used to push them across zone borders.
 */
import type { Page } from '../pages/model.js';
import type { NodeConfig, ZoneConfig } from '../vendor/topology-ds.js';
import type { BoundsRect } from './geometry.js';
import { nodeFootprint } from './layout.js';
import { isLocked } from './tidy.js';
import { rectsOverlap } from '../render/wire-labels.js';
import {
  ZONE_MEMBER_PAD_X,
  ZONE_MEMBER_PAD_Y,
  zoneBox,
  zoneMemberIds,
  zonePadding,
} from '../render/zone-box.js';
import {
  pageHasPills,
  pillBands,
  type PillBand,
} from '../render/port-pills.js';

/** Something a layout moves: a node, or an anchor that belongs to a zone. */
type Item = { id: string; x: number; y: number };

interface Block {
  items: Item[];
  /** Where each item sits, relative to the block's origin. */
  local: { x: number; y: number }[];
  /** What the block takes up on each side of its origin. */
  l: number;
  r: number;
  t: number;
  b: number;
  /** The space its items take up where they are now. */
  measure: () => BoundsRect;
}

export interface ZoneLayoutOptions {
  /** Space between blocks. */
  gap: number;
  /** Rank the blocks by the links between them, as `hierarchical` does. */
  ranked: boolean;
  direction: 'TB' | 'LR';
  /** Arrange these nodes among themselves; where they end up is not used. */
  arrange: (nodes: NodeConfig[]) => void;
  /** Push overlapping nodes apart without rearranging them. */
  separate: (nodes: NodeConfig[]) => void;
}

const union = (rects: readonly (BoundsRect | null)[]): BoundsRect => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rects) {
    if (!r) continue;
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return x0 > x1
    ? { x: 0, y: 0, w: 0, h: 0 }
    : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};

/**
 * Arrange a page's nodes around its zones (mutates positions). Returns the
 * ids of the anchors it moved with their zone.
 */
export function layoutZones(
  page: Page,
  frame: BoundsRect,
  opts: ZoneLayoutOptions,
): Set<string> {
  const { gap } = opts;
  const zones = page.zones;
  const zoneById = new Map(zones.map((z) => [z.id, z]));
  const nodeById = new Map(page.nodes.map((n) => [n.id, n]));
  const itemById = new Map<string, Item>([
    ...page.anchors.map((a): [string, Item] => [a.id, a]),
    ...page.nodes.map((n): [string, Item] => [n.id, n]),
  ]);
  const start = new Map(
    [...itemById].map(([id, i]) => [id, { x: i.x, y: i.y }]),
  );
  const pills = pageHasPills(page);
  const everything = [...itemById.values()];
  let bands: { at: number[]; map: Map<string, PillBand> } | null = null;
  /** The room port pills take on each side of a node. They depend on where
   * the whole page's nodes are, so they are worked out once per arrangement,
   * not once for each thing measured in it. */
  const bandsNow = (): Map<string, PillBand> | null => {
    if (!pills) return null;
    const at = everything.flatMap((i) => [i.x, i.y]);
    if (!bands || at.some((v, i) => v !== bands!.at[i]))
      bands = { at, map: pillBands(page) };
    return bands.map;
  };

  /** A zone's parent, unless that is missing or the chain is a loop. */
  const parentOf = (z: ZoneConfig): string | undefined => {
    if (!z.parentZone || !zoneById.has(z.parentZone)) return undefined;
    const seen = new Set<string>();
    let at: string | undefined = z.parentZone;
    while (at && !seen.has(at)) {
      if (at === z.id) return undefined;
      seen.add(at);
      at = zoneById.get(at)?.parentZone;
    }
    return z.parentZone;
  };
  const childrenOf = new Map<string | undefined, ZoneConfig[]>();
  for (const z of zones) {
    const p = parentOf(z);
    childrenOf.set(p, [...(childrenOf.get(p) ?? []), z]);
  }
  const membersOf = new Map(
    zones.map((z) => [
      z.id,
      new Set(zoneMemberIds(page, z.id).filter((id) => itemById.has(id))),
    ]),
  );

  const nodesIn = (items: readonly Item[]): NodeConfig[] =>
    items.flatMap((i) => nodeById.get(i.id) ?? []);

  /** Anchors keep their distance to the node of `items` they stood nearest. */
  const carryAnchors = (items: readonly Item[]): void => {
    const nodes = nodesIn(items);
    if (!nodes.length) return;
    for (const a of items) {
      if (nodeById.has(a.id)) continue;
      const from = start.get(a.id)!;
      let near = nodes[0]!;
      let best = Infinity;
      for (const n of nodes) {
        const s = start.get(n.id)!;
        const d = (s.x - from.x) ** 2 + (s.y - from.y) ** 2;
        if (d < best) {
          best = d;
          near = n;
        }
      }
      const s = start.get(near.id)!;
      a.x = near.x + from.x - s.x;
      a.y = near.y + from.y - s.y;
    }
  };

  /** What nodes and anchors take up on their own, without a zone's box. */
  const itemsBox = (items: readonly Item[]): BoundsRect => {
    const pillsAt = bandsNow();
    return union(
      items.map((i) => {
        const n = nodeById.get(i.id);
        if (!n) return { x: i.x, y: i.y, w: 0, h: 0 };
        const f = nodeFootprint(n);
        const p = pillsAt?.get(n.id);
        return p
          ? {
              x: f.x - p.w,
              y: f.y - p.n,
              w: f.w + p.w + p.e,
              h: f.h + p.n + p.s,
            }
          : f;
      }),
    );
  };

  /** The same for members of a zone: its box gives each a least room. */
  const memberBox = (items: readonly Item[]): BoundsRect =>
    union([
      itemsBox(items),
      ...items.map((i) => ({
        x: i.x - ZONE_MEMBER_PAD_X,
        y: i.y - ZONE_MEMBER_PAD_Y,
        w: ZONE_MEMBER_PAD_X * 2,
        h: ZONE_MEMBER_PAD_Y * 2,
      })),
    ]);

  /** A zone's box with the boxes of the zones inside it. */
  const treeBox = (z: ZoneConfig): BoundsRect =>
    union([
      membersOf.get(z.id)!.size ? zoneBox(page, z, bandsNow()) : null,
      ...(childrenOf.get(z.id) ?? [])
        .filter((c) => membersOf.get(c.id)!.size)
        .map(treeBox),
    ]);

  /** Make a block of items as they stand now, its origin at `at` (default:
   * the middle of what it takes up). */
  const block = (
    items: Item[],
    measure: () => BoundsRect,
    at?: { x: number; y: number },
  ): Block => {
    const m = measure();
    const o = at ?? { x: m.x + m.w / 2, y: m.y + m.h / 2 };
    return {
      items,
      local: items.map((i) => ({ x: i.x - o.x, y: i.y - o.y })),
      l: o.x - m.x,
      r: m.x + m.w - o.x,
      t: o.y - m.y,
      b: m.y + m.h - o.y,
      measure,
    };
  };

  /** Nodes (and anchors with them) arranged as one block. `inZones`: with
   * the room every member of a zone has in the zone's box at the least;
   * `fixed`: as they stand, only pushed off each other. */
  const cluster = (items: Item[], inZones = false, fixed = false): Block => {
    const nodes = nodesIn(items);
    if (fixed) opts.separate(nodes);
    else if (nodes.length > 1) opts.arrange(nodes);
    carryAnchors(items);
    return block(items, () => (inZones ? memberBox : itemsBox)(items));
  };

  /** Loose items at one level: each its own block when blocks are ranked. */
  const looseBlocks = (items: Item[]): Block[] => {
    if (!items.length) return [];
    if (!opts.ranked) return [cluster(items)];
    const nodes = nodesIn(items);
    if (!nodes.length) return [cluster(items)];
    const anchors = items.filter((i) => !nodeById.has(i.id));
    const own = new Map<Item, Item[]>(nodes.map((n) => [n, [n]]));
    for (const a of anchors) {
      const from = start.get(a.id)!;
      const near = nodes.reduce((p, n) => {
        const d = (m: NodeConfig): number => {
          const s = start.get(m.id)!;
          return (s.x - from.x) ** 2 + (s.y - from.y) ** 2;
        };
        return d(n) < d(p) ? n : p;
      });
      own.get(near)!.push(a);
    }
    own.forEach(carryAnchors);
    return nodes.map((n) => {
      const mine = own.get(n)!;
      return block(mine, () => itemsBox(mine), n);
    });
  };

  /** One zone with everything in it. */
  const zoneBlock = (z: ZoneConfig): Block => {
    const items = [...membersOf.get(z.id)!].map((id) => itemById.get(id)!);
    const inner = (childrenOf.get(z.id) ?? []).filter(
      (c) => membersOf.get(c.id)!.size,
    );
    if (z.backdrop) {
      // Places on a map mean something: keep them, only clear overlaps.
      opts.separate(nodesIn(items));
      carryAnchors(items);
    } else if (inner.length) {
      const taken = new Set(inner.flatMap((c) => [...membersOf.get(c.id)!]));
      const blocks = [
        ...zoneBlocks(inner),
        ...looseBlocks(items.filter((i) => !taken.has(i.id))),
      ];
      const area = blocks.reduce(
        (sum, b) => sum + (b.l + b.r + gap) * (b.t + b.b + gap),
        0,
      );
      const w = Math.sqrt(area * (frame.w / frame.h));
      place(page, blocks, { x: 0, y: 0, w, h: area / w }, [], opts);
    } else {
      const nodes = nodesIn(items);
      if (nodes.length > 1) opts.arrange(nodes);
      carryAnchors(items);
    }
    return block(items, () => treeBox(z));
  };

  /**
   * Where the part of a zone that is off a map goes: the side of the map, and
   * how far off its middle, level with the nodes the zone has on it. That is
   * the side where its box reaches over the fewest other nodes of the map and
   * crosses the fewest zones that have their place (`taken`).
   */
  const laneOffMap = (
    z: ZoneConfig,
    map: Part,
    parts: Part[],
    blocks: ReadonlyMap<Part, Block>,
    taken: readonly Lane[],
  ): Lane => {
    const mine = membersOf.get(z.id)!;
    const pad = zonePadding(z);
    const on = map.items.filter((i) => mine.has(i.id));
    const others = map.items
      .filter((i) => !mine.has(i.id))
      .map((i) => itemsBox([i]));
    const shared = memberBox(on);
    const cx = shared.x + shared.w / 2;
    const cy = shared.y + shared.h / 2;
    const half = (side: 'l' | 'r' | 't' | 'b'): number =>
      Math.max(...parts.map((p) => blocks.get(p)![side]));
    const m = blocks.get(map)!;
    // The zone's box: round its nodes on the map, and on past the map's edge.
    const box = (side: Side): BoundsRect => {
      const x0 = Math.min(shared.x, cx - half('l'));
      const x1 = Math.max(shared.x + shared.w, cx + half('r'));
      const y0 = Math.min(shared.y, cy - half('t'));
      const y1 = Math.max(shared.y + shared.h, cy + half('b'));
      const across = side === 'left' || side === 'right';
      const l = (across ? shared.x : x0) - pad.paddingLeft;
      const r = (across ? shared.x + shared.w : x1) + pad.paddingRight;
      const t = (across ? y0 : shared.y) - pad.paddingTop;
      const b = (across ? y1 : shared.y + shared.h) + pad.paddingBottom;
      const far = 1e6;
      return {
        x: side === 'left' ? l - far : l,
        y: side === 'up' ? t - far : t,
        w: r - l + (across ? far : 0),
        h: b - t + (across ? 0 : far),
      };
    };
    const lane = (side: Side, level: number, way: number) => {
      const own = box(side);
      const crossed = taken.filter(
        (o) =>
          rectsOverlap(own, o.box) &&
          // Zones that share a node meet there wherever they go.
          (o.side === side ||
            ![...membersOf.get(o.zone.id)!].some((id) => mine.has(id))),
      );
      const cost =
        others.filter((o) => rectsOverlap(own, o)).length + crossed.length;
      return { zone: z, parts, side, level, box: own, cost, way };
    };
    return [
      lane('left', cy, shared.x + m.l),
      lane('right', cy, m.r - shared.x - shared.w),
      lane('down', cx, m.b - shared.y - shared.h),
      lane('up', cx, shared.y + m.t),
    ].reduce((a, b) =>
      b.cost < a.cost || (b.cost === a.cost && b.way < a.way) ? b : a,
    );
  };

  /**
   * Zones that share nodes: every set of nodes held by the same zones is one
   * part, and the parts stand in a row in which each zone's are next to each
   * other. Where three or four zones share a node no row does that (a firewall
   * between inside, outside and DMZ), so they go to its four sides instead.
   * What stands on a map cannot go in a row either: the rest goes round it.
   */
  const sharedBlock = (group: ZoneConfig[]): Block => {
    const all: ZoneConfig[] = [];
    const add = (z: ZoneConfig): void => {
      if (all.includes(z)) return;
      all.push(z);
      for (const c of childrenOf.get(z.id) ?? []) add(c);
    };
    group.forEach(add);
    // What stands on a map stays as it stands, as one part.
    const onMap = new Set(
      all.filter((z) => z.backdrop).flatMap((z) => [...membersOf.get(z.id)!]),
    );
    const parts = new Map<string, Part>();
    for (const id of new Set(group.flatMap((z) => [...membersOf.get(z.id)!]))) {
      const zones = all.filter((z) => membersOf.get(z.id)!.has(id));
      const fixed = onMap.has(id);
      const key = fixed ? '' : zones.map((z) => z.id).join('\n');
      const part = parts.get(key) ?? { zones: new Set(), items: [], fixed };
      for (const z of zones) part.zones.add(z);
      part.items.push(itemById.get(id)!);
      parts.set(key, part);
    }
    const topsOf = (p: Part): number[] =>
      group.flatMap((z, i) => (p.zones.has(z) ? [i] : []));
    const middle = (p: Part): number => {
      const tops = topsOf(p);
      return tops.reduce((s, i) => s + i, 0) / tops.length;
    };
    const row = inOrder(
      [...parts.values()].sort(
        (a, b) => middle(a) - middle(b) || a.zones.size - b.zones.size,
      ),
    );
    const blocks = new Map(
      row.map((p) => [p, cluster(p.items, true, p.fixed)]),
    );
    const items = row.flatMap((p) => p.items);
    const done = (): Block => block(items, () => union(group.map(treeBox)));

    /** Stand parts one after another, away from what is there `before` them:
     * clear of the padding of every zone that ends or begins in between.
     * Returns where each of them ends. */
    const line = (
      before: readonly Placed[],
      parts: readonly Part[],
      side: Side,
      level = 0,
    ): Placed[] => {
      const across = side === 'left' || side === 'right';
      const back = side === 'left' || side === 'up';
      const placed: Placed[] = [];
      for (const part of parts) {
        const b = blocks.get(part)!;
        const [near, far] = across ? [b.l, b.r] : [b.t, b.b];
        let from = -Infinity;
        for (const those of [before, placed])
          for (const o of those)
            from = Math.max(
              from,
              o.end + gap + paddingBetween(o.part, part, across),
            );
        const c = back ? -(from + far) : from + near;
        put(b, across ? c : level, across ? level : c);
        placed.push({ part, end: from + near + far });
      }
      return placed;
    };

    const map = row.find((p) => p.fixed);
    const hub =
      map ??
      row.reduce((h, p) => (topsOf(p).length > topsOf(h).length ? p : h));
    if (
      !map &&
      (!misplaced(row) || group.length > 4 || topsOf(hub).length < 3)
    ) {
      const first = blocks.get(row[0]!)!;
      put(first, 0, 0);
      line([{ part: row[0]!, end: first.r }], row.slice(1), 'right');
      return done();
    }
    put(blocks.get(hub)!, 0, 0);
    // The zones round the hub go to its sides, the largest ones first.
    const lanes: Lane[] = [];
    const sides: Side[] = ['left', 'right', 'down', 'up'];
    for (const { zone, parts } of armsOf(hub, row, group))
      lanes.push(
        map
          ? laneOffMap(zone, map, parts, blocks, lanes)
          : {
              zone,
              parts,
              side: sides[lanes.length % 4]!,
              level: 0,
              box: { x: 0, y: 0, w: 0, h: 0 },
            },
      );
    // Every zone's box goes round the hub, so what stands beside it has to be
    // clear of the widest thing above or below, and the other way round.
    const reach = (over: readonly Side[], to: 'l' | 'r' | 't' | 'b'): number =>
      Math.max(
        blocks.get(hub)![to],
        ...lanes
          .filter((lane) => over.includes(lane.side))
          .flatMap(({ level, parts }) =>
            parts.map(
              (p) =>
                blocks.get(p)![to] +
                (to === 'l' || to === 't' ? -level : level),
            ),
          ),
      );
    const edges = {
      left: reach(['down', 'up'], 'l'),
      right: reach(['down', 'up'], 'r'),
      down: reach(['left', 'right'], 'b'),
      up: reach(['left', 'right'], 't'),
    };
    const lines: Placed[][] = [];
    lanes.forEach(({ parts, side, level, box }) => {
      // Side by side where there is room, else behind the ones in the way.
      const inTheWay = lines.filter(
        (_, k) => lanes[k]!.side === side && rectsOverlap(lanes[k]!.box, box),
      );
      const before = [{ part: hub, end: edges[side] }, ...inTheWay.flat()];
      lines.push(line(before, parts, side, level));
    });
    return done();
  };

  /** The blocks for sibling zones: one each, or one for those that overlap. */
  function zoneBlocks(siblings: readonly ZoneConfig[]): Block[] {
    const groups: ZoneConfig[][] = [];
    for (const z of siblings) {
      const mine = membersOf.get(z.id)!;
      if (!mine.size) continue;
      const joined = groups.filter((g) =>
        g.some((o) => [...membersOf.get(o.id)!].some((id) => mine.has(id))),
      );
      for (const g of joined) groups.splice(groups.indexOf(g), 1);
      groups.push([...joined.flat(), z]);
    }
    return groups.map((g) =>
      g.length > 1 ? sharedBlock(g) : zoneBlock(g[0]!),
    );
  }

  const zoned = new Set([...membersOf.values()].flatMap((m) => [...m]));
  const blocks = [
    ...zoneBlocks(childrenOf.get(undefined) ?? []),
    // A locked node on its own is only something to stay clear of.
    ...looseBlocks(page.nodes.filter((n) => !zoned.has(n.id) && !isLocked(n))),
  ];

  const obstacles = page.nodes
    .filter((n) => !zoned.has(n.id) && isLocked(n))
    .map(nodeFootprint);
  const movable: Block[] = [];
  for (const b of blocks) {
    const nodes = nodesIn(b.items);
    const held = nodes.filter(isLocked);
    if (!held.length) {
      movable.push(b);
      continue;
    }
    // The block goes where its locked node is; further ones pull it out of
    // shape, and the others make room for them.
    const at = b.local[b.items.indexOf(held[0]!)]!;
    const s = start.get(held[0]!.id)!;
    put(b, s.x - at.x, s.y - at.y);
    if (held.length > 1) {
      for (const n of held) Object.assign(n, start.get(n.id)!);
      opts.separate(nodes);
    }
    obstacles.push(b.measure());
  }
  place(page, movable, frame, obstacles, opts);

  return new Set([...zoned].filter((id) => !nodeById.has(id)));
}

type Side = 'left' | 'right' | 'up' | 'down';

/** Nodes (and anchors) that belong to exactly the same zones, or all that
 * stand on a map (`fixed`), which keep their places. */
interface Part {
  zones: Set<ZoneConfig>;
  items: Item[];
  fixed: boolean;
}

/** A part in a line, and how far from the line's start it ends. */
interface Placed {
  part: Part;
  end: number;
}

/** Parts that stand in a line from a hub, away from it. */
interface Lane {
  /** The zone that joins them to the hub. */
  zone: ZoneConfig;
  parts: Part[];
  side: Side;
  /** How far off the middle of the hub the line is. */
  level: number;
  /** About what the zone's box takes up, without an end to its side. */
  box: BoundsRect;
}

/**
 * The parts round a hub, by the zone that joins them to it. One held by a zone
 * that is not on the hub itself goes with the others of that zone: on another
 * side, the zone would reach over the hub.
 */
function armsOf(
  hub: Part,
  row: readonly Part[],
  group: readonly ZoneConfig[],
): { zone: ZoneConfig; parts: Part[] }[] {
  const arms: { zone?: ZoneConfig; far: Set<ZoneConfig>; parts: Part[] }[] = [];
  for (const p of row) {
    if (p === hub) continue;
    const held = group.filter((z) => p.zones.has(z));
    const zone = held.find((z) => hub.zones.has(z));
    const far = held.filter((z) => !hub.zones.has(z));
    const same = arms.filter(
      (a) => (zone && a.zone === zone) || far.some((z) => a.far.has(z)),
    );
    for (const a of same) arms.splice(arms.indexOf(a), 1);
    arms.push({
      zone: same.find((a) => a.zone)?.zone ?? zone,
      far: new Set([...same.flatMap((a) => [...a.far]), ...far]),
      parts: [...same.flatMap((a) => a.parts), p],
    });
  }
  const size = (a: { parts: Part[] }): number =>
    a.parts.reduce((s, p) => s + p.items.length, 0);
  return arms
    .map(({ zone, parts }) => ({
      zone: zone!,
      parts: inOrder([hub, ...parts], 1).slice(1),
    }))
    .sort((a, b) => size(b) - size(a));
}

/** How often a zone would reach over a part that is not its own. */
function misplaced(row: readonly Part[]): number {
  let n = 0;
  for (const z of new Set(row.flatMap((p) => [...p.zones]))) {
    const held = row.map((p) => p.zones.has(z));
    n += held
      .slice(held.indexOf(true), held.lastIndexOf(true))
      .filter((h) => !h).length;
  }
  return n;
}

/** The parts in an order that keeps those of each zone next to each other, as
 * far as there is one; the first `fixed` stay where they are. */
function inOrder(parts: readonly Part[], fixed = 0): Part[] {
  let row = [...parts];
  let faults = misplaced(row);
  for (let better = true; better && faults; ) {
    better = false;
    for (let i = fixed; i < row.length && !better; i++)
      for (let j = fixed; j < row.length && !better; j++) {
        const next = row.filter((_, k) => k !== i);
        next.splice(j, 0, row[i]!);
        const n = misplaced(next);
        if (n < faults) {
          row = next;
          faults = n;
          better = true;
        }
      }
  }
  return row;
}

/** The padding of the zones whose border runs between two parts. */
function paddingBetween(a: Part, b: Part, across: boolean): number {
  // Runs for every two parts of a line: look at their own zones only.
  const widest = (from: Part, to: Part): number => {
    let most = 0;
    for (const z of from.zones) {
      if (to.zones.has(z)) continue;
      const p = zonePadding(z);
      most = across
        ? Math.max(most, p.paddingLeft, p.paddingRight)
        : Math.max(most, p.paddingTop, p.paddingBottom);
    }
    return most;
  };
  return widest(a, b) + widest(b, a);
}

/** Put a block's origin at a point. */
function put(b: Block, x: number, y: number): void {
  b.items.forEach((item, i) => {
    item.x = x + b.local[i]!.x;
    item.y = y + b.local[i]!.y;
  });
}

/**
 * The blocks in ranks, by the links between them: whatever is linked to comes
 * after what links to it. Links both ways count by the majority, and a loop
 * is cut where it closes.
 */
function ranksOf(page: Page, blocks: readonly Block[]): Block[][] {
  const at = new Map<string, number>();
  blocks.forEach((b, i) => b.items.forEach((item) => at.set(item.id, i)));
  const net = new Map<string, number>();
  for (const l of page.links) {
    const a = at.get(l.from);
    const b = at.get(l.to);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? `${a} ${b}` : `${b} ${a}`;
    net.set(key, (net.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  const next: number[][] = blocks.map(() => []);
  for (const [key, n] of net) {
    const [a, b] = key.split(' ').map(Number) as [number, number];
    if (n >= 0) next[a]!.push(b);
    else next[b]!.push(a);
  }
  // Depth first without recursion: `order` ends up with every block after
  // all it leads to, links that close a loop left out.
  const state = blocks.map(() => 0);
  const order: number[] = [];
  const forward: number[][] = blocks.map(() => []);
  for (let root = 0; root < blocks.length; root++) {
    if (state[root]) continue;
    const stack = [{ i: root, k: 0 }];
    state[root] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const to = next[top.i]![top.k++];
      if (to === undefined) {
        state[top.i] = 2;
        order.push(top.i);
        stack.pop();
      } else if (state[to] !== 1) {
        forward[top.i]!.push(to);
        if (state[to] === 0) {
          state[to] = 1;
          stack.push({ i: to, k: 0 });
        }
      }
    }
  }
  const rank = blocks.map(() => 0);
  for (const i of order.reverse())
    for (const to of forward[i]!) rank[to] = Math.max(rank[to]!, rank[i]! + 1);
  const out: Block[][] = [];
  blocks.forEach((b, i) => (out[rank[i]!] ??= []).push(b));
  return out.filter(Boolean);
}

/**
 * Place blocks in rows inside `frame`, centred, none touching another or an
 * obstacle. Rows are as wide as the frame, or wider in step with its shape
 * when the blocks do not fit.
 */
function place(
  page: Page,
  blocks: readonly Block[],
  frame: BoundsRect,
  obstacles: readonly BoundsRect[],
  opts: ZoneLayoutOptions,
): void {
  if (!blocks.length) return;
  const { gap } = opts;
  const ranks = opts.ranked ? ranksOf(page, blocks) : [[...blocks]];
  // Left to right is the same work with the axes swapped.
  const flip = opts.ranked && opts.direction === 'LR';
  const turn = (r: BoundsRect): BoundsRect =>
    flip ? { x: r.y, y: r.x, w: r.h, h: r.w } : r;
  const f = turn(frame);
  const walls = obstacles.map(turn);
  const ext = (b: Block): { l: number; r: number; t: number; b: number } =>
    flip ? { l: b.t, r: b.b, t: b.l, b: b.r } : b;
  const rowW = (row: readonly Block[]): number =>
    row.reduce((w, b) => w + ext(b).l + ext(b).r + gap, -gap);
  const rise = (row: readonly Block[]): number =>
    Math.max(...row.map((b) => ext(b).t));
  const fall = (row: readonly Block[]): number =>
    Math.max(...row.map((b) => ext(b).b));

  const rowsAt = (width: number): Block[][] =>
    ranks.flatMap((rank) => {
      const rows: Block[][] = [];
      let w = Infinity;
      for (const b of rank) {
        const bw = ext(b).l + ext(b).r + gap;
        if (w + bw - gap > width) {
          rows.push([b]);
          w = bw;
        } else {
          rows[rows.length - 1]!.push(b);
          w += bw;
        }
      }
      return rows;
    });

  // Port pills sit on the side a link leaves by, so what a block takes up can
  // change once it is in place: measure again, and make room if it grew.
  for (let round = 0; round < 4; round++) {
    let rows = rowsAt(f.w);
    let size = Infinity;
    for (let k = 0; k <= 40; k++) {
      const tryRows = rowsAt(f.w * (1 + k / 10));
      const w = Math.max(...tryRows.map(rowW));
      const h = tryRows.reduce((s, r) => s + rise(r) + fall(r) + gap, -gap);
      const grown = Math.max(1, w / f.w, h / f.h);
      if (grown < size - 1e-6) {
        size = grown;
        rows = tryRows;
      }
      if (size === 1) break;
    }
    const widest = Math.max(f.w, ...rows.map(rowW));
    const height = rows.reduce((s, r) => s + rise(r) + fall(r) + gap, -gap);
    let y = f.y + Math.max(0, (f.h - height) / 2);
    for (const row of rows) {
      const line = y + rise(row);
      const lay = (from: number): { at: number[]; clear: boolean } => {
        let x = from;
        let clear = true;
        const at = row.map((b) => {
          const e = ext(b);
          for (;;) {
            const wall = walls.find(
              (o) =>
                x < o.x + o.w + gap &&
                o.x < x + e.l + e.r + gap &&
                line - e.t < o.y + o.h + gap &&
                o.y < line + e.b + gap,
            );
            if (!wall) break;
            clear = false;
            x = wall.x + wall.w + gap;
          }
          const origin = x + e.l;
          x += e.l + e.r + gap;
          return origin;
        });
        return { at, clear };
      };
      const centred = lay(f.x + (widest - rowW(row)) / 2);
      const { at } = centred.clear ? centred : lay(f.x);
      row.forEach((b, i) =>
        flip ? put(b, line, at[i]!) : put(b, at[i]!, line),
      );
      y = line + fall(row) + gap;
    }

    let grew = false;
    for (const b of blocks) {
      const m = b.measure();
      const o = {
        x: b.items[0]!.x - b.local[0]!.x,
        y: b.items[0]!.y - b.local[0]!.y,
      };
      const now = {
        l: o.x - m.x,
        r: m.x + m.w - o.x,
        t: o.y - m.y,
        b: m.y + m.h - o.y,
      };
      for (const side of ['l', 'r', 't', 'b'] as const)
        if (now[side] > b[side] + 0.5) {
          b[side] = now[side];
          grew = true;
        }
    }
    if (!grew) return;
  }
}
