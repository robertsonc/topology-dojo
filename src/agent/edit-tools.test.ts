/**
 * The assistant's add, change and remove tools: what a small model gets wrong
 * must be put right or refused in words it can act on, and what it leaves out
 * must end up in a sensible place.
 */
import { describe, expect, it } from 'vitest';
import { buildFabric } from '../api/fabric.js';
import type { LayerDef } from '../api/layers.js';
import { analyzeLayout } from '../api/layout.js';
import {
  blankPage,
  sampleDocument,
  type Page,
  type TopologyDocument,
} from '../pages/model.js';
import { withDocumentHitBoxes } from '../render/hit-boxes.js';
import { inspectPage } from '../render/inspect.js';
import {
  ChatToolbox,
  WRITE_TOOL,
  type ChatToolboxOptions,
} from './chat-tools.js';
import {
  asksForSeveral,
  leftUnlinked,
  onlyConnects,
  saysPlainLink,
} from './linking.js';
import { SYSTEM_PROMPT } from './prompt.js';
import { TurnWorkspace } from './turn-workspace.js';

function open(
  page: Partial<Page> = {},
  options: Partial<ChatToolboxOptions> = {},
  layers?: LayerDef[],
) {
  const document = {
    title: 'Campus',
    customNodes: [],
    ...(layers ? { layers } : {}),
    pages: [
      { ...blankPage('Frame 1'), id: 'p1' },
      { ...blankPage('Frame 1 copy'), id: 'p2', ...page },
    ],
  } as unknown as TopologyDocument;
  const turn = new TurnWorkspace('w1', 1, document);
  const box = new ChatToolbox({
    turn,
    openPageId: 'p2',
    reads: {} as never,
    renderDocument: () => '',
    consumeWrite: async () => {},
    ...options,
  });
  const call = async (name: string, args: unknown) => {
    const outcome = await box.call(name, JSON.stringify(args));
    return {
      ...outcome,
      said: JSON.parse(outcome.content) as Record<string, unknown>,
    };
  };
  const at = (id: string) =>
    turn.document.pages[1]!.nodes.find((node) => node.id === id)!;
  return { turn, call, at, page: () => turn.document.pages[1]! };
}

const device = (id: string, row?: number, type = 'switch') => ({
  id,
  type,
  label: id.replace('-', ' '),
  ...(row ? { row } : {}),
});
const many = (name: string, count: number, row?: number) =>
  Array.from({ length: count }, (_, i) => device(`${name}-${i + 1}`, row));
const up = (a: number, b: number) => a - b;
const names = (list: { id: string }[]) => list.map(({ id }) => id);

/** A diagram with a core, an edge, and the link between them. */
const branch: Partial<Page> = {
  nodes: [
    { id: 'hub', type: 'ec', x: 500, y: 200, label: 'EC-Hub' },
    { id: 'spoke', type: 'ec', x: 500, y: 520, label: 'EC-Branch' },
  ],
  links: [{ id: 'wan', type: 'line', from: 'hub', to: 'spoke' }],
};

describe('adding devices and links', () => {
  it('builds a spine-leaf fabric from lists, laid out in rows', async () => {
    const { turn, call, at, page } = open();
    const [spines, leaves] = [many('spine', 2, 1), many('leaf', 4, 2)];
    const { said, ok } = await call('add_elements', {
      nodes: [...spines, ...leaves],
      mesh: [{ from: names(spines), to: names(leaves) }],
    });
    expect(ok).toBe(true);
    expect(said).toMatchObject({
      staged: 14,
      pageNow: { nodes: 6, links: 8, zones: 0 },
    });
    expect(said).not.toHaveProperty('fixThese');
    expect(turn.operations).toHaveLength(14);
    expect(turn.document.pages[0]!.nodes).toHaveLength(0);
    expect(new Set(names(page().links)).size).toBe(8);

    expect(at('spine-1').y).toBe(at('spine-2').y);
    expect(at('leaf-1').y).toBe(at('leaf-4').y);
    expect(at('leaf-1').y - at('spine-1').y).toBeGreaterThan(140);
    // Both rows centred on the page.
    const [width] = blankPage('').viewBox.split(' ').slice(2).map(Number);
    expect(at('spine-1').x + at('spine-2').x).toBe(width);
    expect(at('leaf-1').x + at('leaf-4').x).toBe(width);
    expect(analyzeLayout(turn.document)).toEqual([]);
  });

  it('gets the same result however the work is split up', async () => {
    const [spines, leaves] = [many('spine', 2, 1), many('leaf', 4, 2)];
    const mesh = [{ from: names(spines), to: names(leaves) }];
    const whole = open();
    await whole.call('add_elements', { nodes: [...spines, ...leaves], mesh });
    const parts = open();
    await parts.call('add_elements', { nodes: spines });
    await parts.call('add_elements', { nodes: leaves });
    await parts.call('add_elements', { mesh });
    expect(parts.page()).toEqual(whole.page());
    expect(parts.turn.operations).toEqual(whole.turn.operations);
  });

  it('takes what was already staged in its stride', async () => {
    const { turn, call } = open();
    const nodes = many('spine', 2, 1);
    const links = [{ from: 'spine-1', to: 'spine-2', label: 'Peer' }];
    await call('add_elements', { nodes, links });
    const again = await call('add_elements', {
      nodes: [...nodes, device('leaf-1', 2)],
      links: [...links, { from: 'spine-1', to: 'leaf-1' }],
    });
    expect(again.ok).toBe(true);
    expect(again.said).toMatchObject({
      thereAlready: ['spine-1', 'spine-2', 'spine-1 – spine-2'],
      pageNow: { nodes: 3, links: 2 },
    });
    expect(turn.operations).toHaveLength(5);
    // Nothing new at all is fine too.
    const nothing = await call('add_elements', { nodes });
    expect(nothing.said).toMatchObject({ staged: 0, stagedInTotal: 5 });
  });

  it('does not take a new device for one the diagram had', async () => {
    const { turn, call } = open(branch);
    const taken = await call('add_elements', {
      nodes: [{ id: 'hub', type: 'firewall', label: 'Firewall' }],
    });
    expect(taken.ok).toBe(false);
    expect(taken.activity.detail).toContain('already a device');
    // Naming one as it is, to link to it, is not adding it.
    const named = await call('add_elements', {
      nodes: [
        { id: 'hub', type: 'ec', label: 'EC-Hub' },
        device('fw', undefined, 'firewall'),
      ],
      links: [{ from: 'hub', to: 'fw' }],
    });
    expect(named.ok).toBe(true);
    expect(turn.operations).toHaveLength(2);
  });

  it('finds a device by its label, and names those there are if not', async () => {
    const { call, page } = open(branch);
    await call('add_elements', { links: [{ from: 'ec-hub', to: 'spoke' }] });
    expect(page().links.at(-1)).toMatchObject({ from: 'hub', to: 'spoke' });
    const lost = await call('add_elements', {
      links: [{ from: 'hub', to: 'leaf-9' }],
    });
    expect(lost.activity.detail).toContain('"leaf-9"');
    expect(lost.activity.detail).toContain('hub, spoke');
  });

  describe('a pair named more than once', () => {
    const [spines, leaves] = [many('spine', 2, 1), many('leaf', 4, 2)];
    const nodes = [...spines, ...leaves];
    const mesh = { from: names(spines), to: names(leaves) };
    const back = { from: mesh.to, to: mesh.from };
    const list = ({ from, to }: typeof mesh) =>
      from.flatMap((a) => to.map((b) => ({ from: a, to: b })));
    const pairs = (page: Page) =>
      new Set(page.links.map((l) => [l.from, l.to].sort().join()));

    it.each<[string, object[]]>([
      ['in links and in mesh', [{ nodes, links: list(mesh), mesh: [mesh] }]],
      [
        'in links with its ports, and in mesh',
        [
          {
            nodes,
            links: list(mesh).map((l) => ({ ...l, fromLabel: 'Eth1' })),
            mesh: [mesh],
          },
        ],
      ],
      ['in mesh from both ends', [{ nodes, mesh: [mesh, back] }]],
      [
        'in links from both ends',
        [{ nodes, links: [mesh, back].flatMap(list) }],
      ],
      ['in two calls', [{ nodes, links: list(mesh) }, { mesh: [back] }]],
    ])('%s is one link', async (_, calls) => {
      const { call, page } = open();
      for (const args of calls) {
        const { ok, said } = await call('add_elements', args);
        expect(ok).toBe(true);
        expect(said).not.toHaveProperty('nowSeveralLinksBetween');
      }
      expect(page().links).toHaveLength(8);
      expect(pairs(page()).size).toBe(8);
    });

    it('is asked about where it could be meant, and drawn as often as told', async () => {
      const { turn, call, page } = open(branch);
      const link = { from: 'hub', to: 'spoke', type: 'tunnel' };
      const twice = await call('add_elements', { links: [link, link] });
      expect(twice.ok).toBe(false);
      expect(twice.activity.detail).toContain('listed twice');
      expect(twice.activity.detail).toContain('"count"');
      expect(turn.operations).toEqual([]);

      await call('add_elements', { links: [{ ...link, count: 2 }] });
      expect(page().links.map((l) => l.type)).toEqual([
        'line',
        'tunnel',
        'tunnel',
      ]);
      expect(page().links[1]).not.toHaveProperty('count');
      // One more like the one that was there.
      await call('add_elements', {
        links: [{ from: 'spoke', to: 'hub', count: 2 }],
      });
      expect(page().links.filter((l) => l.type === 'line')).toHaveLength(2);
    });

    it('keeps a link and a protocol over it apart', async () => {
      const { call, page } = open();
      await call('add_elements', {
        nodes,
        mesh: [mesh, { ...mesh, type: 'tunnel' }],
      });
      expect(page().links).toHaveLength(16);
      expect(pairs(page()).size).toBe(8);
      const ports = ['Eth1', 'Eth2'].map((fromLabel) => ({
        from: 'spine-1',
        to: 'spine-2',
        fromLabel,
      }));
      await call('add_elements', { links: ports });
      expect(page().links).toHaveLength(18);
    });
  });

  it('says that two devices now have several links', async () => {
    const { call } = open(branch);
    const { said } = await call('add_elements', {
      links: [{ from: 'hub', to: 'spoke', type: 'tunnel' }],
    });
    expect(said.nowSeveralLinksBetween).toEqual(['hub – spoke']);
  });

  it('names every mistake at once and keeps none of the call', async () => {
    const { turn, call } = open();
    const { ok, activity } = await call('add_elements', {
      nodes: [device('a'), device('b', 1, 'spaceship')],
      links: [
        { from: 'a', to: 'ghost' },
        { from: 'a', to: 'a' },
      ],
    });
    expect(ok).toBe(false);
    for (const words of ['nodes[1]', 'links[0]', 'links[1]'])
      expect(activity.detail).toContain(words);
    expect(turn.operations).toHaveLength(0);
    // A refused call leaves nothing behind for the layout either.
    await call('add_elements', { nodes: [device('c')] });
    expect(names(turn.document.pages[1]!.nodes)).toEqual(['c']);
  });

  it('puts a wrong page right only when it can say which there are', async () => {
    const { call } = open();
    const { activity } = await call('add_elements', {
      pageId: ' row-4',
      nodes: [device('a')],
    });
    expect(activity.detail).toContain('"p1", "p2"');
  });

  it('reads a list that arrived as text', async () => {
    const { call, page } = open();
    const { ok } = await call('add_elements', {
      nodes: JSON.stringify([device('a')]),
    });
    expect(ok).toBe(true);
    expect(page().nodes).toHaveLength(1);
  });
});

