import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildFabric,
  FABRIC_ATTACH,
  type FabricIntent,
} from '../api/fabric.js';
import { validateDocument } from '../api/validate.js';
import { parseDoc } from '../pages/persist.js';
import { blankPage, type Page, type TopologyDocument } from '../pages/model.js';
import {
  addsToNetwork,
  asRequested,
  fabricChoices,
  requestedFabric,
  unmetOn,
  unmetRequest,
} from './intent.js';

/** The request of issue 353, word for word. */
const REQUEST =
  'Using the topology dojo mcp create me the most extravagant network topology diagram with 2 spine leaf DCs, (2 spines, 2 leafs, and 2 border leafs) border leafs connected to the SDWAN hubs and then 18 spoke SDWAN sites connected to the SDWAN hubs.';
const INTENT: FabricIntent = {
  dcs: 2,
  spinesPerDc: 2,
  leavesPerDc: 2,
  borderLeavesPerDc: 2,
  spokes: 18,
};

const asked = (request: string) => requestedFabric(request)!;
const documentOf = (...pages: Page[]): TopologyDocument => ({
  title: 'T',
  customNodes: [],
  pages,
});
const empty = documentOf({ ...blankPage('Frame 1'), id: 'p1' });
const built = (intent: Partial<FabricIntent> = {}): Page =>
  buildFabric({ ...INTENT, ...intent }).page;
const missing = (
  page: Page,
  request = REQUEST,
  attach?: FabricIntent['attach'],
) => unmetOn(asked(request), page.nodes, page.links, attach);

