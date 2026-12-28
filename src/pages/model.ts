/**
 * The flipbook document model.
 *
 * A Document is an ordered list of Pages. Each Page is a COMPLETE, standalone
 * topology frame — like a sheet of transparency film. "Animation" is flipping
 * between pages; there is no delta/override/choreography machinery.
 *
 * Duplicating a page deep-copies it (independent frames): editing one page never
 * changes another. This is the deliberate simplicity of the flipbook model.
 */
import type {
  AnchorConfig,
  BrandPalette,
  FlowPathConfig,
  LinkConfig,
  NodeConfig,
  PolicyMarkerConfig,
  RenderablePage,
  ZoneConfig,
} from '../vendor/topology-ds.js';
import type { CustomNodeSpec } from '../nodes/spec.js';
import type { LayerDef } from '../api/layers.js';
import type { LinkStyleDef } from '../api/link-styles.js';
import type { SheetConfig } from '../api/sheet.js';
import type { TierDef } from '../api/tiers.js';
import type { BundleDef } from '../api/bundles.js';
import { createDocument } from '../api/builder.js';

export interface Page extends RenderablePage {
  id: string;
  name: string;
  viewBox: string;
  /**
   * Playback: how long this frame holds (ms) before a player advances, and
   * how it enters. Optional — players default to 2000ms / 'cut' (see
   * pages/playback). Static use ignores both.
   */
  duration?: number;
  transition?: 'cut' | 'fade';
  /**
   * Frame storytelling (Phase 2). `caption` is a one-line narration shown
   * during playback and as an export subtitle. `emphasis` is the set of
   * element ids (nodes + links) spotlighted on this frame — when non-empty,
   * everything else renders dimmed. Both optional and backward-compatible.
   */
  caption?: string;
  emphasis?: string[];
  /**
   * Line-jump rendering for crossing links (draw.io-style "these wires
   * aren't joined" hops): standard `line` links hop over links drawn earlier
   * wherever their straight segments cross. Optional — absent means no jumps.
   */
  lineJumps?: 'arc' | 'gap';
  /**
   * Endpoint (port) label rendering (proposal 0008, W4): 'chip' (the classic
   * glass chip beside the wire, default) or 'pill' (a dark pill on the
   * node's edge at the attach point, rotated to the side; pairs with
   * `linkAttach.distribute`). A node's own `portLabels` overrides it.
   */
  portLabels?: 'chip' | 'pill';
  /**
   * Page view (hw-catalog Phase 4): 'logical' (default) draws topology
   * symbols; 'wiresheet' draws each hardware-bound node as its real panel
   * (front / rear per `hw.face`) with cables at the true port positions.
   * Needs the hardware catalog, so it renders on the server (MCP / exports);
   * where the catalog is unavailable the page draws logical.
   */
  view?: 'logical' | 'wiresheet';
  /**
   * Wire-sheet scale as the denominator of 1:k — panel millimetres drawn
   * at 1/k of their size on the sheet (viewBox px at SHEET_DPI). Absent =
   * chosen per page from the widest panel. Ignored on logical pages.
   */
  panelScale?: number;
  nodes: NodeConfig[];
  links: LinkConfig[];
  anchors: AnchorConfig[];
  /** Expressive annotation layer — region groupings, animated routes, badges. */
  zones: ZoneConfig[];
  flowPaths: FlowPathConfig[];
  policyMarkers: PolicyMarkerConfig[];
}

