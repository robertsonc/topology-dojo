/**
 * Collapsed zones (proposal 0018): the page as it is drawn.
 *
 * A zone with `collapsed: true` is drawn as a card — its label, its
 * sub-label and what it holds — in place of everything inside it. This
 * module is the one place that says what that means for a page:
 *
 * - each node is drawn as the OUTERMOST collapsed zone that holds it, or as
 *   itself when no zone around it is collapsed;
 * - a link with both ends in the same card is not drawn; a link with a card
 *   at either end joins every other link between the same two ends, as one
 *   merged line;
 * - a zone inside a collapsed zone is not drawn, and keeps its own
 *   `collapsed` as it was;
 * - a flow path through a hidden node and a policy marker on one are not
 *   drawn.
 *
 * The result is an ordinary page, so the engine and every TypeScript mirror
 * (zone boxes, link attachment, footprints) draw and measure it with the
 * code they have: a card is a stand-in `shape:rectangle` node of the card's
 * size at the centre of the zone's fully expanded frame, and it is a member
 * of the zone around it, which therefore shrinks around what is left. The
 * card's own art and the counters of the merged lines are an overlay
 * (`zoneCardsSVG`), drawn over the stand-ins.
 *
 * A page with no collapsed zone comes back as the same object, so nothing
 * about an existing document's render changes.
 */
import type { Page } from '../pages/model.js';
import type {
  LinkConfig,
  NodeConfig,
  ZoneConfig,
} from '../vendor/topology-ds.js';
import type { BoundsRect } from '../api/geometry.js';
import { drawnLinkColor, type LinkStyleDef } from '../api/link-styles.js';
import { createAttachContext, engineHitBoxes } from './link-attach.js';
import type { CustomNodeSpec } from '../nodes/spec.js';
import { zoneBox } from './zone-box.js';

/** The id of the stand-in node of a collapsed zone. */
export const cardNodeId = (zoneId: string): string => `zone-card--${zoneId}`;

/** The colour a zone without one is drawn in (the engine's default). */
export const ZONE_COLOR = '#7d8a92';
/** The colour of a merged line whose links are not all of one kind. */
export const MIXED_LINE_COLOR = '#b1b9be';

/** Card metrics. Text is the diagram's fixed-width face: 0.6em a character. */
export const ZONE_CARD = {
  height: 72,
  minWidth: 96,
  maxWidth: 260,
  /** Left and right of the widest line of text. */
  padX: 22,
  labelSize: 12,
  labelSpacing: 1.6,
  sublabelSize: 8,
  holdsSize: 8,
  /** Characters a label and a sub-label are cut to, the ellipsis included. */
  labelMax: 26,
  sublabelMax: 44,
  /** The chevron's box, in from the card's top-right corner: the corner a
   * frame's chevron is in too (`zoneChevronRect`). */
  chevron: { x: 6, y: 6, size: 13 },
} as const;

/** A collapsed zone as it is drawn. */
export interface ZoneCard {
  zoneId: string;
  /** The stand-in node the engine draws links to. */
  nodeId: string;
  /** The card, centred on the zone's fully expanded frame. */
  rect: BoundsRect;
  label: string;
  sublabel: string;
  color: string;
  /** Zones inside, at every depth. */
  zones: number;
  /** Nodes inside, at every depth. */
  nodes: number;
  /** "2 zones, 12 nodes". */
  holds: string;
}

/** The line drawn for every link between the same two ends, one a card. */
export interface MergedLine {
  id: string;
  /** Ends as drawn: a stand-in node, a node or an anchor. */
  from: string;
  to: string;
  /** The links it stands for, in document order. */
  linkIds: string[];
  /** One link of each kind (type, colour and style) among them. */
  kinds: LinkConfig[];
  /** The collapsed zones at its ends: what a click on it opens. */
  zoneIds: string[];
}

