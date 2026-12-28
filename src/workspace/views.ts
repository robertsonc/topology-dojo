/**
 * The bounded views of a workspace document: page counts for the manifest and
 * a page slice for `get_workspace_elements`. The coordinator serves them from
 * storage; the in-app assistant serves the same shapes from the copy of the
 * document its turn is working on, staged changes included.
 */
import type { Page } from '../pages/model.js';
import {
  ELEMENT_KINDS,
  type ElementKind,
  type ElementPageResult,
  type WorkspacePageSummary,
} from './model.js';

export function pageSummary(page: Page): WorkspacePageSummary {
  return {
    id: page.id,
    name: page.name,
    nodes: page.nodes.length,
    links: page.links.length,
    anchors: page.anchors.length,
    zones: page.zones.length,
    flowPaths: page.flowPaths.length,
    policyMarkers: page.policyMarkers.length,
  };
}

export interface ElementQuery {
  ids?: string[];
  kinds?: ElementKind[];
  cursor?: number;
  limit?: number;
  sourcedOnly?: boolean;
}

/** One bounded, paginated slice of a page's elements. */
export function elementPage(
  workspace: { id: string; revision: number },
  page: Page,
  query: ElementQuery = {},
): ElementPageResult {
  const { ids, kinds, cursor = 0, limit = 50, sourcedOnly = false } = query;
  const idSet = ids?.length ? new Set(ids.slice(0, 100)) : null;
  const kindSet = new Set(kinds?.length ? kinds : ELEMENT_KINDS);
  const all: ElementPageResult['elements'] = [];
  for (const kind of ELEMENT_KINDS) {
    if (!kindSet.has(kind)) continue;
    for (const element of page[kind] as unknown as Record<string, unknown>[]) {
      if (sourcedOnly && !element.source) continue;
      if (!idSet || idSet.has(String(element.id))) all.push({ kind, element });
    }
  }
  const start = Math.max(0, cursor);
  const boundedLimit = Math.max(1, Math.min(100, limit));
  const selected = all.slice(start, start + boundedLimit);
  const next = start + selected.length;
  return {
    workspaceId: workspace.id,
    revision: workspace.revision,
    page: { id: page.id, name: page.name, viewBox: page.viewBox },
    elements: selected,
    nextCursor: next < all.length ? next : null,
  };
}
