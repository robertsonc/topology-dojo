/**
 * Data centers and their SD-WAN, from counts: N spine-leaf fabrics whose
 * border leaves reach local SD-WAN hubs, and M spokes that tunnel to them.
 *
 * It exists because a model that spells such a network out device by device
 * drops parts of it (issue 353). Here the counts are the input, and the wiring
 * and the positions follow from them:
 *
 * - every leaf, access or border, links to every spine of its data center;
 * - every border leaf links to every hub of its data center;
 * - a spoke has one tunnel to each hub its `attach` policy gives it;
 * - nothing links two hubs, or two data centers, directly.
 *
 * Data centers face each other across one row of spokes, hubs inward, so that
 * no link passes through a device or a label. The gaps matter beyond looks: an
 * assistant turn re-places devices that are closer together than
 * `LAYOUT_RULES.minNodeGap` (`agent/turn-workspace.ts`).
 *
 * DOM-free and deterministic: same input, same drawing (the page id is new).
 */
import { blankPage, type Page } from '../pages/model.js';
import type { NodeConfig } from '../vendor/topology-ds.js';
import { MAX_COMMIT_OPERATIONS } from '../workspace/batch.js';
import { addLink, addNode, addZone } from './builder.js';
import type { LayerDef } from './layers.js';

/**
 * Which hubs a spoke tunnels to.
 * `allHubs`: every one. `oneHubPerDc`: one in each data center.
 * `localDc`: all hubs of one data center. `singleHub`: one hub.
 * Where there is a choice, spokes are spread evenly.
 */
export const FABRIC_ATTACH = [
  'allHubs',
  'oneHubPerDc',
  'localDc',
  'singleHub',
] as const;
export type FabricAttach = (typeof FABRIC_ATTACH)[number];

export const FABRIC_LIMITS = {
  dcs: { min: 1, max: 4 },
  spinesPerDc: { min: 1, max: 8 },
  leavesPerDc: { min: 1, max: 16 },
  borderLeavesPerDc: { min: 1, max: 4 },
  hubsPerDc: { min: 1, max: 4 },
  spokes: { min: 1, max: 100 },
} as const;
type FabricCount = keyof typeof FABRIC_LIMITS;

export interface FabricIntent {
  dcs: number;
  spinesPerDc: number;
  /** Access leaves only; border leaves are counted apart. */
  leavesPerDc: number;
  borderLeavesPerDc: number;
  /** Default: `FABRIC_DEFAULTS`. */
  hubsPerDc?: number;
  spokes: number;
  /** Default: `FABRIC_DEFAULTS`. */
  attach?: FabricAttach;
}

/** What is built when the request does not say. */
export const FABRIC_DEFAULTS = { hubsPerDc: 2, attach: 'allHubs' } as const;

/** One data center's devices, by id. */
export interface FabricSite {
  spines: string[];
  leaves: string[];
  borderLeaves: string[];
  hubs: string[];
}

export interface Fabric {
  page: Page;
  /** One per hub, so that its tunnels can be shown on their own. */
  layers: LayerDef[];
  sites: FabricSite[];
  spokes: string[];
  tunnels: number;
  /** What was decided without being asked, in plain words. */
  assumptions: string[];
}

const GEOMETRY = {
  /** Room for a device with its label beside it, centre to centre. */
  pitch: 176,
  spokePitch: 136,
  /** Hubs stand wider, which keeps their fans of tunnels apart. */
  hubPitch: { few: 420, many: 260 },
  /** Between two rows of a data center: at least, and per width of the row. */
  rowGap: { min: 170, perWidth: 0.16 },
  /** Hubs to spokes. */
  wanGap: { min: 330, perWidth: 0.08 },
  /** Between two data centers on the same side. */
  siteGap: 200,
  margin: { x: 140, y: 100 },
} as const;

/** The intent with defaults filled in. Throws, naming every bad field. */
export function resolveFabricIntent(
  intent: FabricIntent,
): Required<FabricIntent> {
  const resolved: Required<FabricIntent> = {
    ...intent,
    hubsPerDc: intent.hubsPerDc ?? FABRIC_DEFAULTS.hubsPerDc,
    attach: intent.attach ?? FABRIC_DEFAULTS.attach,
  };
  const mistakes = (Object.keys(FABRIC_LIMITS) as FabricCount[]).flatMap(
    (name) => {
      const { min, max } = FABRIC_LIMITS[name];
      const value = resolved[name];
      return Number.isInteger(value) && value >= min && value <= max
        ? []
        : [`${name} must be a whole number from ${min} to ${max}`];
    },
  );
  if (!FABRIC_ATTACH.includes(resolved.attach))
    mistakes.push(`attach must be one of ${FABRIC_ATTACH.join(', ')}`);
  if (mistakes.length) throw new Error(mistakes.join('; '));
  const operations = fabricOperations(resolved);
  if (operations > MAX_COMMIT_OPERATIONS)
    throw new Error(
      `this takes ${operations} changes and one message can make ${MAX_COMMIT_OPERATIONS}: use fewer spokes or hubs, or attach each spoke to fewer hubs`,
    );
  return resolved;
}

