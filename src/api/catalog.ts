/**
 * Capability catalog — the machine-readable schema of everything a topology can
 * express: every node type and link type with its editable fields (including
 * animation). This is the discoverable surface an MCP server / agent reads to
 * know "what can I set", and the source of truth the GUI and validation align to.
 *
 * Adding a node/link type means adding an entry here — a parity test asserts the
 * catalog covers the whole built-in vocabulary, so nothing can be UI-only.
 */
import { BACKDROP_LABELS, BACKDROP_NAMES } from '../render/backdrops.js';
import {
  BUILTIN_NODE_TYPES,
  LINK_TYPES,
  builtinNodeLabel,
} from './builtins.js';
import { POLICY_MARKER_TYPES } from './markers.js';
import { LAYER_KINDS } from './layers.js';
import { LINK_STYLE_DASHES, LINK_STYLE_WIDTH_RANGE } from './link-styles.js';
import {
  SHEET_MAX_FIELDS,
  SHEET_ORIENTATIONS,
  SHEET_SIZE_IDS,
  SHEET_SIZE_LABELS,
} from './sheet.js';
import { BUNDLE_KINDS } from './bundles.js';
import type { CustomNodeSpec } from '../nodes/spec.js';
import {
  STOCK_NODE_LABELS,
  STOCK_NODE_META,
  STOCK_NODE_SPECS,
} from '../nodes/stock.js';
import { TEXT_LIMITS } from './text.js';

export type FieldKind =
  | 'string'
  | 'number'
  | 'boolean'
  | 'color'
  | 'enum'
  | 'point'
  | 'points'
  /** A single id reference to another element (node, anchor, zone…). */
  | 'ref'
  /** An ordered list of id references. */
  | 'refs'
  /** A flat key/value map (string/number/boolean values) — e.g. node metadata. */
  | 'record'
  /** A nested object with its own typed `fields` (e.g. a node's linkAttach). */
  | 'object';

export interface FieldSpec {
  key: string;
  label: string;
  kind: FieldKind;
  /** Allowed values for `kind: 'enum'`. */
  options?: readonly string[];
  /**
   * Human-readable display labels for `options`, keyed by value (e.g. the link
   * port code `'n'` shows as "Top"). The stored value is always the option
   * code; this only affects the dropdown text. Missing keys fall back to the
   * raw value.
   */
  optionLabels?: Readonly<Record<string, string>>;
  /** True for fields that drive motion (e.g. animated flow particles). */
  animation?: boolean;
  /** Hint that the field is required for the type to render meaningfully. */
  required?: boolean;
  /**
   * Max length for `kind: 'string'` (and for each string value when
   * `kind: 'record'`). Advertised to agents; enforced at Zod / `parseDoc`.
   */
  max?: number;
  /**
   * For `kind: 'string'`: long-form text whose newline boundaries are kept
   * (Zod / `parseDoc` normalise it in multiline mode — see
   * DISPLAY_FIELD_LIMITS). The inspector draws a textarea instead of a
   * single-line input. Headless callers may ignore it.
   */
  multiline?: boolean;
  /**
   * GUI hint only — how the inspector draws the control. `'compass'` renders a
   * 3×3 placement grid: for an `enum` field the cells are the compass codes
   * (centre = unset/auto); for a `point` field the cells write preset
   * offsets. Headless callers ignore it.
   */
  widget?: 'compass';
  /**
   * For `kind: 'number'`: the inclusive [min, max] the renderer honours.
   * Advertised to agents; `validate_topology` warns outside it; the
   * inspector sets the input's min/max.
   */
  range?: readonly [number, number];
  /** For `kind: 'object'`: the nested field specs (keys are the object's own). */
  fields?: FieldSpec[];
}

/**
 * Link anchor box — the `{ pad, distribute }` object a page or
 * node may carry (a node's merges over the page's). Present = active: links
 * attach to the node's hit box inflated by `pad` (default 6), extended on the
 * label side to clear the label text; `distribute` spreads a side's
 * endpoints into even slots. New pages created through the authoring API
 * start with it on (`DEFAULT_LINK_ATTACH` in api/builder). See
 * render/link-attach.
 */
export const LINK_ATTACH_FIELDS: FieldSpec[] = [
  { key: 'pad', label: 'Box padding', kind: 'number', range: [0, 200] },
  { key: 'distribute', label: 'Distribute endpoints', kind: 'boolean' },
];
export const LINK_ATTACH_FIELD: FieldSpec = {
  key: 'linkAttach',
  label: 'Link anchor box',
  kind: 'object',
  fields: LINK_ATTACH_FIELDS,
};

