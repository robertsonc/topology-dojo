/**
 * Layers — the document-level axis that lets one page express the planes of a
 * fabric (underlay / overlay / policy / …) stacked on top of each other.
 *
 * Layers are declared on the document (`doc.layers`, bottom → top); elements
 * opt in with `layer: <layer id>`. Untagged elements form the implicit base
 * layer, drawn beneath every declared layer. Layers affect stacking order and
 * visibility only — never geometry — so a page stays a single, standalone
 * flipbook frame.
 */

export const LAYER_KINDS = [
  'underlay',
  'overlay',
  'policy',
  'service',
] as const;
export type LayerKind = (typeof LAYER_KINDS)[number];

/** A declared document layer. Declaration order is z-order (bottom → top). */
export interface LayerDef {
  id: string;
  /** Display name (falls back to the id). */
  name?: string;
  /** Semantic role — an affordance for agents/GUI, not a rendering input. */
  kind?: LayerKind;
  color?: string;
  /** Drawn when no explicit visible set is given (defaults to true). */
  defaultVisible?: boolean;
  /** Layer-wide opacity 0–1 (B.3). Multiplies each member element's opacity. */
  opacity?: number;
}

/** An element that may opt into a layer. */
export interface Layered {
  layer?: string;
}

/** Stacking rank of a layer id: base/undeclared = -1, else declaration index. */
export function layerRank(
  layers: readonly LayerDef[],
  layer: string | undefined,
): number {
  if (!layer) return -1;
  return layers.findIndex((l) => l.id === layer);
}

/**
 * Whether an element draws, given an explicit visible set (overrides) or the
 * layers' `defaultVisible`. Base (untagged) elements always draw.
 */
export function layerVisible(
  layers: readonly LayerDef[],
  layer: string | undefined,
  visibleLayers?: readonly string[],
): boolean {
  if (!layer) return true;
  if (visibleLayers) return visibleLayers.includes(layer);
  const def = layers.find((l) => l.id === layer);
  return def?.defaultVisible !== false;
}

/**
 * The renderable view of a collection: hidden layers dropped, the rest in
 * stable bottom → top stacking order (base first, then declaration order).
 */
export function layerView<T extends Layered>(
  items: readonly T[],
  layers: readonly LayerDef[] = [],
  visibleLayers?: readonly string[],
): T[] {
  const shown = items.filter((it) =>
    layerVisible(layers, it.layer, visibleLayers),
  );
  if (!layers.length) return shown;
  // Array.prototype.sort is stable: same-rank elements keep authoring order.
  return shown.sort(
    (a, b) => layerRank(layers, a.layer) - layerRank(layers, b.layer),
  );
}

/**
 * The page with only what is drawn, everything in the order it was authored
 * in (`layerPage` puts it in stacking order): for a list of what is on it.
 */
export function drawnPage<P extends LayeredPage>(
  page: P,
  layers: readonly LayerDef[] = [],
  visibleLayers?: readonly string[],
): P {
  const shown = layerPage(page, layers, visibleLayers);
  const keep = <T>(all: readonly T[] | undefined, drawn?: readonly T[]) => {
    const set = new Set(drawn);
    return (all ?? []).filter((el) => set.has(el));
  };
  const ids = new Set(shown.nodes.map((n) => n.id));
  return {
    ...page,
    nodes: keep(page.nodes, shown.nodes),
    links: keep(page.links, shown.links),
    zones: keep(page.zones, shown.zones),
    flowPaths: keep(page.flowPaths, shown.flowPaths),
    // A marker is drawn at its node: with that hidden, so is the marker.
    policyMarkers: keep(page.policyMarkers, shown.policyMarkers).filter((m) =>
      ids.has(m.nodeId),
    ),
  };
}

/** The parts of a page that layers show and hide. */
interface LayeredPage {
  nodes: readonly (Layered & { id: string })[];
  links: readonly (Layered & { from: string; to: string })[];
  zones?: readonly Layered[];
  flowPaths?: readonly Layered[];
  policyMarkers?: readonly (Layered & { nodeId: string })[];
}

/**
 * A page as it is drawn: every collection as `layerView` gives it, and no
 * link to a node on a hidden layer. Such a link has no place to go to (it
 * used to run off to the page's origin), whatever layer it is on itself.
 */
export function layerPage<P extends LayeredPage>(
  page: P,
  layers: readonly LayerDef[] = [],
  visibleLayers?: readonly string[],
): P {
  const view = <T extends Layered>(items: readonly T[] | undefined): T[] =>
    layerView(items ?? [], layers, visibleLayers);
  const hidden = new Set(
    page.nodes
      .filter((n) => !layerVisible(layers, n.layer, visibleLayers))
      .map((n) => n.id),
  );
  return {
    ...page,
    nodes: view(page.nodes),
    links: view(page.links).filter(
      (l) => !hidden.has(l.from) && !hidden.has(l.to),
    ),
    zones: view(page.zones),
    flowPaths: view(page.flowPaths),
    policyMarkers: view(page.policyMarkers),
  };
}