describe('where new devices go', () => {
  it('between the two they connect, with nothing else moved', async () => {
    const { call, at, turn } = open(branch);
    await call('remove_elements', { ids: ['wan'] });
    await call('add_elements', {
      nodes: [device('fw', undefined, 'firewall')],
      links: [
        { from: 'hub', to: 'fw' },
        { from: 'fw', to: 'spoke' },
      ],
    });
    expect(at('fw')).toMatchObject({ x: 500, y: 360 });
    expect(turn.operations.map((op) => op.type).sort()).toEqual([
      'element.add',
      'element.add',
      'element.add',
      'element.remove',
    ]);
  });

  it('into a link, which it replaces', async () => {
    const { call, at, page, turn } = open({
      ...branch,
      links: [
        {
          id: 'wan',
          type: 'tunnel',
          from: 'hub',
          to: 'spoke',
          label: 'Uplink',
          fromLabel: 'wan0',
          toLabel: 'lan1',
          color: '#ff0000',
        },
      ],
    });
    const fw = { ...device('fw', undefined, 'firewall') };
    const { said } = await call('add_elements', {
      // Named the other way round, and with one of the links listed anyway.
      nodes: [{ ...fw, between: ['spoke', 'EC-Hub'] }],
      links: [{ from: 'fw', to: 'spoke', type: 'tunnel' }],
    });
    expect(said).toMatchObject({ pageNow: { nodes: 3, links: 2 } });
    expect(said).not.toHaveProperty('check');
    expect(page().links).toEqual([
      { id: 'fw-spoke', type: 'tunnel', from: 'fw', to: 'spoke' },
      {
        id: 'hub-fw',
        type: 'tunnel',
        from: 'hub',
        to: 'fw',
        label: 'Uplink',
        fromLabel: 'wan0',
        color: '#ff0000',
      },
    ]);
    expect(at('fw')).toMatchObject({ x: 500, y: 360 });
    expect(turn.document.pages[1]!.nodes[0]).toEqual(branch.nodes![0]);
  });

  it('into the zone around its place, as it would show up as a stray', async () => {
    // The diagram from staging: everything in one zone.
    const { call, page, turn } = open();
    const [spines, leaves] = [many('spine', 2, 1), many('leaf', 4, 2)];
    const all = names([...spines, ...leaves]);
    await call('add_elements', {
      nodes: [...spines, ...leaves],
      mesh: [{ from: names(spines), to: names(leaves) }],
      zones: [{ label: 'Data center', nodes: all }],
    });
    const across = page()
      .nodes.slice(2)
      .map((node) => node.x);
    expect(across).toEqual([...across].sort(up));
    const next = open(turn.document.pages[1]);
    await next.call('add_elements', {
      nodes: [
        {
          ...device('fw-1', undefined, 'firewall'),
          between: ['spine-1', 'leaf-1'],
        },
        device('leaf-5'),
        device('isp', undefined, 'cloud'),
      ],
      links: [{ from: 'isp', to: 'spine-2' }],
      mesh: [{ from: names(spines), to: ['leaf-5'] }],
    });
    expect(next.page().zones[0]!.nodes).toEqual([...all, 'fw-1', 'leaf-5']);
    expect(next.page().links).toHaveLength(12);
    expect(next.page().nodes.slice(0, 6)).toEqual(page().nodes);
    expect(analyzeLayout(next.turn.document)).toEqual([]);
  });

  it('into one of several links only when it is clear which', async () => {
    const { call, turn } = open({
      ...branch,
      links: [
        ...branch.links!,
        { id: 'vpn', type: 'tunnel', from: 'hub', to: 'spoke', label: 'VPN' },
      ],
    });
    const { ok, activity } = await call('add_elements', {
      nodes: [
        { ...device('fw', undefined, 'firewall'), between: ['hub', 'spoke'] },
      ],
    });
    expect(ok).toBe(false);
    expect(activity.detail).toContain('"wan", "vpn" VPN');
    expect(turn.operations).toHaveLength(0);
  });

  it('points out the old link when the new device goes around it', async () => {
    // What the model did on staging for "Add a firewall between …".
    const { call } = open(branch);
    const around = await call('add_elements', {
      nodes: [device('fw', undefined, 'firewall')],
      links: [
        { from: 'hub', to: 'fw' },
        { from: 'fw', to: 'spoke' },
      ],
    });
    expect(around.said.check).toEqual([
      expect.stringContaining('remove "wan"') as string,
    ]);
    // A switch linked to both of a pair is no detour.
    const pair = open();
    const { said } = await pair.call('add_elements', {
      nodes: [device('core-1', 1), device('core-2', 1), device('acc', 2)],
      links: [{ from: 'core-1', to: 'core-2', label: 'VSX' }],
      mesh: [{ from: ['core-1', 'core-2'], to: ['acc'] }],
    });
    expect(said).not.toHaveProperty('check');
    expect(said).toMatchObject({ added: { nodes: 3, links: 3 } });
  });

  it('on in the row that others of its kind are in', async () => {
    const { call, at, turn } = open({
      nodes: [
        { id: 's1', type: 'switch', x: 400, y: 200, label: 'S1' },
        { id: 's2', type: 'switch', x: 560, y: 200, label: 'S2' },
        { id: 'l1', type: 'switch', x: 320, y: 400, label: 'L1' },
        { id: 'l2', type: 'switch', x: 480, y: 400, label: 'L2' },
        { id: 'l3', type: 'switch', x: 640, y: 400, label: 'L3' },
      ],
      links: ['l1', 'l2', 'l3'].flatMap((to) =>
        ['s1', 's2'].map((from) => ({
          id: `${from}-${to}`,
          type: 'line',
          from,
          to,
        })),
      ),
    });
    await call('add_elements', {
      nodes: [device('l4'), device('l5')],
      mesh: [{ from: ['s1', 's2'], to: ['l4', 'l5'] }],
    });
    expect(at('l4')).toMatchObject({ x: 800, y: 400 });
    expect(at('l5')).toMatchObject({ x: 960, y: 400 });
    expect(analyzeLayout(turn.document)).toEqual([]);
  });

  it('together, clear of what was there, when they are a group of their own', async () => {
    // "Build a 2-spine, 4-leaf fabric" on a page that has a hub and a branch.
    const { call, at, page, turn } = open(branch);
    const [spines, leaves] = [many('spine', 2, 1), many('leaf', 4, 2)];
    await call('add_elements', { nodes: [...spines, ...leaves] });
    await call('add_elements', {
      mesh: [{ from: names(spines), to: names(leaves) }],
    });
    expect(page().nodes.slice(0, 2)).toEqual(branch.nodes);
    expect(at('spine-1').y).toBe(at('spine-2').y);
    expect(new Set(leaves.map(({ id }) => at(id).y)).size).toBe(1);
    const across = [...spines, ...leaves].map(({ id }) => at(id).x);
    expect(across.slice(0, 2)).toEqual([...across.slice(0, 2)].sort(up));
    expect(across.slice(2)).toEqual([...across.slice(2)].sort(up));
    expect(at('leaf-1').y).toBeGreaterThan(at('spine-1').y + 100);
    expect(at('spine-1').x + at('spine-2').x).toBe(
      at('leaf-1').x + at('leaf-4').x,
    );
    expect(analyzeLayout(turn.document)).toEqual([]);
  });

  it('under what they hang on, when they are linked to it', async () => {
    const { call, at, turn } = open(branch);
    await call('add_elements', {
      nodes: [device('sw-1'), device('sw-2'), device('ap', undefined, 'ap')],
      links: [
        { from: 'spoke', to: 'sw-1' },
        { from: 'spoke', to: 'sw-2' },
        { from: 'sw-1', to: 'sw-2' },
        { from: 'sw-1', to: 'ap' },
        { from: 'sw-2', to: 'ap' },
      ],
    });
    expect(at('sw-1').y).toBe(at('sw-2').y);
    expect(at('sw-1').y).toBeGreaterThan(520 + 60);
    expect(at('ap').y).toBeGreaterThan(at('sw-1').y);
    expect(analyzeLayout(turn.document)).toEqual([]);
  });

  describe('on the first-run diagram, which has a zone and five links', () => {
    const start = () => {
      const document = sampleDocument();
      const turn = new TurnWorkspace('w1', 1, document);
      const box = new ChatToolbox({
        turn,
        reads: {} as never,
        renderDocument: () => '',
        consumeWrite: async () => {},
      });
      return {
        turn,
        before: document.pages[0]!.nodes,
        call: async (name: string, args: unknown) => {
          const { ok, content } = await box.call(name, JSON.stringify(args));
          expect(ok, content).toBe(true);
        },
        issues: () =>
          withDocumentHitBoxes(turn.document.customNodes, () =>
            analyzeLayout(turn.document),
          ),
      };
    };
    // What the model chose on staging: on EC-Hub, on the SRX and in "Branch".
    const taken = [
      ...many('spine', 2, 1).map((n, i) => ({
        ...n,
        x: 300,
        y: 120 * i + 120,
      })),
      ...many('leaf', 4, 2).map((n, i) => ({ ...n, x: 530, y: 120 * i + 120 })),
    ];
    const mesh = [
      { from: names(many('spine', 2)), to: names(many('leaf', 4)) },
    ];
    const firewall = {
      ...device('fw-1', undefined, 'firewall'),
      between: ['spine-1', 'leaf-1'],
    };

    const ways: Record<string, (t: ReturnType<typeof start>) => Promise<void>> =
      {
        'without positions': async ({ call }) =>
          call('add_elements', {
            nodes: [...many('spine', 2, 1), ...many('leaf', 4, 2)],
            mesh,
          }),
        'without rows, in three calls': async ({ call }) => {
          await call('add_elements', { nodes: many('spine', 2) });
          await call('add_elements', { nodes: many('leaf', 4) });
          await call('add_elements', { mesh });
        },
        'with positions that are taken': async ({ call }) =>
          call('add_elements', { nodes: taken, mesh }),
        'as operations, with positions that are taken': async ({
          call,
          turn,
        }) => {
          const pageId = turn.document.pages[0]!.id;
          await call(WRITE_TOOL, {
            operations: taken.map(({ row: _row, ...element }) => ({
              type: 'element.add',
              pageId,
              kind: 'nodes',
              element,
            })),
          });
          await call('add_elements', { mesh });
        },
      };
    it.each(Object.keys(ways))('a fabric %s', async (way) => {
      const t = start();
      await ways[way]!(t);
      const page = () => t.turn.document.pages[0]!;
      expect(page().nodes.slice(0, 7)).toEqual(t.before);
      expect([page().nodes.length, page().links.length]).toEqual([13, 13]);
      expect(t.issues()).toEqual([]);
      const y = (id: string) => page().nodes.find((n) => n.id === id)!.y;
      expect(new Set(names(many('leaf', 4)).map(y)).size).toBe(1);
      expect(y('spine-1')).toBe(y('spine-2'));
      expect(y('spine-1')).toBeLessThan(y('leaf-1'));

      await t.call('add_elements', { nodes: [firewall] });
      expect([page().nodes.length, page().links.length]).toEqual([14, 14]);
      expect(t.issues()).toEqual([]);
    });
  });

  it('where the model said, when that is free', async () => {
    const { call, at } = open(branch);
    await call('add_elements', {
      nodes: [{ ...device('a'), x: 200, y: 300 }],
    });
    expect(at('a')).toMatchObject({ x: 200, y: 300 });
    // Next to it is not, so the nearest spot that is.
    await call('add_elements', {
      nodes: [{ ...device('b'), x: 210, y: 300 }],
    });
    expect(at('a')).toMatchObject({ x: 200, y: 300 });
    expect(Math.hypot(at('b').x - 210, at('b').y - 300)).toBeLessThan(160);
    expect(
      Math.abs(at('b').x - 200) + Math.abs(at('b').y - 300),
    ).toBeGreaterThan(60);
  });

  it('where the person wanted it, when that was said', async () => {
    const { call, at } = open();
    await call('add_elements', {
      nodes: [{ ...device('a'), x: 200, y: 300 }, device('b')],
    });
    expect(at('a')).toMatchObject({ x: 200, y: 300 });
    await call('change_elements', { changes: [{ id: 'b', set: { x: 700 } }] });
    const { y } = at('b');
    await call('add_elements', { nodes: [device('c')] });
    expect(at('b')).toMatchObject({ x: 700, y });
  });

  it('in rows that follow the links when no row was given', async () => {
    const { call, at } = open();
    await call('add_elements', {
      nodes: ['core-1', 'core-2', 'acc-1', 'acc-2'].map((id) => device(id)),
      links: [{ from: 'core-1', to: 'core-2' }],
      mesh: [{ from: ['core-1', 'core-2'], to: ['acc-1', 'acc-2'] }],
    });
    expect(at('core-1').y).toBe(at('core-2').y);
    expect(at('acc-1').y).toBe(at('acc-2').y);
    expect(at('acc-1').y).toBeGreaterThan(at('core-1').y);
  });

  it('on a page that grows when the rows are too wide for it', async () => {
    const { call, turn, page } = open();
    const [spines, leaves] = [many('spine', 4, 1), many('leaf', 24, 2)];
    const { ok } = await call('add_elements', {
      nodes: [...spines, ...leaves],
      mesh: [{ from: names(spines), to: names(leaves) }],
    });
    expect(ok).toBe(true);
    expect(page().links).toHaveLength(96);
    expect(analyzeLayout(turn.document)).toEqual([]);
  });

  it('apart from each other on a page with zones', async () => {
    const { call, turn } = open();
    await call('add_elements', {
      nodes: [
        device('hq-fw', 1, 'firewall'),
        device('hq-sw', 2),
        device('br-fw', 1, 'firewall'),
        device('br-sw', 2),
      ],
      links: [
        { from: 'hq-fw', to: 'hq-sw' },
        { from: 'br-fw', to: 'br-sw' },
        { from: 'hq-fw', to: 'br-fw', type: 'tunnel' },
      ],
      zones: [
        { label: 'HQ', nodes: ['hq-fw', 'hq-sw'] },
        { label: 'Branch', nodes: ['br-fw', 'br-sw'] },
      ],
    });
    expect(names(turn.document.pages[1]!.zones)).toEqual([
      'zone-hq',
      'zone-branch',
    ]);
    expect(analyzeLayout(turn.document)).toEqual([]);
  });

  it('clear of others on a crowded page', async () => {
    const { call, turn } = open({
      nodes: Array.from({ length: 60 }, (_, i) => ({
        id: `n${i}`,
        type: 'switch',
        x: 80 + (i % 10) * 100,
        y: 80 + Math.floor(i / 10) * 100,
        label: `N${i}`,
      })),
    });
    const crowd = analyzeLayout(turn.document).length;
    await call('add_elements', {
      nodes: many('new', 6),
      links: many('new', 6).map(({ id }) => ({ from: 'n0', to: id })),
    });
    expect(analyzeLayout(turn.document)).toHaveLength(crowd);
  });
});

