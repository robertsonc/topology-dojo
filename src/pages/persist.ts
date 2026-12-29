/**
 * Document persistence — autosave to localStorage + JSON import/export.
 *
 * Pages are already plain JSON, so persistence is just (de)serialization with
 * defensive normalization on the way in (a corrupt or hand-edited file must
 * never crash the editor — it falls back to a valid shape or null).
 */
import { PANEL_SCALE_MAX, PANEL_SCALE_MIN } from '../render/wiresheet-scale.js';
import type { TopologyDocument, Page, Stencil, BrandPalette } from './model.js';
import { newPageId } from './model.js';
import { sanitizeDisplayFields } from '../api/text.js';
import { clampLabelWidth } from '../render/wire-labels.js';
import type { LinkAttachOptions } from '../vendor/topology-ds.js';
import {
  LINK_STYLE_DASHES,
  LINK_STYLE_WIDTH_RANGE,
  type LinkStyleDef,
} from '../api/link-styles.js';
import {
  SHEET_MAX_FIELDS,
  SHEET_SIZES,
  type SheetConfig,
} from '../api/sheet.js';
import type { TierDef } from '../api/tiers.js';
import { BUNDLE_KINDS, type BundleDef } from '../api/bundles.js';
import { parseViewBox } from '../api/layout.js';
import {
  finiteNumber,
  idString,
  objectsOnly,
  typeElementFields,
  type ElementScope,
} from './typed-fields.js';
import { safeColor, safeType } from './safe-tokens.js';
import { sanitizeCustomNode } from '../nodes/sanitize.js';

/** A valid CSS hex colour (`#rgb` or `#rrggbb`), else undefined. */
function hexColor(v: unknown): string | undefined {
  return typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim())
    ? v.trim().toLowerCase()
    : undefined;
}

/** Drop any colour-typed field of `el` that isn't a safe colour (in place). */
function scrubColors(el: Record<string, unknown>): void {
  for (const k of ['color', 'labelColor']) {
    if (!(k in el)) continue;
    const c = safeColor(el[k]);
    if (c === undefined) delete el[k];
    else el[k] = c;
  }
}

/** Clamp a label's `labelWidth` (nodes, links, zones, flows, markers) into
 * the renderer's range; drop junk. */
function boundLabelWidth(el: Record<string, unknown>): void {
  if (!('labelWidth' in el)) return;
  const w = clampLabelWidth(el.labelWidth);
  if (w === undefined) delete el.labelWidth;
  else el.labelWidth = w;
}

type RawElement = Record<string, unknown>;

/**
 * Keep the members of an element array that are usable at all: plain objects
 * with an id that is a string (a numeric id is written as one). A null or
 * scalar member, or one with no usable id, would throw somewhere behind this
 * gate — in the renderer, the inspector or an exporter.
 */
function identified<T>(raw: unknown): T[] {
  const out: RawElement[] = [];
  for (const el of objectsOnly<RawElement>(raw)) {
    const id = idString(el.id);
    if (id === undefined) continue;
    if (el.id !== id) el.id = id;
    out.push(el);
  }
  return out as T[];
}

/** One element's fields made the kinds the catalog declares (in place). */
function typeElement(el: RawElement, scope: ElementScope): void {
  typeElementFields(el, scope, safeColor);
  scrubColors(el);
  boundLabelWidth(el);
}

/** A node: a markup-safe type, typed fields, and a position that is numbers. */
function sanitizeNode(n: RawElement): void {
  n.type = safeType(n.type, 'host');
  typeElement(n, 'node');
  if (typeof n.x !== 'number') n.x = 0;
  if (typeof n.y !== 'number') n.y = 0;
}

/** A link: a markup-safe type, typed fields, and both ends as id strings.
 * Returns false when an end is not an id at all (the link cannot be drawn). */
function sanitizeLink(l: RawElement): boolean {
  l.type = safeType(l.type, 'line');
  typeElement(l, 'link');
  const from = idString(l.from);
  const to = idString(l.to);
  if (from === undefined || to === undefined) return false;
  if (l.from !== from) l.from = from;
  if (l.to !== to) l.to = to;
  return true;
}