describe('what a request asks for', () => {
  it('is read from the words of issue 353', () => {
    expect(requestedFabric(REQUEST)).toEqual({
      dcs: 2,
      counts: {
        spine: { count: 2, scope: 'perDc' },
        leaf: { count: 2, scope: 'perDc' },
        borderLeaf: { count: 2, scope: 'perDc' },
        spoke: { count: 18, scope: 'total', said: true },
      },
      anew: ['spine', 'leaf', 'borderLeaf', 'spoke'],
      hubs: true,
      borderToHub: true,
      tunnels: true,
      parallelLinks: false,
    });
  });

  it.each([
    [
      'Build two data centers with two spines and four leaves each, and nineteen branches',
      { dcs: 2, spine: '2 perDc', leaf: '4 perDc', spoke: '19 total' },
    ],
    [
      'Create a 2-spine, 4-leaf fabric',
      { spine: '2 either', leaf: '4 either' },
    ],
    [
      'Draw 2 spine-leaf fabrics, 2 SD-WAN hubs per DC and 18 branch sites',
      { dcs: 2, hub: '2 perDc', spoke: '18 total' },
    ],
    [
      'Make 2 DCs, 4 spines in total, 2 hubs, 12 SD-WAN sites',
      { dcs: 2, spine: '4 total', hub: '2 either', spoke: '12 total' },
    ],
    [
      'Design 3 DCs: 2 spine switches, 4 leaf switches; 9 spokes per DC',
      { dcs: 3, spine: '2 perDc', leaf: '4 perDc', spoke: '9 perDc' },
    ],
    [
      'Build me 2 DCs. Each has 2 spines and 4 leaves. 18 dual-homed spokes',
      { dcs: 2, spine: '2 perDc', leaf: '4 perDc', spoke: '18 total' },
    ],
    [
      // Which of the leaves are access leaves is not said.
      'Build 2 DCs with 2 spines and 4 leaves including 2 border leaves',
      { dcs: 2, spine: '2 either' },
    ],
    [
      // In each data center or in all?
      'Build 2 DCs with 4 spines and 8 leaves',
      { dcs: 2, spine: '4 either', leaf: '8 either' },
    ],
    [
      // A part each time, and never the whole.
      'Build 1 DC in Dallas and 1 DC in Ashburn with 2 hubs and 18 spokes',
      { hub: '2 either', spoke: '18 total' },
    ],
    [
      'Build 2 spines in DC A and 2 spines in DC B, 2 hubs and 18 spokes',
      { hub: '2 either', spoke: '18 total' },
    ],
    [
      'Build 2 hubs and 18 spokes. Connect the 18 spokes to both',
      { hub: '2 either', spoke: '18 total' },
    ],
    [
      'Create 2 DCs and twenty-four branches, thirty SD-WAN hubs',
      { dcs: 2, spoke: '24 total', hub: '30 either' },
    ],
    [
      // Not one number.
      'Build 2 DCs with 2-4 spines, 4 or 6 leaves, up to 4 hubs, 18 spokes',
      { dcs: 2, spoke: '18 total' },
    ],
    ['Build 2 DCs with 2 hubs and 1,200 spokes', { dcs: 2, hub: '2 either' }],
    [
      // For each hub, not in all.
      'Build 2 DCs with 2 hubs and 18 spokes per hub',
      { dcs: 2, hub: '2 either' },
    ],
    [
      // How many neighbors, not how many there are.
      'Build 2 DCs with 4 leaves and 18 spokes. Each spoke connects to one hub and every leaf connects to 2 spines',
      { dcs: 2, leaf: '4 either', spoke: '18 total' },
    ],
    [
      // Brackets about something else.
      'Build 2 DCs (Dallas and Austin) with 4 spines and 8 leaves in total',
      { dcs: 2, spine: '4 total', leaf: '8 total' },
    ],
    [
      'Build 2 DCs (Dallas and Austin) with 4 spines and 8 leaves',
      { dcs: 2, spine: '4 either', leaf: '8 either' },
    ],
    [
      'Build 2 DCs, each with 2 spines, and a total of 4 access leaves across both DCs, plus 2 border leaves per DC and 18 spokes',
      {
        dcs: 2,
        spine: '2 perDc',
        leaf: '4 total',
        borderLeaf: '2 perDc',
        spoke: '18 total',
      },
    ],
    [
      'Build 2 DCs with 2 spines each, a total of 4 hubs and 18 spokes',
      { dcs: 2, spine: '2 perDc', hub: '4 total', spoke: '18 total' },
    ],
    [
      'Build 2 DCs with 2 spines each, 4 total SD-WAN hubs and 18 spokes',
      { dcs: 2, spine: '2 perDc', hub: '4 total', spoke: '18 total' },
    ],
    [
      'Build 2 DCs, each with 2 spines, 4 leaves split across the DCs, and 4 hubs total',
      { dcs: 2, spine: '2 perDc', leaf: '4 total', hub: '4 total' },
    ],
    [
      'Build 2 DCs: 4 spines and 8 leaves in total',
      { dcs: 2, spine: '4 total', leaf: '8 total' },
    ],
    [
      'Build 2 DCs with 4 spines total and 4 leaves per DC',
      { dcs: 2, spine: '4 total', leaf: '4 perDc' },
    ],
    [
      'Build 2 DCs with 2 spines per DC and 8 leaves in total',
      { dcs: 2, spine: '2 perDc', leaf: '8 total' },
    ],
    [
      'Build 2 DCs with a total of 4 spines, 4 leaves and 2 border leaves each',
      { dcs: 2, spine: '4 total', leaf: '4 perDc', borderLeaf: '2 perDc' },
    ],
    [
      'Build 2 DCs, each with a total of 4 spines and 8 leaves per DC',
      { dcs: 2, spine: '4 perDc', leaf: '8 perDc' },
    ],
    [
      'Build 2 DCs. Each DC has a total of 4 spines and 8 leaves',
      { dcs: 2, spine: '4 perDc', leaf: '8 perDc' },
    ],
    [
      'Build 2 DCs, per DC: 4 spines and 8 leaves in total in each DC',
      { dcs: 2, spine: '4 perDc', leaf: '8 perDc' },
    ],
    [
      // "per DC" is for the spines alone.
      'Build 2 DCs with 2 spines per DC and 8 leaves and 4 border leaves in total',
      { dcs: 2, spine: '2 perDc', leaf: '8 total', borderLeaf: '4 total' },
    ],
    [
      'Build 2 DCs with 2 spines per DC and 4 leafs and 4 border leafs in total',
      { dcs: 2, spine: '2 perDc', leaf: '4 total', borderLeaf: '4 total' },
    ],
    [
      'Build 2 DCs with 4 spines in total and 8 leaves and 6 border leaves in total in each DC',
      { dcs: 2, spine: '4 total', leaf: '8 perDc', borderLeaf: '6 perDc' },
    ],
    [
      'Build 2 DCs with 2 spine switches, 4 leaf switches and 2 border leaf switches each',
      { dcs: 2, spine: '2 perDc', leaf: '4 perDc', borderLeaf: '2 perDc' },
    ],
    [
      'Build 2 DCs with 2 spines each and 8 leaves',
      { dcs: 2, spine: '2 perDc', leaf: '8 either' },
    ],
    [
      // What each has comes after, and is not for the spines.
      'Build 2 DCs with 4 spines in total, each DC has 8 leaves',
      { dcs: 2, spine: '4 total', leaf: '8 perDc' },
    ],
    [
      'Build 2 DCs with 4 spines, each DC has 8 leaves',
      { dcs: 2, spine: '4 either', leaf: '8 perDc' },
    ],
    [
      'Build 2 DCs: Dallas and Austin, with 4 spines',
      { dcs: 2, spine: '4 either' },
    ],
    [
      'Build 2 DCs (Dallas and Austin): 2 spines and 4 leaves',
      { dcs: 2, spine: '2 perDc', leaf: '4 perDc' },
    ],
    [
      'Build 2 DCs and 18 spokes connected to 2 hubs',
      { dcs: 2, hub: '2 either', spoke: '18 total' },
    ],
    [
      // Two numbers for one thing.
      'Build 2 DCs with 2 spines, the second with 4 spines, and 18 spokes',
      { dcs: 2, spoke: '18 total' },
    ],
  ])('%s', (request, expected) => {
    const { dcs, counts } = asked(request);
    expect({
      ...(dcs ? { dcs } : {}),
      ...Object.fromEntries(
        Object.entries(counts).map(([role, c]) => [
          role,
          `${c.count} ${c.scope}`,
        ]),
      ),
    }).toEqual(expected);
  });

  it.each([
    'Add 2 spines and 4 leaves',
    'Connect 18 more spokes to the 2 hubs and make them blue',
    'Build 18 spokes and connect them to the existing 2 hubs',
    'How many spines do 2 DCs with 18 spokes need?',
    'Build a campus with 2 cores and 4 access switches',
    'Build 18 spokes',
    'Build 2 leaf pairs with 4 spine uplinks',
    'Make the 2 spines red',
    'Draw 2 sites with a firewall each',
    '',
  ])('is left alone when it is not plainly a new network: %s', (request) => {
    expect(requestedFabric(request)).toBeNull();
  });

  it.each([
    ['every spoke connects to every hub', 'allHubs'],
    ['every spoke connects to all of the hubs', 'allHubs'],
    ['every spoke connects to all of the 4 SD-WAN hubs', 'allHubs'],
    ['connect each of the spokes to all 4 SD-WAN hubs', 'allHubs'],
    ['the spokes are single-homed', 'singleHub'],
    ['each spoke connects to one hub', 'singleHub'],
    ['each spoke connects to one hub in each DC', 'oneHubPerDc'],
    ['spokes use their local DC only', 'localDc'],
    ['18 single-homed spokes', 'singleHub'],
    ['with single-homed servers', undefined],
    ['each spoke connects to all hubs in the local DC', undefined],
    ['spokes must not be single-homed', undefined],
    ['spokes connect to the hubs', undefined],
    ['half the spokes connect to one hub', undefined],
    ['spokes 1-9 connect to one hub and the rest to all hubs', undefined],
    ['except spoke 3, every spoke connects to every hub', undefined],
    ['the first 9 spokes connect to one hub', undefined],
    ['the last 3 connect to one hub', undefined],
    ['some spokes connect to one hub', undefined],
    ['the other spokes connect to one hub', undefined],
    ['9 connect to 1 hub and the other 9 to both hubs', undefined],
    ['9 connect to one hub, 9 to all hubs', undefined],
    ['all 18 connect to a single hub', 'singleHub'],
    ['9 are linked to one hub, 9 to all hubs', undefined],
    [
      'of the hubs, the primary is in Dallas, and each spoke connects to one hub',
      'singleHub',
    ],
    ['9 are assigned to one hub, 9 are assigned to both hubs', undefined],
    [
      'of the hubs, 2 are linked to one hub. Each spoke connects to all hubs',
      'allHubs',
    ],
    [
      'of the hubs, 2 are in different DCs. Each spoke connects to all hubs',
      'allHubs',
    ],
    [
      'of the hubs, 2 are linked to the border leaves. Each spoke connects to all hubs',
      'allHubs',
    ],
    // These words are about something other than a part of the spokes.
    ['hubs linked to each other, every spoke connects to every hub', 'allHubs'],
    ['with some labels, every spoke connects to every hub', 'allHubs'],
  ])('policy: %s', (words, attach) => {
    expect(asked(`Build 2 DCs with 2 hubs and 4 spines, ${words}`).attach).toBe(
      attach,
    );
  });

  it('policy: in a request told in steps', () => {
    expect(
      asked(
        'First build 2 DCs with 2 hubs and 18 spokes. Connect each spoke to all hubs',
      ).attach,
    ).toBe('allHubs');
  });
});

