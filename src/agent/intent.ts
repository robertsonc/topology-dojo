/**
 * Whether a diagram has what a request for data centers and an SD-WAN asked
 * for.
 *
 * A valid document can still be the wrong one: asked for two data centers, the
 * model once drew one, wired its border leaves to the access leaves, and every
 * check passed (issue 353). So the counts are read from the person's own words
 * here, apart from what the model says it understood, and held against the
 * devices and links that are new.
 *
 * Only what the words settle is checked. A number that can be read two ways is
 * accepted either way, and a request that is not plainly for a new network of
 * this kind is not checked at all: a finding here holds a change back, so a
 * wrong one costs more than a missed one.
 */
import {
  FABRIC_DEFAULTS,
  type FabricAttach,
  type FabricIntent,
} from '../api/fabric.js';
import type { Page, TopologyDocument } from '../pages/model.js';
import type { LinkConfig, NodeConfig } from '../vendor/topology-ds.js';

type Role = 'spine' | 'leaf' | 'borderLeaf' | 'hub' | 'spoke';

export interface RequestedCount {
  count: number;
  /** The scope is said of this very count: "4 in total", "2 per DC". */
  said?: true;
  /** `either`: the words fit both "in all" and "in each data center". */
  scope: 'total' | 'perDc' | 'either';
}

/** What a request says in so many words; what it leaves open is not there. */
export interface RequestedFabric {
  dcs?: number;
  counts: Partial<Record<Role, RequestedCount>>;
  /** Counted as something to make, not as something that is there. */
  anew: Role[];
  attach?: FabricAttach;
  /** Hubs are spoken of, with a number or without. */
  hubs: boolean;
  /** The border leaves are to connect to the hubs. */
  borderToHub: boolean;
  /** Hub to spoke is to be an overlay. */
  tunnels: boolean;
  /** Several links between two devices are asked for. */
  parallelLinks: boolean;
}

const ROLE_NAMES: Record<Role, readonly [one: string, many: string]> = {
  spine: ['spine', 'spines'],
  leaf: ['access leaf', 'access leaves'],
  borderLeaf: ['border leaf', 'border leaves'],
  hub: ['SD-WAN hub', 'SD-WAN hubs'],
  spoke: ['spoke', 'spokes'],
};
const ROLES = Object.keys(ROLE_NAMES) as Role[];
/** Most devices named in one finding. */
const MAX_NAMED = 4;

/* ── reading the request ──────────────────────────────────────────────── */

const NUMBER_WORDS = (
  'one two three four five six seven eight nine ten eleven twelve thirteen ' +
  'fourteen fifteen sixteen seventeen eighteen nineteen'
).split(' ');

const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');

/** The words a counted thing is made of here, and what each stands for. */
const WORDS: readonly [RegExp, string][] = [
  [/^spines?$/, 'spine'],
  [/^(leaf|leafs|leaves)$/, 'leaf'],
  [/^border$/, 'border'],
  [/^hubs?$/, 'hub'],
  [/^(spokes?|branch|branches)$/, 'spoke'],
  [/^(sites?|locations?|offices?)$/, 'site'],
  [/^(dcs?|datacent(er|re)s?)$/, 'dc'],
  [/^fabrics$/, 'dc'],
  [/^fabric$/, 'fabric'],
  [/^(switch|switches|routers?|devices?|nodes?|appliances?)$/, 'device'],
  [
    /^(total|access|remote|sdwan|dual|single|homed|new|separate|identical|regional)$/,
    'plain',
  ],
];