/**
 * Sanitize a page's elements (in place): against markup injection, and
 * against values of the wrong type that the renderer would choke on.
 */
function sanitizeElements(pg: Page): void {
  // An empty reference names nothing: the field is not set. (A cleared field
  // used to be saved this way.)
  for (const el of [
    ...pg.nodes,
    ...pg.links,
    ...pg.zones,
    ...pg.flowPaths,
    ...pg.policyMarkers,
  ] as unknown as RawElement[])
    for (const ref of ['layer', 'parentZone', 'flowPathId'])
      if (el[ref] === '') delete el[ref];
  for (const n of pg.nodes as unknown as RawElement[]) sanitizeNode(n);
  pg.links = (pg.links as unknown as RawElement[]).filter(
    sanitizeLink,
  ) as unknown as Page['links'];
  for (const a of pg.anchors as unknown as RawElement[]) {
    a.x = finiteNumber(a.x) ?? 0;
    a.y = finiteNumber(a.y) ?? 0;
  }
  for (const z of pg.zones as unknown as RawElement[]) typeElement(z, 'zone');
  for (const f of pg.flowPaths as unknown as RawElement[])
    typeElement(f, 'flowPath');
  for (const m of pg.policyMarkers as unknown as RawElement[]) {
    typeElement(m, 'policyMarker');
    for (const ref of ['nodeId', 'linkId', 'flowPathId'])
      if (ref in m && m[ref] != null) {
        const id = idString(m[ref]);
        if (id === undefined) delete m[ref];
        else if (m[ref] !== id) m[ref] = id;
      }
  }
}

/**
 * A page's viewBox in the one form every reader expects: four finite numbers
 * separated by single spaces, with a positive width and height. Anything else
 * (a hostile string, a hand-edited `0,0,1050,700`) becomes the default frame,
 * component by component.
 */
function canonicalViewBox(v: unknown): string {
  return parseViewBox(
    typeof v === 'string' ? v.trim().replace(/[\s,]+/g, ' ') : '',
  ).join(' ');
}

/**
 * Parse declared link styles (W1): keep entries with a markup-safe id and a
 * safe colour; clamp width into the renderer's range; drop unknown dashes.
 */
function parseLinkStyles(raw: unknown): LinkStyleDef[] {
  if (!Array.isArray(raw)) return [];
  const out: LinkStyleDef[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    if (typeof v !== 'object' || v === null) continue;
    const r = v as Record<string, unknown>;
    const id = safeType(r.id, '');
    const color = safeColor(r.color);
    if (!id || !color || seen.has(id)) continue;
    seen.add(id);
    const def: LinkStyleDef = { id, color };
    if (typeof r.label === 'string' && r.label.trim()) def.label = r.label;
    if (typeof r.width === 'number' && Number.isFinite(r.width))
      def.width = Math.min(
        LINK_STYLE_WIDTH_RANGE[1],
        Math.max(LINK_STYLE_WIDTH_RANGE[0], r.width),
      );
    if (
      typeof r.dash === 'string' &&
      (LINK_STYLE_DASHES as readonly string[]).includes(r.dash) &&
      r.dash !== 'solid'
    )
      def.dash = r.dash as LinkStyleDef['dash'];
    out.push(def);
  }
  return out;
}