describe('changing and removing', () => {
  it('sets and clears fields, whatever kind of element it is', async () => {
    const { call, page } = open(branch);
    const { ok } = await call('change_elements', {
      changes: [
        { id: 'wan', set: { fromLabel: 'wan0', toLabel: 'wan1' } },
        { id: 'EC-Hub', set: { sublabel: 'DC', id: 'x' } },
      ],
    });
    expect(ok).toBe(true);
    expect(page().links[0]).toMatchObject({ fromLabel: 'wan0' });
    expect(page().nodes[0]).toMatchObject({ id: 'hub', sublabel: 'DC' });
    await call('change_elements', {
      changes: [{ id: 'hub', unset: ['sublabel'] }],
    });
    expect(page().nodes[0]).not.toHaveProperty('sublabel');
    const empty = await call('change_elements', { changes: [{ id: 'hub' }] });
    expect(empty.activity.detail).toContain('"set"');
  });

  it('takes the links of a removed device with it', async () => {
    const { call, page } = open(branch);
    const { said } = await call('remove_elements', { ids: ['spoke', 'wan'] });
    expect(said).toMatchObject({
      linksRemovedWithDevices: 1,
      pageNow: { nodes: 1, links: 0 },
    });
    expect(said).not.toHaveProperty('fixThese');
    expect(page().nodes).toHaveLength(1);
    expect((await call('remove_elements', { ids: ['ghost'] })).ok).toBe(false);
  });

  it('leaves the open page out of operations that do not name one', async () => {
    const { call, page } = open();
    const { ok } = await call(WRITE_TOOL, {
      operations: [{ type: 'page.patch', patch: { set: { name: 'DC' } } }],
    });
    expect(ok).toBe(true);
    expect(page().name).toBe('DC');
  });
});

