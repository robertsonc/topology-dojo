/**
 * How the devices of a page are linked: what a new link takes over from those
 * that are there, and what is no link though a model writes it as one.
 */
import type { Page } from '../pages/model.js';
import type { LinkConfig, NodeConfig } from '../vendor/topology-ds.js';

/** What models call a link when they write it into a device. No device has a
 * field of such a name. */
const LINK_FIELD =
  /^(between|from|to|mesh|peers?|neighbou?rs?|(inter)?(links?|linked|connect|connects|connected|connections?)(to|with|ids?)?)$/;

/** Refuse a link written as a field of a device: nothing would come of it. */
export function refuseLinkFields(
  fields: Readonly<Record<string, unknown>>,
  id: string,
): void {
  for (const [name, value] of Object.entries(fields)) {
    if (!LINK_FIELD.test(name.toLowerCase().replace(/[-_ ]/g, ''))) continue;
    if (value === undefined || value === null) continue;
    throw new Error(
      `"${name}" does not link "${id}" to anything: a link is an element of its own. Leave "${name}" out, and call add_elements with {"links":[{"from":"${id}","to":"<the other device>"}]}`,
    );
  }
}

/** A device's name without what tells it from others like it: "DC1 Hub". */
const kindOf = (node: { id: string; label?: string }): string =>
  String(node.label ?? node.id)
    .trim()
    .toLowerCase()
    .replace(/[-_ #]*(\d+|\b[a-d])$/, '');

/**
 * Whether a request connects devices and says nothing of moving a link: then
 * no link that is there is to be taken from the device it is on.
 */
export const onlyConnects = (request: string): boolean =>
  /\b(connect|add|attach|hook)\b/i.test(request) &&
  !/\bswitch(es|ing)?\b[^.;]*\bfrom\b[^.;]*\bto\b/i.test(request) &&
  !/\b(mov(e|es|ed|ing)|re-?(home|cable|route|connect|point|attach|wire|direct|place)\w*|disconnect\w*|instead|rather|not|no longer|swap|change|away)\b/i.test(
    request,
  );

/**
 * Whether a request asks for more than one link between the same two devices:
 * "two parallel tunnels", and not "two more spokes with tunnels".
 */
export const asksForSeveral = (request: string): boolean =>
  /\b(parallel|dual|doubled?|triple|twice|redundant(ly)?|bundled?|lag|port[- ]?channels?|(\d+|two|three|four|five|six|seven|eight|both|several|multiple|pairs? of|second|another|extra|additional|more)( (?!(to|of|in|at|on|for|from|with|and|or|the|each|spokes?|hubs?|branch|branches|sites?|leaves|leafs?|spines?|switch|switches|routers?|servers?|firewalls?|devices?)\b)[\w-]+){0,3} (links?|tunnels?|cables?|connections?|uplinks?|lines?|circuits?))\b/i.test(
    request,
  );

type Named = { id: string; label?: string; type?: string };

/** The words a device may be called by in a request: "spoke" for Spoke 3. */
const calledBy = (node: Named): string[] =>
  [kindOf(node), String(node.type ?? '').toLowerCase()].flatMap((name) => {
    const word = name.split(/[^a-z]+/).filter((w) => w.length > 2);
    return word.slice(-1);
  });

const PLAIN =
  /\b(lines?|cabl(e|es|ed|ing)|physical(ly)?|plain|wir(e|es|ed|ing)|ethernet|fib(er|re)|copper|underlay|direct (links?|connections?))\b/i;

/**
 * Whether a request says itself that the link between two devices is to be a
 * plain one. "Add a spoke and cable the cores" says it of the cores only;
 * "cable it to both" of whatever is linked.
 */
export function saysPlainLink(
  request: string,
  ends: readonly Named[],
  others: readonly Named[] = [],
): boolean {
  const plain = request
    .split(/[.;,\n]|\b(?:and|then)\b/i)
    .filter((clause) => PLAIN.test(clause));
  const names = (clause: string, nodes: readonly Named[]): boolean =>
    nodes.some((node) =>
      calledBy(node).some((word) =>
        new RegExp(`\\b${word}(s|es)?\\b`, 'i').test(clause),
      ),
    );
  return plain.some((clause) => names(clause, ends) || !names(clause, others));
}

/** Spokes of a WAN, by any of their names. */
export const isSite = (node: Named): boolean =>
  /^(branch|home)office$/.test(node.type ?? '') ||
  /\b(spokes?|branch(es)?|sites?|stores?|offices?)\b/i.test(
    `${node.label ?? ''} ${node.id}`,
  );

/** What a new link takes over from those of like devices: how it looks and
 * where it belongs, and none of their facts, such as a VLAN or a carrier. */
const TAKEN_OVER = [
  'color',
  'style',
  'lineStyle',
  'showMeta',
  'layer',
  'fromPort',
  'toPort',
] as const satisfies readonly (keyof LinkConfig)[];

export interface LikeLink {
  type: string;
  /** The link starts at the device it is about, or ends there. */
  starts: boolean;
  fields: Partial<LinkConfig>;
  /** The device this was read for, and where those like it have their name:
   * clear of such links. */
  device: string;
  labelPlacement?: NodeConfig['labelPlacement'];
}

/**
 * How the devices like `id` are linked to `other`, when all of them are linked
 * to it by one sort of link: those of the same name but for the number, or for
 * a new device with a name of its own at least two of its type, or two sites
 * for one more.
 */
function likeOne(
  page: Page,
  links: readonly LinkConfig[],
  id: string,
  other: string,
  isNew: boolean,
): LikeLink | null {
  const nodes = new Map(page.nodes.map((node) => [node.id, node]));
  const self = nodes.get(id);
  if (!self) return null;
  const there = links.flatMap((link) => {
    const far =
      link.from === other ? link.to : link.to === other ? link.from : null;
    const node = far === null || far === id ? undefined : nodes.get(far);
    return node ? [{ link, node }] : [];
  });
  const named = there.filter(({ node }) => kindOf(node) === kindOf(self));
  const typed = isNew
    ? there.filter(({ node }) => node.type === self.type)
    : [];
  const sites =
    isNew && isSite(self) ? there.filter(({ node }) => isSite(node)) : [];
  const alike = named.length
    ? named
    : ([typed, sites].find((some) => some.length > 1) ?? []);
  const [first] = alike;
  if (!first || alike.some(({ link }) => link.type !== first.link.type))
    return null;
  const starts = first.link.to === other;
  // Ports and direction only mean something when all are drawn one way.
  const oneWay = alike.every(({ link }) => (link.to === other) === starts);
  const { labelPlacement } = first.node;
  return {
    type: first.link.type,
    starts,
    device: id,
    ...(alike.every(({ node }) => node.labelPlacement === labelPlacement)
      ? { labelPlacement }
      : {}),
    fields: Object.fromEntries(
      TAKEN_OVER.flatMap((key) => {
        const value = first.link[key];
        const same = alike.every(({ link }) => link[key] === value);
        const port = key === 'fromPort' || key === 'toPort';
        return value !== undefined && same && (oneWay || !port)
          ? [[key, value]]
          : [];
      }),
    ),
  };
}

/**
 * The same for both ends of a link to be drawn, seen from its from end. Null
 * when neither end says anything, or they do not agree.
 */
export function likeOthers(
  page: Page,
  links: readonly LinkConfig[],
  link: { from: string; to: string },
  isNew: (id: string) => boolean,
): LikeLink | null {
  const a = likeOne(page, links, link.from, link.to, isNew(link.from));
  const b = likeOne(page, links, link.to, link.from, isNew(link.to));
  if (a && b && a.type !== b.type) return null;
  return a ?? (b && { ...b, starts: !b.starts });
}