export interface CollapsedView {
  /** The page as drawn. The page given, when nothing is collapsed. */
  page: Page;
  cards: ZoneCard[];
  merged: MergedLine[];
  /** Hidden node (or member anchor) id → the zone whose card it is drawn as. */
  cardOf: ReadonlyMap<string, string>;
  /**
   * Links not drawn as themselves (inside a card, or in a merged line) → the
   * zone whose card stands for them: the one at the `from` end, when both
   * ends are cards.
   */
  hiddenLinks: ReadonlyMap<string, string>;
  /** Zones not drawn because a zone around them is collapsed → that zone. */
  hiddenZones: ReadonlyMap<string, string>;
}

/**
 * The collapsed zone whose card stands for an element that is not drawn
 * itself: a node or an anchor inside it, a link with an end inside it, a
 * zone inside it. Null when collapsing hides nothing of the element.
 */
export function cardZoneOf(
  view: CollapsedView,
  kind: 'node' | 'anchor' | 'link' | 'zone',
  id: string,
): string | null {
  const from =
    kind === 'link'
      ? view.hiddenLinks
      : kind === 'zone'
        ? view.hiddenZones
        : view.cardOf;
  return from.get(id) ?? null;
}

/** Whether any zone of a page is collapsed. */
export function hasCollapsedZone(page: {
  zones?: readonly ZoneConfig[];
}): boolean {
  return (page.zones ?? []).some((z) => z.collapsed === true);
}

/** A zone and the zones around it, outermost first (cycle-safe). */
function zoneChain(
  byId: ReadonlyMap<string, ZoneConfig>,
  zoneId: string,
): ZoneConfig[] {
  const chain: ZoneConfig[] = [];
  const seen = new Set<string>();
  for (let z = byId.get(zoneId); z && !seen.has(z.id); ) {
    seen.add(z.id);
    chain.unshift(z);
    z = z.parentZone ? byId.get(z.parentZone) : undefined;
  }
  return chain;
}

const plural = (n: number, one: string): string =>
  `${n} ${one}${n === 1 ? '' : 's'}`;

/** What a collapsed zone says it holds: "5 nodes", "2 zones, 12 nodes". */
export function zoneHolds(zones: number, nodes: number): string {
  return (zones ? `${plural(zones, 'zone')}, ` : '') + plural(nodes, 'node');
}

const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** A card's width for its three lines of text. */
export function cardWidth(
  label: string,
  sublabel: string,
  holds: string,
): number {
  const c = ZONE_CARD;
  const text = Math.max(
    label.length * (c.labelSize * 0.6 + c.labelSpacing),
    sublabel.length * c.sublabelSize * 0.6,
    // The count sits in a pill, padded 8 each side.
    holds.length * c.holdsSize * 0.6 + 16,
  );
  return Math.round(
    Math.max(c.minWidth, Math.min(c.maxWidth, text + c.padX * 2)),
  );
}

/** The view of a page with nothing collapsed: the page itself. */
const unchanged = (page: Page): CollapsedView => ({
  page,
  cards: [],
  merged: [],
  cardOf: new Map(),
  hiddenLinks: new Map(),
  hiddenZones: new Map(),
});

/**
 * The page as drawn with its collapsed zones applied, and what was done to
 * get there. Give it the page the layers leave (`layerPage`): a zone on a
 * hidden layer is not there to collapse anything.
 */