describe('what else the words settle', () => {
  it.each([
    ['no hubs', { hubs: false, tunnels: false }],
    ['without any SD-WAN hubs', { hubs: false, tunnels: false }],
    ['no SD-WAN, plain links to the hubs', { hubs: true, tunnels: false }],
    ['border leaves connect to the hubs', { hubs: true, borderToHub: true }],
    ['hubs attached to the border leaves', { hubs: true, borderToHub: true }],
    ['the border leaves and hubs must be connected', { borderToHub: true }],
    [
      'the hubs and the border leaves are wired together',
      { borderToHub: true },
    ],
    [
      'border leafs and SD-WAN hubs linked to each other',
      { borderToHub: true },
    ],
    ['connect the border leaves and the hubs', { borderToHub: true }],
    ['border leaves and hubs must not be connected', { borderToHub: false }],
    ['do not connect the border leaves and the hubs', { borderToHub: false }],
    ["don't link the hubs and the border leaves", { borderToHub: false }],
    ['border leaves do not connect to the hubs', { borderToHub: false }],
    ['border leaves and hubs connected to the spokes', { borderToHub: false }],
    ['border leaves and hubs and spokes', { borderToHub: false }],
    // In one list, and not said to be linked.
    ['2 border leaves, hubs linked to spokes', { borderToHub: false }],
  ])('%s', (words, expected) => {
    expect(
      asked(`Build 2 DCs with 4 spines and 18 spokes, ${words}`),
    ).toMatchObject(expected);
  });
});