/** Parse the sheet frame (W6): recognised keys only, strings bounded. */
function parseSheet(raw: unknown): SheetConfig | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return undefined;
  const r = raw as Record<string, unknown>;
  const out: SheetConfig = {};
  if (
    typeof r.size === 'string' &&
    (r.size === 'custom' || r.size in SHEET_SIZES)
  )
    out.size = r.size as SheetConfig['size'];
  if (r.orientation === 'landscape' || r.orientation === 'portrait')
    out.orientation = r.orientation;
  if (r.border === false) out.border = false;
  if (r.title === false) out.title = false;
  if (typeof r.titleBlock === 'object' && r.titleBlock !== null) {
    const t = r.titleBlock as Record<string, unknown>;
    const tb: SheetConfig['titleBlock'] = {};
    if (t.show === false) tb.show = false;
    if (typeof t.subtitle === 'string' && t.subtitle.trim())
      tb.subtitle = t.subtitle;
    if (Array.isArray(t.fields)) {
      const fields = (t.fields as unknown[])
        .filter(
          (f): f is { label: string; value: string } =>
            typeof f === 'object' &&
            f !== null &&
            typeof (f as { label?: unknown }).label === 'string' &&
            typeof (f as { value?: unknown }).value === 'string',
        )
        .map((f) => ({ label: f.label, value: f.value }))
        .slice(0, SHEET_MAX_FIELDS);
      if (fields.length) tb.fields = fields;
    }
    if (
      typeof t.logoHref === 'string' &&
      /^https:\/\//i.test(t.logoHref.trim())
    )
      tb.logoHref = t.logoHref.trim();
    out.titleBlock = tb;
  }
  return out;
}

/** Parse a brand palette, keeping only valid hex colours; undefined if no accent. */
function parsePalette(raw: unknown): BrandPalette | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const accent = hexColor(r.accent);
  if (!accent) return undefined; // accent is the one required colour
  const secondary = hexColor(r.secondary);
  const chrome = hexColor(r.chrome);
  return {
    accent,
    ...(secondary ? { secondary } : {}),
    ...(chrome ? { chrome } : {}),
    ...(typeof r.id === 'string' ? { id: r.id } : {}),
    ...(typeof r.name === 'string' ? { name: r.name } : {}),
  };
}
import type { CustomNodeSpec } from '../nodes/spec.js';
import { isReservedNodeTypeName } from '../nodes/reserved.js';
import type { LayerDef } from '../api/layers.js';

const KEY = 'topology-dojo:doc';

/**
 * The page-level link anchor box option (experimental), kept only when it is
 * an object; unknown keys are dropped, a negative pad is clamped to 0. An
 * empty object is meaningful (the feature on, at its defaults).
 */
function parseLinkAttach(v: unknown): LinkAttachOptions | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const out: LinkAttachOptions = {};
  if (typeof o.pad === 'number' && Number.isFinite(o.pad))
    out.pad = Math.max(0, o.pad);
  if (typeof o.distribute === 'boolean') out.distribute = o.distribute;
  return out;
}

/**
 * Whether `doc` is as `blank` was made: no content, and no setting changed
 * either (a brand palette, a sheet, a page's size or name). Page ids differ
 * from one blank document to the next, and an emptied field counts as unset.
 */
export function isStillBlank(
  doc: TopologyDocument,
  blank: TopologyDocument,
): boolean {
  const plain = (d: TopologyDocument): string => {
    const pages = d.pages.map((p) => ({ ...p, id: '' }));
    const tidy = (_key: string, v: unknown): unknown => {
      if (v === '' || (Array.isArray(v) && v.length === 0)) return undefined;
      if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
      // In one order: a setting taken away and put back moves to the end.
      return Object.fromEntries(
        Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)),
      );
    };
    return JSON.stringify(JSON.parse(serializeDoc({ ...d, pages }), tidy));
  };
  return plain(doc) === plain(blank);
}

export function serializeDoc(doc: TopologyDocument): string {
  return JSON.stringify(
    {
      title: doc.title,
      pages: doc.pages,
      customNodes: doc.customNodes,
      ...(doc.layers?.length ? { layers: doc.layers } : {}),
      ...(doc.legend ? { legend: doc.legend } : {}),
      ...(doc.stencils?.length ? { stencils: doc.stencils } : {}),
      ...(doc.palette ? { palette: doc.palette } : {}),
      ...(doc.linkStyles?.length ? { linkStyles: doc.linkStyles } : {}),
      ...(doc.sheet ? { sheet: doc.sheet } : {}),
      ...(doc.tiers?.length ? { tiers: doc.tiers } : {}),
      ...(doc.bundles?.length ? { bundles: doc.bundles } : {}),
      ...(doc.catalogVersion ? { catalogVersion: doc.catalogVersion } : {}),
    },
    null,
    2,
  );
}

