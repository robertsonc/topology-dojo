/**
 * The write tools a model gets for everyday changes: add, change and remove
 * elements of one page, and build a whole network from counts.
 *
 * The operation list the MCP tools take is one nested object per element with
 * the page, kind, id and coordinates each time. A small model gets lost in it:
 * on staging, "Build a 2-spine, 4-leaf fabric" was refused every time for a
 * wrong page id, a missing position or a made-up operation. Here it writes
 * plain lists of devices and links with a schema to follow, and the app fills
 * in the rest: the open page, link ids, positions, and the links that go away
 * with a device.
 *
 * All of it ends up as the same operations, checked the same way.
 */
import { z } from 'zod';
import { addLink, addNode, addZone, defineLayer } from '../api/builder.js';
import { getLinkType, getNodeType } from '../api/catalog.js';
import { removeElement, updateElement } from '../api/edit.js';
import {
  buildFabric,
  FABRIC_ATTACH,
  FABRIC_LIMITS,
  type FabricIntent,
} from '../api/fabric.js';
import { mirrorPairKey } from '../api/tiers.js';
import type { ToolDef } from '../mcp/tools.js';
import { blankPage, type Page, type TopologyDocument } from '../pages/model.js';
import { pageFramedForExport } from '../render/content-bounds.js';
import type { LinkConfig } from '../vendor/topology-ds.js';
import { addsToNetwork } from './intent.js';
import {
  asksForSeveral,
  likeOthers,
  onlyConnects,
  takesAway,
  refuseLinkFields,
  saysPlainLink,
  type LikeLink,
} from './linking.js';
import type { StagedWrite, TurnWorkspace } from './turn-workspace.js';

/** Elements one call may name, of each sort. */
const MAX_ITEMS = 100;
/** Mistakes named in one refusal: enough to fix them in one go. */
const MAX_NAMED_MISTAKES = 6;
/** Ids listed when a name matches nothing. */
const MAX_LISTED_IDS = 40;

const ELEMENT_COLLECTIONS = [
  'nodes',
  'links',
  'anchors',
  'zones',
  'flowPaths',
  'policyMarkers',
] as const;

type Fields = Record<string, unknown>;

const pageId = z.string().optional().describe('Default: the open page.');
const ids = z.array(z.string()).min(1).max(MAX_ITEMS);

const count = z
  .number()
  .int()
  .min(1)
  .max(8)
  .optional()
  .describe(
    'How many alike the two are to have, e.g. 2 in parallel. Default 1.',
  );

const linkType = z
  .string()
  .optional()
  .describe(
    'Only if it was said. Default: as like devices are linked, or line.',
  );

const ADD = {
  nodes: z
    .array(
      z.looseObject({
        id: z.string().describe('New and short, e.g. "leaf-1".'),
        type: z.string(),
        label: z.string(),
        row: z
          .number()
          .optional()
          .describe('On an empty page: 1 is the top row.'),
        between: z
          .array(z.string())
          .length(2)
          .optional()
          .describe(
            'To put it into the link between two devices, their ids: that link is replaced by one to each. Do not list those links.',
          ),
      }),
    )
    .max(MAX_ITEMS)
    .optional()
    .describe('Devices. The app positions them.'),
  links: z
    .array(
      z.looseObject({
        from: z.string().describe('Node id.'),
        to: z.string().describe('Node id.'),
        type: linkType,
        label: z.string().optional(),
        fromLabel: z.string().optional().describe('Port at the from end.'),
        toLabel: z.string().optional().describe('Port at the to end.'),
        count,
      }),
    )
    .max(MAX_ITEMS)
    .optional(),
  mesh: z
    .array(
      z.object({
        from: ids,
        to: ids,
        type: linkType,
        count,
      }),
    )
    .max(20)
    .optional()
    .describe('Links every node in from to every node in to.'),
  zones: z
    .array(z.looseObject({ label: z.string(), nodes: ids }))
    .max(MAX_ITEMS)
    .optional()
    .describe('A labelled box around nodes.'),
  pageId,
};

const CHANGE = {
  changes: z
    .array(
      z.object({
        id: z.string(),
        set: z.record(z.string(), z.unknown()).optional(),
        unset: z.array(z.string()).optional().describe('Fields to clear.'),
      }),
    )
    .min(1)
    .max(MAX_ITEMS),
  pageId,
};