/** Compass placement codes, clockwise from north. */
export const PLACEMENT_OPTIONS = [
  'n',
  'ne',
  'e',
  'se',
  's',
  'sw',
  'w',
  'nw',
] as const;
const PLACEMENT_LABELS: Readonly<Record<string, string>> = {
  n: 'Above',
  ne: 'Above right',
  e: 'Right',
  se: 'Below right',
  s: 'Below',
  sw: 'Below left',
  w: 'Left',
  nw: 'Above left',
};
/** Node label placement — the 3×3 picker in the inspector (absent = below). */
const LABEL_PLACEMENT_FIELD: FieldSpec = {
  key: 'labelPlacement',
  label: 'Placement',
  kind: 'enum',
  options: PLACEMENT_OPTIONS,
  optionLabels: PLACEMENT_LABELS,
  widget: 'compass',
};

export interface NodeTypeInfo {
  type: string;
  label: string;
  category: string;
  custom: boolean;
  fields: FieldSpec[];
  /** Search aliases (Phase 4 node library) — synonyms/abbreviations a user
   * might type that aren't in the type/label (e.g. "fw" → firewall). */
  keywords?: string[];
}

export interface LinkTypeInfo {
  type: string;
  label: string;
  /** Whether this type animates (flow particles) by default / supports it. */
  animated: boolean;
  fields: FieldSpec[];
}

/** The page-level annotation kinds (zones, flow paths, policy markers). */
export type AnnotationKind = 'zone' | 'flowPath' | 'policyMarker';

export interface AnnotationTypeInfo {
  kind: AnnotationKind;
  label: string;
  /** The page array the elements live in (the document contract surface). */
  collection: 'zones' | 'flowPaths' | 'policyMarkers';
  fields: FieldSpec[];
}

/* ── shared field sets ────────────────────────────────────────────── */

const POSITION: FieldSpec[] = [
  { key: 'x', label: 'X', kind: 'number', required: true },
  { key: 'y', label: 'Y', kind: 'number', required: true },
];
/** Every element kind can opt into a declared document layer. */
const LAYER_FIELD: FieldSpec = { key: 'layer', label: 'Layer', kind: 'ref' };
/** Nodes may sit in a declared document tier (W2; declare with define_tier). */
const TIER_FIELD: FieldSpec = { key: 'tier', label: 'Tier', kind: 'ref' };
/**
 * Derived port table (W5): present = drawn in the page margin beside the
 * node, built from the links that touch it (Port | LAG | PHY | Peer|Port).
 */
export const PORT_TABLE_FIELD: FieldSpec = {
  key: 'portTable',
  label: 'Port table',
  kind: 'object',
  fields: [
    {
      key: 'side',
      label: 'Margin',
      kind: 'enum',
      options: ['', 'w', 'e'],
      optionLabels: { '': 'Nearer side', w: 'Left margin', e: 'Right margin' },
    },
  ],
};
/** Every element kind (except anchors) can carry an external source identity. */
const SOURCE_FIELD: FieldSpec = {
  key: 'source',
  label: 'Source ref',
  kind: 'record',
};
/**
 * Nodes, links, and zones can carry a hyperlink (rendered as a clickable
 * `<a>` in SVG exports and the public viewer; Ctrl/Cmd+click in the editor)
 * and a hover tooltip (an SVG `<title>`). Only http(s) URLs are rendered.
 * `#page=<pageId>` links to another page of the same document (see
 * api/page-link): Ctrl/Cmd+click switches pages; draw.io export keeps it.
 */
const HREF_FIELD: FieldSpec = {
  key: 'href',
  label: 'Link (URL or #page=id)',
  kind: 'string',
  max: TEXT_LIMITS.url,
};
const TOOLTIP_FIELD: FieldSpec = {
  key: 'tooltip',
  label: 'Tooltip',
  kind: 'string',
  max: TEXT_LIMITS.caption,
};
const NODE_COMMON: FieldSpec[] = [
  { key: 'label', label: 'Label', kind: 'string', max: TEXT_LIMITS.label },
  {
    key: 'sublabel',
    label: 'Sublabel',
    kind: 'string',
    max: TEXT_LIMITS.sublabel,
  },
  { key: 'color', label: 'Color', kind: 'color' },
  { key: 'opacity', label: 'Opacity', kind: 'number' },
  { key: 'labelColor', label: 'Label color', kind: 'color' },
  LABEL_PLACEMENT_FIELD,
  // Absolute label offsets from the node centre; blank = the placement's
  // default distance (the classic below-node label sits at y + 24).
  { key: 'labelOffsetX', label: 'Label X', kind: 'number' },
  { key: 'labelOffset', label: 'Label Y', kind: 'number' },
  // Wrap width (px) of the label block; blank = 24-char cut label and a
  // sublabel wrapped at ~26 chars. The renderer clamps to [40, 600] (see
  // render/node-labels).
  { key: 'labelWidth', label: 'Label width', kind: 'number' },
  { key: 'locked', label: 'Locked', kind: 'boolean' },
  LINK_ATTACH_FIELD,
  // W4 endpoint-label mode override (the page's `portLabels` is the default).
  {
    key: 'portLabels',
    label: 'Port labels',
    kind: 'enum',
    options: ['', 'chip', 'pill'],
    optionLabels: {
      '': 'Page default',
      chip: 'Chip beside the wire',
      pill: 'Pill on the node edge',
    },
  },
  {
    key: 'meta',
    label: 'Metadata',
    kind: 'record',
    max: TEXT_LIMITS.metaValue,
  },
  {
    key: 'status',
    label: 'Status',
    kind: 'enum',
    options: ['', 'ok', 'warn', 'down', 'maintenance', 'unknown'],
    optionLabels: {
      '': 'None (no indicator)',
      ok: 'OK / up',
      warn: 'Warning / degraded',
      down: 'Down',
      maintenance: 'Maintenance',
      unknown: 'Unknown',
    },
  },
  HREF_FIELD,
  TOOLTIP_FIELD,
  LAYER_FIELD,
  TIER_FIELD,
  PORT_TABLE_FIELD,
  SOURCE_FIELD,
];

