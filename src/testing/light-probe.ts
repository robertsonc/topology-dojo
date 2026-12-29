/**
 * The light-theme contrast probe: every node type in a grid, every link /
 * wire type between neighbours, the engine accent colours as line links, an
 * orthogonal route, zones, flow paths, a policy marker of every type, the
 * legend and a caption. `paleProbe` has what a user can give a pale colour of
 * their own, which the theme table does not know.
 */
import { nodeCatalog, linkCatalog } from '../api/catalog.js';
import { POLICY_MARKER_TYPES } from '../api/markers.js';
import type { TopologyDocument } from '../pages/model.js';
import type { LinkConfig, NodeConfig } from '../vendor/topology-ds.js';

/** Pale colours that are not the engine's own: TIA-598 yellow, aqua and white
 * among them. */
export const PALE_COLORS = ['#ffd700', '#7fffd4', '#ffffff', '#f87171', '#fc0'];

/** Every node type in a grid, every link type between neighbours. */
export function lightProbe(): TopologyDocument {
  const types = nodeCatalog([])
    .map((n) => n.type)
    .filter((t) => t !== 'image');
  const cols = 8;
  const nodes: NodeConfig[] = types.map((type, i) => ({
    id: `n${i}`,
    type,
    x: 140 + (i % cols) * 220,
    y: 160 + Math.floor(i / cols) * 200,
    label: `${type} label`,
    sublabel: 'sublabel text',
    ...(type === 'callout' || type === 'text' ? { body: 'Body text' } : {}),
  }));
  const linkTypes = linkCatalog().map((l) => l.type);
  const links: LinkConfig[] = linkTypes.map((type, i) => ({
    id: `l-${type}`,
    type,
    from: `n${i * 2}`,
    to: `n${i * 2 + 1}`,
    label: `${type} link`,
    ...(type === 'blocked' ? { reason: 'policy deny' } : {}),
  }));
  // Every colour a link commonly takes.
  const colors = [
    '#01a982',
    '#65aef9',
    '#fc6161',
    '#deb146',
    '#7764fc',
    '#00a4b3',
    '#ec8c25',
  ];
  colors.forEach((color, i) =>
    links.push({
      id: `c${i}`,
      type: 'line',
      from: `n${20 + i}`,
      to: `n${21 + i}`,
      color,
      label: `line ${color}`,
    }),
  );
  links.push({
    id: 'orth',
    type: 'line',
    from: 'n30',
    to: 'n31',
    lineStyle: 'orthogonal',
    label: 'routed',
  });
  return {
    title: 'Light probe',
    customNodes: [],
    legend: { show: true, title: 'Key' },
    pages: [
      {
        id: 'p',
        name: 'probe',
        viewBox: '0 0 1900 1400',
        caption: 'Caption narration for the frame',
        nodes,
        links,
        anchors: [],
        zones: [
          {
            id: 'z1',
            nodes: ['n0', 'n1'],
            label: 'Zone label',
            sublabel: 'zone sublabel',
          },
          {
            id: 'z2',
            nodes: ['n8', 'n9'],
            label: 'Coloured zone',
            sublabel: 'sub',
            color: '#65aef9',
            borderStyle: 'solid',
          },
        ],
        flowPaths: [
          {
            id: 'f1',
            waypoints: ['n0', 'n1', 'n2'],
            label: 'flow path',
            color: '#01a982',
          },
        ],
        policyMarkers: [
          ...POLICY_MARKER_TYPES.map((type, i) => ({
            id: `m${i}`,
            nodeId: `n${i}`,
            type,
            align: 'SE' as const,
            label: `${type} marker`,
          })),
        ],
      },
    ],
  };
}

/** Links of every type with port and metadata chips, zones, flows and policy
 * markers, each in a pale colour of the user's own. */
export function paleProbe(): TopologyDocument {
  const linkTypes = linkCatalog().map((l) => l.type);
  const pale = (i: number): string => PALE_COLORS[i % PALE_COLORS.length]!;
  const spot = (i: number): string => `n${i}`;
  const nodes: NodeConfig[] = linkTypes.flatMap((_, i) =>
    [0, 1].map((end) => ({
      id: spot(i * 2 + end),
      type: 'router',
      x: 160 + end * 500,
      y: 120 + i * 160,
      label: `R${i * 2 + end}`,
    })),
  );
  return {
    title: 'Pale probe',
    customNodes: [],
    pages: [
      {
        id: 'p',
        name: 'pale',
        viewBox: `0 0 900 ${linkTypes.length * 160 + 120}`,
        nodes,
        links: linkTypes.map((type, i) => ({
          id: `l-${type}`,
          type,
          from: spot(i * 2),
          to: spot(i * 2 + 1),
          color: pale(i),
          label: `${type} link`,
          fromLabel: 'ge-0/0/1',
          toLabel: 'xe-0/0/2',
          vlan: '100',
          showMeta: true,
        })),
        anchors: [],
        zones: PALE_COLORS.map((color, i) => ({
          id: `z${i}`,
          nodes: [spot(i * 2)],
          label: `zone ${i}`,
          sublabel: `sublabel ${i}`,
          color,
        })),
        flowPaths: PALE_COLORS.map((color, i) => ({
          id: `f${i}`,
          waypoints: [spot(i * 2), spot(i * 2 + 1)],
          label: `flow ${i}`,
          color,
        })),
        policyMarkers: PALE_COLORS.map((color, i) => ({
          id: `m${i}`,
          nodeId: spot(i * 2 + 1),
          type: 'deny' as const,
          align: 'SE' as const,
          label: `Block inbound ${i}`,
          color,
        })),
      },
    ],
  };
}