export function collapsedView(page: Page): CollapsedView {
  if (!hasCollapsedZone(page)) return unchanged(page);
  const zones = page.zones ?? [];
  const byId = new Map(zones.map((z) => [z.id, z]));
  const nodeIds = new Set(page.nodes.map((n) => n.id));
  const anchorIds = new Set((page.anchors ?? []).map((a) => a.id));

  // How each zone shows: as a card, as a frame, or not at all.
  const cardZones: ZoneConfig[] = [];
  const hiddenZones = new Map<string, string>();
  /** zone id → the collapsed zone it is drawn as (itself, for a card). */
  const zoneCard = new Map<string, string>();
  for (const z of zones) {
    const outer = zoneChain(byId, z.id).find((a) => a.collapsed === true);
    if (!outer) continue;
    zoneCard.set(z.id, outer.id);
    if (outer.id === z.id) cardZones.push(z);
    else hiddenZones.set(z.id, outer.id);
  }

  // Cards: one per collapsed zone that shows and has something to stand for.
  const cards: ZoneCard[] = [];
  const cardById = new Map<string, ZoneCard>();
  for (const z of cardZones) {
    const frame = zoneBox(page, z);
    const nodeId = cardNodeId(z.id);
    if (!frame || nodeIds.has(nodeId)) {
      zoneCard.delete(z.id);
      continue;
    }
    const inside = zones.filter((o) => zoneCard.get(o.id) === z.id);
    const members = new Set(
      inside.flatMap((o) => o.nodes ?? []).filter((id) => nodeIds.has(id)),
    );
    const label = cut(z.label || z.id, ZONE_CARD.labelMax);
    const sublabel = cut(
      z.sublabel || z.description || '',
      ZONE_CARD.sublabelMax,
    );
    const holds = zoneHolds(inside.length - 1, members.size);
    const w = cardWidth(label, sublabel, holds);
    const h = ZONE_CARD.height;
    const card: ZoneCard = {
      zoneId: z.id,
      nodeId,
      rect: {
        x: Math.round(frame.x + frame.w / 2 - w / 2),
        y: Math.round(frame.y + frame.h / 2 - h / 2),
        w,
        h,
      },
      label,
      sublabel,
      color: z.color || ZONE_COLOR,
      zones: inside.length - 1,
      nodes: members.size,
      holds,
    };
    cards.push(card);
    cardById.set(z.id, card);
  }
  // A zone that lost its card (no frame to centre it on) hides nothing.
  for (const [id, outer] of zoneCard)
    if (!cardById.has(outer)) {
      zoneCard.delete(id);
      hiddenZones.delete(id);
    }
  if (!cards.length) return unchanged(page);

  // Hidden: the members of every zone drawn as a card, anchors among them.
  const cardOf = new Map<string, string>();
  for (const z of zones) {
    const outer = zoneCard.get(z.id);
    if (!outer) continue;
    for (const id of z.nodes ?? [])
      if ((nodeIds.has(id) || anchorIds.has(id)) && !cardOf.has(id))
        cardOf.set(id, outer);
  }
  const drawnAs = (id: string): string => {
    const zone = cardOf.get(id);
    return zone ? cardNodeId(zone) : id;
  };

  // Links: unchanged, gone (inside one card), or merged per pair of ends.
  const hiddenLinks = new Map<string, string>();
  const merged: MergedLine[] = [];
  const mergedByKey = new Map<string, MergedLine>();
  const kindsSeen = new Map<string, Set<string>>();
  const links: LinkConfig[] = [];
  for (const l of page.links) {
    const from = drawnAs(l.from);
    const to = drawnAs(l.to);
    if (from === l.from && to === l.to) {
      links.push(l);
      continue;
    }
    hiddenLinks.set(l.id, (cardOf.get(l.from) ?? cardOf.get(l.to))!);
    if (from === to) continue;
    const key = from < to ? `${from}--${to}` : `${to}--${from}`;
    let line = mergedByKey.get(key);
    if (!line) {
      line = {
        id: `merged--${key}`,
        from,
        to,
        linkIds: [],
        kinds: [],
        zoneIds: [cardOf.get(l.from), cardOf.get(l.to)].filter(
          (z): z is string => z !== undefined,
        ),
      };
      mergedByKey.set(key, line);
      kindsSeen.set(key, new Set());
      merged.push(line);
    }
    line.linkIds.push(l.id);
    const kind = `${l.type}|${l.color ?? ''}|${l.style ?? ''}`;
    const seen = kindsSeen.get(key)!;
    if (!seen.has(kind)) {
      seen.add(kind);
      line.kinds.push(l);
    }
  }
  for (const line of merged) links.push(mergedLink(line));

  // Nodes: what shows, then the stand-ins (drawn over the lines into them).
  const nodes: NodeConfig[] = page.nodes.filter((n) => !cardOf.has(n.id));
  for (const card of cards) {
    const zone = byId.get(card.zoneId)!;
    nodes.push({
      id: card.nodeId,
      type: 'shape:rectangle',
      x: card.rect.x + card.rect.w / 2,
      y: card.rect.y + card.rect.h / 2,
      shapeWidth: card.rect.w,
      shapeHeight: card.rect.h,
      color: card.color,
      // Only its size matters: the card's art is the overlay's.
      opacity: 0,
      ...(zone.layer !== undefined ? { layer: zone.layer } : {}),
    });
  }

  // Zones: the frames that show, round what is left and the cards inside.
  const cardsIn = new Map<string, string[]>();
  for (const card of cards) {
    const parent = byId.get(card.zoneId)!.parentZone;
    if (parent && byId.has(parent))
      cardsIn.set(parent, [...(cardsIn.get(parent) ?? []), card.nodeId]);
  }
  const shownZones: ZoneConfig[] = zones
    .filter((z) => !zoneCard.has(z.id))
    .map((z) => ({
      ...z,
      nodes: [
        ...(z.nodes ?? []).filter((id) => !cardOf.has(id)),
        ...(cardsIn.get(z.id) ?? []),
      ],
    }));

  return {
    page: {
      ...page,
      nodes,
      links,
      anchors: (page.anchors ?? []).filter((a) => !cardOf.has(a.id)),
      zones: shownZones,
      flowPaths: (page.flowPaths ?? []).filter(
        (f) => !(f.waypoints ?? []).some((id) => cardOf.has(id)),
      ),
      policyMarkers: (page.policyMarkers ?? []).filter(
        (m) => !cardOf.has(m.nodeId),
      ),
    },
    cards,
    merged,
    cardOf,
    hiddenLinks,
    hiddenZones,
  };
}