/** The drawn size of the cloud types (render/cloud-size); empty = default. */
const CLOUD_SIZE_FIELDS: FieldSpec[] = [
  { key: 'shapeWidth', label: 'Width', kind: 'number' },
  { key: 'shapeHeight', label: 'Height', kind: 'number' },
];

/** Per-type extra fields, keyed by node type (common + position are added). */
const NODE_EXTRAS: Record<string, FieldSpec[]> = {
  ec: [
    {
      key: 'variant',
      label: 'Variant',
      kind: 'enum',
      options: [
        'generic',
        'virtual',
        'physical',
        'aws',
        'azure',
        'gcp',
        'oracle',
        'axis',
      ],
    },
  ],
  cloud: [
    ...CLOUD_SIZE_FIELDS,
    {
      key: 'sub1',
      label: 'Subtitle 1',
      kind: 'string',
      max: TEXT_LIMITS.label,
    },
    {
      key: 'sub2',
      label: 'Subtitle 2',
      kind: 'string',
      max: TEXT_LIMITS.label,
    },
    {
      key: 'innerClouds',
      label: 'Inner clouds',
      kind: 'enum',
      options: ['both', 'left', 'right', 'none'],
    },
  ],
  host: [
    { key: 'managed', label: 'Managed', kind: 'boolean' },
    { key: 'agent', label: 'Agent', kind: 'boolean' },
    { key: 'agentColor', label: 'Agent color', kind: 'color' },
  ],
  connector: [{ key: 'pe', label: 'Private Edge', kind: 'boolean' }],
  saas: [
    ...CLOUD_SIZE_FIELDS,
    { key: 'logoUrl', label: 'Logo URL', kind: 'string', max: TEXT_LIMITS.url },
  ],
  idcard: [
    { key: 'mode', label: 'Mode', kind: 'enum', options: ['id', 'auth'] },
    { key: 'user', label: 'User', kind: 'string', max: TEXT_LIMITS.label },
    { key: 'host', label: 'Host', kind: 'string', max: TEXT_LIMITS.label },
    { key: 'role', label: 'Role', kind: 'string', max: TEXT_LIMITS.label },
  ],
  switchEnterprise: [
    { key: 'copperPorts', label: 'Copper ports', kind: 'number' },
    { key: 'fiberPorts', label: 'Fiber ports', kind: 'number' },
  ],
  overlayCloud: [
    ...CLOUD_SIZE_FIELDS,
    { key: 'padding', label: 'Padding', kind: 'number' },
  ],
  text: [
    { key: 'fontSize', label: 'Font size', kind: 'number' },
    {
      key: 'fontWeight',
      label: 'Font weight',
      kind: 'string',
      max: TEXT_LIMITS.label,
    },
    { key: 'width', label: 'Box width (wraps text)', kind: 'number' },
    {
      key: 'body',
      label: 'Body',
      kind: 'string',
      multiline: true,
      max: TEXT_LIMITS.body,
    },
    { key: 'fill', label: 'Background fill', kind: 'color' },
    { key: 'borderColor', label: 'Border color', kind: 'color' },
    {
      key: 'align',
      label: 'Align',
      kind: 'enum',
      options: ['left', 'center', 'right'],
    },
    { key: 'padding', label: 'Padding', kind: 'number' },
  ],
  image: [
    {
      key: 'imageHref',
      label: 'Image source (https or data URI)',
      kind: 'string',
      required: true,
      // Inline data URIs are legitimately huge; validation errors above
      // 256KB (the workspace page-size guard), so advertise that cap.
      max: 256 * 1024,
    },
    { key: 'imageW', label: 'Width', kind: 'number' },
    { key: 'imageH', label: 'Height', kind: 'number' },
    {
      key: 'imageFit',
      label: 'Fit',
      kind: 'enum',
      options: ['contain', 'cover'],
    },
    { key: 'cornerRadius', label: 'Corner radius', kind: 'number' },
  ],
  callout: [
    { key: 'target', label: 'Points at', kind: 'ref' },
    { key: 'width', label: 'Note width (wraps text)', kind: 'number' },
    {
      key: 'body',
      label: 'Body',
      kind: 'string',
      multiline: true,
      max: TEXT_LIMITS.body,
    },
    { key: 'fontSize', label: 'Font size', kind: 'number' },
    { key: 'padding', label: 'Padding', kind: 'number' },
  ],
};

