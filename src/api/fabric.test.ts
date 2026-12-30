import { describe, expect, it } from 'vitest';
import { TurnWorkspace } from '../agent/turn-workspace.js';
import { blankPage, type Page, type TopologyDocument } from '../pages/model.js';
import { inspectPage } from '../render/inspect.js';
import { MAX_COMMIT_OPERATIONS } from '../workspace/batch.js';
import {
  buildFabric,
  FABRIC_ATTACH,
  fabricChoices,
  fabricOperations,
  resolveFabricIntent,
  type Fabric,
  type FabricIntent,
} from './fabric.js';
import { validateDocument } from './validate.js';

/** The request of issue 353. */
const ASKED: FabricIntent = {
  dcs: 2,
  spinesPerDc: 2,
  leavesPerDc: 2,
  borderLeavesPerDc: 2,
  spokes: 18,
};

const documentOf = ({ page, layers }: Fabric): TopologyDocument => ({
  title: 'T',
  customNodes: [],
  layers,
  pages: [page],
});

/** Every link as "type a – b", whichever way it was drawn. */
const wires = (page: Page): string[] =>
  page.links
    .map((l) => `${l.type} ${[l.from, l.to].sort().join(' – ')}`)
    .sort();

const hubsOf = (page: Page, spoke: string): string[] =>
  page.links.filter((l) => l.to === spoke).map((l) => l.from);

/** The wiring written out by name, not by the builder's own loops. */
function expectedWires(hubs: string[]): string[] {
  const out: string[] = [];
  const wire = (type: string, a: string, b: string) =>
    out.push(`${type} ${[a, b].sort().join(' – ')}`);
  for (const dc of ['dc1', 'dc2']) {
    for (const spine of ['spine-1', 'spine-2'])
      for (const leaf of ['leaf-1', 'leaf-2', 'border-leaf-1', 'border-leaf-2'])
        wire('line', `${dc}-${spine}`, `${dc}-${leaf}`);
    for (const border of ['border-leaf-1', 'border-leaf-2'])
      for (const hub of hubs) wire('line', `${dc}-${border}`, `${dc}-${hub}`);
    for (const hub of hubs)
      for (let n = 1; n <= 18; n++)
        wire('tunnel', `${dc}-${hub}`, `spoke-${n}`);
  }
  return out.sort();
}

describe('the wiring', () => {
  it.each([
    { hubsPerDc: 1, hubs: ['hub-1'], devices: 32, links: 56, tunnels: 36 },
    {
      hubsPerDc: 2,
      hubs: ['hub-1', 'hub-2'],
      devices: 34,
      links: 96,
      tunnels: 72,
    },
  ])(
    'is exactly what was asked with $hubsPerDc hub(s) in each data center',
    ({ hubsPerDc, hubs, devices, links, tunnels }) => {
      const fabric = buildFabric({ ...ASKED, hubsPerDc });
      const { page } = fabric;
      expect(page.nodes).toHaveLength(devices);
      expect(page.links).toHaveLength(links);
      expect(fabric.tunnels).toBe(tunnels);
      expect(wires(page)).toEqual(expectedWires(hubs));
      const ids = [...page.nodes, ...page.links, ...page.zones].map(
        (e) => e.id,
      );
      expect(new Set(ids).size).toBe(ids.length);
      expect(validateDocument(documentOf(fabric))).toEqual([]);
    },
  );

  it('follows the number of spokes', () => {
    const { page, spokes } = buildFabric({ ...ASKED, spokes: 19 });
    expect(spokes).toHaveLength(19);
    expect(hubsOf(page, 'spoke-19')).toHaveLength(4);
  });

  it('gives each spoke the hubs its policy says, spread evenly', () => {
    const neighbours = (attach: FabricIntent['attach']) => {
      const { page, spokes } = buildFabric({ ...ASKED, attach });
      return spokes.map((spoke) => hubsOf(page, spoke).join(' '));
    };
    const tally = (list: string[]) =>
      Object.fromEntries(
        [...new Set(list)].map((x) => [x, list.filter((y) => y === x).length]),
      );
    expect(tally(neighbours('allHubs'))).toEqual({
      'dc1-hub-1 dc1-hub-2 dc2-hub-1 dc2-hub-2': 18,
    });
    expect(tally(neighbours('oneHubPerDc'))).toEqual({
      'dc1-hub-1 dc2-hub-1': 9,
      'dc1-hub-2 dc2-hub-2': 9,
    });
    expect(tally(neighbours('localDc'))).toEqual({
      'dc1-hub-1 dc1-hub-2': 9,
      'dc2-hub-1 dc2-hub-2': 9,
    });
    expect(tally(neighbours('singleHub'))).toEqual({
      'dc1-hub-1': 5,
      'dc1-hub-2': 4,
      'dc2-hub-1': 5,
      'dc2-hub-2': 4,
    });
  });
});