describe('a link written as a field of a device', () => {
  const two: Partial<Page> = {
    nodes: [
      { id: 's1', type: 'switch', x: 300, y: 340, label: 'Switch 1' },
      { id: 's2', type: 'switch', x: 560, y: 340, label: 'Switch 2' },
    ],
  };

  it.each([
    'between',
    'links',
    'linkedTo',
    'connected_to',
    'connections',
    'connect',
    'from',
    'neighbors',
  ])(
    'is refused with the way to do it, and nothing is changed: %s',
    async (field) => {
      const { call, turn } = open(two);
      const { ok, said } = await call('change_elements', {
        changes: [{ id: 's2', set: { label: 'Access', [field]: ['s1'] } }],
      });
      expect(ok).toBe(false);
      expect(said.error).toContain(`"${field}"`);
      expect(said.error).toContain('add_elements with {"links":[{"from":"s2"');
      expect(turn.changesDocument()).toBe(false);
    },
  );

  it('is refused for a new device and in an operation too', async () => {
    const { call, turn } = open(two);
    const calls = [
      call('add_elements', {
        nodes: [{ ...device('s3'), connectedTo: ['s1'] }],
      }),
      call(WRITE_TOOL, {
        operations: [
          {
            type: 'element.patch',
            pageId: 'p2',
            kind: 'nodes',
            elementId: 's2',
            patch: { set: { between: ['s1'] } },
          },
        ],
      }),
      call(WRITE_TOOL, {
        operations: [
          {
            type: 'element.add',
            pageId: 'p2',
            kind: 'nodes',
            element: { ...device('s3'), x: 1, y: 1, linkedTo: 's1' },
          },
        ],
      }),
    ];
    for (const { ok, said } of await Promise.all(calls)) {
      expect(ok).toBe(false);
      expect(said.error).toContain('does not link');
    }
    expect(turn.changesDocument()).toBe(false);
  });

  it('is not seen in the fields that devices and links do have', async () => {
    const { call, page } = open(branch);
    const { ok } = await call('change_elements', {
      changes: [
        { id: 'wan', set: { from: 'spoke', to: 'hub', transport: 'mpls' } },
        {
          id: 'hub',
          set: { linkAttach: { mode: 'ports' }, meta: { peers: 2 } },
        },
      ],
    });
    expect(ok).toBe(true);
    expect(page().links[0]).toMatchObject({ from: 'spoke', to: 'hub' });
  });
});