/** Per-shape extra fields beyond the shared shape set (see NODE_CATALOG). */
const SHAPE_EXTRAS: Record<string, FieldSpec[]> = {
  'shape:rectangle': [
    { key: 'shapeWidth', label: 'Width', kind: 'number' },
    { key: 'shapeHeight', label: 'Height', kind: 'number' },
  ],
  'shape:ellipse': [
    { key: 'shapeWidth', label: 'Width', kind: 'number' },
    { key: 'shapeHeight', label: 'Height', kind: 'number' },
  ],
};

const NODE_CATEGORY: Record<string, string> = {
  ec: 'Edge',
  connector: 'Edge',
  router: 'Network',
  switch: 'Network',
  switchEnterprise: 'Network',
  ap: 'Network',
  firewall: 'Security',
  idcard: 'Security',
  cloud: 'Cloud',
  saas: 'Cloud',
  overlayCloud: 'Cloud',
  server: 'Compute',
  apps: 'Compute',
  database: 'Compute',
  host: 'Endpoint',
  text: 'Annotation',
  image: 'Annotation',
  callout: 'Annotation',
};

/** Search aliases per built-in type (Phase 4) — abbreviations / synonyms. */
const NODE_KEYWORDS: Record<string, string[]> = {
  ec: ['edge connect', 'branch', 'sd-wan', 'sdwan', 'gateway', 'axis'],
  connector: ['private edge', 'ztna', 'sse', 'axis'],
  router: ['gateway', 'l3', 'routing'],
  switch: ['l2', 'switching', 'lan'],
  switchEnterprise: ['l2', 'core switch', 'distribution', 'access switch'],
  ap: ['access point', 'wifi', 'wireless'],
  firewall: ['fw', 'security', 'ngfw', 'srx'],
  idcard: ['identity', 'sase', 'user', 'auth', 'id'],
  cloud: ['internet', 'wan', 'aws', 'azure', 'gcp', 'public cloud'],
  saas: ['software as a service', 'app', 'o365', 'salesforce'],
  overlayCloud: ['overlay', 'vpn cloud', 'tunnel cloud'],
  server: ['compute', 'vm', 'host server'],
  apps: ['application', 'app server', 'workload'],
  database: ['db', 'data', 'sql', 'storage'],
  host: ['user', 'endpoint', 'pc', 'laptop', 'client'],
  text: ['label', 'note', 'annotation', 'caption'],
  image: ['picture', 'photo', 'logo', 'screenshot', 'png', 'jpg', 'diagram'],
  callout: ['note', 'sticky', 'comment', 'remark', 'annotation', 'postit'],
};

/* ── node catalog ─────────────────────────────────────────────────── */

const NODE_CATALOG: Record<string, NodeTypeInfo> = Object.fromEntries(
  BUILTIN_NODE_TYPES.map((type) => {
    const shape = type.startsWith('shape:');
    const fields = shape
      ? [
          ...POSITION,
          {
            key: 'label',
            label: 'Label',
            kind: 'string' as const,
            max: TEXT_LIMITS.label,
          },
          { key: 'labelColor', label: 'Label color', kind: 'color' as const },
          // Shapes default to a label inside the shape; a placement moves it out.
          LABEL_PLACEMENT_FIELD,
          { key: 'color', label: 'Color', kind: 'color' as const },
          { key: 'shapeSize', label: 'Size', kind: 'number' as const },
          ...(SHAPE_EXTRAS[type] ?? []),
          { key: 'locked', label: 'Locked', kind: 'boolean' as const },
          LINK_ATTACH_FIELD,
          HREF_FIELD,
          TOOLTIP_FIELD,
          LAYER_FIELD,
          TIER_FIELD,
          PORT_TABLE_FIELD,
          SOURCE_FIELD,
        ]
      : [...POSITION, ...NODE_COMMON, ...(NODE_EXTRAS[type] ?? [])];
    return [
      type,
      {
        type,
        label: builtinNodeLabel(type),
        category: shape ? 'Shape' : (NODE_CATEGORY[type] ?? 'Other'),
        custom: false,
        fields,
        ...(NODE_KEYWORDS[type] ? { keywords: NODE_KEYWORDS[type] } : {}),
      } satisfies NodeTypeInfo,
    ];
  }),
);

/* ── link catalog ─────────────────────────────────────────────────── */

