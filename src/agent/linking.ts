/**
 * How devices are linked, where a small model gets it wrong (issue 368).
 *
 * It writes a link as a field of the device, which was stored and answered
 * with "staged", so it told the person that the devices were linked. And it
 * links a new spoke to the hubs with plain lines, next to eighteen that have
 * tunnels.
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

/** Whether a request says itself that a link is to be a plain one. */
export const saysPlainLink = (request: string): boolean =>
  /\b(lines?|cabl(e|es|ed|ing)|physical(ly)?|plain|wir(e|es|ed|ing)|ethernet|fib(er|re)|copper|underlay)\b/i.test(
    request,
  );

/** A device's name without what tells it from others like it: "DC1 Hub". */
const kindOf = (node: { id: string; label?: string }): string =>
  String(node.label ?? node.id)
    .trim()
    .toLowerCase()
    .replace(/[-_ #]*(\d+|\b[a-d])$/, '');

/** What a new link takes over from those of like devices: how it looks and
 * where it belongs, and none of their facts, such as a VLAN. */
const TAKEN_OVER = [
  'color',
  'style',
  'lineStyle',
  'transport',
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
 * a new device with a name of its own at least two of its type.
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
  const alike = named.length ? named : typed.length > 1 ? typed : [];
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