const REMOVE = { ids, pageId };

const upTo = (count: keyof typeof FABRIC_LIMITS) =>
  z.number().int().min(FABRIC_LIMITS[count].min).max(FABRIC_LIMITS[count].max);

const FABRIC = {
  dcs: upTo('dcs').describe('Data centers.'),
  spinesPerDc: upTo('spinesPerDc'),
  leavesPerDc: upTo('leavesPerDc').describe('Without the border leaves.'),
  borderLeavesPerDc: upTo('borderLeavesPerDc'),
  spokes: upTo('spokes').describe('In all.'),
  hubsPerDc: upTo('hubsPerDc').optional().describe('Only if it was said.'),
  attach: z
    .enum(FABRIC_ATTACH)
    .optional()
    .describe('Hubs of each spoke. Only if it was said.'),
};

/** What the model is told each tool does, in the order it sees them. */
export const EDIT_TOOLS: Readonly<Record<string, string>> = {
  add_elements:
    'Add devices, links and zones to a page. Links can name devices added in the same call.',
  change_elements:
    'Change fields of elements that are there: label, color, type, ports, position. To link two devices, use add_elements.',
  remove_elements:
    'Remove elements by id. Links of a removed device go with it.',
  build_fabric:
    'Build spine-leaf data centers whose border leaves connect to SD-WAN hubs, with spokes that tunnel to the hubs: all devices, links and positions, from the counts. Called again, it replaces what it built.',
};

/** Runs over a list and names every mistake in it, not only the first. */
class Mistakes {
  private readonly found: string[] = [];