// A.5 endpoint "ports" — the side/corner a link end pins to. Order them the way
// a user reads them (auto, then the four sides, then the corners); the stored
// value is the compass code, the label is what shows in the dropdown.
const PORT_OPTIONS = ['', 'n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'] as const;
const PORT_LABELS: Readonly<Record<string, string>> = {
  '': 'Auto (facing other end)',
  n: 'Top',
  s: 'Bottom',
  w: 'Left',
  e: 'Right',
  nw: 'Top-left',
  ne: 'Top-right',
  sw: 'Bottom-left',
  se: 'Bottom-right',
};

const LINK_COMMON: FieldSpec[] = [
  { key: 'color', label: 'Color', kind: 'color' },
  // W1 wire class: the id of a document link style (declare with
  // define_link_style). An explicit color / strokeWidth / dashed wins over it.
  { key: 'style', label: 'Wire class (style)', kind: 'ref' },
  { key: 'label', label: 'Label', kind: 'string', max: TEXT_LIMITS.label },
  {
    key: 'fromLabel',
    label: 'Port (A)',
    kind: 'string',
    max: TEXT_LIMITS.label,
  },
  {
    key: 'toLabel',
    label: 'Port (Z)',
    kind: 'string',
    max: TEXT_LIMITS.label,
  },
  // Hardware interface (and optic) at each end, in the device's own naming
  // (e.g. "ge-0/0/1", "lan0"). An interface fills the port label when
  // "Port (A/Z)" is empty, and is what catalog-aware validation checks
  // against a bound hardware model.
  {
    key: 'fromInterface',
    label: 'Interface (A)',
    kind: 'string',
    max: TEXT_LIMITS.label,
  },
  {
    key: 'toInterface',
    label: 'Interface (Z)',
    kind: 'string',
    max: TEXT_LIMITS.label,
  },
  {
    key: 'fromOptic',
    label: 'Optic (A)',
    kind: 'string',
    max: TEXT_LIMITS.label,
  },
  {
    key: 'toOptic',
    label: 'Optic (Z)',
    kind: 'string',
    max: TEXT_LIMITS.label,
  },
  // W3 bundle (LAG / ECMP) name of each end; kinds via define_bundle.
  {
    key: 'fromBundle',
    label: 'Bundle (A)',
    kind: 'string',
    max: TEXT_LIMITS.label,
  },
  {
    key: 'toBundle',
    label: 'Bundle (Z)',
    kind: 'string',
    max: TEXT_LIMITS.label,
  },
  // Per-link label size multiplier (1 = default). Scales all of this link's
  // labels about their anchor; the renderer clamps to [0.25, 4].
  { key: 'labelScale', label: 'Label size', kind: 'number' },
  // Wrap width (px) of the centre label; absent = auto-wrap at ~26 chars.
  // The renderer clamps to [40, 600] (see render/wire-labels).
  { key: 'labelWidth', label: 'Label width', kind: 'number' },
  // Centre-label offset from its auto position (doc-space). The inspector's
  // compass writes presets; dragging the label chip on canvas writes it too.
  {
    key: 'labelOffset',
    label: 'Placement',
    kind: 'point',
    widget: 'compass',
  },
  // B.2 first-class link metadata — renderable on the wire (see showMeta).
  // Stable per-field properties a future data feed can populate.
  { key: 'vlan', label: 'VLAN', kind: 'string', max: TEXT_LIMITS.label },
  { key: 'subnet', label: 'Subnet', kind: 'string', max: TEXT_LIMITS.label },
  {
    key: 'bandwidth',
    label: 'Bandwidth',
    kind: 'string',
    max: TEXT_LIMITS.label,
  },
  {
    key: 'transport',
    label: 'Transport',
    kind: 'string',
    max: TEXT_LIMITS.label,
  },
  { key: 'showMeta', label: 'Show metadata on wire', kind: 'boolean' },
  { key: 'strokeWidth', label: 'Stroke width', kind: 'number' },
  { key: 'opacity', label: 'Opacity', kind: 'number' },
  {
    key: 'lineStyle',
    label: 'Routing',
    kind: 'enum',
    options: ['straight', 'orthogonal', 'curved'],
  },
  { key: 'cornerRadius', label: 'Corner radius', kind: 'number' },
  // A.5 ports: pin an endpoint to a node side/corner. Empty = auto-boundary
  // (A.4): the endpoint attaches to the perimeter facing the other end. The
  // stored value stays the compass code; the dropdown shows friendly labels.
  {
    key: 'fromPort',
    label: 'From side',
    kind: 'enum',
    options: PORT_OPTIONS,
    optionLabels: PORT_LABELS,
  },
  {
    key: 'toPort',
    label: 'To side',
    kind: 'enum',
    options: PORT_OPTIONS,
    optionLabels: PORT_LABELS,
  },
  // Link anchor box: fractional shift of an endpoint along the
  // side it attaches to, in [-1, 1] (0 = centre, ±1 = the side's ends). Side
  // ports and auto endpoints only; corner ports ignore it; needs linkAttach.
  {
    key: 'fromPortOffset',
    label: 'From side offset',
    kind: 'number',
    range: [-1, 1],
  },
  {
    key: 'toPortOffset',
    label: 'To side offset',
    kind: 'number',
    range: [-1, 1],
  },
  { key: 'waypoints', label: 'Waypoints', kind: 'points' },
  {
    key: 'dots',
    label: 'Animated particles',
    kind: 'boolean',
    animation: true,
  },
  {
    key: 'flowSpeed',
    label: 'Flow speed (s)',
    kind: 'number',
    animation: true,
  },
  {
    key: 'flowParticles',
    label: 'Flow particles',
    kind: 'number',
    animation: true,
  },
  {
    key: 'reverseFlow',
    label: 'Reverse flow',
    kind: 'boolean',
    animation: true,
  },
  { key: 'locked', label: 'Locked', kind: 'boolean' },
  HREF_FIELD,
  TOOLTIP_FIELD,
  LAYER_FIELD,
  SOURCE_FIELD,
];