export interface TopologyDocument {
  title: string;
  pages: Page[];
  /** User-designed node types, registered with the engine on load. */
  customNodes: CustomNodeSpec[];
  /**
   * Declared layers (bottom → top), e.g. underlay / overlay / policy. Elements
   * opt in via their `layer` field; untagged elements form the implicit base
   * layer beneath all declared layers. Optional — absent means unlayered.
   */
  layers?: LayerDef[];
  /**
   * Auto-generated legend / key (B.1). Optional and opt-in (absent or
   * `show:false` → no legend). Built live from the elements actually in use.
   */
  legend?: LegendConfig;
  /**
   * Reusable named groups / stencils (C.3). A stencil captures a selection of
   * nodes + the links internal to them as a sub-assembly that can be re-stamped
   * from the palette. Node coordinates are stored relative to the group's
   * centre, so stamping places the group wherever the user drops it. Optional
   * and backward-compatible (absent → no saved stencils).
   */
  stencils?: Stencil[];
  /**
   * Declared wire classes (proposal 0008, W1): each link may name one by
   * `style`; the legend keys the ones in use. Optional — absent means links
   * carry their own colours as before.
   */
  linkStyles?: LinkStyleDef[];
  /**
   * Declared tiers, top → bottom (proposal 0008, W2): the role axis the
   * `tiered` layout rows nodes by. Nodes opt in with `tier`. Optional.
   */
  tiers?: TierDef[];
  /**
   * Declared bundle names (proposal 0008, W3): the kind (lag / ecmp / icl)
   * of a name links use in `fromBundle` / `toBundle`. Undeclared = lag.
   */
  bundles?: BundleDef[];
  /**
   * Hardware catalog version (hw-catalog) this document's bindings were
   * made against — the bundle hash, pinned when the first node is bound so
   * later catalog changes never silently re-judge an existing wire sheet.
   */
  catalogVersion?: string;
  /**
   * Drawing-sheet frame (proposal 0008, W6): paper size, border, top title
   * and the bottom-right title block. Optional — absent means no frame.
   */
  sheet?: SheetConfig;
  /**
   * Brand palette (#7) — remaps the engine's accent colours on the canvas and
   * drives the chrome accent, so each document can carry its own branding.
   * Optional and backward-compatible (absent → the default green palette).
   */
  palette?: BrandPalette;
}

/** Re-export so the editor + app import the palette type from the model. */
export type { BrandPalette };

/** A reusable, named sub-assembly captured from a selection (C.3). */
export interface Stencil {
  id: string;
  name: string;
  /** Member nodes, coordinates normalized so the group centre is at (0,0). */
  nodes: NodeConfig[];
  /** Links internal to the members, re-pointed to the stencil's node ids. */
  links: LinkConfig[];
}

/** Document legend settings — a key of in-use symbols, toggled per document. */
export interface LegendConfig {
  /** Draw the legend on canvas and in exports. Default false. */
  show?: boolean;
  /** Which corner of the page it sits in. Default 'tl'. */
  position?: 'tl' | 'tr' | 'bl' | 'br';
  /**
   * Lay the rows out across this many columns (row-major, like a drawing
   * sheet's Key strip). Default 1 (a single column). Clamped to [1, 8].
   */
  columns?: number;
  /** Optional header strip text (e.g. "Key"). */
  title?: string;
}

let _seq = 0;
/** Monotonic id for new pages (stable within a session). */
export function newPageId(): string {
  return `p${Date.now().toString(36)}${(_seq++).toString(36)}`;
}

/** What a copy of `name` is called: "X copy", then "X copy 2" and so on. A
 * copy of a copy counts on instead of piling up the word. */
export function copyName(name: string, taken: readonly string[]): string {
  const stem = name.replace(/ copy(?: \d+)?$/, '') || name;
  const used = new Set(taken);
  let out = `${stem} copy`;
  for (let n = 2; used.has(out); n++) out = `${stem} copy ${n}`;
  return out;
}

/**
 * Deep, independent copy of a page (the flipbook duplicate). The copy gets a new
 * id and an optional new name; nothing is shared with the source.
 */
export function duplicatePage(page: Page, name?: string): Page {
  const copy = structuredClone(page);
  copy.id = newPageId();
  copy.name = name ?? `${page.name} copy`;
  return copy;
}

/**
 * Whether a page carries anything a user could lose — elements OR page-level
 * storytelling (caption / emphasis). Drives destructive-action confirmations
 * (frame delete): an annotation-only frame is still content.
 */
export function pageHasContent(page: Page): boolean {
  return (
    page.nodes.length > 0 ||
    page.links.length > 0 ||
    page.anchors.length > 0 ||
    page.zones.length > 0 ||
    page.flowPaths.length > 0 ||
    page.policyMarkers.length > 0 ||
    (page.caption?.trim().length ?? 0) > 0 ||
    (page.emphasis?.length ?? 0) > 0
  );
}