describe('what it says', () => {
  it('names what it decided, and only that', () => {
    expect(buildFabric(ASKED).assumptions).toEqual([
      '2 SD-WAN hubs in each data center',
      'every spoke has a tunnel to every hub',
      'no direct links between hubs or between data centers',
    ]);
    expect(
      buildFabric({ ...ASKED, hubsPerDc: 1, attach: 'singleHub' }).assumptions,
    ).toEqual(['no direct links between hubs or between data centers']);
  });

  it('tells the person what they left open, whoever decided it', () => {
    const open = { hubs: false, attach: false };
    expect(fabricChoices(ASKED, open)).toBe(
      'Worth checking: each data center has 2 SD-WAN hubs; every spoke connects to every hub; there are no direct links between hubs or between data centers.',
    );
    const one = { ...ASKED, hubsPerDc: 1, attach: 'localDc' } as const;
    expect(fabricChoices(one, open)).toContain(
      'each data center has 1 SD-WAN hub; every spoke connects to the hubs of one data center;',
    );
    expect(fabricChoices(one, { hubs: true, attach: true })).toBe(
      'Worth checking: there are no direct links between hubs or between data centers.',
    );
  });

  it('takes a null for something not said', () => {
    const nulls = { hubsPerDc: null, attach: null } as unknown as object;
    expect(buildFabric({ ...ASKED, ...nulls }).assumptions).toEqual(
      buildFabric(ASKED).assumptions,
    );
  });

  it('names every bad count at once', () => {
    expect(() => buildFabric({ ...ASKED, dcs: 0, spokes: 1.5 })).toThrow(
      /dcs must be .* 1 to 4; spokes must be/,
    );
    expect(() => buildFabric({ ...ASKED, attach: 'some' as never })).toThrow(
      /attach must be one of allHubs/,
    );
  });

  it('refuses what one message cannot commit, before building it', () => {
    expect(() => buildFabric({ ...ASKED, spokes: 41 })).not.toThrow();
    expect(() => buildFabric({ ...ASKED, spokes: 42 })).toThrow(
      /takes 254 changes and one message can make 250/,
    );
    expect(() =>
      buildFabric({ ...ASKED, spokes: 42, attach: 'singleHub' }),
    ).not.toThrow();
  });
});

describe('the drawing', () => {
  const shapes: FabricIntent[] = [
    ASKED,
    { ...ASKED, hubsPerDc: 1 },
    { ...ASKED, spokes: 19 },
    { ...ASKED, spokes: 41 },
    { ...ASKED, spokes: 1 },
    { ...ASKED, dcs: 1 },
    { ...ASKED, dcs: 3, hubsPerDc: 1 },
    { ...ASKED, dcs: 4, hubsPerDc: 1 },
    { ...ASKED, leavesPerDc: 8, spinesPerDc: 4 },
    { ...ASKED, leavesPerDc: 16, spinesPerDc: 2, spokes: 4 },
    { ...ASKED, dcs: 1, spinesPerDc: 8, borderLeavesPerDc: 4, spokes: 6 },
    { ...ASKED, dcs: 1, hubsPerDc: 4 },
    {
      dcs: 1,
      spinesPerDc: 1,
      leavesPerDc: 1,
      borderLeavesPerDc: 1,
      hubsPerDc: 1,
      spokes: 1,
    },
    ...FABRIC_ATTACH.map((attach) => ({ ...ASKED, attach })),
  ];

  it.each(shapes.map((shape) => [JSON.stringify(shape), shape] as const))(
    'is clear of cut-off, covered and crossed-out parts: %s',
    (_name, shape) => {
      const fabric = buildFabric(shape);
      const report = inspectPage(fabric.page, { maxPerCategory: 1_000 });
      // Links of a mesh cross. That is all that may be found.
      expect(
        report.findings
          .filter((f) => f.severity === 'problem')
          .map((f) => f.message)
          .filter((message) => !/\bcross\b/.test(message)),
      ).toEqual([]);

      // The tunnels of one hub, shown alone, do not cross at all.
      const wan = fabric.page.links.filter((l) => l.type === 'tunnel');
      const hubs = fabric.sites.flatMap((site) => site.hubs);
      expect(fabric.layers).toHaveLength(hubs.length);
      hubs.forEach((hub, i) => {
        const own = wan.filter((l) => l.layer === fabric.layers[i]!.id);
        expect(own).toEqual(wan.filter((l) => l.from === hub));
        expect(
          inspectPage({ ...fabric.page, links: own }).crossings.total,
        ).toBe(0);
      });
    },
  );

  it.each(shapes.map((shape) => [JSON.stringify(shape), shape] as const))(
    'is kept as it is by an assistant turn, for the changes foretold: %s',
    (_name, shape) => {
      const fabric = buildFabric(shape);
      const empty = { ...blankPage('Frame 1'), id: 'p1' };
      const turn = new TurnWorkspace('w1', 1, {
        title: 'T',
        customNodes: [],
        pages: [empty],
      });
      turn.edit((document) => {
        const { viewBox, nodes, links, zones } = structuredClone(fabric.page);
        Object.assign(document.pages[0]!, { viewBox, nodes, links, zones });
        document.layers = structuredClone(fabric.layers);
      }, 'p1');
      expect(turn.document.pages[0]!.nodes).toEqual(fabric.page.nodes);
      expect(turn.problems()).toEqual([]);
      expect(turn.operations.length).toBeLessThanOrEqual(MAX_COMMIT_OPERATIONS);
      expect(turn.operations).toHaveLength(
        fabricOperations(resolveFabricIntent(shape)),
      );
    },
  );
});