/** Per-type extra link fields. */
const LINK_EXTRAS: Record<string, FieldSpec[]> = {
  line: [{ key: 'dashed', label: 'Dashed', kind: 'boolean' }],
  blocked: [
    { key: 'reason', label: 'Reason', kind: 'string', max: TEXT_LIMITS.label },
  ],
  flow: [
    { key: 'path', label: 'Custom path', kind: 'string', max: TEXT_LIMITS.url },
    {
      key: 'sublabel',
      label: 'Sublabel',
      kind: 'string',
      max: TEXT_LIMITS.sublabel,
    },
  ],
  packet: [
    {
      key: 'sublabel',
      label: 'Sublabel',
      kind: 'string',
      max: TEXT_LIMITS.sublabel,
    },
  ],
};

/** Link types whose default visual includes motion. */
const ANIMATED_LINKS = new Set([
  'tunnel',
  'wireguard',
  'flow',
  'packet',
  'wifi',
  'poe',
  'optical',
]);

const LINK_CATALOG: Record<string, LinkTypeInfo> = Object.fromEntries(
  LINK_TYPES.map((type) => [
    type,
    {
      type,
      label: builtinNodeLabel(type),
      animated: ANIMATED_LINKS.has(type),
      fields: [...LINK_COMMON, ...(LINK_EXTRAS[type] ?? [])],
    } satisfies LinkTypeInfo,
  ]),
);

/* ── annotation catalog (zones / flow paths / policy markers) ──────── */

