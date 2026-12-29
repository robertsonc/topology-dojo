/**
 * Pure element-cloning for copy / paste / duplicate.
 *
 * Clones a set of nodes and anchors (offset by dx/dy, fresh ids) and the links
 * whose two endpoints are both in that set, re-pointing them at the new ids
 * and shifting their bends (waypoints) by the same offset. Links to
 * nodes/anchors outside the copied set are dropped — they have nothing to
 * reconnect to. A copied callout that points at a copied element is
 * re-pointed the same way. DOM-free, so it's unit-testable on its own.
 */
import type {
  AnchorConfig,
  FlowPathConfig,
  LinkConfig,
  NodeConfig,
  PolicyMarkerConfig,
} from '../vendor/topology-ds.js';

export interface CloneOptions {
  nextNodeId: () => string;
  nextLinkId: () => string;
  /** Required when anchors are cloned. */
  nextAnchorId?: () => string;
  dx: number;
  dy: number;
}

/** Which copy stands for which original: id of the original → id of the copy. */
export interface CloneIds {
  /** Nodes and anchors: what a link can end on and a flow can stop at. */
  points: Map<string, string>;
  links: Map<string, string>;
}

export function cloneElements(
  nodes: NodeConfig[],
  links: LinkConfig[],
  opts: CloneOptions,
  anchors: AnchorConfig[] = [],
): {
  nodes: NodeConfig[];
  links: LinkConfig[];
  anchors: AnchorConfig[];
  ids: CloneIds;
} {
  const idMap = new Map<string, string>();
  const linkIds = new Map<string, string>();
  const outNodes: NodeConfig[] = nodes.map((n) => {
    const id = opts.nextNodeId();
    idMap.set(n.id, id);
    return {
      ...structuredClone(n),
      id,
      x: Math.round(n.x + opts.dx),
      y: Math.round(n.y + opts.dy),
    };
  });
  // Anchors are link endpoints like nodes are, so a link ending on a copied
  // anchor is internal to the copied set too.
  const outAnchors = anchors.map((a) => {
    if (!opts.nextAnchorId)
      throw new Error('cloneElements: nextAnchorId is required for anchors');
    const id = opts.nextAnchorId();
    idMap.set(a.id, id);
    return {
      ...structuredClone(a),
      id,
      x: Math.round(a.x + opts.dx),
      y: Math.round(a.y + opts.dy),
    };
  });
  // A callout's leader line names the element it points at. When that
  // element is copied too, the copy points at the copied element; a target
  // outside the copied set is left for the caller to judge (it may not exist
  // where the copies go).
  for (const n of outNodes) {
    if (n.type !== 'callout' || typeof n.target !== 'string') continue;
    const target = idMap.get(n.target);
    if (target !== undefined) n.target = target;
  }
  const outLinks: LinkConfig[] = [];
  for (const l of links) {
    const from = idMap.get(l.from);
    const to = idMap.get(l.to);
    if (from === undefined || to === undefined) continue; // only internal links
    const copy = { ...structuredClone(l), id: opts.nextLinkId(), from, to };
    // The copy's bends move with its nodes; left where they were, the copied
    // link would run back through the original's waypoints.
    if (Array.isArray(copy.waypoints))
      copy.waypoints = copy.waypoints.map((p) => ({
        ...p,
        x: Math.round(p.x + opts.dx),
        y: Math.round(p.y + opts.dy),
      }));
    linkIds.set(l.id, copy.id);
    outLinks.push(copy);
  }
  return {
    nodes: outNodes,
    links: outLinks,
    anchors: outAnchors,
    ids: { points: idMap, links: linkIds },
  };
}

/**
 * Clone the flow paths and policy markers that go with cloned elements,
 * re-pointed at the clones. A flow with a stop that was not cloned, and a
 * marker on a node that was not, are left out: they have nothing to be drawn
 * on. A marker's flow that was not cloned is left for the caller to judge, as
 * a callout's target is (it may not exist where the copies go).
 */
export function cloneAnnotations(
  flowPaths: readonly FlowPathConfig[],
  policyMarkers: readonly PolicyMarkerConfig[],
  ids: CloneIds,
  next: { flowId: () => string; markerId: () => string },
): { flowPaths: FlowPathConfig[]; policyMarkers: PolicyMarkerConfig[] } {
  const flowIds = new Map<string, string>();
  const outFlows: FlowPathConfig[] = [];
  for (const f of flowPaths) {
    const stops = f.waypoints.map((id) => ids.points.get(id));
    if (!stops.every((id) => id !== undefined)) continue;
    const copy: FlowPathConfig = {
      ...structuredClone(f),
      id: next.flowId(),
      waypoints: stops,
    };
    if (Array.isArray(copy.hops))
      copy.hops = copy.hops.flatMap((hop) => {
        const ref = ids.points.get(hop.ref);
        if (ref === undefined) return [];
        const { linkId, ...rest } = hop;
        const link = linkId === undefined ? undefined : ids.links.get(linkId);
        return [
          { ...rest, ref, ...(link === undefined ? {} : { linkId: link }) },
        ];
      });
    if (Array.isArray(copy.gaps))
      copy.gaps = copy.gaps.flatMap((gap): [string, string][] => {
        const from = ids.points.get(gap?.[0]);
        const to = ids.points.get(gap?.[1]);
        return from === undefined || to === undefined ? [] : [[from, to]];
      });
    if (!copy.hops?.length) delete copy.hops;
    if (!copy.gaps?.length) delete copy.gaps;
    flowIds.set(f.id, copy.id);
    outFlows.push(copy);
  }
  const outMarkers = policyMarkers.flatMap((m) => {
    const nodeId = ids.points.get(m.nodeId);
    if (nodeId === undefined) return [];
    const copy = { ...structuredClone(m), id: next.markerId(), nodeId };
    const flow = m.flowPathId && flowIds.get(m.flowPathId);
    if (flow) copy.flowPathId = flow;
    return [copy];
  });
  return { flowPaths: outFlows, policyMarkers: outMarkers };
}