/** A catalog bundle hash (hw-catalog): 12 lowercase hex chars. */
const CATALOG_VERSION_RE = /^[0-9a-f]{12}$/;

/** A bundle's `lacp`: a boolean, or booleans per node id; else dropped. */
function parseLacp(v: unknown): boolean | Record<string, boolean> | undefined {
  if (typeof v === 'boolean') return v;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, boolean> = {};
  for (const [k, b] of Object.entries(v as Record<string, unknown>))
    if (typeof b === 'boolean') out[k] = b;
  return Object.keys(out).length ? out : undefined;
}

/** Every field a document has, with what its value must be to be read. The
 * types make this list complete: a new field that is missing here is an error. */
const DOC_FIELDS: Record<
  keyof TopologyDocument,
  'text' | 'list' | 'group of settings'
> = {
  title: 'text',
  pages: 'list',
  customNodes: 'list',
  layers: 'list',
  legend: 'group of settings',
  stencils: 'list',
  palette: 'group of settings',
  linkStyles: 'list',
  sheet: 'group of settings',
  tiers: 'list',
  bundles: 'list',
  catalogVersion: 'text',
};

/** Every field a page has; the lists in it, by what their entries are called. */
const PAGE_FIELDS: Record<keyof Page, string | null> = {
  id: null,
  name: null,
  viewBox: null,
  duration: null,
  transition: null,
  caption: null,
  emphasis: null,
  lineJumps: null,
  linkAttach: null,
  portLabels: null,
  view: null,
  panelScale: null,
  nodes: 'nodes',
  links: 'links',
  anchors: 'anchors',
  zones: 'zones',
  flowPaths: 'flow paths',
  policyMarkers: 'policy markers',
};

/** The fields of `raw` that are not in `known`, each said to be left out.
 * `where` names what they are on, ending in ": ", or is empty. */
function unknownFields(raw: object, known: object, where: string): string[] {
  return Object.keys(raw)
    .filter((key) => !Object.hasOwn(known, key))
    .map(
      (key) =>
        `${where}"${shortName(key)}" is not a field Topology Dojo knows, so it was left out`,
    );
}

/** A name out of a file, short enough to stand in a message. */
function shortName(name: string): string {
  return name.length > 40 ? `${name.slice(0, 39)}…` : name;
}

/** What a list lost on the way in, when it lost anything. */
function entriesLost(
  raw: unknown,
  kept: number,
  noun: string,
  where: string,
): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw))
    return [`${where}the ${noun} are not a list, so they were left out`];
  const lost = raw.length - kept;
  return lost > 0
    ? [
        `${where}${lost} of ${raw.length} ${noun} could not be read, so ${lost === 1 ? 'it was' : 'they were'} left out`,
      ]
    : [];
}

/** What the document-level part of `raw` holds that `doc` does not. */
function settingsLost(
  raw: Record<string, unknown>,
  doc: TopologyDocument,
): string[] {
  const out = unknownFields(raw, DOC_FIELDS, '');
  out.push(...entriesLost(raw.pages, doc.pages.length, 'pages', ''));
  for (const [key, noun] of [
    ['customNodes', 'custom node types'],
    ['layers', 'layers'],
    ['stencils', 'stencils'],
    ['linkStyles', 'link styles'],
    ['tiers', 'tiers'],
    ['bundles', 'bundles'],
  ] as const)
    out.push(...entriesLost(raw[key], doc[key]?.length ?? 0, noun, ''));
  for (const [key, kind] of Object.entries(DOC_FIELDS)) {
    const v = raw[key];
    if (kind === 'list' || v === undefined || v === null || v === '') continue;
    const fits =
      kind === 'text'
        ? typeof v === 'string'
        : typeof v === 'object' && !Array.isArray(v);
    // A palette needs an accent colour and a catalog version its own form.
    const unread =
      (key === 'palette' || key === 'catalogVersion') && !(key in doc);
    if (!fits || unread)
      out.push(`the value of "${key}" could not be read, so it was left out`);
  }
  return out;
}