/** An empty page sized to the standard canvas. */
export function blankPage(name: string): Page {
  return {
    id: newPageId(),
    name,
    viewBox: '0 0 1050 700',
    nodes: [],
    links: [],
    anchors: [],
    zones: [],
    flowPaths: [],
    policyMarkers: [],
  };
}

/**
 * A seed document: one page with a small SD-WAN frame, so the app shows the
 * legacy visuals immediately. Real authoring (editing on-canvas) arrives in the
 * editor-core phase.
 */
export function sampleDocument(): TopologyDocument {
  // A seeded custom node type demonstrates the Node Designer pipeline end to end.
  const sensor: CustomNodeSpec = {
    typeName: 'sensor',
    shape: 'hexagon',
    icon: 'signal',
    colorStroke: '#65aef9',
    colorFill: '#292d3a',
    size: 22,
    strokeW: 1.4,
    radius: 3,
    glow: true,
    highlight: true,
    innerRing: false,
    pattern: false,
    patternType: 'none',
    leds: true,
    ledCount: 2,
    ledColor: '#05cc93',
    ledPos: 'bottom',
    badge: false,
    badgeText: 'EDGE',
    badgeColor: '#01a982',
    antenna: true,
    ports: false,
    portCount: 4,
    portPos: 'bottom',
  };

  // Built via the headless authoring API — the same path code / an MCP server use.
  const doc = createDocument('Untitled').defineNodeType(sensor);
  doc
    // The first-run scene keeps the classic attachment it was drawn for.
    .page({ id: newPageId(), name: 'Frame 1', linkAttach: 'none' })
    .node({ id: 'user', type: 'host', x: 130, y: 470, label: 'User' })
    .node({
      id: 'ec',
      type: 'ec',
      x: 330,
      y: 360,
      label: 'EC-Branch',
      color: '#01a982',
    })
    .node({ id: 'fw', type: 'firewall', x: 560, y: 360, label: 'SRX' })
    .node({
      id: 'hub',
      type: 'ec',
      x: 560,
      y: 180,
      label: 'EC-Hub',
      color: '#01a982',
    })
    .node({
      id: 'app',
      type: 'server',
      x: 780,
      y: 180,
      label: 'App',
      color: '#deb146',
    })
    .node({
      id: 'inet',
      type: 'cloud',
      x: 840,
      y: 460,
      label: 'Internet',
      color: '#b1b9be',
    })
    .node({ id: 'sensor1', type: 'sensor', x: 130, y: 200, label: 'Sensor' })
    .link({ id: 'lan', type: 'line', from: 'user', to: 'ec' })
    .link({
      id: 'overlay',
      type: 'tunnel',
      from: 'ec',
      to: 'hub',
      color: '#01a982',
      label: 'IPsec Overlay',
    })
    .link({ id: 'ec-fw', type: 'line', from: 'ec', to: 'fw', color: '#fc6161' })
    .link({
      id: 'hub-app',
      type: 'line',
      from: 'hub',
      to: 'app',
      color: '#deb146',
    })
    .link({
      id: 'breakout',
      type: 'line',
      from: 'fw',
      to: 'inet',
      color: '#b1b9be',
    })
    // The expressive annotation layer: a region grouping, an animated overlay
    // route, and an enforcement badge — all part of the document contract.
    .zone({
      id: 'zone_branch',
      label: 'Branch',
      nodes: ['user', 'ec', 'sensor1'],
      color: '#65aef9',
    })
    .flowPath({
      id: 'fp_app',
      label: 'App traffic',
      waypoints: ['user', 'ec', 'hub', 'app'],
      color: '#01a982',
      animation: 'particles',
      speed: 'medium',
    })
    .policyMarker({
      id: 'pm_fw',
      nodeId: 'fw',
      type: 'inspect',
      label: 'IDP',
      color: '#fc6161',
      align: 'NE',
    });
  return doc.build();
}