/** The link the engine draws for a merged line. */
function mergedLink(line: MergedLine): LinkConfig {
  const first = line.kinds[0]!;
  // One kind: drawn as that kind. Several: a plain line in a neutral colour.
  if (line.kinds.length === 1) {
    const keep: Partial<LinkConfig> = {};
    for (const k of ['color', 'style', 'dashed', 'strokeWidth', 'layer']) {
      if (first[k] !== undefined) keep[k] = first[k];
    }
    return {
      ...keep,
      id: line.id,
      type: first.type,
      from: line.from,
      to: line.to,
    };
  }
  return {
    id: line.id,
    type: 'line',
    from: line.from,
    to: line.to,
    color: MIXED_LINE_COLOR,
  };
}

/**
 * A message about the page as drawn, with its stand-ins named for what they
 * stand for: the analyzers measure what is drawn (a card takes space, a
 * merged line crosses things), and a reader knows zones and nodes, not
 * `zone-card--east`. A card becomes `"east" (collapsed zone)`, a merged line
 * `"core ↔ east" (merged line)`; the zone id stays quoted, so whatever
 * locates a problem by the ids it quotes finds the zone.
 */
export function nameDrawn(view: CollapsedView, message: string): string {
  if (!view.cards.length) return message;
  const zoneOf = new Map(view.cards.map((c) => [c.nodeId, c.zoneId]));
  const end = (id: string): string => zoneOf.get(id) ?? id;
  let out = message;
  // Merged lines first: their ids hold the ids of the cards they end on.
  for (const line of view.merged)
    out = out
      .split(`"${line.id}"`)
      .join(`"${end(line.from)} ↔ ${end(line.to)}" (merged line)`);
  for (const [nodeId, zoneId] of zoneOf)
    out = out.split(`"${nodeId}"`).join(`"${zoneId}" (collapsed zone)`);
  return out;
}

/**
 * The ids to spotlight on the page as drawn, for a page's `emphasis`: a
 * hidden node counts for its card, a link in a merged line for that line.
 */
export function drawnEmphasis(
  view: CollapsedView,
  emphasis: readonly string[] | undefined,
): string[] | undefined {
  if (!emphasis?.length || !view.cards.length) return emphasis as string[];
  const out = new Set<string>();
  const lineOf = new Map<string, string>();
  for (const line of view.merged)
    for (const id of line.linkIds) lineOf.set(id, line.id);
  for (const id of emphasis) {
    const zone = view.cardOf.get(id);
    out.add(zone ? cardNodeId(zone) : (lineOf.get(id) ?? id));
  }
  return [...out];
}

/* ── overlay art ─────────────────────────────────────────────────── */