describe('the diagram of issue 353', () => {
  const doc = parseDoc(
    readFileSync(
      new URL('./__fixtures__/issue-353-one-dc.json', import.meta.url),
      'utf8',
    ),
  )!;

  it('is a valid document, and still not what was asked for', () => {
    expect(validateDocument(doc)).toEqual([]);
    expect(unmetRequest(asked(REQUEST), empty, doc, 'allHubs')).toEqual([
      '2 data centers were asked for and 1 is there (spines with the leaves linked to them)',
      '4 spines were asked for (2 in each data center) and 2 are there',
      '4 access leaves were asked for (2 in each data center) and 2 are there',
      '4 border leaves were asked for (2 in each data center) and 2 are there',
      'every border leaf must link to every spine of its data center; not so: Border Leaf 1, Border Leaf 2',
      'every spoke must connect to all 2 hubs; not so: Spoke 1, Spoke 2, Spoke 3, Spoke 4 and 14 more',
      'the links between hubs and spokes must have the type "tunnel"; 18 have not',
    ]);
  });

  it('does not have its single-homed spokes held against it unasked', () => {
    expect(
      unmetRequest(asked(REQUEST), empty, doc).filter((m) =>
        m.includes('every spoke'),
      ),
    ).toEqual([]);
  });
});

describe('what the builder draws', () => {
  it.each([1, 2])('meets the request with %d hub(s) a site', (hubsPerDc) => {
    expect(missing(built({ hubsPerDc }), REQUEST, 'allHubs')).toEqual([]);
  });

  it('meets each policy, and no other', () => {
    for (const drawn of FABRIC_ATTACH)
      for (const wanted of FABRIC_ATTACH)
        expect(
          missing(built({ attach: drawn }), REQUEST, wanted).length,
          `${drawn} drawn, ${wanted} wanted`,
        ).toBe(drawn === wanted ? 0 : 1);
  });

  it('is not held to a policy over the one in the request', () => {
    const request = `${REQUEST} The spokes are single-homed.`;
    expect(missing(built({ attach: 'singleHub' }), request, 'allHubs')).toEqual(
      [],
    );
    expect(missing(built(), request, 'allHubs')).toEqual([
      expect.stringContaining('every spoke must connect to one hub'),
    ]);
  });

  it('is found out when it was given the wrong counts', () => {
    expect(missing(built({ dcs: 1 }))[0]).toContain(
      '2 data centers were asked',
    );
    expect(missing(built({ spokes: 17 }))).toEqual([
      '18 spokes were asked for and 17 are there',
    ]);
    expect(missing(built({ spokes: 19 }))).toEqual([
      '18 spokes were asked for and 19 are there',
    ]);
    expect(missing(built({ borderLeavesPerDc: 1 }))).toEqual([
      '4 border leaves were asked for (2 in each data center) and 2 are there',
    ]);
  });
});