  each<T>(
    list: readonly T[] | undefined,
    what: string,
    run: (item: T) => void,
  ) {
    list?.forEach((item, index) => {
      try {
        run(item);
      } catch (error) {
        this.found.push(
          `${what}[${index}]: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
  }

  throwIfAny(): void {
    if (!this.found.length) return;
    const more = this.found.length - MAX_NAMED_MISTAKES;
    throw new Error(
      this.found.slice(0, MAX_NAMED_MISTAKES).join('; ') +
        (more > 0 ? `; and ${more} more` : ''),
    );
  }
}

function pageOf(document: TopologyDocument, id: string): Page {
  const page = document.pages.find((p) => p.id === id);
  if (page) return page;
  throw new Error(
    `there is no page "${id}"; leave pageId out for the open page, or use one of ${document.pages
      .map((p) => `"${p.id}"`)
      .join(', ')}`,
  );
}

const same = (a: unknown, b: unknown): boolean =>
  String(a ?? '')
    .trim()
    .toLowerCase() ===
  String(b ?? '')
    .trim()
    .toLowerCase();

/** The id of the node or anchor a link end means: its id, or a label only
 * one node has. */
function endOf(page: Page, name: string): string {
  const id = name.trim();
  if ([...page.nodes, ...page.anchors].some((e) => e.id === id)) return id;
  const named = page.nodes.filter((n) => same(n.id, id) || same(n.label, id));
  if (named.length === 1) return named[0]!.id;
  const known = page.nodes.map((n) => n.id);
  throw new Error(
    `there is no device "${id}" on this page. ${
      known.length
        ? `Devices: ${known.slice(0, MAX_LISTED_IDS).join(', ')}${known.length > MAX_LISTED_IDS ? ', …' : ''}`
        : 'It has none yet: add them first'
    }`,
  );
}

function elementOf(page: Page, id: string): Fields | undefined {
  for (const kind of ELEMENT_COLLECTIONS) {
    const found = (page[kind] as unknown as Fields[]).find((e) => e.id === id);
    if (found) return found;
  }
  return undefined;
}

function freeId(page: Page, wanted: string): string {
  const base =
    wanted
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'item';
  let id = base;
  for (let n = 2; elementOf(page, id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * The page with other ids for its elements where one is in `taken`. Those in
 * `renamed` keep the id they were given before; the new ones are added to it.
 */
function withoutIds(
  page: Page,
  taken: ReadonlySet<string>,
  renamed: Map<string, string>,
): Page {
  const all = [...page.nodes, ...page.links, ...page.zones].map((e) => e.id);
  const used = new Set([...taken, ...all, ...renamed.values()]);
  for (const id of all) {
    if (!taken.has(renamed.get(id) ?? id)) continue;
    let free = id;
    for (let n = 2; used.has(free); n++) free = `${id}-${n}`;
    used.add(free);
    renamed.set(id, free);
  }
  if (!renamed.size) return page;
  const now = (id: string): string => renamed.get(id) ?? id;
  return {
    ...page,
    nodes: page.nodes.map((node) => ({ ...node, id: now(node.id) })),
    links: page.links.map((link) => ({
      ...link,
      id: now(link.id),
      from: now(link.from),
      to: now(link.to),
    })),
    zones: page.zones.map((zone) => ({
      ...zone,
      id: now(zone.id),
      nodes: zone.nodes.map(now),
    })),
  };
}

/** The fields the model gave, without the ones it may not set this way. */
function fieldsOf(item: Fields, ...without: string[]): Fields {
  const left = new Set([...without, '__proto__', 'prototype', 'constructor']);
  return Object.fromEntries(
    Object.entries(item).filter(
      ([key, value]) => !left.has(key) && value !== undefined && value !== null,
    ),
  );
}

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** All that a link says, apart from its id. */
function said(link: LinkConfig): string {
  const { id: _id, ...rest } = link;
  return JSON.stringify(Object.entries(rest).sort());
}

/** The same link, told from its other end. */
function turned(link: LinkConfig): LinkConfig {
  const other = { from: 'to', to: 'from' } as const;
  return Object.fromEntries(
    Object.entries(link).map(([key, value]) => [
      key.replace(
        /^(from|to)(?=[A-Z]|$)/,
        (end) => other[end as 'from' | 'to'],
      ),
      value,
    ]),
  ) as LinkConfig;
}

/** Whether two links say the same, whatever their ids and direction. */
const sameLink = (a: LinkConfig, b: LinkConfig): boolean =>
  said(a) === said(b) || said(a) === said(turned(b));

const pair = (link: { from: string; to: string }): string =>
  [link.from, link.to].sort().join(' – ');

/** What both halves of a link keep of it, and what stays with the device at
 * its from and to end. */
const KEPT_BY_HALVES = [
  'type',
  'style',
  'color',
  'lineStyle',
  'width',
  'vlan',
  'bandwidth',
  'transport',
  'showMeta',
  'layer',
] as const satisfies readonly (keyof LinkConfig)[];
const AT_FROM = [
  'fromLabel',
  'fromInterface',
  'fromOptic',
  'fromBundle',
] as const satisfies readonly (keyof LinkConfig)[];
const AT_TO = [
  'toLabel',
  'toInterface',
  'toOptic',
  'toBundle',
] as const satisfies readonly (keyof LinkConfig)[];

/** Put a device into the link between two others. */
function insertBetween(page: Page, id: string, names: readonly string[]): void {
  const [a, b] = names.map((name) => endOf(page, name)) as [string, string];
  if (a === b || a === id || b === id)
    throw new Error('"between" needs two other devices');
  const direct = page.links.filter((l) => pair(l) === pair({ from: a, to: b }));
  if (direct.length > 1)
    throw new Error(
      `there are ${direct.length} links between ${a} and ${b} (${direct
        .map((l) => `"${l.id}"${l.label ? ` ${l.label}` : ''}`)
        .join(', ')}): remove the one to replace, and add its two links`,
    );
  const [old] = direct;
  const [from, to] = old ? [old.from, old.to] : [a, b];
  const of = (fields: readonly (keyof LinkConfig)[]): Partial<LinkConfig> =>
    Object.fromEntries(
      fields.flatMap((key) =>
        old?.[key] === undefined ? [] : [[key, old[key]]],
      ),
    );
  const kept = of(KEPT_BY_HALVES);
  if (old) removeElement(page, old.id);
  const linked = (x: string, y: string): boolean =>
    page.links.some((l) => pair(l) === pair({ from: x, to: y }));
  if (!linked(from, id))
    addLink(page, {
      type: 'line',
      ...kept,
      id: freeId(page, `${from}-${id}`),
      from,
      to: id,
      ...of(['label', ...AT_FROM]),
    });
  if (!linked(id, to))
    addLink(page, {
      type: 'line',
      ...kept,
      id: freeId(page, `${id}-${to}`),
      from: id,
      to,
      ...of(AT_TO),
    });
  // Between two of a zone's devices is inside its box.
  for (const zone of page.zones)
    if (zone.nodes.includes(a) && zone.nodes.includes(b))
      zone.nodes = [...new Set([...zone.nodes, id])];
}

/**
 * Links that go straight between the two neighbours of a new device: what is
 * left when a device is put in between and the old link is forgotten. Two of
 * a pair (core-1, core-2) are linked to each other for a reason.
 */
function bypassed(
  page: Page,
  added: ReadonlySet<string>,
  before: ReadonlySet<LinkConfig>,
): string[] {
  const name = (id: string) => {
    const node = page.nodes.find((n) => n.id === id);
    return mirrorPairKey(String(node?.label ?? id));
  };
  return [...added].flatMap((id) => {
    const ends = new Set(
      page.links.flatMap((l) =>
        l.from === id ? [l.to] : l.to === id ? [l.from] : [],
      ),
    );
    if (ends.size !== 2) return [];
    const [a, b] = [...ends] as [string, string];
    const [one, two] = [name(a), name(b)];
    if (one && two && one.prefix === two.prefix) return [];
    return page.links
      .filter((l) => before.has(l) && pair(l) === pair({ from: a, to: b }))
      .map(
        (l) =>
          `${a} and ${b} are still linked directly by "${l.id}": if ${id} goes between them, remove "${l.id}"`,
      );
  });
}

export interface EditToolOptions {
  turn: TurnWorkspace;
  /** The page on screen: what a call without a page id is about. */
  openPageId: string;
  onStaged: (staged: StagedWrite) => void;
  /** The counts for `build_fabric` as the request has them, where it does. */
  asRequested?: (intent: FabricIntent) => FabricIntent;
  /** The person's own words. */
  request?: string;
  /** `build_fabric` put its network on this page. */
  onBuilt?: (pageId: string) => void;
}

export function editTools(options: EditToolOptions): ToolDef[] {
  const { turn, onStaged } = options;

  const edit = (
    args: Fields,
    change: (page: Page, document: TopologyDocument) => Fields,
  ): Fields => {
    const id = String(args.pageId ?? options.openPageId).trim();
    let said: Fields = {};
    onStaged(
      turn.edit((document) => {
        said = change(pageOf(document, id), document);
      }, id),
    );
    const page = pageOf(turn.document, id);
    return {
      ...said,
      pageNow: {
        nodes: page.nodes.length,
        links: page.links.length,
        zones: page.zones.length,
      },
    };
  };

  const add = (args: Fields): Fields => {
    const given = args as z.infer<z.ZodObject<typeof ADD>>;
    if (
      ![given.nodes, given.links, given.mesh, given.zones].some(
        (l) => l?.length,
      )
    )
      throw new Error('give at least one of nodes, links, mesh or zones');
    return edit(args, (page, document) => {
      const before = turn.base.pages.find((p) => p.id === page.id);
      const linksBefore = [...page.links];
      const counted = [page.nodes.length, page.links.length] as const;
      const thereAlready: string[] = [];
      const mistakes = new Mistakes();

      mistakes.each(given.nodes, 'nodes', (item) => {
        const id = item.id.trim();
        if (!id) throw new Error('needs an id');
        refuseLinkFields(fieldsOf(item, 'between'), id);
        const type = item.type.trim();
        if (!getNodeType(type, document.customNodes))
          throw new Error(
            `unknown type "${type}"; use one of the node types you were given`,
          );
        const at = finite(item.x) && finite(item.y);
        const fields = {
          ...fieldsOf(item, 'id', 'row', 'between', ...(at ? [] : ['x', 'y'])),
          type,
        };
        const known = {
          ...(finite(item.row) ? { row: item.row } : {}),
          ...(item.between ? { between: true } : {}),
        };
        const how = at ? null : known;
        const there = page.nodes.find((n) => n.id === id);
        if (there) {
          // Sent again, or named so that the links in this call can use it.
          if (!before?.nodes.some((n) => n.id === id)) {
            updateElement(page, id, fields);
            turn.place(page.id, id, how);
          } else if (there.type !== type || !same(there.label, item.label))
            throw new Error(
              `"${id}" is already a device on this page (${there.type}, "${there.label ?? ''}"). Use another id for a new one, or change_elements to change it`,
            );
          thereAlready.push(id);
          return;
        }
        if (elementOf(page, id))
          throw new Error(`"${id}" is taken on this page; use another id`);
        addNode(page, { x: 0, y: 0, ...fields, id, type });
        turn.place(page.id, id, how);
      });

      // A model takes "2 hubs" for two links to each of them.
      const several =
        options.request === undefined ||
        asksForSeveral(options.request) ||
        // "Make that four" is about what was said before.
        !/\b(add|connect|attach|link|hook|more|another|additional|extra)\b/i.test(
          options.request,
        );
      const timesOf = (count = 1): number => (several ? count : 1);
      const isNew = (id: string): boolean =>
        !before?.nodes.some((n) => n.id === id);
      /** Links that are as those of like devices are. */
      const asOthers = new Map<LinkConfig, LikeLink>();
      const linkOf = (item: Fields): LinkConfig => {
        const given = String(item.type ?? 'line').trim();
        if (!getLinkType(given))
          throw new Error(
            `unknown type "${given}"; use one of the link types you were given`,
          );
        const from = endOf(page, String(item.from));
        const to = endOf(page, String(item.to));
        if (from === to) throw new Error(`links "${from}" to itself`);
        const wanted = typeof item.id === 'string' ? item.id.trim() : '';
        const like = likeOthers(page, linksBefore, { from, to }, isNew);
        const isEnd = ({ id }: { id: string }) => id === from || id === to;
        // "line" is also what a model writes when nothing was said.
        const typeSaid =
          given !== 'line' ||
          saysPlainLink(
            options.request ?? '',
            page.nodes.filter(isEnd),
            page.nodes.filter((node) => !isEnd(node)),
          );
        const follows = like && (!typeSaid || like.type === given);
        let link = {
          ...fieldsOf(item, 'id', 'count'),
          type: follows ? like.type : given,
          from,
          to,
        } as LinkConfig;
        if (follows) {
          // Drawn the way theirs are, but a flow goes where it was said to.
          const reversed = !like.starts && given !== 'flow';
          if (reversed) link = turned(link);
          const look = { ...like.fields, from: '', to: '' } as LinkConfig;
          const {
            from: _f,
            to: _t,
            ...fields
          } = like.starts || reversed ? look : turned(look);
          link = { ...fields, ...link };
        }
        link.id = wanted || `${link.from}-${link.to}`;
        if (follows) asOthers.set(link, like);
        return link;
      };
      /** Whether one of two links of a pair says nothing against the other:
       * the same one, listed again with more or less about it. */
      const agrees = (a: LinkConfig, b: LinkConfig): boolean => {
        const other = a.from === b.from ? b : turned(b);
        return Object.entries(a).every(([key, value]) => {
          const there = (other as unknown as Fields)[key];
          return key === 'id' || there === undefined || there === value;
        });
      };
      /** Draw `link` until there are `wanted` like it. */
      const draw = (
        link: LinkConfig,
        wanted: number,
        alike: (there: LinkConfig) => boolean,
      ): void => {
        const there = page.links.filter(alike);
        if (
          there.length >= wanted &&
          there.some((l) => linksBefore.includes(l))
        )
          thereAlready.push(`${link.from} – ${link.to}`);
        for (let n = there.length; n < wanted; n++)
          addLink(page, { ...link, id: freeId(page, link.id) });
      };
      // A small model names a pair more than once: from both of its ends, or
      // in links and in mesh. That is one link. The very same entry twice can
      // be either, so it is asked for.
      const older = new Set(before?.links.map((l) => l.id));
      const listed = new Set<string>();
      mistakes.each(given.links, 'links', (item) => {
        const link = linkOf(item);
        const entry = said({
          ...fieldsOf(item, 'count'),
          type: item.type ?? 'line',
          from: endOf(page, item.from),
          to: endOf(page, item.to),
        } as LinkConfig);
        if (listed.has(entry))
          throw new Error(
            `${link.from} – ${link.to} is listed twice; list it once, and only if several alike are meant give it a "count"`,
          );
        listed.add(entry);
        const again = (there: LinkConfig): boolean =>
          asOthers.has(link) &&
          !older.has(there.id) &&
          there.type === link.type &&
          pair(there) === pair(link) &&
          agrees(there, link);
        // Listed again with more about it, such as a label.
        for (const drawn of page.links
          .filter(again)
          .slice(0, timesOf(item.count)))
          Object.assign(drawn, {
            ...(drawn.from === link.from ? link : turned(link)),
            id: drawn.id,
          });
        draw(
          link,
          timesOf(item.count),
          (there) => again(there) || sameLink(there, link),
        );
      });
      mistakes.each(given.mesh, 'mesh', ({ from, to, type, count }) => {
        for (const a of from)
          for (const b of to) {
            const link = linkOf({ from: a, to: b, type });
            draw(link, timesOf(count), (there) =>
              older.has(there.id)
                ? sameLink(there, link)
                : there.type === link.type && pair(there) === pair(link),
            );
          }
      });

      // A name in the way of such links goes where like devices have theirs.
      for (const { device, labelPlacement } of asOthers.values()) {
        const node = page.nodes.find((n) => n.id === device);
        if (node && isNew(device) && labelPlacement)
          node.labelPlacement ??= labelPlacement;
      }

      // After the links: one that was listed as well is not drawn twice.
      mistakes.each(given.nodes, 'nodes', ({ id, between }) => {
        if (between && page.nodes.some((n) => n.id === id.trim()))
          insertBetween(page, id.trim(), between);
      });

      mistakes.each(given.zones, 'zones', (item) => {
        const nodes = [...new Set(item.nodes.map((n) => endOf(page, n)))];
        const there = page.zones.find(
          (zone) => zone.id === item.id || same(zone.label, item.label),
        );
        if (there) {
          there.nodes = [...new Set([...there.nodes, ...nodes])];
          thereAlready.push(there.id);
          return;
        }
        addZone(page, {
          ...fieldsOf(item, 'id', 'nodes'),
          id: freeId(page, String(item.id ?? `zone-${item.label}`)),
          nodes,
        });
      });
      mistakes.throwIfAny();

      // Two links between the same devices can be meant, so they are drawn
      // and pointed out.
      const count = new Map<string, number>();
      for (const link of page.links)
        count.set(pair(link), (count.get(pair(link)) ?? 0) + 1);
      const doubled = new Set(
        page.links
          .filter((l) => !linksBefore.includes(l) && count.get(pair(l))! > 1)
          .map(pair),
      );
      const check = bypassed(
        page,
        new Set((given.nodes ?? []).map((n) => n.id.trim())),
        new Set(linksBefore),
      );
      return {
        added: {
          nodes: page.nodes.length - counted[0],
          links: page.links.length - counted[1],
        },
        ...(asOthers.size
          ? {
              linkedAsLikeDevicesAre: [
                ...new Set([...asOthers.values()].map(({ type }) => type)),
              ].join(', '),
            }
          : {}),
        ...(check.length ? { check } : {}),
        ...(thereAlready.length ? { thereAlready } : {}),
        ...(doubled.size ? { nowSeveralLinksBetween: [...doubled] } : {}),
      };
    });
  };

  const change = (args: Fields): Fields =>
    edit(args, (page) => {
      const mistakes = new Mistakes();
      const asItWas = JSON.stringify(page);
      const older = new Map(
        turn.base.pages
          .find((p) => p.id === page.id)
          ?.links.map((l) => [l.id, l]),
      );
      const { changes } = args as z.infer<z.ZodObject<typeof CHANGE>>;
      /** Moves of a link that were not asked for. The rest of the call is
       * used: a model that is refused it sends only the other half again. */
      const notMoved: string[] = [];
      mistakes.each(
        changes,
        'changes',
        ({ id: name, set = {}, unset = [] }) => {
          const id = elementOf(page, name.trim())
            ? name.trim()
            : endOf(page, name);
          const fields = fieldsOf(set, 'id', 'row');
          if (!Object.keys(fields).length && !unset.length)
            throw new Error('needs "set" with fields, or "unset"');
          if (page.nodes.some((n) => n.id === id)) refuseLinkFields(fields, id);
          for (const end of ['from', 'to'])
            if (fields[end] !== undefined)
              fields[end] = endOf(page, String(fields[end]));
          const old = older.get(id);
          if (
            old &&
            onlyConnects(options.request ?? '') &&
            pair({ from: old.from, to: old.to, ...fields }) !== pair(old)
          ) {
            const { from = old.from, to = old.to } = fields;
            notMoved.push(
              `"${id}" stays between ${old.from} and ${old.to}: moving it was not asked for. For a new link call add_elements with ${JSON.stringify({ links: [{ from, to }] })}`,
            );
            return;
          }
          updateElement(page, id, {
            ...Object.fromEntries(unset.map((field) => [field, null])),
            ...fields,
          });
          if (fields.x !== undefined || fields.y !== undefined)
            turn.place(page.id, id, null);
        },
      );
      mistakes.throwIfAny();
      if (notMoved.length === changes.length)
        throw new Error(notMoved.join('; '));
      if (notMoved.length) return { notDone: notMoved };
      return JSON.stringify(page) === asItWas
        ? {
            nothingChanged:
              'all of it was so already. A new link is not a change: call add_elements for one',
          }
        : {};
    });

  const remove = (args: Fields): Fields =>
    edit(args, (page) => {
      const mistakes = new Mistakes();
      let links = 0;
      const targets = new Set(args.ids as string[]);
      const gone = new Set<string>();
      const older = turn.base.pages.find((p) => p.id === page.id);
      const request = options.request ?? '';
      const keepsLinks = onlyConnects(request) && !takesAway(request);
      const isNew = (id: string): boolean =>
        !older?.nodes.some((n) => n.id === id);
      /** Both ends of `old` are linked to new devices, which may stand in for
       * it. */
      const hasDetour = (old: LinkConfig): boolean =>
        [old.from, old.to].every((end) =>
          page.links.some(
            ({ from, to }) =>
              (from === end && isNew(to)) || (to === end && isNew(from)),
          ),
        );
      mistakes.each([...targets], 'ids', (name) => {
        const id = elementOf(page, name.trim())
          ? name.trim()
          : // A link that went with a device named before it.
            gone.has(name.trim())
            ? null
            : endOf(page, name);
        if (id === null) return;
        const old = older?.links.find((l) => l.id === id);
        if (old && keepsLinks && !hasDetour(old))
          throw new Error(
            `the link "${id}" between ${old.from} and ${old.to} was there, and nobody asked to remove it: leave it. If a new device goes between them, add that with its links first`,
          );
        const had = page.links.map((link) => link.id);
        links += removeElement(page, id).cascaded.links;
        const left = new Set(page.links.map((link) => link.id));
        for (const link of had) if (!left.has(link)) gone.add(link);
      });
      mistakes.throwIfAny();
      return links ? { linksRemovedWithDevices: links } : {};
    });

  /** What `build_fabric` made in this turn, to be replaced by the next call. */
  let built:
    | {
        pageId: string;
        ids: string[];
        /** Its own ids for elements whose first choice was taken. */
        renamed: Map<string, string>;
        layers: string[];
      }
    | undefined;

  const build = (args: Fields): Fields => {
    const inUse = turn.base.pages.find((p) => p.id === options.openPageId);
    if (inUse?.nodes.length && addsToNetwork(options.request ?? ''))
      throw new Error(
        'this builds a whole new network, and the request adds to the one that is there: call add_elements with the new devices and their links',
      );
    const given = args as unknown as FabricIntent;
    const intent = options.asRequested?.(given) ?? given;
    const fabric = buildFabric(intent);
    const corrected = Object.entries(intent).filter(
      ([field, value]) => value !== args[field],
    );
    const { page: drawn, sites, spokes } = fabric;
    const openId = options.openPageId;
    const pageNamed = (id: string | undefined) =>
      turn.document.pages.find((page) => page.id === id);
    const open = pageNamed(openId);
    const target =
      pageNamed(built?.pageId)?.id ??
      (open && ELEMENT_COLLECTIONS.every((kind) => !open[kind].length)
        ? open.id
        : drawn.id);
    let next: typeof built;
    onStaged(
      turn.edit((document) => {
        let page = document.pages.find((p) => p.id === target);
        if (!page) {
          const names = new Set(document.pages.map((p) => p.name));
          let name = drawn.name;
          for (let n = 2; names.has(name); n++) name = `${drawn.name} ${n}`;
          page = { ...blankPage(name), id: target };
          document.pages.push(page);
        }
        // An id that something else on the page has stays with that.
        const own = new Set(built?.ids);
        const theirs = new Set(
          ELEMENT_COLLECTIONS.flatMap((kind) =>
            page![kind].map(({ id }) => id),
          ).filter((id) => !own.has(id)),
        );
        const renamed = new Map(built?.renamed);
        const fresh = withoutIds(fabric.page, theirs, renamed);
        const ids = new Set(
          [...fresh.nodes, ...fresh.links, ...fresh.zones].map(({ id }) => id),
        );
        // What is not in the new one goes, with all that hangs on it. The rest
        // is only exchanged, so what was linked to it still is.
        for (const id of own)
          if (!ids.has(id) && elementOf(page, id)) removeElement(page, id);
        if (built)
          document.layers = document.layers?.filter(
            (layer) => !built!.layers.includes(layer.id),
          );

        // Layers belong to the document: another page may have the same.
        const taken = new Set(document.layers?.map((layer) => layer.id));
        const layerIds = new Map(
          fabric.layers.map(({ id }) => {
            let free = id;
            for (let n = 2; taken.has(free); n++) free = `${id}-${n}`;
            return [id, free];
          }),
        );
        for (const layer of fabric.layers)
          defineLayer(document, { ...layer, id: layerIds.get(layer.id)! });

        const others = <T extends { id: string }>(list: readonly T[]): T[] =>
          list.filter((element) => !ids.has(element.id));
        // Devices added beside it since find a place around the new one.
        for (const { id, x, y } of others(page.nodes))
          turn.place(target, id, { near: { x, y } });
        // An id the app placed before now has a position of its own.
        for (const { id } of fresh.nodes) turn.place(target, id, null);
        page.viewBox = fresh.viewBox;
        page.nodes = [...fresh.nodes, ...others(page.nodes)];
        page.links = [
          ...fresh.links.map((link) =>
            link.layer ? { ...link, layer: layerIds.get(link.layer)! } : link,
          ),
          ...others(page.links),
        ];
        page.zones = [...fresh.zones, ...others(page.zones)];
        // What was added by hand may lie outside a smaller one.
        if (theirs.size) page.viewBox = pageFramedForExport(page).viewBox;
        next = {
          pageId: target,
          ids: [...ids],
          renamed,
          layers: [...layerIds.values()],
        };
      }, target),
    );
    built = next;
    options.onBuilt?.(target);
    const count = (kind: keyof (typeof sites)[number]): number =>
      sites.reduce((sum, site) => sum + site[kind].length, 0);
    const known = new Set(
      turn.base.pages
        .find((p) => p.id === openId)
        ?.nodes.map((node) => node.id),
    );
    const earlier =
      target === openId
        ? []
        : (pageNamed(openId)?.nodes.filter((n) => !known.has(n.id)) ?? []);
    return {
      added: {
        dataCenters: sites.length,
        spines: count('spines'),
        accessLeaves: count('leaves'),
        borderLeaves: count('borderLeaves'),
        hubs: count('hubs'),
        spokes: spokes.length,
        tunnels: fabric.tunnels,
        nodes: drawn.nodes.length,
        links: drawn.links.length,
      },
      ...(corrected.length
        ? { correctedToTheRequest: Object.fromEntries(corrected) }
        : {}),
      assumptions: fabric.assumptions,
      ...(target === openId
        ? {}
        : { onNewPage: pageOf(turn.document, target).name }),
      ...(earlier.length
        ? {
            check: [
              `still on the open page from before: ${earlier
                .slice(0, MAX_LISTED_IDS)
                .map((n) => n.id)
                .join(', ')}. Remove them if this takes their place`,
            ],
          }
        : {}),
    };
  };

  const tool = (
    name: string,
    inputShape: z.ZodRawShape,
    handler: (args: Fields) => Fields,
  ): ToolDef => ({ name, description: EDIT_TOOLS[name]!, inputShape, handler });
  return [
    tool('add_elements', ADD, add),
    tool('change_elements', CHANGE, change),
    tool('remove_elements', REMOVE, remove),
    tool('build_fabric', FABRIC, build),
  ];
}