describe('a link that is there', () => {
  const three: Partial<Page> = {
    nodes: ['r1', 's1', 's2'].map((id, i) => ({
      ...device(id),
      x: 200 + 200 * i,
      y: 200,
    })),
    links: [
      { id: 'l1', type: 'line', from: 'r1', to: 's1' },
      { id: 'l2', type: 'line', from: 'r1', to: 's2' },
    ],
  };
  const move = { changes: [{ id: 'l2', set: { from: 's1' } }] };

  it('is not moved to connect two others', async () => {
    const { call, turn, page } = open(three, {
      request: 'Rename S2 to Access and connect it to S1.',
    });
    const { ok, said } = await call('change_elements', move);
    expect(ok).toBe(false);
    expect(said.error).toContain('add_elements');
    expect(turn.changesDocument()).toBe(false);
    // Its other fields and its direction are free, and so is a new link.
    for (const set of [{ label: 'Up' }, { from: 's2', to: 'r1' }])
      expect(
        (await call('change_elements', { changes: [{ id: 'l2', set }] })).ok,
      ).toBe(true);
    await call('add_elements', { links: [{ from: 's1', to: 's2' }] });
    const [added] = page().links.slice(-1);
    expect(
      (
        await call('change_elements', {
          changes: [{ id: added!.id, set: { to: 'r1' } }],
        })
      ).ok,
    ).toBe(true);
  });

  it('is not moved by saying which ends a new one has', () => {
    for (const request of [
      'Add a link from S2 to S1',
      'Add a switch and add a link from S2 to S1',
      'Add a router and switch 3, with a link from S2 to S1',
    ])
      expect(onlyConnects(request), request).toBe(true);
    expect(onlyConnects('Add R2, then switch S2 over from R1 to R2')).toBe(
      false,
    );
  });

  it('is not moved, but what else the call changes is done', async () => {
    const { call, page } = open(three, {
      request: 'Rename S2 to Access and connect it to S1.',
    });
    const { ok, said } = await call('change_elements', {
      changes: [
        { id: 's2', set: { label: 'Access' } },
        { id: 'l1', set: { from: 's1', to: 's2' } },
      ],
    });
    expect(ok).toBe(true);
    expect(said.notDone).toEqual([
      expect.stringContaining('{"links":[{"from":"s1","to":"s2"}]}') as string,
    ]);
    expect(page().nodes[2]!.label).toBe('Access');
    expect(page().links[0]).toMatchObject({ from: 'r1', to: 's1' });
  });

  it('is not removed to connect two others', async () => {
    const { call, turn } = open(three, {
      request: 'Rename S2 to Access and connect it to S1.',
    });
    const { ok, said } = await call('remove_elements', { ids: ['l1'] });
    expect(ok).toBe(false);
    expect(said.error).toContain('nobody asked to remove it');
    expect(turn.changesDocument()).toBe(false);
    // One that was added in this turn can go again.
    await call('add_elements', { links: [{ from: 's1', to: 's2' }] });
    expect((await call('remove_elements', { ids: ['s1-s2'] })).ok).toBe(true);
    expect(turn.changesDocument()).toBe(false);
  });

  it.each([
    'Add a link from S1 to S2 and remove the one from R1 to S1',
    'Add a firewall between R1 and S1',
    'Take out the uplink of S1 and connect S1 to S2',
    'Add a router and erase the link from R1 to S1',
  ])('is removed when that was asked for: %s', async (request) => {
    const { call } = open(three, { request });
    expect((await call('remove_elements', { ids: ['l1'] })).ok).toBe(true);
  });

  it('is removed when a new device takes its place', async () => {
    const { call, page } = open(three, {
      request: 'Add a firewall to protect S1',
    });
    await call('add_elements', {
      nodes: [{ id: 'fw', type: 'firewall', label: 'Firewall' }],
      links: [
        { from: 'r1', to: 'fw' },
        { from: 'fw', to: 's1' },
      ],
    });
    expect((await call('remove_elements', { ids: ['l1'] })).ok).toBe(true);
    expect((await call('remove_elements', { ids: ['l2'] })).ok).toBe(false);
    expect(page().links).toHaveLength(3);
  });

  it('is pointed out when a new device has none', async () => {
    const request = 'Add two more switches connected to R1';
    const { call, turn } = open(three, { request });
    await call('add_elements', {
      nodes: ['s3', 's4'].map((id) => ({ id, type: 'switch', label: id })),
      links: [{ from: 'r1', to: 's3' }],
    });
    const left = (words: string) =>
      leftUnlinked(words, turn.base, turn.document);
    expect(left(request)).toEqual([
      expect.stringContaining('s4 (s4) is new and has no links') as string,
    ]);
    expect(left('Add two switches')).toEqual([]);
    expect(left('Add an isolated switch and connect R1 to S3')).toEqual([]);
    expect(left('Add two switches, not connected to anything')).toEqual([]);
    await call('add_elements', { links: [{ from: 'r1', to: 's4' }] });
    expect(left(request)).toEqual([]);
  });

  it('is not doubled by a count that is about devices', async () => {
    const { call, page } = open(three, {
      request: 'Add 2 spines and connect them to the 2 leaves',
    });
    await call('add_elements', {
      nodes: [{ id: 'x1', type: 'switch', label: 'Spine 1' }],
      mesh: [{ from: ['x1'], to: ['s1', 's2'], count: 2 }],
    });
    expect(page().links).toHaveLength(4);
  });

  it.each([
    'Move the uplink of S2 from R1 to S1',
    'Reconnect S2 to S1',
    'Connect S2 to S1 instead of R1',
    'Connect S2 to S1 rather than R1',
    'Connect S2 to S1, not to R1',
    "Add a router and switch S2's uplink from R1 to S1",
    'The link of S2 should go to S1',
  ])('is moved when that was asked for: %s', async (request) => {
    const { call, page } = open(three, { request });
    expect((await call('change_elements', move)).ok).toBe(true);
    expect(page().links[1]).toMatchObject({ from: 's1', to: 's2' });
  });

  it('is told of when a change does nothing', async () => {
    const { call } = open(three);
    const same = { changes: [{ id: 'l2', set: { from: 'r1' } }] };
    expect((await call('change_elements', same)).said).toMatchObject({
      nothingChanged: expect.stringContaining('add_elements') as string,
    });
    const { said } = await call('change_elements', {
      changes: [{ id: 's2', set: { label: 'Access' } }],
    });
    expect(said).not.toHaveProperty('nothingChanged');
  });
});