describe('one thing wrong in it', () => {
  const broken = (change: (page: Page) => void): string[] => {
    const page = built();
    change(page);
    return missing(page, REQUEST, 'allHubs');
  };
  const without = (id: string) => (page: Page) => {
    page.links = page.links.filter((l) => l.id !== id);
  };

  it.each([
    [without('dc2-spine-1--dc2-leaf-2'), 'every access leaf must link'],
    [without('dc1-spine-2--dc1-border-leaf-1'), 'every border leaf must link'],
    [without('dc2-hub-1--spoke-7'), 'not so: Spoke 7'],
  ])('is named: %#', (change, finding) => {
    expect(broken(change)).toEqual([expect.stringContaining(finding)]);
  });

  it('a tunnel drawn as a line, or drawn twice', () => {
    expect(
      broken((page) => {
        page.links.find((l) => l.type === 'tunnel')!.type = 'line';
      }),
    ).toEqual([expect.stringContaining('"tunnel"; 1 has not')]);
    expect(
      broken((page) => {
        const link = page.links.at(-1)!;
        page.links.push({ ...link, id: 'x', from: link.to, to: link.from });
      }),
    ).toEqual([expect.stringContaining('1 pair of devices is linked more')]);
  });

  it('a border leaf without a hub', () => {
    expect(
      broken((page) => {
        page.links = page.links.filter((l) => l.from !== 'dc1-border-leaf-1');
      }),
    ).toEqual([expect.stringMatching(/hubs must be linked.*Border leaf 1$/)]);
  });

  it('a device in the wrong data center', () => {
    expect(
      broken((page) => {
        for (const link of page.links)
          if (link.to === 'dc2-leaf-2')
            link.from = link.from.replace('dc2', 'dc1');
      }),
    ).toEqual(['not every data center has 2 access leaves']);
  });
});

describe('a part left out', () => {
  const without = (kind: RegExp, page = built()): Page => ({
    ...page,
    nodes: page.nodes.filter((n) => !kind.test(n.id)),
    links: page.links.filter((l) => !kind.test(l.from) && !kind.test(l.to)),
  });
  const cloud = { id: 'inet', type: 'cloud', x: 0, y: 0, label: 'Internet' };

  it('is missed when it was asked for without a number', () => {
    expect(missing(without(/hub/))).toEqual([
      'SD-WAN hubs were asked for and none is there',
    ]);
  });

  it('is not excused by a device of another kind', () => {
    const page = without(/hub|spine|leaf/);
    page.nodes.push(cloud);
    expect(missing(page, 'Build an SD-WAN with 2 hubs and 18 spokes')).toEqual([
      '2 SD-WAN hubs were asked for and 0 are there',
    ]);
  });

  it('is not hidden by a page of something else', () => {
    const legend = { ...blankPage('Legend'), nodes: [cloud] };
    expect(
      unmetRequest(
        asked(REQUEST),
        empty,
        documentOf(built({ dcs: 1 }), legend),
      ),
    ).toContainEqual(expect.stringContaining('2 data centers were asked for'));
  });

  it('is not excused by old ones when new ones are to be made', () => {
    const page = { ...without(/spine|leaf/, built({ dcs: 1 })), id: 'p1' };
    const before = documentOf({ ...without(/spoke/, page), id: 'p1' });
    for (const request of [
      'Build 2 hubs and 18 spokes',
      'Build 2 hubs and 18 spokes, with the spokes linked to the 2 hubs',
    ])
      expect(unmetRequest(asked(request), before, documentOf(page))).toEqual([
        expect.stringContaining('2 SD-WAN hubs were asked for and 0 are there'),
      ]);
  });

  it('may be one that was there before', () => {
    const page = { ...without(/spine|leaf/, built({ dcs: 1 })), id: 'p1' };
    const before = documentOf({ ...without(/spoke/, page), id: 'p1' });
    const request = 'Build 18 spokes with SD-WAN tunnels to the 2 hubs';
    for (const words of [
      request,
      'Build 18 spokes and connect them to our 2 hubs',
      'Build 18 spokes and connect them to both of my 2 hubs',
    ])
      expect(unmetRequest(asked(words), before, documentOf(page))).toEqual([]);
    // Then the spokes have to be linked to it.
    page.links = [];
    expect(unmetRequest(asked(request), before, documentOf(page))).toEqual([
      expect.stringContaining('every spoke must connect to a hub'),
    ]);
  });
});