// Engine colours, so the light theme's remap (render/theme) takes them.
const CARD_FILL = '#1d1f27';
const CARD_TEXT = '#e6e8e9';
const CHEVRON_INK = '#b1b9be';

const esc = (s: string): string =>
  s.replace(/[<>&"]/g, (c) =>
    c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : '&quot;',
  );
const r1 = (v: number): number => Math.round(v * 10) / 10;

/** A chevron in its box; `open` points down (collapse), else right (expand). */
function chevronSVG(
  x: number,
  y: number,
  color: string,
  open: boolean,
): string {
  const s = ZONE_CARD.chevron.size;
  const d = open ? 'M3.6 5.2l2.9 3l2.9-3' : 'M5.2 3.6l3 2.9l-3 2.9';
  return (
    `<g class="tds-zone-toggle" transform="translate(${r1(x)} ${r1(y)})">` +
    `<rect width="${s}" height="${s}" rx="3.5" fill="${esc(color)}" fill-opacity=".16" stroke="${esc(color)}" stroke-opacity=".7" stroke-width=".8"/>` +
    `<path d="${d}" fill="none" stroke="${CHEVRON_INK}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></g>`
  );
}

function cardSVG(card: ZoneCard): string {
  const { x, y, w, h } = card.rect;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const c = esc(card.color);
  const k = ZONE_CARD;
  const pillW = r1(card.holds.length * k.holdsSize * 0.6 + 16);
  let s = `<g class="tds-zone-card" data-zone-id="${esc(card.zoneId)}">`;
  s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${CARD_FILL}"/>`;
  s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${c}" fill-opacity=".08" stroke="${c}" stroke-opacity=".8" stroke-width="1.1"/>`;
  const chevron = cardChevronRect(card);
  s += chevronSVG(chevron.x, chevron.y, card.color, false);
  s += `<text x="${cx}" y="${r1(cy - 8)}" text-anchor="middle" font-size="${k.labelSize}" font-weight="700" letter-spacing="${k.labelSpacing}" fill="${c}">${esc(card.label)}</text>`;
  if (card.sublabel)
    s += `<text x="${cx}" y="${r1(cy + 4)}" text-anchor="middle" font-size="${k.sublabelSize}" fill="${c}" opacity=".8">${esc(card.sublabel)}</text>`;
  s += `<rect x="${r1(cx - pillW / 2)}" y="${r1(cy + 12)}" width="${pillW}" height="15" rx="7.5" fill="${c}" fill-opacity=".2"/>`;
  s += `<text x="${cx}" y="${r1(cy + 22.6)}" text-anchor="middle" font-size="${k.holdsSize}" font-weight="600" fill="${CARD_TEXT}">${esc(card.holds)}</text>`;
  return s + '</g>';
}

/** The counter of a merged line: "×4", with a dot per kind when mixed. */
export interface LineCounter {
  lineId: string;
  rect: BoundsRect;
  text: string;
  /** The colour of each kind, when there is more than one. */
  dots: string[];
  stroke: string;
}

const COUNTER = { h: 14, charW: 5.3, pad: 5, dot: 6.5, maxDots: 4 } as const;

/** Where the counters of a view's merged lines sit: mid-way along each. */
export function lineCounters(
  view: CollapsedView,
  styles?: readonly LinkStyleDef[],
  customNodes?: CustomNodeSpec[],
): LineCounter[] {
  const lines = view.merged.filter((l) => l.linkIds.length > 1);
  if (!lines.length) return [];
  const attach = createAttachContext(view.page, {
    hitBoxes: engineHitBoxes(customNodes),
  });
  const drawn = new Map(view.page.links.map((l) => [l.id, l]));
  const out: LineCounter[] = [];
  for (const line of lines) {
    const link = drawn.get(line.id);
    const ends = link ? attach.endpoints(link) : null;
    if (!ends) continue;
    const mixed = line.kinds.length > 1;
    const dots = mixed
      ? line.kinds
          .slice(0, COUNTER.maxDots)
          .map((k) => drawnLinkColor(k, styles))
      : [];
    const text = `×${line.linkIds.length}`;
    const w =
      COUNTER.pad * 2 + text.length * COUNTER.charW + dots.length * COUNTER.dot;
    out.push({
      lineId: line.id,
      rect: {
        x: r1((ends.from.x + ends.to.x) / 2 - w / 2),
        y: r1((ends.from.y + ends.to.y) / 2 - COUNTER.h / 2),
        w: r1(w),
        h: COUNTER.h,
      },
      text,
      dots,
      stroke: mixed ? MIXED_LINE_COLOR : drawnLinkColor(line.kinds[0]!, styles),
    });
  }
  return out;
}

function counterSVG(c: LineCounter): string {
  const { x, y, w, h } = c.rect;
  const textW = c.text.length * COUNTER.charW;
  let s = `<g class="tds-line-counter" data-line-id="${esc(c.lineId)}">`;
  s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${CARD_FILL}" stroke="${esc(c.stroke)}" stroke-opacity=".8" stroke-width=".9"/>`;
  s += `<text x="${r1(x + COUNTER.pad)}" y="${r1(y + h / 2 + 3)}" font-size="8.5" font-weight="700" fill="${CARD_TEXT}">${esc(c.text)}</text>`;
  c.dots.forEach((color, i) => {
    s += `<circle cx="${r1(x + COUNTER.pad + textW + 3.5 + i * COUNTER.dot)}" cy="${r1(y + h / 2)}" r="2.3" fill="${esc(color)}"/>`;
  });
  return s + '</g>';
}

/**
 * The overlay for a page's collapsed zones: each card's art over its
 * stand-in, and the counters of the merged lines. '' when nothing is
 * collapsed. `view` is the page's `collapsedView`; `emphasis` the ids the
 * page spotlights (a card or a counter outside them is dimmed like the art
 * beneath it).
 */
export function zoneCardsSVG(
  view: CollapsedView,
  opts: {
    styles?: readonly LinkStyleDef[];
    customNodes?: CustomNodeSpec[];
    emphasis?: readonly string[];
  } = {},
): string {
  if (!view.cards.length) return '';
  const lit = drawnEmphasis(view, opts.emphasis);
  const dim = (id: string, art: string): string =>
    lit?.length && !lit.includes(id) ? `<g opacity=".3">${art}</g>` : art;
  let s = `<g class="tds-zone-cards">`;
  for (const c of lineCounters(view, opts.styles, opts.customNodes))
    s += dim(c.lineId, counterSVG(c));
  for (const card of view.cards) s += dim(card.nodeId, cardSVG(card));
  return s + '</g>';
}

/**
 * The box of the chevron an expanded zone carries: in its title strip, at
 * the end the title leaves free (the engine writes the title from the left
 * edge unless `labelAlign` says otherwise, along the top unless
 * `labelPosition` is 'bottom').
 */
export function zoneChevronRect(
  frame: BoundsRect,
  zone: Pick<ZoneConfig, 'labelAlign' | 'labelPosition'> = {},
): BoundsRect {
  const s = ZONE_CARD.chevron.size;
  const inset = 4;
  return {
    x:
      zone.labelAlign === 'right'
        ? frame.x + inset
        : frame.x + frame.w - inset - s,
    y:
      zone.labelPosition === 'bottom'
        ? frame.y + frame.h - inset - s
        : frame.y + inset,
    w: s,
    h: s,
  };
}

/** The chevron of an expanded zone, for a canvas a reader can click on. */
export function zoneChevronSVG(
  frame: BoundsRect,
  zone: Pick<ZoneConfig, 'labelAlign' | 'labelPosition' | 'color'> = {},
): string {
  const r = zoneChevronRect(frame, zone);
  return chevronSVG(r.x, r.y, zone.color || ZONE_COLOR, true);
}

/**
 * The chevrons of every frame a page draws, each in a
 * `<g data-zone-chevron="<zone id>">`: the part of a collapsible zone that an
 * export leaves out, because there is nothing to click in a picture. `drawn`
 * is the page as drawn (`collapsedView(...).page`).
 */
export function zoneChevronsSVG(drawn: Page): string {
  let s = '';
  for (const zone of drawn.zones ?? []) {
    const frame = zoneBox(drawn, zone);
    if (frame)
      s += `<g data-zone-chevron="${esc(zone.id)}">${zoneChevronSVG(frame, zone)}</g>`;
  }
  return s;
}

/** What a reader clicked on a drawn page: a frame's chevron, a card, or a
 * merged line (by the id it is drawn with). */
export type ZoneClick =
  | { chevron: string }
  | { card: string }
  | { line: string };

/**
 * The zones a click opens or closes, and which way: a chevron or a card
 * toggles its zone (with `inside`, every zone inside it goes the same way),
 * a merged line opens the collapsed zones at its ends. Empty when the click
 * names nothing on the page. `page` is the page the click was made on, as it
 * was shown.
 */
export function zoneClickStates(
  page: Page,
  click: ZoneClick,
  inside = false,
): Map<string, boolean> {
  const out = new Map<string, boolean>();
  if ('line' in click) {
    const line = collapsedView(page).merged.find((m) => m.id === click.line);
    for (const id of line?.zoneIds ?? []) out.set(id, false);
    return out;
  }
  const id = 'chevron' in click ? click.chevron : click.card;
  const zone = page.zones?.find((z) => z.id === id);
  if (!zone) return out;
  const collapsed = zone.collapsed !== true;
  out.set(id, collapsed);
  if (inside)
    for (const inner of zonesInside(page.zones, id)) out.set(inner, collapsed);
  return out;
}

/** The box of a card's own chevron. */
export function cardChevronRect(card: ZoneCard): BoundsRect {
  const k = ZONE_CARD.chevron;
  return {
    x: card.rect.x + card.rect.w - k.x - k.size,
    y: card.rect.y + k.y,
    w: k.size,
    h: k.size,
  };
}

/* ── which zones a command opens and closes ──────────────────────── */

/** The zones inside a zone, at every depth (cycle-safe). */
export function zonesInside(
  zones: readonly ZoneConfig[],
  zoneId: string,
): string[] {
  const out: string[] = [];
  const seen = new Set([zoneId]);
  for (let at = [zoneId]; at.length; ) {
    const next = zones.filter(
      (z) =>
        z.parentZone !== undefined &&
        at.includes(z.parentZone) &&
        !seen.has(z.id),
    );
    for (const z of next) seen.add(z.id);
    out.push(...next.map((z) => z.id));
    at = next.map((z) => z.id);
  }
  return out;
}

/** Expand all opens the zones inside an outer zone that holds this many or
 * fewer, counted once at the outer zone and at every depth. */
export const EXPAND_ALL_INNER_MAX = 3;

/**
 * The zones **Expand all** opens: every outer zone, and the zones inside one
 * that holds `EXPAND_ALL_INNER_MAX` or fewer. The zones inside a fuller one
 * are left as they are.
 */
export function expandAllIds(zones: readonly ZoneConfig[]): string[] {
  const ids = new Set(zones.map((z) => z.id));
  const out: string[] = [];
  for (const z of zones) {
    // Outer: no zone around it (a parent that is not on the page is none).
    if (z.parentZone !== undefined && ids.has(z.parentZone)) continue;
    const inside = zonesInside(zones, z.id);
    out.push(z.id);
    if (inside.length <= EXPAND_ALL_INNER_MAX) out.push(...inside);
  }
  // Zones in a cycle of parents have no outer zone to count from.
  const reached = new Set(out.flatMap((id) => [id, ...zonesInside(zones, id)]));
  for (const z of zones) if (!reached.has(z.id)) out.push(z.id);
  return [...new Set(out)];
}

/**
 * The page with some zones shown collapsed or expanded whatever it says of
 * them, for a view that a reader opens and closes without changing the
 * document (Present, a share link). The page itself when `states` is empty.
 */
export function withZoneStates(
  page: Page,
  states: ReadonlyMap<string, boolean>,
): Page {
  if (!states.size || !page.zones?.some((z) => states.has(z.id))) return page;
  return {
    ...page,
    zones: page.zones.map((z) => {
      const collapsed = states.get(z.id);
      if (collapsed === undefined || collapsed === (z.collapsed === true))
        return z;
      const { collapsed: _was, ...rest } = z;
      return collapsed ? { ...rest, collapsed: true } : rest;
    }),
  };
}