const ANNOTATION_CATALOG: Record<AnnotationKind, AnnotationTypeInfo> = {
  zone: {
    kind: 'zone',
    label: 'Zone',
    collection: 'zones',
    fields: [
      { key: 'label', label: 'Label', kind: 'string', max: TEXT_LIMITS.label },
      {
        key: 'sublabel',
        label: 'Sublabel',
        kind: 'string',
        max: TEXT_LIMITS.sublabel,
      },
      {
        key: 'description',
        label: 'Description',
        kind: 'string',
        max: TEXT_LIMITS.description,
      },
      { key: 'nodes', label: 'Member nodes', kind: 'refs', required: true },
      { key: 'color', label: 'Color', kind: 'color' },
      {
        key: 'borderStyle',
        label: 'Border',
        kind: 'enum',
        options: ['dashed', 'solid', 'dotted'],
      },
      { key: 'padding', label: 'Padding', kind: 'number' },
      // One side's own padding (a drag of the frame's edge sets it).
      {
        key: 'paddingTop',
        label: 'Padding top',
        kind: 'number',
        range: [0, 1000],
      },
      {
        key: 'paddingRight',
        label: 'Padding right',
        kind: 'number',
        range: [0, 1000],
      },
      {
        key: 'paddingBottom',
        label: 'Padding bottom',
        kind: 'number',
        range: [0, 1000],
      },
      {
        key: 'paddingLeft',
        label: 'Padding left',
        kind: 'number',
        range: [0, 1000],
      },
      {
        key: 'labelAlign',
        label: 'Label align',
        kind: 'enum',
        options: ['left', 'center', 'right'],
      },
      {
        key: 'labelPosition',
        label: 'Label edge',
        kind: 'enum',
        options: ['top', 'bottom'],
      },
      { key: 'parentZone', label: 'Parent zone', kind: 'ref' },
      // Drawn as a card in place of its contents (proposal 0018).
      { key: 'collapsed', label: 'Collapsed', kind: 'boolean' },
      {
        // Natural Earth land outline drawn faintly inside the zone box.
        key: 'backdrop',
        label: 'Map backdrop',
        kind: 'enum',
        options: BACKDROP_NAMES,
        optionLabels: BACKDROP_LABELS,
      },
      HREF_FIELD,
      TOOLTIP_FIELD,
      LAYER_FIELD,
      SOURCE_FIELD,
    ],
  },
  flowPath: {
    kind: 'flowPath',
    label: 'Flow path',
    collection: 'flowPaths',
    fields: [
      { key: 'label', label: 'Label', kind: 'string', max: TEXT_LIMITS.label },
      // Wrap width (px) of the label; absent = auto-wrap at ~26 chars.
      { key: 'labelWidth', label: 'Label width', kind: 'number' },
      // Label offset from its auto position on the longest drawn segment —
      // the same point shape (and compass widget) as a link's labelOffset.
      {
        key: 'labelOffset',
        label: 'Label placement',
        kind: 'point',
        widget: 'compass',
      },
      { key: 'waypoints', label: 'Waypoints', kind: 'refs', required: true },
      { key: 'followLinks', label: 'Follow link geometry', kind: 'boolean' },
      { key: 'color', label: 'Color', kind: 'color' },
      {
        key: 'animation',
        label: 'Animation',
        kind: 'enum',
        options: ['particles', 'dashed', 'pulse'],
        animation: true,
      },
      {
        key: 'speed',
        label: 'Speed',
        kind: 'enum',
        options: ['slow', 'medium', 'fast'],
        animation: true,
      },
      {
        key: 'direction',
        label: 'Direction',
        kind: 'enum',
        options: ['forward', 'reverse', 'bidirectional'],
        animation: true,
      },
      { key: 'width', label: 'Width', kind: 'number' },
      { key: 'opacity', label: 'Opacity', kind: 'number' },
      LAYER_FIELD,
      SOURCE_FIELD,
    ],
  },
  policyMarker: {
    kind: 'policyMarker',
    label: 'Policy marker',
    collection: 'policyMarkers',
    fields: [
      {
        key: 'type',
        label: 'Type',
        kind: 'enum',
        required: true,
        options: POLICY_MARKER_TYPES,
      },
      { key: 'nodeId', label: 'On node', kind: 'ref', required: true },
      { key: 'label', label: 'Label', kind: 'string', max: TEXT_LIMITS.label },
      // Wrap width (px) of the label (8px, up to 2 lines); absent = ~26 chars.
      { key: 'labelWidth', label: 'Label width', kind: 'number' },
      { key: 'color', label: 'Color', kind: 'color' },
      {
        key: 'icon',
        label: 'Icon (override)',
        kind: 'string',
        max: TEXT_LIMITS.label,
      },
      {
        key: 'align',
        label: 'Placement',
        kind: 'enum',
        options: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'C'],
      },
      { key: 'flowPathId', label: 'Flow path', kind: 'ref' },
      LAYER_FIELD,
      SOURCE_FIELD,
    ],
  },
};

/* ── public catalog API ───────────────────────────────────────────── */

/** Describe a custom node type (instance-overridable fields; spec defines the art). */
export function customNodeInfo(spec: CustomNodeSpec): NodeTypeInfo {
  return {
    type: spec.typeName,
    label: spec.typeName,
    category: 'Custom',
    custom: true,
    fields: [...POSITION, ...NODE_COMMON],
  };
}

/**
 * Stock cloud-native types — shipped with the app (not per-document), so they
 * present as built-ins under the Cloud category rather than user custom nodes.
 */
const STOCK_NODE_CATALOG: Record<string, NodeTypeInfo> = Object.fromEntries(
  STOCK_NODE_SPECS.map((spec) => [
    spec.typeName,
    {
      type: spec.typeName,
      label: STOCK_NODE_LABELS[spec.typeName] ?? spec.typeName,
      category: STOCK_NODE_META[spec.typeName]?.category ?? 'Cloud',
      custom: false,
      fields: [...POSITION, ...NODE_COMMON],
      ...(STOCK_NODE_META[spec.typeName]?.keywords
        ? { keywords: STOCK_NODE_META[spec.typeName]!.keywords }
        : {}),
    } satisfies NodeTypeInfo,
  ]),
);

/** All node types (built-in + stock cloud + the document's custom types). */
export function nodeCatalog(
  customNodes: CustomNodeSpec[] = [],
): NodeTypeInfo[] {
  return [
    ...Object.values(NODE_CATALOG),
    ...Object.values(STOCK_NODE_CATALOG),
    ...customNodes.map(customNodeInfo),
  ];
}

/**
 * Filter the node library by a free-text query (Phase 4). Matches the query's
 * whitespace-separated terms (AND) against each type's type/label/category and
 * search aliases, case-insensitively. An empty query returns the full catalog
 * unchanged — so callers can use it as the single source of palette entries.
 */