/**
 * Parse + normalize an unknown value into a valid document, or null if
 * hopeless. What was in the input and is not in the result is described in
 * `lost`, one line each, for whoever opened the file: fields this version does
 * not know (a newer one may have written them), and entries that could not be
 * read. A field of an element is not among them: unknown ones are kept.
 */
export function parseDoc(
  input: unknown,
  lost: string[] = [],
): TopologyDocument | null {
  let data: unknown = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.pages) || d.pages.length === 0) return null;

  const pages: Page[] = [];
  /** What each of `pages` was read from. */
  const sources: Record<string, unknown>[] = [];
  for (const raw of d.pages) {
    if (typeof raw !== 'object' || raw === null) continue;
    const p = raw as Record<string, unknown>;
    const page: Page = {
      id: typeof p.id === 'string' ? p.id : newPageId(),
      name: typeof p.name === 'string' ? p.name : `Frame ${pages.length + 1}`,
      viewBox: canonicalViewBox(p.viewBox),
      ...(typeof p.duration === 'number' &&
      Number.isFinite(p.duration) &&
      p.duration > 0
        ? { duration: p.duration }
        : {}),
      ...(p.transition === 'cut' || p.transition === 'fade'
        ? { transition: p.transition }
        : {}),
      ...(typeof p.caption === 'string' && p.caption
        ? { caption: p.caption }
        : {}),
      ...(p.lineJumps === 'arc' || p.lineJumps === 'gap'
        ? { lineJumps: p.lineJumps }
        : {}),
      ...(parseLinkAttach(p.linkAttach)
        ? { linkAttach: parseLinkAttach(p.linkAttach)! }
        : {}),
      ...(p.view === 'wiresheet' ? { view: 'wiresheet' as const } : {}),
      ...(typeof p.panelScale === 'number' &&
      Number.isFinite(p.panelScale) &&
      p.panelScale >= PANEL_SCALE_MIN &&
      p.panelScale <= PANEL_SCALE_MAX
        ? { panelScale: p.panelScale }
        : {}),
      ...(p.portLabels === 'pill' || p.portLabels === 'chip'
        ? { portLabels: p.portLabels }
        : {}),
      ...(Array.isArray(p.emphasis)
        ? {
            emphasis: (p.emphasis as unknown[]).filter(
              (e) => typeof e === 'string',
            ) as string[],
          }
        : {}),
      nodes: identified<Page['nodes'][number]>(p.nodes),
      links: identified<Page['links'][number]>(p.links),
      anchors: identified<Page['anchors'][number]>(p.anchors),
      zones: identified<Page['zones'][number]>(p.zones),
      flowPaths: identified<Page['flowPaths'][number]>(p.flowPaths),
      policyMarkers: identified<Page['policyMarkers'][number]>(p.policyMarkers),
    };
    pages.push(page);
    sources.push(p);
  }
  if (pages.length === 0) return null;
  // Sanitize untrusted element data (colours / types) so an imported or shared
  // document cannot inject markup, then self-heal stale zone membership: drop
  // member ids that no longer match a node on the page (e.g. the node was
  // deleted in an older build that didn't prune) — otherwise they linger as
  // "member references missing node" warnings forever. `z.nodes` is normalized
  // to an array first so a corrupt (e.g. null-patched) membership can't throw.
  const lostOnPages: string[] = [];
  pages.forEach((pg, i) => {
    sanitizeElements(pg);
    const where =
      pages.length > 1 ? `page "${shortName(pg.name || String(i + 1))}": ` : '';
    const source = sources[i]!;
    lostOnPages.push(...unknownFields(source, PAGE_FIELDS, where));
    for (const [key, noun] of Object.entries(PAGE_FIELDS))
      if (noun !== null)
        lostOnPages.push(
          ...entriesLost(
            source[key],
            (pg[key as keyof Page] as unknown[]).length,
            noun,
            where,
          ),
        );
    const nodeIds = new Set(pg.nodes.map((n) => n.id));
    for (const z of pg.zones) {
      if (!Array.isArray(z.nodes)) z.nodes = [];
      const gone = z.nodes.filter((id) => !nodeIds.has(id)).length;
      if (gone === 0) continue;
      z.nodes = z.nodes.filter((id) => nodeIds.has(id));
      lostOnPages.push(
        `${where}zone "${shortName(String(z.label || z.id))}" lists ${gone} ${gone === 1 ? 'member that is' : 'members that are'} not on the page, so ${gone === 1 ? 'it was' : 'they were'} left out`,
      );
    }
  });
  const customNodes = Array.isArray(d.customNodes)
    ? (d.customNodes as unknown[])
        .map(sanitizeCustomNode)
        // A custom type may not take a built-in or stock type's name (it
        // would replace that type's art): such an entry is dropped, and its
        // nodes draw as the built-in type of that name.
        .filter(
          (s): s is CustomNodeSpec =>
            s !== null && !isReservedNodeTypeName(s.typeName),
        )
    : [];
  // Layers: keep only well-formed entries (a string id); drop the rest.
  const layers = Array.isArray(d.layers)
    ? (d.layers as unknown[]).filter(
        (l): l is LayerDef =>
          typeof l === 'object' &&
          l !== null &&
          typeof (l as { id?: unknown }).id === 'string',
      )
    : [];
  // A layer's colour is drawn in the legend and the panels; its opacity is
  // multiplied into every member. Both must be what they claim to be.
  for (const ly of layers as unknown as RawElement[]) {
    scrubColors(ly);
    if ('opacity' in ly && ly.opacity != null) {
      const o = finiteNumber(ly.opacity);
      if (o === undefined) delete ly.opacity;
      else ly.opacity = o;
    }
  }
  // Legend: a small opt-in settings object. Keep only recognised fields.
  const rawLegend = d.legend as Record<string, unknown> | undefined;
  const legend =
    rawLegend && typeof rawLegend === 'object'
      ? {
          ...(rawLegend.show === true ? { show: true } : {}),
          ...(['tl', 'tr', 'bl', 'br'].includes(String(rawLegend.position))
            ? { position: rawLegend.position as 'tl' | 'tr' | 'bl' | 'br' }
            : {}),
          ...(typeof rawLegend.columns === 'number' &&
          Number.isFinite(rawLegend.columns) &&
          rawLegend.columns > 1
            ? { columns: Math.min(8, Math.round(rawLegend.columns)) }
            : {}),
          ...(typeof rawLegend.title === 'string' && rawLegend.title.trim()
            ? { title: rawLegend.title }
            : {}),
        }
      : undefined;
  // Stencils (C.3): keep only well-formed entries — an id + name + a non-empty
  // node array. Links default to [] so a malformed link list can't crash a stamp.
  const stencils = Array.isArray(d.stencils)
    ? (d.stencils as unknown[])
        .filter(
          (s): s is Record<string, unknown> =>
            typeof s === 'object' && s !== null,
        )
        .filter(
          (s) =>
            typeof s.id === 'string' &&
            typeof s.name === 'string' &&
            Array.isArray(s.nodes) &&
            s.nodes.length > 0,
        )
        .map((s): Stencil => {
          // A stencil's members are stamped onto a page verbatim, so its element
          // data is as untrusted as a page's — sanitize it the same way.
          const nodes = identified<Stencil['nodes'][number]>(s.nodes);
          for (const n of nodes as unknown as RawElement[]) sanitizeNode(n);
          const links = (
            identified<Stencil['links'][number]>(
              s.links,
            ) as unknown as RawElement[]
          ).filter(sanitizeLink) as unknown as Stencil['links'];
          return { id: s.id as string, name: s.name as string, nodes, links };
        })
    : [];
  const palette = parsePalette(d.palette);
  const linkStyles = parseLinkStyles(d.linkStyles);
  const sheet = parseSheet(d.sheet);
  // Tiers (W2): well-formed entries only (a markup-safe id), unique.
  const tierIds = new Set<string>();
  const tiers: TierDef[] = Array.isArray(d.tiers)
    ? (d.tiers as unknown[]).flatMap((t) => {
        if (typeof t !== 'object' || t === null) return [];
        const r = t as Record<string, unknown>;
        const id = safeType(r.id, '');
        if (!id || tierIds.has(id)) return [];
        tierIds.add(id);
        return [
          {
            id,
            ...(typeof r.name === 'string' && r.name.trim()
              ? { name: r.name }
              : {}),
          },
        ];
      })
    : [];
  // Bundles (W3): well-formed names only, a known kind, unique.
  const bundleIds = new Set<string>();
  const bundles: BundleDef[] = Array.isArray(d.bundles)
    ? (d.bundles as unknown[]).flatMap((b) => {
        if (typeof b !== 'object' || b === null) return [];
        const r = b as Record<string, unknown>;
        const id = safeType(r.id, '');
        if (!id || bundleIds.has(id)) return [];
        bundleIds.add(id);
        return [
          {
            id,
            ...(typeof r.kind === 'string' &&
            (BUNDLE_KINDS as readonly string[]).includes(r.kind) &&
            r.kind !== 'lag'
              ? { kind: r.kind as BundleDef['kind'] }
              : {}),
            ...(typeof r.label === 'string' && r.label.trim()
              ? { label: r.label }
              : {}),
            ...(parseLacp(r.lacp) !== undefined
              ? { lacp: parseLacp(r.lacp)! }
              : {}),
          },
        ];
      })
    : [];
  const doc: TopologyDocument = {
    title: typeof d.title === 'string' ? d.title : 'Untitled',
    pages,
    customNodes,
    ...(layers.length ? { layers } : {}),
    ...(legend && Object.keys(legend).length ? { legend } : {}),
    ...(stencils.length ? { stencils } : {}),
    ...(palette ? { palette } : {}),
    ...(linkStyles.length ? { linkStyles } : {}),
    ...(sheet ? { sheet } : {}),
    ...(tiers.length ? { tiers } : {}),
    ...(bundles.length ? { bundles } : {}),
    ...(typeof d.catalogVersion === 'string' &&
    CATALOG_VERSION_RE.test(d.catalogVersion)
      ? { catalogVersion: d.catalogVersion }
      : {}),
  };
  lost.push(...settingsLost(d, doc), ...lostOnPages);
  // Bound and normalize free-text so overlong / control-character strings
  // cannot enter the document (import, share, workspace apply, autosave).
  sanitizeDisplayFields(doc);
  if (!doc.title) doc.title = 'Untitled';
  pages.forEach((pg, i) => {
    if (!pg.name) pg.name = `Frame ${i + 1}`;
  });
  return doc;
}