describe('a new link where like devices are linked already', () => {
  const fabric = buildFabric({
    dcs: 2,
    spinesPerDc: 2,
    leavesPerDc: 2,
    borderLeavesPerDc: 2,
    spokes: 18,
  });
  const hubs = fabric.sites.flatMap((site) => site.hubs);
  const openFabric = (options?: Partial<ChatToolboxOptions>) =>
    open(
      { ...structuredClone(fabric.page), id: 'p2' },
      options,
      structuredClone(fabric.layers),
    );
  const ofSpoke = (page: Page, id: string) =>
    page.links.filter((l) => l.from === id || l.to === id);
  const spoke = { id: 'spoke-19', type: 'ec', label: 'Spoke 19' };
  const each = (fields: object = {}) =>
    hubs.map((hub) => ({ from: 'spoke-19', to: hub, ...fields }));
  const mesh = (type?: string) => [{ from: hubs, to: ['spoke-19'], type }];

  it.each([
    ['a mesh', { mesh: mesh() }],
    ['links', { links: each() }],
    ['links called lines', { links: each({ type: 'line' }) }],
    ['tunnels', { links: each({ type: 'tunnel' }) }],
    ['links and a mesh', { links: each({ label: 'WAN' }), mesh: mesh() }],
    ['both types', { links: each({ type: 'line' }), mesh: mesh('tunnel') }],
    [
      'links from both ends',
      {
        links: [
          ...each(),
          ...hubs.map((hub) => ({ from: hub, to: 'spoke-19' })),
        ],
      },
    ],
  ])('is as theirs are, once, when sent as %s', async (_, links) => {
    const { call, page } = openFabric();
    const { ok, said } = await call('add_elements', {
      nodes: [spoke],
      ...links,
    });
    expect(ok).toBe(true);
    expect(said).not.toHaveProperty('fixThese');
    expect(said).toMatchObject({
      added: { nodes: 1, links: 4 },
      linkedAsLikeDevicesAre: 'tunnel',
    });
    expect(
      inspectPage(page(), { maxPerCategory: 1_000 }).findings.filter(
        (f) => f.severity === 'problem' && !/\bcross\b/.test(f.message),
      ),
    ).toEqual([]);
    // Just as those of the spoke beside it.
    const look = (id: string) =>
      ofSpoke(page(), id)
        .map(({ id: _id, label: _label, ...rest }) =>
          JSON.stringify(Object.entries(rest).sort()).replaceAll(id, 'it'),
        )
        .sort();
    expect(look('spoke-19')).toEqual(look('spoke-18'));
  });

  it('is not drawn again by a second call, which can still name it', async () => {
    const { call, page } = openFabric();
    await call('add_elements', { nodes: [spoke], mesh: mesh() });
    await call('add_elements', { links: each({ label: 'WAN' }) });
    await call('add_elements', { mesh: mesh('tunnel') });
    const links = ofSpoke(page(), 'spoke-19');
    expect(links).toHaveLength(4);
    expect(links.every((l) => l.label === 'WAN' && l.type === 'tunnel')).toBe(
      true,
    );
  });

  it('is there several times when that was asked for', async () => {
    const { call, page } = openFabric();
    await call('add_elements', { nodes: [spoke], links: each({ count: 2 }) });
    expect(ofSpoke(page(), 'spoke-19')).toHaveLength(8);
    const named = openFabric();
    await named.call('add_elements', {
      nodes: [spoke],
      links: [...each({ label: 'MPLS' }), ...each({ label: 'Internet' })],
    });
    expect(ofSpoke(named.page(), 'spoke-19')).toHaveLength(8);
  });

  it.each([
    ['by its type', { ...spoke, label: 'Denver' }],
    ['as a branch', { ...spoke, label: 'Denver', type: 'branchoffice' }],
    ['as a site', { ...spoke, label: 'Site Denver', type: 'cloud' }],
  ])('is so for a device with a name of its own, %s', async (_, denver) => {
    const { call, page } = openFabric();
    await call('add_elements', { nodes: [denver], mesh: mesh() });
    expect(ofSpoke(page(), 'spoke-19').map((l) => l.type)).toEqual(
      Array(4).fill('tunnel'),
    );
    expect(
      inspectPage(page(), { maxPerCategory: 1_000 }).findings.filter(
        (f) => f.severity === 'problem' && !/\bcross\b/.test(f.message),
      ),
    ).toEqual([]);
  });

  it('is what the person says it is', async () => {
    const plain = openFabric({
      request: 'Add a spoke with a plain line to each hub',
    });
    await plain.call('add_elements', {
      nodes: [spoke],
      links: each({ type: 'line' }),
    });
    expect(ofSpoke(plain.page(), 'spoke-19').map((l) => l.type)).toEqual(
      Array(4).fill('line'),
    );
    expect(
      ofSpoke(plain.page(), 'spoke-19').some((l) => l.layer || l.fromPort),
    ).toBe(false);
  });

  it('is a line where likeness says nothing', async () => {
    const { call, page } = openFabric();
    const { said } = await call('add_elements', {
      nodes: [device('server-1', undefined, 'server')],
      links: [
        // No other server; hubs and spokes are not linked among themselves.
        { from: 'server-1', to: 'dc1-hub-1' },
        { from: 'dc1-hub-1', to: 'dc1-hub-2' },
        { from: 'spoke-1', to: 'spoke-2' },
      ],
    });
    expect(said).not.toHaveProperty('linkedAsLikeDevicesAre');
    expect(
      page()
        .links.slice(-3)
        .map((l) => l.type),
    ).toEqual(['line', 'line', 'line']);
  });

  it('is a line where like devices are linked in more than one way', async () => {
    const { call, page } = open({
      nodes: ['hub', 'spoke-1', 'spoke-2'].map((id, i) => ({
        ...device(id, undefined, 'ec'),
        x: 200 + 200 * i,
        y: 200,
      })),
      links: [
        { id: 'l1', type: 'line', from: 'hub', to: 'spoke-1' },
        { id: 't1', type: 'tunnel', from: 'hub', to: 'spoke-1' },
      ],
    });
    await call('add_elements', { links: [{ from: 'hub', to: 'spoke-2' }] });
    expect(page().links.at(-1)!.type).toBe('line');
  });

  it('keeps a direction that was asked for, and no facts of the others', async () => {
    const { call, page } = open({
      nodes: ['hub', 'spoke-1', 'spoke-2'].map((id, i) => ({
        ...device(id, undefined, 'ec'),
        x: 200 + 200 * i,
        y: 200,
      })),
      links: ['spoke-1', 'spoke-2'].map((to) => ({
        id: to + '-flow',
        type: 'flow',
        from: 'hub',
        to,
        fromPort: 's' as const,
        toPort: 'n' as const,
        color: '#123456',
        transport: 'mpls',
        vlan: 7,
      })),
    });
    await call('add_elements', {
      nodes: [device('spoke-3', undefined, 'ec')],
      links: [{ from: 'spoke-3', to: 'hub', type: 'flow' }],
    });
    expect(page().links.at(-1)).toEqual({
      id: 'spoke-3-hub',
      type: 'flow',
      from: 'spoke-3',
      to: 'hub',
      fromPort: 'n',
      toPort: 's',
      color: '#123456',
    });
  });

  it.each([
    ['Add one more spoke connected to all the hubs', 4],
    ['Add two more spokes with tunnels to the 2 hubs in each DC', 4],
    ['Add a spoke with two tunnels to each hub', 8],
    ['Add a spoke with redundant links to the hubs', 8],
    // Of what was said before.
    ['Make that two each', 8],
  ])('is there as often as was asked for: %s', async (request, count) => {
    if (count === 4) expect(asksForSeveral(request)).toBe(false);
    for (const links of [
      { links: each({ count: 2 }) },
      { mesh: [{ ...mesh()[0], count: 2 }] },
    ]) {
      const { call, page } = openFabric({ request });
      await call('add_elements', { nodes: [spoke], ...links });
      expect(ofSpoke(page(), 'spoke-19')).toHaveLength(count);
    }
  });

  it('puts one more spoke into every zone that the others are in', async () => {
    const { call, page, turn } = openFabric();
    turn.edit((document) => {
      document.pages[1]!.zones.push(
        { id: 'wan', label: 'WAN', nodes: fabric.spokes },
        {
          id: 'west',
          label: 'West',
          nodes: fabric.spokes,
          parentZone: 'wan',
        },
      );
    }, 'p2');
    await call('add_elements', { nodes: [spoke], mesh: mesh() });
    const inside = page().zones.filter((z) => z.nodes.includes('spoke-19'));
    expect(names(inside)).toEqual(['wan', 'west']);
  });

  it('leaves a branch out of the zone of the spokes beside it', async () => {
    const { call, page, turn } = openFabric();
    turn.edit((document) => {
      document.pages[1]!.zones.push({
        id: 'west',
        label: 'West',
        nodes: fabric.spokes,
      });
    }, 'p2');
    await call('add_elements', {
      nodes: [{ ...spoke, label: 'Denver', type: 'branchoffice' }],
      mesh: mesh(),
      zones: [{ label: 'East', nodes: ['spoke-19'] }],
    });
    const inside = page().zones.filter((z) => z.nodes.includes('spoke-19'));
    expect(inside.map((z) => z.label)).toEqual(['East']);
  });

  it('tells every one of several what is said of them later', async () => {
    const { call, page } = openFabric();
    await call('add_elements', { nodes: [spoke], links: each({ count: 2 }) });
    await call('add_elements', { links: each({ count: 2, label: 'WAN' }) });
    expect(ofSpoke(page(), 'spoke-19').map((l) => l.label)).toEqual(
      Array(8).fill('WAN'),
    );
  });

  it.each([
    ['Add one more spoke connected to all the hubs', []],
    // Of other devices.
    ['Add a spoke like the others and cable the leaf switches', []],
    ['Add a spoke with a plain line to each hub', ['line']],
    ['Add a spoke, and cable it to the hubs', ['line']],
    [
      'Add a spoke with a direct link and a tunnel to each hub',
      ['line', 'tunnel'],
    ],
  ])('has the types that were asked for: %s', async (request, types) => {
    const { call, page } = openFabric({ request });
    // Left out, or "line": a model writes either.
    await call('add_elements', {
      nodes: [spoke],
      links: each(),
      ...(types.includes('tunnel') || !types.length
        ? { mesh: mesh('tunnel') }
        : {}),
    });
    const now = ofSpoke(page(), 'spoke-19').map((l) => l.type);
    expect([...new Set(now)].sort()).toEqual(types.length ? types : ['tunnel']);
    expect(now).toHaveLength(4 * (types.length || 1));
  });

  it.each([
    ['add a spoke with a fiber line to the hub', true],
    ['cable it to both', true],
    ['cable the cores', false],
    ['add a spoke, online by tomorrow', false],
  ])('reads what is said of the spoke and the hub: %s', (request, plain) => {
    const [a, b, core] = ['Spoke 19', 'DC1 Hub 1', 'Core 1'].map((label) => ({
      id: label,
      label,
    }));
    expect(saysPlainLink(request, [a!, b!], [core!])).toBe(plain);
  });
});

