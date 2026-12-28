/**
 * What a page's elements are called wherever one is picked or named: by its
 * label, else by what it is. Ids are for documents and agents; nobody looking
 * at the canvas knows "nmy6gwvz10". Names that would read the same are told
 * apart, so a list never shows one twice.
 */
import { getLinkType, getNodeType } from '../api/catalog.js';
import type { Page } from '../pages/model.js';
import type { LinkConfig, NodeConfig } from '../vendor/topology-ds.js';

export interface ElementNames {
  nodes: ReadonlyMap<string, string>;
  anchors: ReadonlyMap<string, string>;
  links: ReadonlyMap<string, string>;
  zones: ReadonlyMap<string, string>;
  flowPaths: ReadonlyMap<string, string>;
  policyMarkers: ReadonlyMap<string, string>;
  /** Any element's name; undefined for an id the page does not have. */
  of(id: string): string | undefined;
}

const oneLine = (v: unknown): string =>
  typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';

/**
 * Name every item: `base`, and where several share it the first of `tells`
 * that sets them all apart, else a number in the order they were made.
 */
function named<T extends { id: string }>(
  items: readonly T[],
  base: (item: T) => string,
  tells: readonly ((item: T) => string)[] = [],
): Map<string, string> {
  const groups = new Map<string, T[]>();
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) continue; // a repeated id is the first element
    seen.add(item.id);
    const name = base(item);
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name, [item]);
  }
  const out = new Map<string, string>();
  for (const [name, group] of groups) {
    const tell =
      group.length > 1
        ? tells.find((of) => {
            const texts = group.map(of);
            return texts.every(Boolean) && new Set(texts).size === group.length;
          })
        : undefined;
    group.forEach((item, i) =>
      out.set(
        item.id,
        group.length === 1
          ? name
          : tell
            ? `${name} (${tell(item)})`
            : `${name} #${i + 1}`,
      ),
    );
  }
  return out;
}

export function elementNames(page: Page): ElementNames {
  const nodes = named<NodeConfig>(
    page.nodes,
    (n) => oneLine(n.label) || (getNodeType(n.type)?.label ?? n.type),
    [(n) => oneLine(n.sublabel)],
  );
  const anchors = new Map(
    page.anchors.map((a, i) => [a.id, `Anchor ${i + 1}`]),
  );
  const end = (id: string): string =>
    nodes.get(id) ?? anchors.get(id) ?? 'missing element';
  const ends = (l: LinkConfig): string => `${end(l.from)} → ${end(l.to)}`;
  const links = named<LinkConfig>(
    page.links,
    (l) => oneLine(l.label) || ends(l),
    [
      (l) => (oneLine(l.label) ? ends(l) : ''),
      (l) =>
        [l.fromLabel || l.fromInterface, l.toLabel || l.toInterface]
          .map(oneLine)
          .filter(Boolean)
          .join(' to '),
      (l) => getLinkType(l.type)?.label ?? l.type,
    ],
  );
  const zones = named(page.zones, (z) => oneLine(z.label) || 'Zone');
  const flowPaths = named(page.flowPaths, (f) => oneLine(f.label) || 'Flow');
  const policyMarkers = named(
    page.policyMarkers,
    (m) => `${oneLine(m.label) || m.type || 'Marker'} on ${end(m.nodeId)}`,
  );
  const all = [nodes, links, zones, anchors, flowPaths, policyMarkers];
  return {
    nodes,
    anchors,
    links,
    zones,
    flowPaths,
    policyMarkers,
    of: (id) => all.find((names) => names.has(id))?.get(id),
  };
}