export function filterNodeCatalog(
  query: string,
  customNodes: CustomNodeSpec[] = [],
): NodeTypeInfo[] {
  const all = nodeCatalog(customNodes);
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return all;
  return all.filter((info) => {
    const hay = [info.type, info.label, info.category, ...(info.keywords ?? [])]
      .join(' ')
      .toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

/** All link types. */
export function linkCatalog(): LinkTypeInfo[] {
  return Object.values(LINK_CATALOG);
}

export function getNodeType(
  type: string,
  customNodes: CustomNodeSpec[] = [],
): NodeTypeInfo | undefined {
  return (
    NODE_CATALOG[type] ??
    STOCK_NODE_CATALOG[type] ??
    customNodes.filter((c) => c.typeName === type).map(customNodeInfo)[0]
  );
}

export function getLinkType(type: string): LinkTypeInfo | undefined {
  return LINK_CATALOG[type];
}

/** All page-level annotation kinds (zones, flow paths, policy markers). */
export function annotationCatalog(): AnnotationTypeInfo[] {
  return Object.values(ANNOTATION_CATALOG);
}

/** The document-layer vocabulary: semantic kinds + a LayerDef's fields. */
export interface LayerCatalogInfo {
  kinds: readonly string[];
  fields: FieldSpec[];
}

export function layerCatalog(): LayerCatalogInfo {
  return {
    kinds: LAYER_KINDS,
    fields: [
      { key: 'name', label: 'Name', kind: 'string', max: TEXT_LIMITS.name },
      { key: 'kind', label: 'Kind', kind: 'enum', options: LAYER_KINDS },
      { key: 'color', label: 'Color', kind: 'color' },
      { key: 'defaultVisible', label: 'Visible by default', kind: 'boolean' },
    ],
  };
}

export function getAnnotationType(
  kind: AnnotationKind,
): AnnotationTypeInfo | undefined {
  return ANNOTATION_CATALOG[kind];
}

/** The bundle vocabulary (W3): kinds + a BundleDef's fields. */
export interface BundleCatalogInfo {
  kinds: readonly string[];
  fields: FieldSpec[];
}

export function bundleCatalog(): BundleCatalogInfo {
  return {
    kinds: BUNDLE_KINDS,
    fields: [
      { key: 'id', label: 'Name', kind: 'string', required: true, max: 64 },
      { key: 'kind', label: 'Kind', kind: 'enum', options: BUNDLE_KINDS },
      { key: 'label', label: 'Label', kind: 'string', max: TEXT_LIMITS.name },
    ],
  };
}

/** The tier vocabulary (W2): a TierDef's fields. */
export interface TierCatalogInfo {
  fields: FieldSpec[];
}

export function tierCatalog(): TierCatalogInfo {
  return {
    fields: [
      { key: 'id', label: 'Id', kind: 'string', required: true, max: 64 },
      { key: 'name', label: 'Name', kind: 'string', max: TEXT_LIMITS.name },
    ],
  };
}

/** The sheet-frame vocabulary (W6): SheetConfig's fields. */
export interface SheetCatalogInfo {
  sizes: readonly string[];
  fields: FieldSpec[];
}

export function sheetCatalog(): SheetCatalogInfo {
  return {
    sizes: SHEET_SIZE_IDS,
    fields: [
      {
        key: 'size',
        label: 'Sheet size',
        kind: 'enum',
        options: [...SHEET_SIZE_IDS, 'custom'],
        optionLabels: { ...SHEET_SIZE_LABELS, custom: 'Custom (keep viewBox)' },
      },
      {
        key: 'orientation',
        label: 'Orientation',
        kind: 'enum',
        options: SHEET_ORIENTATIONS,
      },
      { key: 'border', label: 'Border', kind: 'boolean' },
      { key: 'title', label: 'Title at top', kind: 'boolean' },
      {
        key: 'titleBlock',
        label: 'Title block',
        kind: 'object',
        fields: [
          { key: 'show', label: 'Show', kind: 'boolean' },
          {
            key: 'subtitle',
            label: 'Subtitle',
            kind: 'string',
            max: TEXT_LIMITS.name,
          },
          {
            key: 'fields',
            label: `Fields (label/value, up to ${SHEET_MAX_FIELDS})`,
            kind: 'record',
            max: TEXT_LIMITS.name,
          },
          {
            key: 'logoHref',
            label: 'Logo URL (https)',
            kind: 'string',
            max: TEXT_LIMITS.url,
          },
        ],
      },
    ],
  };
}

/** The link-style vocabulary (W1): a LinkStyleDef's fields + starter presets. */
export interface LinkStyleCatalogInfo {
  fields: FieldSpec[];
  presets: readonly string[];
}

export function linkStyleCatalog(): LinkStyleCatalogInfo {
  return {
    fields: [
      { key: 'id', label: 'Id', kind: 'string', required: true, max: 64 },
      {
        key: 'label',
        label: 'Key label',
        kind: 'string',
        max: TEXT_LIMITS.name,
      },
      { key: 'color', label: 'Color', kind: 'color', required: true },
      {
        key: 'width',
        label: 'Stroke width',
        kind: 'number',
        range: LINK_STYLE_WIDTH_RANGE,
      },
      { key: 'dash', label: 'Dash', kind: 'enum', options: LINK_STYLE_DASHES },
    ],
    presets: ['ethernet-media'],
  };
}
