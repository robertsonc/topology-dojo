/**
 * Pure placement math for on-canvas problem badges (Packet B1).
 *
 * Turns the flat `Problem[]` list the problems panel already renders (see
 * `renderProblems()` in `main.ts`) into a small set of badge placements
 * anchored to the elements they're about — folding every problem that lands
 * on the same element into one badge with a count, so a crowded node doesn't
 * sprout a stack of overlapping glyphs. DOM-free and editor-instance-free:
 * the editor just renders whatever this returns.
 */
import type { Page } from '../pages/model.js';
import type { Problem } from '../api/validate.js';
import { nodeBounds } from '../api/geometry.js';
import { cardZoneOf, collapsedView } from '../render/collapse.js';
import { resolvePos, zoneBounds } from './geometry.js';

export type ProblemElementKind = 'node' | 'link' | 'zone';

/**
 * Maps a problem to the element it's about, or undefined when unlocatable.
 * Callers pass `problemLocate` from `main.ts` (the panel's own click-to-jump
 * lookup) so the badge layer never disagrees with the panel about what a
 * problem refers to.
 */
export type ProblemLocator = (
  problem: Problem,
) => { kind: ProblemElementKind; id: string } | undefined;

export interface BadgePlacement {
  kind: ProblemElementKind;
  id: string;
  /** Worst severity among the problems folded into this badge. */
  level: 'error' | 'warning';
  /** How many distinct problems are folded into this one badge. */
  count: number;
  /** What each of them says, for the badge's tooltip. */
  messages: string[];
  /** Anchor point in page/user-space coordinates (the overlay's own space). */
  x: number;
  y: number;
}

/**
 * `(problems, page, locate) → badge placements` — one badge per element that
 * has at least one locatable problem. Anchor point is the element's AABB
 * top-right corner for nodes/zones, and the from/to midpoint for links
 * (matching `Editor.focusLink`'s own notion of a link's centre — waypoints
 * aren't counted, same as the click-to-locate pan target). Elements missing
 * from `page` (deleted, or living on another page) are silently skipped —
 * badges reflect the current page only, and problems with no locate match
 * don't get a badge (there's nowhere to anchor one).
 *
 * A problem about something behind a collapsed zone's card is counted on the
 * card: the zone never opens by itself, and its badge says how many problems
 * are inside (proposal 0018).
 */
export function computeBadgePlacements(
  problems: Problem[],
  page: Page,
  locate: ProblemLocator,
  textOf: (problem: Problem) => string = (p) => p.message,
): BadgePlacement[] {
  const byElement = new Map<
    string,
    {
      kind: ProblemElementKind;
      id: string;
      level: 'error' | 'warning';
      count: number;
      messages: string[];
    }
  >();
  const view = collapsedView(page);
  for (const p of problems) {
    const at = locate(p);
    if (!at) continue;
    const card = cardZoneOf(view, at.kind, at.id);
    const loc = card === null ? at : { kind: 'zone' as const, id: card };
    const key = `${loc.kind}:${loc.id}`;
    const entry = byElement.get(key);
    if (entry) {
      entry.count++;
      entry.messages.push(textOf(p));
      if (p.level === 'error') entry.level = 'error'; // error always wins
    } else {
      byElement.set(key, {
        kind: loc.kind,
        id: loc.id,
        level: p.level,
        count: 1,
        messages: [textOf(p)],
      });
    }
  }
  const placements: BadgePlacement[] = [];
  for (const entry of byElement.values()) {
    const card =
      entry.kind === 'zone'
        ? view.cards.find((c) => c.zoneId === entry.id)
        : undefined;
    // A card's badge sits on its top-right corner, like a node's; a frame's
    // is measured as it is drawn, round the cards inside it.
    const anchor = card
      ? { x: card.rect.x + card.rect.w, y: card.rect.y }
      : anchorPoint(view.page, entry.kind, entry.id);
    if (!anchor) continue;
    placements.push({ ...entry, ...anchor });
  }
  return placements;
}

/** How far a zone's badge stands off its corner, on each axis. */
const ZONE_BADGE_OFF = 14;

/** The badge's anchor point for one element, or null when it's not on this page. */
function anchorPoint(
  page: Page,
  kind: ProblemElementKind,
  id: string,
): { x: number; y: number } | null {
  if (kind === 'node') {
    const n = page.nodes.find((m) => m.id === id);
    if (!n) return null;
    const b = nodeBounds(n);
    return { x: b.x + b.w, y: b.y }; // top-right corner
  }
  if (kind === 'zone') {
    const z = page.zones.find((m) => m.id === id);
    if (!z) return null;
    const b = zoneBounds(page, z);
    if (!b) return null; // no present members — nothing to frame
    // Off the top-right corner, which is the zone's resize handle.
    return { x: b.x + b.w + ZONE_BADGE_OFF, y: b.y - ZONE_BADGE_OFF };
  }
  const link = page.links.find((m) => m.id === id);
  if (!link) return null;
  const a = resolvePos(page, link.from);
  const b = resolvePos(page, link.to);
  if (!a || !b) return null; // dangling endpoint — validate() already flags it
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