function tunnelsPerSpoke(intent: Required<FabricIntent>): number {
  return {
    allHubs: intent.dcs * intent.hubsPerDc,
    oneHubPerDc: intent.dcs,
    localDc: intent.hubsPerDc,
    singleHub: 1,
  }[intent.attach];
}

/** Workspace operations it takes to put the fabric on an empty page. */
export function fabricOperations(intent: Required<FabricIntent>): number {
  const { dcs, spinesPerDc, leavesPerDc, borderLeavesPerDc, hubsPerDc } =
    intent;
  const devices = spinesPerDc + leavesPerDc + borderLeavesPerDc + hubsPerDc;
  const links =
    spinesPerDc * (leavesPerDc + borderLeavesPerDc) +
    borderLeavesPerDc * hubsPerDc;
  // Each data center has a zone; the page size and the layers are one each.
  return (
    dcs * (devices + links + 1) +
    intent.spokes * (1 + tunnelsPerSpoke(intent)) +
    2
  );
}

/** The hubs of spoke `index`, by data center and place in it. Spokes next to
 * each other share hubs, so the tunnels of a split WAN stay side by side. */
function hubsOf(
  index: number,
  intent: Required<FabricIntent>,
): { dc: number; hub: number }[] {
  const { dcs, hubsPerDc, spokes, attach } = intent;
  const share = (parts: number): number => Math.floor((index * parts) / spokes);
  const all = Array.from({ length: dcs }, (_, dc) =>
    Array.from({ length: hubsPerDc }, (_, hub) => ({ dc, hub })),
  );
  switch (attach) {
    case 'allHubs':
      return all.flat();
    case 'oneHubPerDc':
      return all.map((hubs) => hubs[share(hubsPerDc)]!);
    case 'localDc':
      return all[share(dcs)]!;
    case 'singleHub':
      return [all.flat()[share(dcs * hubsPerDc)]!];
  }
}

function assumptionsOf(given: FabricIntent): string[] {
  return [
    ...(given.hubsPerDc == null
      ? [`${FABRIC_DEFAULTS.hubsPerDc} SD-WAN hubs in each data center`]
      : []),
    ...(given.attach == null ? ['every spoke has a tunnel to every hub'] : []),
    'no direct links between hubs or between data centers',
  ];
}

const ATTACHED: Record<FabricAttach, string> = {
  allHubs: 'every spoke connects to every hub',
  oneHubPerDc: 'every spoke connects to one hub in each data center',
  localDc: 'every spoke connects to the hubs of one data center',
  singleHub: 'every spoke connects to one hub',
};

/** How a network was built, for the person to check: what they settled
 * themselves (`said`) is left out. */
export function fabricChoices(
  given: FabricIntent,
  said: { hubs: boolean; attach: boolean },
): string {
  const { hubsPerDc, attach } = resolveFabricIntent(given);
  return `Worth checking: ${[
    ...(said.hubs
      ? []
      : [
          `each data center has ${hubsPerDc} SD-WAN hub${hubsPerDc === 1 ? '' : 's'}`,
        ]),
    ...(said.attach ? [] : [ATTACHED[attach]]),
    'there are no direct links between hubs or between data centers',
  ].join('; ')}.`;
}