describe('what is looked at', () => {
  it('is only what is new', () => {
    const old = built({ dcs: 1, spokes: 3 });
    const before = documentOf({ ...old, id: 'p1' });
    const page = built();
    const rename = (id: string) => `new-${id}`;
    const after = documentOf({
      ...old,
      id: 'p1',
      nodes: [
        ...old.nodes,
        ...page.nodes.map((n) => ({ ...n, id: rename(n.id) })),
      ],
      links: [
        ...old.links,
        ...page.links.map((l) => ({
          ...l,
          id: rename(l.id),
          from: rename(l.from),
          to: rename(l.to),
        })),
      ],
    });
    expect(unmetRequest(asked(REQUEST), before, after, 'allHubs')).toEqual([]);
    expect(unmetRequest(asked(REQUEST), before, before)).toEqual([]);
  });

  it('is the page that fits best, as others repeat devices', () => {
    const overview = built();
    const detail = { ...built({ dcs: 1, spokes: 1 }), id: 'detail' };
    expect(
      unmetRequest(asked(REQUEST), empty, documentOf(detail, overview)),
    ).toEqual([]);
  });

  it('is a branch too when it goes by the name of its city', () => {
    const page = built();
    const rename = (id: string) => id.replace('spoke-', 'city');
    for (const node of page.nodes)
      if (node.id.startsWith('spoke-'))
        Object.assign(node, { id: rename(node.id), label: 'Tulsa' });
    for (const link of page.links) link.to = rename(link.to);
    expect(missing(page, REQUEST, 'allHubs')).toEqual([]);
  });

  it('is not judged by names that say nothing', () => {
    const page = built();
    page.links = [];
    page.nodes = page.nodes.map((node, i) => ({
      ...node,
      id: `n${i}`,
      label: `Device ${i}`,
    }));
    expect(missing(page)).toEqual([]);
  });
});

describe('what is told of a network that was built', () => {
  const none = 'there are no direct links between hubs or between data centers';
  const tell = (page: Page, request = REQUEST) =>
    fabricChoices(asked(request), page);

  it('is what the request left open', () => {
    expect(tell(built())).toBe(
      `Worth checking: each data center has 2 SD-WAN hubs; every spoke connects to every hub; ${none}.`,
    );
    expect(fabricChoices(null, built({ hubsPerDc: 1 }))).toBe(
      `Worth checking: each data center has 1 SD-WAN hub; every spoke connects to every hub; ${none}.`,
    );
    expect(
      tell(
        built(),
        'Build 2 DCs with 2 spines and 2 hubs each, and every spoke connected to all hubs',
      ),
    ).toBe(`Worth checking: ${none}.`);
    expect(tell(built({ dcs: 1 }))).toMatch(/direct links between hubs\.$/);
  });

  it('is where the hubs went when only their number was given', () => {
    for (const hubs of ['4 hubs in total', '4 hubs'])
      expect(
        tell(built(), `Build 2 DCs with 2 spines each, ${hubs} and 18 spokes`),
      ).toContain('each data center has 2 SD-WAN hubs');
  });

  it.each([
    ['allHubs', 'every spoke connects to every hub'],
    ['oneHubPerDc', 'every spoke connects to one hub in each data center'],
    ['localDc', 'every spoke connects to the hubs of one data center'],
    ['singleHub', 'every spoke connects to one hub'],
  ] as const)('is the policy %s', (attach, words) => {
    expect(tell(built({ attach }))).toContain(`; ${words}; `);
  });

  it('is what is there in the end, not what the builder drew', () => {
    const with_ = (from: string, to: string): Page => {
      const page = built();
      return {
        ...page,
        links: [...page.links, { id: 'extra', type: 'line', from, to }],
      };
    };
    expect(tell(with_('dc1-hub-1', 'dc2-hub-1'))).not.toContain('direct links');
    expect(tell(with_('dc1-spine-1', 'dc2-spine-1'))).not.toContain(
      'direct links',
    );
    const page = built();
    const fewer = {
      ...page,
      links: page.links.filter((l) => ![l.from, l.to].includes('spoke-1')),
    };
    expect(tell(fewer)).not.toContain('every spoke');
    expect(tell(blankPage('Empty'))).toBe('');
  });
});

