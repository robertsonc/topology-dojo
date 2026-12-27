/**
 * A page's elements by id. The Problems panel looks up every element that
 * every problem names, on every edit; scanning the page for each one made an
 * arrow-key nudge slow on large diagrams.
 */
import type { Page } from '../pages/model.js';

export type ElementKind = 'node' | 'link' | 'zone';

export interface PageElements {
  /** What an id names: a node before a link before a zone, or undefined. */
  kindOf(id: string): ElementKind | undefined;
  /** An element's label on one line: a node before a zone before a link.
   * Undefined for an unknown id or a blank label. */
  labelOf(id: string): string | undefined;
}

/** First element wins where ids repeat, as `find` would have it. */
function byId<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const el of items) if (!out.has(el.id)) out.set(el.id, el);
  return out;
}

/** Index a page. A snapshot: build a new one after the page changes. */
export function indexPageElements(
  page: Pick<Page, 'nodes' | 'links' | 'zones'>,
): PageElements {
  const nodes = byId(page.nodes);
  const links = byId(page.links);
  const zones = byId(page.zones);
  return {
    kindOf: (id) =>
      nodes.has(id)
        ? 'node'
        : links.has(id)
          ? 'link'
          : zones.has(id)
            ? 'zone'
            : undefined,
    labelOf: (id) => {
      const el = nodes.get(id) ?? zones.get(id) ?? links.get(id);
      const label = (el as { label?: unknown } | undefined)?.label;
      return typeof label === 'string' && label.trim()
        ? label.trim().replace(/\s+/g, ' ')
        : undefined;
    },
  };
}