export function buildFabric(given: FabricIntent): Fabric {
  const intent = resolveFabricIntent(given);
  const { dcs } = intent;
  const g = GEOMETRY;
  const page = blankPage('Network');
  const layers: LayerDef[] = [];

  const width = (count: number, pitch: number): number => (count - 1) * pitch;
  const hubPitch = intent.hubsPerDc > 2 ? g.hubPitch.many : g.hubPitch.few;
  const siteWidth = Math.max(
    width(intent.spinesPerDc, g.pitch),
    width(intent.leavesPerDc, g.pitch),
    width(intent.borderLeavesPerDc, g.pitch),
    width(intent.hubsPerDc, hubPitch),
  );
  const spokeRow = width(intent.spokes, g.spokePitch);
  const upper = Math.ceil(dcs / 2);
  // Labels stand beside the devices, so a site is wider than its rows.
  const sitePitch = siteWidth + 2 * g.pitch + g.siteGap;
  const sitesRow = (upper - 1) * sitePitch + siteWidth + 2 * g.pitch;
  const pageWidth = Math.ceil(Math.max(spokeRow, sitesRow) + 2 * g.margin.x);
  const rowGap = Math.max(
    g.rowGap.min,
    Math.round(siteWidth * g.rowGap.perWidth),
  );
  const wanGap = Math.max(
    g.wanGap.min,
    Math.round(Math.max(spokeRow, sitesRow) * g.wanGap.perWidth),
  );
  const siteHeight = wanGap + 3 * rowGap;
  const spokeY = g.margin.y + siteHeight;
  const lower = dcs > upper ? siteHeight : 0;
  page.viewBox = `0 0 ${pageWidth} ${spokeY + lower + g.margin.y}`;

  const row = (
    ids: string[],
    device: Pick<NodeConfig, 'type'>,
    label: string,
    at: { x: number; y: number; pitch: number },
  ): string[] => {
    ids.forEach((id, i) =>
      addNode(page, {
        id,
        ...device,
        x: Math.round(at.x + (i - (ids.length - 1) / 2) * at.pitch),
        y: at.y,
        label: `${label} ${i + 1}`,
        // Beside the device, outward: links leave at the top and bottom.
        labelPlacement: i < Math.floor(ids.length / 2) ? 'w' : 'e',
      }),
    );
    return ids;
  };
  const ids = (prefix: string, count: number): string[] =>
    Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`);

  const facing: { toSpokes: 'n' | 's'; away: 'n' | 's' }[] = [];
  const sites = Array.from({ length: dcs }, (_, dc): FabricSite => {
    const above = dc < upper;
    const inRow = above ? upper : dcs - upper;
    const place = above ? dc : dc - upper;
    const x = pageWidth / 2 + (place - (inRow - 1) / 2) * sitePitch;
    const y = (rows: number): number =>
      spokeY + (above ? -1 : 1) * (wanGap + rows * rowGap);
    const [toSpokes, away] = above
      ? (['s', 'n'] as const)
      : (['n', 's'] as const);
    facing.push({ toSpokes, away });
    const id = `dc${dc + 1}`;
    const { pitch } = g;
    const site: FabricSite = {
      hubs: row(
        ids(`${id}-hub`, intent.hubsPerDc),
        { type: 'ec' },
        dcs > 1 ? `DC${dc + 1} Hub` : 'Hub',
        { x, y: y(0), pitch: hubPitch },
      ),
      borderLeaves: row(
        ids(`${id}-border-leaf`, intent.borderLeavesPerDc),
        { type: 'switch' },
        'Border leaf',
        { x, y: y(1), pitch },
      ),
      spines: row(
        ids(`${id}-spine`, intent.spinesPerDc),
        { type: 'switchEnterprise' },
        'Spine',
        { x, y: y(2), pitch },
      ),
      leaves: row(
        ids(`${id}-leaf`, intent.leavesPerDc),
        { type: 'switch' },
        'Leaf',
        { x, y: y(3), pitch },
      ),
    };
    const mesh = (
      from: string[],
      to: string[],
      ports: { fromPort: 'n' | 's'; toPort: 'n' | 's' },
    ): void => {
      for (const a of from)
        for (const b of to)
          addLink(page, {
            id: `${a}--${b}`,
            type: 'line',
            from: a,
            to: b,
            ...ports,
          });
    };
    mesh(site.spines, site.leaves, { fromPort: away, toPort: toSpokes });
    mesh(site.spines, site.borderLeaves, { fromPort: toSpokes, toPort: away });
    mesh(site.borderLeaves, site.hubs, { fromPort: toSpokes, toPort: away });
    addZone(page, {
      id: `${id}-zone`,
      label: `Data center ${dc + 1}`,
      nodes: [
        ...site.spines,
        ...site.leaves,
        ...site.borderLeaves,
        ...site.hubs,
      ],
      // At the far edge, clear of the tunnels.
      labelPosition: above ? 'top' : 'bottom',
    });
    site.hubs.forEach((hub, i) =>
      layers.push({
        id: `wan-${hub}`,
        name: `${dcs > 1 ? `DC${dc + 1} ` : ''}Hub ${i + 1} tunnels`,
        kind: 'overlay',
      }),
    );
    return site;
  });

  const spokes = ids('spoke', intent.spokes);
  spokes.forEach((id, i) =>
    addNode(page, {
      id,
      type: 'ec',
      x: Math.round(pageWidth / 2 - spokeRow / 2 + i * g.spokePitch),
      y: spokeY,
      label: `Spoke ${i + 1}`,
      labelPlacement: 'e',
    }),
  );
  let tunnels = 0;
  spokes.forEach((spoke, i) => {
    for (const { dc, hub } of hubsOf(i, intent)) {
      const from = sites[dc]!.hubs[hub]!;
      const { toSpokes, away } = facing[dc]!;
      addLink(page, {
        id: `${from}--${spoke}`,
        type: 'tunnel',
        from,
        to: spoke,
        fromPort: toSpokes,
        toPort: away,
        layer: `wan-${from}`,
      });
      tunnels += 1;
    }
  });

  return {
    page,
    layers,
    sites,
    spokes,
    tunnels,
    assumptions: assumptionsOf(given),
  };
}