/**
 * Autosave slots. `local` is the user's own document. `shared` holds edits
 * made while viewing a `/v/<id>` share-link snapshot, so opening a colleague's
 * link can never clobber the primary autosave (#202).
 */
export type DocSlot = 'local' | 'shared';

function slotKey(slot: DocSlot): string {
  return slot === 'shared' ? `${KEY}:shared` : KEY;
}

/** The localStorage key of an autosave slot (for `storage` events). */
export function autosaveKey(slot: DocSlot = 'local'): string {
  return slotKey(slot);
}

/**
 * Persist to localStorage. Returns whether the write actually succeeded —
 * storage can be unavailable (private browsing, policy) or full (quota), and
 * the UI must not claim "saved" when it wasn't (#203).
 */
export function saveLocal(
  doc: TopologyDocument,
  slot: DocSlot = 'local',
): boolean {
  return saveSerialized(serializeDoc(doc), slot);
}

/** `saveLocal` for a document that is already serialized (`serializeDoc`). */
export function saveSerialized(json: string, slot: DocSlot = 'local'): boolean {
  try {
    localStorage.setItem(slotKey(slot), json);
    return true;
  } catch {
    return false;
  }
}

export function loadLocal(slot: DocSlot = 'local'): TopologyDocument | null {
  try {
    const s = localStorage.getItem(slotKey(slot));
    return s ? parseDoc(s) : null;
  } catch {
    return null;
  }
}

export function clearLocal(slot: DocSlot = 'local'): void {
  try {
    localStorage.removeItem(slotKey(slot));
  } catch {
    // ignore
  }
}