function wordOf(text: string): string | null {
  return WORDS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

function normalized(request: string): string {
  return (
    request
      .toLowerCase()
      .replace(/sd[\s-]wan/g, 'sdwan')
      .replace(/data[\s-]cent(er|re)/g, 'datacenter')
      .replace(/\ba pair of\b/g, '2')
      .replace(
        new RegExp(
          `\\b(${TENS.join('|')})(?:[ -](${NUMBER_WORDS.slice(0, 9).join('|')}))?\\b`,
          'g',
        ),
        (_, ten: string, one?: string) =>
          String(
            (TENS.indexOf(ten) + 2) * 10 +
              (one ? NUMBER_WORDS.indexOf(one) + 1 : 0),
          ),
      )
      .replace(/\b[a-z]+\b/g, (word) => {
        const n = NUMBER_WORDS.indexOf(word);
        return n < 0 ? word : String(n + 1);
      })
      // "spine-leaf", "spine/leaf" and "2-spine" are words side by side.
      .replace(/(?<=[a-z\d])[-/](?=[a-z\d])/g, ' ')
      .replace(/\s+/g, ' ')
  );
}

interface Counted {
  what: Role | 'dc';
  count: number;
  start: number;
  end: number;
}

/** What a run of words after a number counts: its last word, told apart by
 * the ones before it ("2 spine leaf DCs" are data centers). */
function meaning(words: readonly string[], count: number): Role | 'dc' | null {
  const roles = words.filter((w) => w === 'spine' || w === 'leaf');
  let head = words.filter((w) => w !== 'plain').at(-1);
  if (head === 'fabric') {
    // "a 4 leaf fabric" counts leaves; "2 spine leaf fabric" could be either.
    if (roles.length !== 1) return count === 1 ? 'dc' : null;
    head = roles[0]!;
  }
  if (head === 'device') head = words.filter((w) => wordIsRole(w)).at(-1);
  switch (head) {
    case 'dc':
    case 'hub':
    case 'spoke':
      return head;
    case 'spine':
      return 'spine';
    case 'leaf':
      // "2 spine leaf" without what they are is no count of leaves.
      if (words.includes('spine')) return null;
      return words.includes('border') ? 'borderLeaf' : 'leaf';
    case 'site':
      // A site alone may as well be a data center.
      return words.includes('spoke')
        ? 'spoke'
        : words.includes('hub')
          ? 'hub'
          : null;
    default:
      return null;
  }
}

const wordIsRole = (word: string): boolean =>
  ['spine', 'leaf', 'hub', 'spoke'].includes(word);

const NOT_EXACT =
  /(\d( (or|to))?|\b(up to|at least|at most|about|around|roughly|approximately|over|under)) $/;
const PER_OTHER =
  /^,? ?(per|(in|at|on|to|for) (each|every)) (?!(dc|datacenter|fabric|site|1)\b)[a-z]/;
const NEIGHBOURS = /\b(each|every) [^.;,]*\bto (only |just )?$/;
const NOT_DEVICES =
  /^ (pairs?|groups?|sets?|racks?|blocks?|pods?|tiers?|layers?|ports?|(up)?links?|tunnels?|connections?)\b/;

function countedThings(text: string): Counted[] {
  const found: Counted[] = [];
  for (const match of text.matchAll(
    /(?<![\w.]|\d,(?=\d{3}\b))(\d{1,3})((?: [a-z]+)+)/g,
  )) {
    const words: string[] = [];
    let end = match.index + match[1]!.length;
    for (const raw of match[2]!.trim().split(' ')) {
      const word = wordOf(raw);
      if (!word) break;
      words.push(word);
      end += raw.length + 1;
    }
    // "2 leaf pairs", "4 spine uplinks": something else is counted.
    if (NOT_DEVICES.test(text.slice(end))) continue;
    const count = Number(match[1]);
    const before = text.slice(0, match.index);
    // "2-4 spines", "up to 18 spokes": not one number. "9 spokes per hub",
    // "each spoke connects to 1 hub": not how many there are.
    if (
      NOT_EXACT.test(before) ||
      PER_OTHER.test(text.slice(end)) ||
      NEIGHBOURS.test(before) ||
      (count === 1 && /\bto (only |just )?$/.test(before))
    )
      continue;
    // "18 sdwan sites": the overlay's sites are its spokes.
    const sdwanSites = /^ sdwan (sites|locations|offices)\b/.test(match[2]!);
    const what = sdwanSites ? 'spoke' : meaning(words, count);
    if (what && count > 0) found.push({ what, count, start: match.index, end });
  }
  return found;
}

const COMES_BACK =
  /\b(the|these|those|both|all|its|their|our|my|your)( of (the|these|those|our|my|your))? $/;
const PER_DC =
  /^\)?,? ?(per|in each|in every|at each|for each|each)( (dc|datacenter|fabric|site|1)\b(?! (has|have|having|with|gets|needs|contains|should|must|is|will)\b)| ?([,.;)]|and\b|$))/;
/** "8 leaves in total in each DC" */
const TOTAL_PER_DC =
  /^,? ?(in total|total|in all|overall|altogether) (per|in each|in every|at each|for each) (dc|datacenter|fabric|site)\b/;
const REST_OF_LIST =
  /^(,? ?(and )?\d+( border)?( access)? (spines?|leafs?|leaves)( switch(es)?)?\b)+/;
const IN_ALL =
  /^,? ?(in total|total|in all|overall|altogether|(split |spread |shared |divided )?(evenly )?(across|between|over|among) (the |both |all |these )*(\d+ )?(dcs|datacenters)\b)/;
/** "each with", "each DC has", "per DC:", and not "2 spines each". */
const EACH_HAS =
  /\beach( (dc|datacenter|fabric|site|1))?:? ?(with|has|have|having|gets|needs|contains|containing|consisting|includes|including|uses|\d)|\bper (dc|datacenter):/;
const TOTAL_OF = /\btotal of $/;
const EACH_TOTAL_OF =
  /\b(each|every|per)( (dc|datacenter|fabric|site|1))?:?( (with|has|have|having|gets|contains|containing|of))?( a)? total of $/;
