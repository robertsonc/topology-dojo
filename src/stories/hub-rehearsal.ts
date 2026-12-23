/** Proposal 0015. A bounded, synthetic experiment, independent of the editor. */
import { analyzePath } from '../api/path.js';
import { FABRIC_LAYERS } from '../connect/compile.js';
import {
  generateSdwan,
  sdwanFabricRecords,
  SYNTHETIC_SYSTEM,
  type SdwanIntent,
} from '../connect/generate.js';
import type { Page } from '../pages/model.js';
import { compileFlowStory } from './compile.js';
import type { SetAppliance } from './types.js';

const EXAMPLE: SdwanIntent = {
  vendor: 'edgeconnect',
  detail: 'device',
  regions: 1,
  regionNames: ['AMER'],
  hubsPerRegion: 2,
  branchesPerRegion: 2,
  branchHa: true,
  transports: ['inet', 'mpls'],
  overlayName: 'Default',
};
const LEFT = 'amer-br01-1';
const RIGHT = 'amer-br02-1';
const HUBS = ['amer-hub01', 'amer-hub02'] as const;
export type Outage = 'first' | 'second' | 'both';

function appliance(page: Page, id: string) {
  const node = page.nodes.find(
    (n) => n.source?.kind === 'appliance' && n.source.id === id,
  );
  if (!node) throw new Error('Missing appliance in the sample fabric.');
  return node;
}

/** One candidate per hub. Test just its two legs, never a path through a
 * second hub or another branch. A visible-layer filter alone also admits
 * unlayered cables, so select sourced, up tunnels of the same overlay first. */
export function eligibleHub(page: Page, hubId: string): boolean {
  const left = appliance(page, LEFT);
  const right = appliance(page, RIGHT);
  const hub = appliance(page, hubId);
  const nodes = [left, right, hub];
  if (
    hub.meta?.role !== 'hub' ||
    nodes.some((n) => n.status !== undefined && n.status !== 'ok')
  )
    return false;
  const links = page.links.filter(
    (link) =>
      link.layer === FABRIC_LAYERS.overlay &&
      link.source?.kind === 'tunnel' &&
      link.meta !== null &&
      typeof link.meta === 'object' &&
      'overlay' in link.meta &&
      link.meta.overlay === EXAMPLE.overlayName &&
      'status' in link.meta &&
      link.meta.status === 'up' &&
      (link.from === hub.id || link.to === hub.id),
  );
  const result = analyzePath({ nodes, links }, left.id, right.id);
  return (
    result.status === 'found' &&
    !result.blockedOnly &&
    !result.truncated &&
    result.paths.some(
      (route) =>
        route.hops === 2 && route.nodes[1] === hub.id && !route.blocked,
    )
  );
}

export function rehearseHubs(outage: Outage) {
  const base = sdwanFabricRecords(EXAMPLE);
  const affected =
    outage === 'both' ? HUBS : [HUBS[outage === 'first' ? 0 : 1]];
  const changes = (reachable: boolean): SetAppliance[] =>
    affected.map((applianceId) => ({
      kind: 'set-appliance',
      applianceId,
      set: { reachable },
    }));
  const story = compileFlowStory({
    system: SYNTHETIC_SYSTEM,
    base,
    steps: [
      { name: 'Baseline' },
      { name: 'Outage', changes: changes(false) },
      { name: 'Restored', changes: changes(true) },
    ],
  });
  // Story pages carry the appliance state and tunnels. Only the generator's
  // device drawing also has clouds, branch cables and HA peers wired together.
  const drawing = generateSdwan(EXAMPLE).doc;
  const page = drawing.pages[0]!;
  const left = appliance(page, LEFT);
  const right = appliance(page, RIGHT);
  return story.pages.map((step) => {
    const nodes = page.nodes.map((node) =>
      node.source?.kind === 'appliance'
        ? { ...node, status: appliance(step, node.source.id).status }
        : node,
    );
    const paths = analyzePath({ ...page, nodes }, left.id, right.id, {
      layers: drawing.layers,
      maxPaths: 64,
      extraHops: 2,
    });
    if (paths.status !== 'found' || paths.blockedOnly || paths.truncated)
      throw new Error('The sample drawing could not be evaluated completely.');
    const hubs = HUBS.map((id) => eligibleHub(step, id));
    const label = (id: string) => nodes.find((n) => n.id === id)?.label ?? id;
    const hubNodes = new Set(HUBS.map((id) => appliance(page, id).id));
    const cloudPaths = paths.paths.filter((route) =>
      route.nodes.every((id) => !hubNodes.has(id)),
    );
    const transportRoutes = cloudPaths.map((route) =>
      route.nodes.map((id) => {
        const node = nodes.find((n) => n.id === id)!;
        // The two edge devices on a branch are numbered explicitly in this fixture.
        return node.source?.kind === 'appliance'
          ? {
              type: 'edge',
              label: node.source.id.endsWith('-1') ? 'EC1' : 'EC2',
            }
          : { type: 'cloud', label: label(id) };
      }),
    );
    return {
      name: step.name,
      hubs,
      eligible: hubs.filter(Boolean).length,
      drawn: paths.paths.map((p) => p.nodes.map(label)),
      transportRoutes,
      forwarding: 'Unknown' as const,
    };
  });
}