describe('a request that adds to a network', () => {
  it.each([
    'Add one more spoke connected to all the hubs.',
    'Add two more spokes connected to all the hubs',
    'Add a new branch site called Denver and connect it to every hub.',
    'Create another spoke in DC 1',
    'Add 2 hubs to each of the 2 data centers',
    'Add a new spoke to the 2 DCs',
    'Connect 3 more branches to both hubs in all data centers',
    'Add 2 leaves to DC1',
    'Add a spoke to our 2 London data centers',
    'Add a spoke to the network',
    'Add 3 switches and connect them to each data center',
  ])('is told: %s', (request) => {
    expect(addsToNetwork(request)).toBe(true);
  });

  it('is about the network that is there, though that is called new', () => {
    expect(addsToNetwork('Add a spoke to our new network')).toBe(true);
  });

  it.each([
    REQUEST,
    'Build 2 DCs with 2 spines, 2 leaves and 2 border leaves each, connect 18 spokes to all hubs',
    'Add 2 data centers with 2 spines each and 18 spokes',
    'Add another data center with 2 hubs',
    'Add our new fabric with two leaves and two hubs',
    'Build 2 identical data centers with 2 border leaves each and 18 spokes, and connect the spokes to both hubs',
    'Add 2 brand new regional DCs and connect them to the hubs',
    'Add a third DC with border leaves and hubs',
    'Add 2 more spine-leaf fabrics with 4 spokes',
    'Add a page with a new SD-WAN network of 12 spokes',
    'Build it again with 6 more spokes',
    'Make a diagram with 2 hubs and 18 spokes',
    'Rename Spoke 1 to Denver',
  ])('is told from one for a new network: %s', (request) => {
    expect(addsToNetwork(request)).toBe(false);
  });
});

describe('counts for the builder', () => {
  const settled = (request: string, given: Partial<FabricIntent> = {}) =>
    asRequested(asked(request), { ...INTENT, ...given });
  const hubs = (words: string) =>
    `Build 2 DCs with 2 spines each, ${words} and 18 spokes`;

  it('stay as they are when they give what was asked for', () => {
    expect(settled(REQUEST)).toEqual(INTENT);
    expect(settled(hubs('4 hubs in total'))).toEqual(INTENT);
    expect(settled(hubs('2 hubs per DC'))).toEqual(INTENT);
  });

  it('are those of the request where it settles them', () => {
    expect(settled(hubs('4 hubs in total'), { hubsPerDc: 4 }).hubsPerDc).toBe(
      2,
    );
    // Left out, there would be two in each.
    expect(settled(hubs('2 hubs in total')).hubsPerDc).toBe(1);
    expect(settled(REQUEST, { dcs: 1, spokes: 36 })).toEqual(INTENT);
    expect(
      settled('Build 2 DCs with 2 leaves per DC and 18 spokes', {
        leavesPerDc: 4,
      }).leavesPerDc,
    ).toBe(2);
  });

  it('are those of a list that ends in what is said of all of it', () => {
    const request = (sep: string) =>
      `Build 2 DCs with 2 spines per DC, 4 leafs${sep}4 border leafs in total, 2 hubs per DC and 18 spokes`;
    const wrong = { ...INTENT, leavesPerDc: 4 };
    expect(settled(request(' and '), wrong)).toEqual(INTENT);
    // With a comma it may be for the last one: that is for the check.
    expect(settled(request(', '), wrong)).toEqual(wrong);
  });

  it('are left for the check where the scope is only gathered', () => {
    // "(2 spines, 2 leafs, …)" after the data centers.
    const wrong = { ...INTENT, leavesPerDc: 4 };
    expect(settled(REQUEST, wrong)).toEqual(wrong);
  });

  it('come with the policy of the request', () => {
    const request = hubs('2 hubs per DC').replace(
      '18 spokes',
      '18 single-homed spokes',
    );
    expect(settled(request).attach).toBe('singleHub');
    expect(settled(REQUEST, { attach: 'localDc' }).attach).toBe('localDc');
  });

  it('are left alone where it does not', () => {
    for (const hubsPerDc of [1, 2, 3])
      for (const words of ['2 hubs', '3 hubs in total'])
        expect(settled(hubs(words), { hubsPerDc }).hubsPerDc).toBe(hubsPerDc);
  });
});