/** "2 DCs (2 spines", "2 DCs: 2 spines". */
const OPENS_DC = /\(|: ?(with )?\d/;

function scopeOf(thing: Counted, text: string, dc?: Counted): RequestedCount {
  const { count } = thing;
  const perDc = { count, scope: 'perDc' } as const;
  const total = { count, scope: 'total' } as const;
  // What is said of this one count comes first.
  const before = text.slice(0, thing.start);
  const after = text.slice(thing.end);
  // "each with a total of 4 spines", "8 leaves in total in each DC"
  if (
    PER_DC.test(after) ||
    TOTAL_PER_DC.test(after) ||
    EACH_TOTAL_OF.test(before)
  )
    return { ...perDc, said: true };
  if (
    IN_ALL.test(after) ||
    TOTAL_OF.test(before) ||
    /\btotal\b/.test(text.slice(thing.start, thing.end)) ||
    thing.what === 'spoke'
  )
    return { ...total, said: true };
  // Hubs are as often counted for the whole WAN.
  if (thing.what === 'hub') return { count, scope: 'either' };
  // Up to its number. "2 DCs (Dallas and Austin) with 4 spines": those
  // brackets are about something else.
  const between =
    dc && dc.end <= thing.start
      ? text.slice(dc.end, thing.start + 1).replace(/\([^()]*\)/g, '')
      : '';
  const inSentence = !/[.;](?! ?each\b)/.test(between);
  // "2 DCs, each with 2 spines, 4 leaves in total": not the spines.
  if (inSentence && EACH_HAS.test(between)) return perDc;
  // "2 spines and 4 leaves each", "4 spines and 8 leaves in total": the last
  // word is for the whole list.
  const rest = REST_OF_LIST.exec(after)?.[0] ?? '';
  const list = after.slice(rest.length);
  // "8 leaves and 4 border leaves in total" can only be for both. With a
  // comma it may be for the last one.
  const said = rest && !rest.includes(',') ? ({ said: true } as const) : {};
  if (PER_DC.test(list) || TOTAL_PER_DC.test(list))
    return { ...perDc, ...said };
  if (IN_ALL.test(list)) return { ...total, ...said };
  // "2 DCs (2 spines, 2 leaves)": what makes up a data center.
  if (inSentence && OPENS_DC.test(between)) return perDc;
  return { count, scope: 'either' };
}

const ATTACH: readonly [FabricAttach, RegExp][] = [
  [
    'allHubs',
    /\b(every|each|all)( \w+){0,3} (spokes?|branch|branches|sites?)( \w+){0,4} (to|with) (all|every|each)( of)?( the)?( \d+)?( sdwan)? hubs?\b(?! (in|of|at) (the )?(its|their|1|own|local|same|nearest|closest|home))/,
  ],
  [
    'oneHubPerDc',
    /\b1( sdwan)? hub (per|in each|in every|at each) (dc|datacenter)\b(?= *(for|to) (each|every) (spoke|branch|site))|\bto 1( sdwan)? hub (in|at|per) (each|every)? ?(dc|datacenter)\b/,
  ],
  [
    'localDc',
    /\b(local|nearest|closest|home) (dc|datacenter)( hubs?)? only\b|\bonly( \w+){0,3} (local|nearest|closest|home) (dc|datacenter|hubs)\b/,
  ],
  [
    'singleHub',
    /\bsingle homed( sdwan)? (spokes?|branch|branches|sites?)\b|\b(spokes?|branch|branches|sites?)( (are|is|must be|should be|all|to be|each))* single homed\b|\bto (only |just )?(1|a single)( sdwan)? hub\b(?! (in|at|per))/,
  ],
];

/** Some spokes one way and some another. */
const SPOKES = '(sdwan |remote )?(spokes?|branch|branches|sites?)';
const MIXED = new RegExp(
  [
    'rest(?! of the (network|diagram|page))',
    'others',
    `other (\\d+|${SPOKES})`,
    // "9 connect to one hub and ...", but not "all 18 connect to ...".
    '(?<!all )\\d+ (connect|attach|link|go|use|to|are (all )?(\\w+ed to|homed|single|dual))',
    'remaining',
    'half',
    `some (of )?(the |them|${SPOKES})`,
    'except',
    // "First build ..., last connect ..." only say in what order.
    `(first|last) (${SPOKES}|\\d+ (${SPOKES}|to|connect|go|use|are)|half)`,
    'spokes? \\d+',
  ]
    .map((words) => `\\b${words}\\b`)
    .join('|'),
);

function attachOf(request: string): FabricAttach | undefined {
  // "Of the hubs, 2 are linked to one hub" is not about the spokes.
  const text = request.replace(
    /(^|[.;:,]) ?of the (\d+ )?(sdwan )?hubs?\b,?[^.;,]*/g,
    '$1',
  );
  if (MIXED.test(text)) return undefined;
  const found = ATTACH.filter(([, pattern]) => {
    const match = pattern.exec(text);
    return (
      match &&
      !/\b(not|no|never|without|n't)( \w+)? $/.test(text.slice(0, match.index))
    );
  });
  return found.length === 1 ? found[0]![0] : undefined;
}

const BORDERS = 'border( leaf| leafs| leaves)?( switch| switches)?';
const HUBS = '(the |all |sdwan |local )*hubs?';
const BOTH = [`${BORDERS} and ${HUBS}`, `hubs? and (the |all )*${BORDERS}`];
/** "to each other" and the like: not to a third thing. */
const NOT_ELSEWHERE = '(?! (to|with|into) (?!each other|1 another))';

/** Said to be connected, not only named in one list. */
const BORDER_TO_HUB = new RegExp(
  [
    ...['border', 'hubs?'].map(
      (one, i, ends) =>
        `\\b${one}\\b(?![^.;,\\d]*\\b(not|never|without)\\b)[^.;,\\d]*\\b(connect|link|attach|uplink|wire|peer|join|go)[a-z]*\\b[^.;,]*\\b${ends[1 - i]}\\b`,
    ),
    // "the border leaves and the hubs must be connected"
    ...BOTH.map(
      (both) =>
        `\\b${both}( (must|should|need|needs|to|be|are|all|both|each|fully|directly))* (connect|link|attach|wire|peer|join|interconnect)(ed|d)?\\b${NOT_ELSEWHERE}`,
    ),
    // "connect the border leaves and the hubs"
    ...BOTH.map(
      (both) =>
        `(?<!\\b(not|never|no|without) |n't )\\b(connect|link|attach|wire|peer|join|interconnect) (the |all |both )*${both}\\b${NOT_ELSEWHERE}`,
    ),
  ].join('|'),
);

/** A site or a network that is to be new, and not "the 2 DCs". */
const NEW_NETWORK =
  /(?<!\b((to|in|into|on|of|within) (our|my|your|their|its)|the|all|both|these|those|existing|current|of|to|in|(our|my|your|their|its)(?! new\b)) )\b(an?|\d+|another|new|more|extra|additional|second|third|fourth)( (?!(the|to|of|in|at|on|for|from|with|and|or|into|each|every|both|all|spokes?|hubs?|branch|branches|sites?|leaves|leafs|spines|switch|switches|routers?)\b)[a-z\d]+){0,4} (dcs?|datacenters?|fabrics?|networks?|wans?|sdwans?|topolog(y|ies)|diagrams?)\b/;

/**
 * Whether a request only adds devices to a network that is there: "one more
 * spoke connected to all the hubs". For that no whole network is built.
 */
export function addsToNetwork(request: string): boolean {
  const text = normalized(request);
  return (
    /\b(add|connect|attach|link|hook up|more|another|additional|extra)\b/.test(
      text,
    ) &&
    !NEW_NETWORK.test(text) &&
    !/\b(redo|rebuild|start over|from scratch|again|instead)\b/.test(text) &&
    !countedThings(text).some(({ what }) => what === 'spine')
  );
}

/**
 * What a request to build such a network asks for, or null when it is not
 * plainly one: a question, a change to what is there, or too little said.
 */
export function requestedFabric(request: string): RequestedFabric | null {
  const text = normalized(request);
  if (
    !/\b(build|create|make|draw|design|generate|give me|show me|i need|i want|set up|diagram of)\b/.test(
      text,
    ) ||
    /\b(existing|already|current|currently|instead|replace|remove|delete|rename|another|extra|additional|more)\b/.test(
      text,
    )
  )
    return null;

  const things = countedThings(text);
  /** The one place that says how many. Said twice ("2 spines in DC A and 2 in
   * DC B"), a number may be a part, so it stays open; "the 18 spokes" only
   * comes back to what was said. */
  const saidOnce = (what: Counted['what']): Counted | undefined => {
    const all = things.filter((thing) => thing.what === what);
    const first = all.filter(
      ({ start }, i) => !i || !COMES_BACK.test(text.slice(0, start)),
    );
    return first.length === 1 &&
      all.every((thing) => thing.count === first[0]!.count)
      ? first[0]
      : undefined;
  };
  const dc = saidOnce('dc');
  const counts: RequestedFabric['counts'] = {};
  for (const role of ROLES) {
    const thing = saidOnce(role);
    if (thing) counts[role] = scopeOf(thing, text, dc);
  }
  // "4 leaves, including 2 border leaves": the four are not access leaves.
  if (/\b(including|include|includes|of which|of them)\b/.test(text)) {
    delete counts.leaf;
    delete counts.borderLeaf;
  }
  if (Object.keys(counts).length + (dc ? 1 : 0) < 2) return null;

  const attach = attachOf(text);
  // "Build 2 hubs" wants new ones; "18 spokes to the 2 hubs" may not.
  const anew = ROLES.filter((role) => {
    const first = things.find((thing) => thing.what === role);
    return (
      counts[role] && first && !COMES_BACK.test(text.slice(0, first.start))
    );
  });
  // "no hubs", "without SD-WAN" speak of what is not wanted.
  const wanted = text.replace(
    /\b(no|not|without|never)( (any|the|a|an|to|use|using|over|sdwan))* (hubs?|sdwan|tunnels?|overlays?|vpn|ipsec)\b/g,
    ';',
  );
  return {
    ...(dc ? { dcs: dc.count } : {}),
    counts,
    anew,
    ...(attach ? { attach } : {}),
    hubs: /\bhubs?\b/.test(wanted),
    borderToHub: BORDER_TO_HUB.test(wanted),
    tunnels: /\b(sdwan|tunnels?|overlay|vpn|ipsec)\b/.test(wanted),
    parallelLinks:
      /\b(\d+|dual|double|redundant|parallel|multiple)( \w+)? (links|tunnels|connections|uplinks)\b/.test(
        text,
      ),
  };
}

/* ── reading the diagram ──────────────────────────────────────────────── */

function roleIn(name: string): Role | null {
  const text = name.toLowerCase().replace(/[_-]+/g, ' ');
  const leaf = /(?<![a-z])lea(f|fs|ves)(?![a-z])/.test(text);
  if ((leaf && /\bborder\b/.test(text)) || /\bbl ?\d/.test(text))
    return 'borderLeaf';
  if (/(?<![a-z])spines?(?![a-z])/.test(text)) return 'spine';
  if (leaf) return 'leaf';
  if (/\b(spoke|branch)/.test(text) || /\bbr ?\d/.test(text)) return 'spoke';
  if (/(?<![a-z])hubs?(?![a-z])/.test(text)) return 'hub';
  if (/\bsite ?\d/.test(text)) return 'spoke';
  return null;
}

class Drawn {
  readonly roles = new Map<string, Role>();
  readonly unclear: NodeConfig[] = [];
  private readonly near = new Map<string, Set<string>>();
  /** Data centers: spines and the leaves they reach, joined up. */
  readonly sites: Set<string>[] = [];

  constructor(
    readonly nodes: readonly NodeConfig[],
    readonly links: readonly LinkConfig[],
  ) {
    for (const { id } of nodes) this.near.set(id, new Set());
    for (const { from, to } of links) {
      this.near.get(from)?.add(to);
      this.near.get(to)?.add(from);
    }
    for (const node of nodes) {
      const role = roleIn(String(node.label ?? '')) ?? roleIn(node.id);
      if (role) this.roles.set(node.id, role);
      else this.unclear.push(node);
    }
    // Branches go by the names of cities: what hangs on hubs only is one.
    if (!this.having('spoke').length)
      for (const node of [...this.unclear]) {
        const near = [...this.near.get(node.id)!];
        if (!near.length || near.some((id) => this.roles.get(id) !== 'hub'))
          continue;
        this.roles.set(node.id, 'spoke');
        this.unclear.splice(this.unclear.indexOf(node), 1);
      }
    this.findSites();
  }

  having(role: Role): NodeConfig[] {
    return this.nodes.filter((node) => this.roles.get(node.id) === role);
  }

  /** The devices of a role that are linked to `id`. */
  around(id: string, role: Role): string[] {
    return [...(this.near.get(id) ?? [])].filter(
      (other) => this.roles.get(other) === role,
    );
  }

  siteOf(id: string): Set<string> | undefined {
    return this.sites.find((site) => site.has(id));
  }

  /** The data centers a hub is attached to, through its border leaves. */
  sitesOfHub(hub: string): Set<Set<string>> {
    return new Set(
      [...this.around(hub, 'borderLeaf'), ...this.around(hub, 'leaf')].flatMap(
        (leaf) => this.siteOf(leaf) ?? [],
      ),
    );
  }

  private findSites(): void {
    for (const { id } of this.having('spine')) {
      if (this.siteOf(id)) continue;
      const site = new Set([id]);
      for (const member of site)
        for (const next of this.roles.get(member) === 'spine'
          ? [
              ...this.around(member, 'leaf'),
              ...this.around(member, 'borderLeaf'),
            ]
          : this.around(member, 'spine'))
          site.add(next);
      this.sites.push(site);
    }
  }
}

/* ── holding one against the other ────────────────────────────────────── */

const labelOf = (node: NodeConfig): string => String(node.label || node.id);

function named(nodes: readonly NodeConfig[]): string {
  const more = nodes.length - MAX_NAMED;
  // Two data centers may both have a "Leaf 1".
  const labels = nodes.map(labelOf);
  const names = nodes.map((node, i) =>
    labels.filter((label) => label === labels[i]).length > 1
      ? `${labels[i]} (${node.id})`
      : labels[i],
  );
  return (
    names.slice(0, MAX_NAMED).join(', ') + (more > 0 ? ` and ${more} more` : '')
  );
}

const many = (count: number, role: Role): string =>
  `${count} ${ROLE_NAMES[role][count === 1 ? 0 : 1]}`;

function countFindings(asked: RequestedFabric, drawn: Drawn): string[] {
  const { dcs } = asked;
  const out: string[] = [];
  if (dcs !== undefined && (asked.counts.spine || asked.counts.leaf)) {
    const there = drawn.sites.length;
    if (there !== dcs && !(there === 0 && drawn.unclear.length >= dcs))
      out.push(
        `${dcs} data center${dcs === 1 ? ' was' : 's were'} asked for and ${there} ${there === 1 ? 'is' : 'are'} there (spines with the leaves linked to them)`,
      );
  }
  for (const role of ROLES) {
    const want = asked.counts[role];
    if (!want) continue;
    const there = drawn.having(role).length;
    const each = want.count * (dcs ?? 1);
    // For each data center, without saying how many there are.
    if (want.scope === 'perDc' && dcs === undefined) continue;
    const fits = {
      total: [want.count],
      perDc: [each],
      either: [want.count, each],
    }[want.scope];
    // There may be enough of them, under names that do not say what they are.
    if (!there && drawn.unclear.length >= Math.min(...fits)) continue;
    if (!fits.includes(there)) {
      const wanted = [...new Set(fits)].map(String).join(' or ');
      out.push(
        `${wanted} ${ROLE_NAMES[role][wanted === '1' ? 0 : 1]} ${wanted === '1' ? 'was' : 'were'} asked for${want.scope === 'perDc' && dcs! > 1 ? ` (${want.count} in each data center)` : ''} and ${there} ${there === 1 ? 'is' : 'are'} there`,
      );
      continue;
    }
    if (want.scope !== 'perDc' || role === 'hub' || role === 'spoke') continue;
    if (drawn.sites.length !== dcs) continue;
    if (
      drawn.sites.some(
        (site) =>
          [...site].filter((id) => drawn.roles.get(id) === role).length !==
          want.count,
      )
    )
      out.push(`not every data center has ${many(want.count, role)}`);
  }
  if (
    asked.hubs &&
    !asked.counts.hub &&
    !drawn.having('hub').length &&
    !drawn.unclear.length
  )
    out.push('SD-WAN hubs were asked for and none is there');
  return out;
}

function fabricFindings(asked: RequestedFabric, drawn: Drawn): string[] {
  const out: string[] = [];
  const { spine, leaf, borderLeaf } = asked.counts;
  if (spine && (leaf || borderLeaf))
    for (const role of ['leaf', 'borderLeaf'] as const) {
      const loose = drawn.having(role).filter(({ id }) => {
        const site = drawn.siteOf(id);
        const spines = site
          ? [...site].filter((other) => drawn.roles.get(other) === 'spine')
          : [];
        return (
          !spines.length || drawn.around(id, 'spine').length < spines.length
        );
      });
      if (loose.length && drawn.having('spine').length)
        out.push(
          `every ${ROLE_NAMES[role][0]} must link to every spine of its data center; not so: ${named(loose)}`,
        );
    }
  if (asked.borderToHub) {
    const borders = drawn.having('borderLeaf');
    const hubs = drawn.having('hub');
    if (borders.length && hubs.length) {
      const loose = [
        ...borders.filter(({ id }) => !drawn.around(id, 'hub').length),
        ...hubs.filter(({ id }) => !drawn.around(id, 'borderLeaf').length),
      ];
      if (loose.length)
        out.push(
          `the border leaves and the SD-WAN hubs must be linked; without a link: ${named(loose)}`,
        );
    }
  }
  return out;
}

function wanFindings(
  asked: RequestedFabric,
  drawn: Drawn,
  attach: FabricAttach | undefined,
): string[] {
  const spokes = drawn.having('spoke');
  const hubs = drawn.having('hub').map(({ id }) => id);
  if (!hubs.length || !spokes.length) return [];
  const out: string[] = [];
  const failing = (
    rule: string,
    ok: (hubsThere: string[]) => boolean,
  ): void => {
    const wrong = spokes.filter(({ id }) => !ok(drawn.around(id, 'hub')));
    if (wrong.length) out.push(`${rule}; not so: ${named(wrong)}`);
  };
  const sitesOf = (list: string[]) => list.map((hub) => drawn.sitesOfHub(hub));
  switch (attach) {
    case 'allHubs':
      failing(
        `every spoke must connect to all ${hubs.length} hubs`,
        (there) => there.length === hubs.length,
      );
      break;
    case 'singleHub':
      failing('every spoke must connect to one hub', (t) => t.length === 1);
      break;
    case 'oneHubPerDc':
      failing(
        'every spoke must connect to one hub in each data center',
        (there) =>
          there.length === drawn.sites.length &&
          drawn.sites.every((site) => sitesOf(there).some((s) => s.has(site))),
      );
      break;
    case 'localDc':
      failing(
        'every spoke must connect to all hubs of one data center and to no others',
        (there) =>
          drawn.sites.some((site) => {
            const local = hubs.filter((hub) => drawn.sitesOfHub(hub).has(site));
            return (
              local.length > 0 &&
              local.length === there.length &&
              there.every((hub) => local.includes(hub))
            );
          }),
      );
      break;
    case undefined:
      failing('every spoke must connect to a hub', (t) => t.length > 0);
  }
  if (asked.tunnels) {
    const tunnels = new Set(
      drawn.links.filter((l) => l.type === 'tunnel').map(pair),
    );
    const plain = new Set(
      drawn.links
        .filter(({ from, to }) => {
          const ends = [drawn.roles.get(from), drawn.roles.get(to)];
          return ends.includes('hub') && ends.includes('spoke');
        })
        .map(pair)
        .filter((ends) => !tunnels.has(ends)),
    );
    if (plain.size)
      out.push(
        `the links between hubs and spokes must have the type "tunnel"; ${plain.size} ${plain.size === 1 ? 'has' : 'have'} not`,
      );
  }
  return out;
}

const pair = ({ from, to }: LinkConfig): string =>
  JSON.stringify([from, to].sort());

function doubledFindings(asked: RequestedFabric, drawn: Drawn): string[] {
  if (asked.parallelLinks) return [];
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const link of drawn.links) {
    if (!drawn.roles.has(link.from) || !drawn.roles.has(link.to)) continue;
    const key = `${link.type} ${pair(link)}`;
    if (seen.has(key)) twice.add(key);
    seen.add(key);
  }
  return twice.size
    ? [
        `${twice.size} pair${twice.size === 1 ? ' of devices is' : 's of devices are'} linked more than once with the same type`,
      ]
    : [];
}

/**
 * What the new part of a page lacks, in words the model can act on. `attach`
 * is the policy the network was built by, for a request that leaves it open.
 */
export function unmetOn(
  asked: RequestedFabric,
  nodes: readonly NodeConfig[],
  links: readonly LinkConfig[],
  attach?: FabricAttach,
): string[] {
  const drawn = new Drawn(nodes, links);
  return [
    ...countFindings(asked, drawn),
    ...fabricFindings(asked, drawn),
    ...wanFindings(asked, drawn, asked.attach ?? attach),
    ...doubledFindings(asked, drawn),
  ];
}

/** The roles a request is about. */
function rolesAsked(asked: RequestedFabric): Role[] {
  return ROLES.filter(
    (role) => asked.counts[role] || (role === 'hub' && asked.hubs),
  );
}

/**
 * What `after` lacks of what was asked for, looking only at what is new since
 * `before`. Pages may repeat devices, so each is read alone. The one that
 * counts has the most kinds of device that were asked for, and of those the
 * least missing: a page of something else has nothing wrong with it either.
 * Empty: nothing is missing, or nothing was built.
 */
export function unmetRequest(
  asked: RequestedFabric,
  before: TopologyDocument,
  after: TopologyDocument,
  attach?: FabricAttach,
): string[] {
  const wanted = rolesAsked(asked);
  const pages = after.pages.flatMap((page: Page) => {
    const old = before.pages.find((p) => p.id === page.id);
    const known = new Set(old?.nodes.map((n) => n.id));
    const added = page.nodes.filter((n) => !known.has(n.id));
    if (!added.length) return [];
    const drawn = new Drawn(added, []);
    // "18 spokes to the 2 hubs" may mean hubs that were there.
    const there = new Drawn(old?.nodes ?? [], []);
    const meant = new Set(
      wanted
        .filter((role) => !asked.anew.includes(role))
        .filter((role) => !drawn.having(role).length)
        .flatMap((role) => there.having(role).map((n) => n.id)),
    );
    const nodes = page.nodes.filter((n) => !known.has(n.id) || meant.has(n.id));
    const ids = new Set(nodes.map((n) => n.id));
    const links = page.links.filter((l) => ids.has(l.from) && ids.has(l.to));
    const all = new Drawn(nodes, links);
    return [
      {
        kinds: wanted.filter((role) => all.having(role).length).length,
        unmet: unmetOn(asked, nodes, links, attach),
      },
    ];
  });
  pages.sort((a, b) => b.kinds - a.kinds || a.unmet.length - b.unmet.length);
  return pages[0]?.unmet ?? [];
}

/* ── the counts for the builder ───────────────────────────────────────── */

const COUNT_FIELDS = {
  spine: 'spinesPerDc',
  leaf: 'leavesPerDc',
  borderLeaf: 'borderLeavesPerDc',
  hub: 'hubsPerDc',
} as const;

/**
 * The counts for `build_fabric` with those the request settles in place of
 * what the model made of them: it tends to take "4 hubs in total" for 4 in
 * each data center, and told so it asks instead of building. A number that can
 * be read two ways, or not be split evenly, stays as the model has it.
 */
export function asRequested(
  asked: RequestedFabric,
  given: FabricIntent,
): FabricIntent {
  const settled: Partial<FabricIntent> = {};
  const dcs = asked.dcs ?? given.dcs;
  if (dcs !== given.dcs) settled.dcs = dcs;
  // What is built when a count is left out has to fit too.
  const intent = {
    ...given,
    hubsPerDc: given.hubsPerDc ?? FABRIC_DEFAULTS.hubsPerDc,
  };
  for (const [role, field] of Object.entries(COUNT_FIELDS)) {
    const want = asked.counts[role as keyof typeof COUNT_FIELDS];
    // Only what is said of the count itself. What is gathered from around it
    // may be wrong, and is for the check: that holds a result back, where this
    // would quietly build another one.
    if (!want?.said || want.scope === 'either') continue;
    const each = want.scope === 'perDc' ? want.count : want.count / dcs;
    if (Number.isInteger(each) && each !== intent[field]) settled[field] = each;
  }
  const { spoke } = asked.counts;
  const spokes =
    spoke && (spoke.scope === 'perDc' ? spoke.count * dcs : spoke.count);
  if (spokes && spokes !== given.spokes) settled.spokes = spokes;
  if (asked.attach && asked.attach !== (given.attach ?? FABRIC_DEFAULTS.attach))
    settled.attach = asked.attach;
  return { ...given, ...settled };
}

/* ── telling what was chosen ──────────────────────────────────────────── */

/** How every spoke is attached, when all of them are alike. */
function attachmentOf(drawn: Drawn): string | null {
  const hubs = drawn.having('hub');
  const each = drawn.having('spoke').map(({ id }) => drawn.around(id, 'hub'));
  if (!hubs.length || !each.length) return null;
  const sitesOf = (list: string[]) => [
    ...new Set(list.flatMap((hub) => [...drawn.sitesOfHub(hub)])),
  ];
  const localTo = (site: Set<string>) =>
    hubs.filter(({ id }) => drawn.sitesOfHub(id).has(site)).length;
  if (each.every((there) => there.length === hubs.length))
    return 'every spoke connects to every hub';
  if (each.every((there) => there.length === 1))
    return 'every spoke connects to one hub';
  if (
    each.every(
      (there) =>
        there.length === drawn.sites.length &&
        sitesOf(there).length === drawn.sites.length,
    )
  )
    return 'every spoke connects to one hub in each data center';
  if (
    each.every((there) => {
      const [site, ...others] = sitesOf(there);
      return site && !others.length && there.length === localTo(site);
    })
  )
    return 'every spoke connects to the hubs of one data center';
  return null;
}

/**
 * What to check of a network that was built on `page`, for the person: what
 * their request did not settle, as it is in the diagram now. Empty when there
 * is nothing to say.
 */
export function fabricChoices(
  asked: RequestedFabric | null,
  page: Page,
): string {
  const drawn = new Drawn(page.nodes, page.links);
  const hubs = drawn.having('hub').map(({ id }) => id);
  const { sites } = drawn;
  const out: string[] = [];

  const hub = asked?.counts.hub;
  const perSite = sites.map(
    (site) => hubs.filter((id) => drawn.sitesOfHub(id).has(site)).length,
  );
  const [count] = perSite;
  // A number for all of them does not say where they go.
  if (
    count &&
    !(hub && (hub.scope === 'perDc' || sites.length === 1)) &&
    perSite.every((n) => n === count) &&
    count * sites.length === hubs.length
  )
    out.push(`each data center has ${many(count, 'hub')}`);

  const attached = asked?.attach ? null : attachmentOf(drawn);
  if (attached) out.push(attached);

  const home = (id: string) =>
    drawn.siteOf(id) ?? [...drawn.sitesOfHub(id)].at(0);
  const isHub = (id: string) => drawn.roles.get(id) === 'hub';
  const isSpoke = (id: string) => drawn.roles.get(id) === 'spoke';
  const joined = page.links.some(({ from, to }) => {
    if (isHub(from) && isHub(to)) return true;
    if (isSpoke(from) || isSpoke(to)) return false;
    const [a, b] = [home(from), home(to)];
    return a !== undefined && b !== undefined && a !== b;
  });
  if (hubs.length && !joined)
    out.push(
      `there are no direct links between hubs${sites.length > 1 ? ' or between data centers' : ''}`,
    );
  return out.length ? `Worth checking: ${out.join('; ')}.` : '';
}