describe('building a network from counts', () => {
  const COUNTS = {
    dcs: 2,
    spinesPerDc: 2,
    leavesPerDc: 2,
    borderLeavesPerDc: 2,
    spokes: 18,
  };

  it('fills an empty page, laid out, with what the counts say', async () => {
    // The kinds of page the editor makes: links attached in either way.
    for (const linkAttach of [undefined, 1, 2]) {
      const { call, turn, page } = open(
        linkAttach ? ({ linkAttach } as Partial<Page>) : {},
      );
      const { ok, said } = await call('build_fabric', COUNTS);
      expect(ok).toBe(true);
      expect(said).toMatchObject({
        added: { dataCenters: 2, hubs: 4, spokes: 18, tunnels: 72, links: 96 },
        assumptions: [
          '2 SD-WAN hubs in each data center',
          'every spoke has a tunnel to every hub',
          expect.any(String),
        ],
      });
      expect(said).not.toHaveProperty('onNewPage');
      expect(said).not.toHaveProperty('check');
      expect(turn.document.pages).toHaveLength(2);
      expect(page().nodes).toHaveLength(34);
      expect(
        inspectPage(page(), { maxPerCategory: 1_000 }).findings.filter(
          (f) => f.severity === 'problem' && !/\bcross\b/.test(f.message),
        ),
      ).toEqual([]);
      expect(turn.problems()).toEqual([]);
    }
  });

  it('is not done for a request that adds to a network', async () => {
    const request = 'Add one more spoke connected to all the hubs';
    const used = open(branch, { request });
    const { ok, said } = await used.call('build_fabric', COUNTS);
    expect(ok).toBe(false);
    expect(said.error).toContain('add_elements');
    expect(used.turn.changesDocument()).toBe(false);
    // On an empty page there is nothing to add to.
    expect((await open({}, { request }).call('build_fabric', COUNTS)).ok).toBe(
      true,
    );
  });

  it('goes on a page of its own when the open one is in use', async () => {
    const { call, turn, page } = open(branch);
    const before = structuredClone(page());
    const { said } = await call('build_fabric', COUNTS);
    expect(said).toMatchObject({ onNewPage: 'Network' });
    expect(page()).toEqual(before);
    expect(turn.document.pages.at(-1)!.nodes).toHaveLength(34);
  });

  it('replaces what it built when it is called again', async () => {
    for (const page of [{}, branch]) {
      const { call, turn } = open(page);
      await call('build_fabric', { ...COUNTS, dcs: 1 });
      const pages = turn.document.pages.length;
      const { ok } = await call('build_fabric', { ...COUNTS, spokes: 19 });
      expect(ok).toBe(true);
      expect(turn.document.pages).toHaveLength(pages);
      const drawn = turn.document.pages.find((p) => p.nodes.length > 2)!;
      expect(drawn.nodes).toHaveLength(35);
      expect(drawn.links).toHaveLength(100);
      expect(names(turn.document.layers!)).toEqual([
        'wan-dc1-hub-1',
        'wan-dc1-hub-2',
        'wan-dc2-hub-1',
        'wan-dc2-hub-2',
      ]);
    }
  });

  // Finding room on so full a page takes a while on a busy machine.
  it.each([
    ['an empty page', {}],
    ['a page of its own', branch],
  ])(
    'keeps what was added to it on %s',
    { timeout: 20_000 },
    async (_, start) => {
      const { call, turn } = open(start);
      const { said } = await call('build_fabric', { ...COUNTS, spokes: 20 });
      const pageId = said.onNewPage ? turn.document.pages.at(-1)!.id : 'p2';
      const wire = (to: string) => ({ from: 'inet', to });
      await call('add_elements', {
        pageId,
        nodes: [device('inet', undefined, 'cloud'), device('spoke-21')],
        links: [wire('dc1-hub-1'), wire('dc2-hub-1'), wire('spoke-20')],
      });
      const pages = turn.document.pages.length;
      const again = await call('build_fabric', { ...COUNTS, spokes: 21 });
      expect(again.ok).toBe(true);
      const fewer = await call('build_fabric', COUNTS);
      expect(fewer.ok).toBe(true);

      expect(turn.document.pages).toHaveLength(pages);
      const page = turn.document.pages.find((p) => p.id === pageId)!;
      // 34 of its own, the cloud and the spoke added by hand.
      expect(page.nodes).toHaveLength(36);
      expect(new Set(page.nodes.map((n) => n.id)).size).toBe(36);
      expect(
        page.links.filter((l) => l.from === 'inet').map((l) => l.to),
      ).toEqual(['dc1-hub-1', 'dc2-hub-1']);
      expect(turn.problems()).toEqual([]);
      expect(
        analyzeLayout(turn.document).filter((w) =>
          /overlap|close/.test(w.message),
        ),
      ).toEqual([]);
    },
  );

  it('leaves an id to the device that has it', async () => {
    const { call, turn } = open({});
    await call('build_fabric', COUNTS);
    const pageId = turn.document.pages.find((p) => p.nodes.length)!.id;
    await call('add_elements', {
      pageId,
      nodes: [{ ...device('spoke-19'), label: 'Lab' }],
      links: [{ from: 'spoke-19', to: 'dc1-hub-1' }],
    });
    const page = () => turn.document.pages.find((p) => p.id === pageId)!;
    const lab = () => page().nodes.find((n) => n.id === 'spoke-19');
    // Twice: the renamed one is replaced as the others are.
    for (const spokes of [20, 20, 18]) {
      expect((await call('build_fabric', { ...COUNTS, spokes })).ok).toBe(true);
      expect(lab()?.label).toBe('Lab');
      expect(page().nodes).toHaveLength(16 + spokes + 1);
      const around = (id: string) =>
        page().links.filter((l) => l.from === id || l.to === id).length;
      expect(around('spoke-19')).toBe(1);
      expect(around('spoke-19-2')).toBe(spokes > 18 ? 4 : 0);
    }
    expect(turn.problems()).toEqual([]);

    // Nor does its own change its id when that one is free again.
    await call('build_fabric', { ...COUNTS, spokes: 20 });
    await call('add_elements', {
      pageId,
      nodes: [device('inet', undefined, 'cloud')],
      links: [{ from: 'inet', to: 'spoke-19-2' }],
    });
    await call('remove_elements', { pageId, ids: ['spoke-19'] });
    await call('build_fabric', { ...COUNTS, spokes: 21 });
    expect(page().links.filter((l) => l.from === 'inet')).toMatchObject([
      { to: 'spoke-19-2' },
    ]);
    expect(page().nodes).toHaveLength(16 + 21 + 1);
  });

  it('keeps in the frame what was added beside a larger one', async () => {
    const { call, turn } = open({});
    await call('build_fabric', { ...COUNTS, spokes: 30 });
    const pageId = turn.document.pages.find((p) => p.nodes.length)!.id;
    const page = () => turn.document.pages.find((p) => p.id === pageId)!;
    const right = () => {
      const [x, , w] = page().viewBox.split(' ').map(Number);
      return x! + w!;
    };
    const x = right() - 40;
    turn.edit((document) => {
      document.pages
        .find((p) => p.id === pageId)!
        .anchors.push({ id: 'a', x, y: 300 });
    }, pageId);
    await call('build_fabric', { ...COUNTS, spokes: 6 });
    expect(page().anchors).toHaveLength(1);
    expect(right()).toBeGreaterThan(x);
  });

  it('works after the open page was removed', async () => {
    const { call, turn } = open(branch);
    await call(WRITE_TOOL, {
      operations: [{ type: 'page.remove', pageId: 'p2' }],
    });
    const { ok, said } = await call('build_fabric', COUNTS);
    expect(ok).toBe(true);
    expect(said).toMatchObject({ onNewPage: 'Network' });
    expect(turn.document.pages).toHaveLength(2);
  });

  it('has layers of its own beside those of an earlier one', async () => {
    const first = open();
    await first.call('build_fabric', COUNTS);
    const turn = new TurnWorkspace('w1', 2, first.turn.document);
    const box = new ChatToolbox({
      turn,
      openPageId: 'p2',
      reads: {} as never,
      renderDocument: () => '',
      consumeWrite: async () => {},
    });
    expect((await box.call('build_fabric', JSON.stringify(COUNTS))).ok).toBe(
      true,
    );
    const { layers, pages } = turn.document;
    expect(new Set(names(layers!)).size).toBe(8);
    expect(
      pages.at(-1)!.links.filter((l) => l.layer === 'wan-dc1-hub-1-2'),
    ).toHaveLength(18);
    expect(turn.problems()).toEqual([]);
  });

  it('points out what the model had begun by hand', async () => {
    const { call } = open();
    await call('add_elements', { nodes: many('spine', 2) });
    const { said } = await call('build_fabric', COUNTS);
    expect(said).toMatchObject({
      onNewPage: 'Network',
      check: [expect.stringContaining('spine-1, spine-2. Remove them')],
    });
  });

  it('keeps its layout where the app had placed the same ids', async () => {
    const { call, at } = open();
    await call('add_elements', { nodes: many('spoke', 3) });
    await call('remove_elements', { ids: ['spoke-1', 'spoke-2', 'spoke-3'] });
    await call('build_fabric', COUNTS);
    await call('change_elements', {
      changes: [{ id: 'spoke-9', set: { label: 'Tulsa' } }],
    });
    expect(at('spoke-1').y).toBe(at('spoke-9').y);
    expect(at('spoke-2').x - at('spoke-1').x).toBe(
      at('spoke-9').x - at('spoke-8').x,
    );
  });

  it('says what is wrong with a count, and builds nothing', async () => {
    const { call, turn } = open();
    for (const counts of [
      { ...COUNTS, dcs: 9 },
      { ...COUNTS, spokes: 60 },
    ])
      expect((await call('build_fabric', counts)).ok).toBe(false);
    expect(turn.operations).toHaveLength(0);
  });
});

it('the examples in the prompt work as written', async () => {
  const examples = [
    ...SYSTEM_PROMPT.matchAll(/^(\w+_elements|build_fabric) (\{.*\})$/gm),
  ];
  expect(examples).toHaveLength(4);
  const { call, turn } = open();
  for (const [index, [, name, args]] of examples.entries()) {
    // The last one is about a link called l2.
    const text = args!.replace('"l2"', '"core-2-acc-2"');
    const outcome = await call(name!, JSON.parse(text));
    expect(outcome.ok, `${index}: ${outcome.activity.detail}`).toBe(true);
    expect(outcome.said).not.toHaveProperty('fixThese');
  }
  expect(names(turn.document.pages[1]!.nodes)).toContain('rtr-1');
});
