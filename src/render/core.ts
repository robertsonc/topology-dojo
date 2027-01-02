/**
 * Engine-agnostic SVG rendering core — shared by every headless render path
 * (Node via `createRequire`, Cloudflare Workers via a bundled import). It takes
 * the vendored engine *class* and a page/document and returns a standalone SVG
 * string. No `node:` or DOM imports, so it bundles for any runtime.
 *
 * The engine's only non-render environment touch is `window.matchMedia` (+ a
 * `navigator`/`document` sniff) inside its constructor; `ensureShim()` provides
 * a minimal stub on `globalThis` before instantiation. `_renderSVG()` itself
 * only builds strings.
 */
import { pruneUnusedDefs, roundGeometry } from './prune-defs.js';
import { registerBackdrops } from './backdrops.js';
import type { Page, TopologyDocument } from '../pages/model.js';
import type { CustomNodeSpec } from '../nodes/spec.js';
import { customHitBox, renderCustomNode } from '../nodes/render.js';
import { STOCK_NODE_SPECS } from '../nodes/stock.js';
import { glowForColor } from '../nodes/data.js';
import { withMarkerIcon } from '../api/markers.js';
import { withOpenGaps } from '../pages/flow-gaps.js';
import { viewBoxAttr } from '../api/layout.js';
import { ROOT_FONT_ATTR } from './fonts.js';
import { captionSVG } from './caption.js';
import { layerPage, type LayerDef } from '../api/layers.js';
import { collapsedView, drawnEmphasis } from './collapse.js';
import { resolveLinkStyle, type LinkStyleDef } from '../api/link-styles.js';
import { withInterfaceLabels } from '../api/hardware.js';
import { pageHasPills, pillBands, stripPillLabels } from './port-pills.js';
import { registerHitBoxes, snapshotHitBoxes } from './hit-boxes.js';
import { snapshotEngineTypes } from './engine-types.js';
import {
  applyEngineTheme,
  applyPalette,
  flattenViewer,
  stripRoleTags,
  type LinkAttachOptions,
} from '../vendor/topology-ds.js';
import { documentOverlaySVG } from './overlays.js';
import { wiresheetLayout, type WiresheetHardware } from './wiresheet.js';
import {
  applyRenderTheme,
  themeBackground,
  type RenderTheme,
} from './theme.js';

export interface EngineInstance {
  node(id: string, cfg: Record<string, unknown>): void;
  link(id: string, cfg: Record<string, unknown>): void;
  anchor(id: string, pos: { x: number; y: number }): void;
  zone(id: string, cfg: Record<string, unknown>): void;
  flowPath(id: string, cfg: Record<string, unknown>): void;
  policyMarker(id: string, cfg: Record<string, unknown>): void;
  act(id: string, cfg: Record<string, unknown>): void;
  addStep(id: string, cfg: Record<string, unknown>): void;
  _buildIndex(): void;
  _renderSVG(): string;
  _steps: unknown[];
  step: number;
  reducedMotion: boolean;
  /** Engine light canvas: lifts the hardcoded dark grid/vignette (#8). */
  light?: boolean;
}
export interface EngineStatic {
  new (cfg: Record<string, unknown>): EngineInstance;
  registerNodeType(name: string, plugin: unknown): void;
  registerBackdrop?(
    name: string,
    backdrop: { w: number; h: number; d: string },
  ): unknown;
}

export interface RenderOptions {
  /** Calm: suppress animation (flow particles, link dots) in the output. */
  calm?: boolean;
  /**
   * Output profile. `'clean'` is the build for anything that is not the live
   * canvas — an agent reading the SVG, the inline view, a raster export:
   * static (implies `calm`), carrying only the definitions the drawing
   * references, with coordinates printed to two decimals. `'full'` (the
   * default here) is the animated build with the engine's whole definition
   * table, byte-identical to what it always was. Raster exports use `calm` +
   * `pruneDefs` instead, which is pixel-identical to the plain calm build.
   */
  profile?: 'full' | 'clean';
  /**
   * Drop unreferenced `<defs>` entries without otherwise changing the build
   * (the flipbook keeps its animation but not 14 KB of unused filters per
   * page). Implied by `profile: 'clean'`.
   */
  pruneDefs?: boolean;
  /**
   * Declared document layers (bottom → top) — drives stacking order. The
   * document render path fills this from `doc.layers` automatically.
   */
  layers?: LayerDef[];
  /** Only draw these layer ids (untagged base elements always draw). */
  visibleLayers?: string[];
  /** Per-frame emphasis (2.2): node/link ids to spotlight; others dim to 25%. */
  emphasis?: string[];
  /**
   * Declared link styles (`doc.linkStyles`) — resolves each link's `style`
   * into colour / width / dash. The document render path fills this in.
   */
  linkStyles?: LinkStyleDef[];
  /**
   * Render theme (#264). Default `'dark'` — the engine's native, byte-identical
   * output. `'light'` renders a light backdrop/grid and remaps every
   * engine-sourced colour through `LIGHT_THEME_MAP` (render/theme) so the SVG
   * reads on a light page: dark text, light cards/glass, darkened accents.
   */
  theme?: RenderTheme;
  /**
   * Hardware catalog for wire-sheet pages (hw-catalog Phase 4). Absent →
   * `view: "wiresheet"` pages render logical (the browser path, or a server
   * without a catalog).
   */
  hardware?: WiresheetHardware;
}

/** Provide the minimal browser globals the engine constructor sniffs (idempotent). */
export function ensureShim(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.window ??= { matchMedia: () => ({ matches: false }) };
  g.navigator ??= { userAgent: 'headless', maxTouchPoints: 0 };
  g.document ??= { getElementById: () => null };
}

/**
 * Run one render with the engine's type tables and the hit-box registry
 * restored afterwards: the types a render registers (stock pack, the
 * document's custom types, wire-sheet panels) never outlive it, so one
 * document cannot change how a later one renders in the same process.
 */
function withRenderScope<T>(E: EngineStatic, fn: () => T): T {
  const restoreEngine = snapshotEngineTypes(E);
  const restoreBoxes = snapshotHitBoxes();
  try {
    return fn();
  } finally {
    restoreBoxes();
    restoreEngine();
  }
}

function registerCustomTypes(E: EngineStatic, specs: CustomNodeSpec[]): void {
  for (const spec of specs) {
    E.registerNodeType(spec.typeName, {
      render: (x: number, y: number, cfg: { color?: string }) =>
        renderCustomNode(spec, x, y, cfg),
      defaults: { color: spec.colorStroke },
      hitBox: customHitBox(spec),
      labelClearsHitBox: true,
      haloColor: glowForColor(spec.colorStroke),
    });
  }
}

/**
 * Render one page to a complete, standalone SVG string in the engine's native
 * (dark) colours — the wrapper, the themed backdrop fill and the flattened
 * art, but WITHOUT the theme colour remap, which the public entry points apply
 * last (after the legend + brand palette) so every piece is remapped exactly
 * once. The engine's own `light` flag is still set for a light theme so the
 * grid/vignette defs come out light.
 */
function renderPageUnthemed(
  E: EngineStatic,
  page: Page,
  customNodes: CustomNodeSpec[],
  opts: RenderOptions,
): string {
  ensureShim();
  // Stock cloud types ship with the app; the document's own custom types layer
  // on top. parseDoc/validate refuse custom names that reuse a built-in or
  // stock name, and the caller's render scope undoes all of this afterwards.
  registerCustomTypes(E, [...STOCK_NODE_SPECS, ...customNodes]);
  registerBackdrops(E);
  registerHitBoxes(customNodes);

  const topo = new E({ viewBox: page.viewBox });
  if (opts.calm || opts.profile === 'clean') topo.reducedMotion = true;
  // Only set for a light theme so the dark output stays byte-identical.
  if (opts.theme === 'light') topo.light = true;
  applyEngineTheme(topo as never, opts.theme ?? 'dark');
  // Line jumps at link crossings — the page-level setting, applied at render
  // time (same as the browser facade, so exports match the canvas).
  (topo as unknown as { lineJumps?: string }).lineJumps = page.lineJumps;
  // Experimental link anchor box — the page-level setting, applied at render
  // time (null when absent so the classic attachment stays byte-identical).
  (topo as unknown as { linkAttach?: LinkAttachOptions | null }).linkAttach =
    page.linkAttach ?? null;

  // The layer view: hidden layers dropped, the rest stacked bottom → top
  // (insertion order is the engine's paint order within each collection).
  const layers = opts.layers ?? [];
  // Collapsed zones (proposal 0018): each drawn as a card, with the links
  // that cross its edge merged; see render/collapse.
  const view = collapsedView(layerPage(page, layers, opts.visibleLayers));
  const shown = view.page;
  const { nodes, links } = shown;
  const zones = shown.zones ?? [];
  const flows = shown.flowPaths ?? [];
  const markers = shown.policyMarkers ?? [];

  // Fold per-layer opacity (B.3) and per-frame emphasis (2.2) into each
  // node/link's opacity — mirrors renderPageSVG so the headless/MCP path dims
  // the same way the editor and exports do.
  const layerOpacity = new Map<string, number>();
  for (const ly of layers)
    if (typeof ly.opacity === 'number' && ly.opacity < 1)
      layerOpacity.set(ly.id, Math.max(0, ly.opacity));
  const lit = drawnEmphasis(view, opts.emphasis);
  const emphasis = lit && lit.length ? new Set(lit) : null;
  const fadedEmph = <T extends { layer?: string; opacity?: number }>(
    id: string,
    cfg: T,
  ): T => {
    let m = cfg.layer ? (layerOpacity.get(cfg.layer) ?? 1) : 1;
    if (emphasis && !emphasis.has(id)) m *= 0.3;
    return m === 1 ? cfg : { ...cfg, opacity: (cfg.opacity ?? 1) * m };
  };

  for (const a of page.anchors) topo.anchor(a.id, { x: a.x, y: a.y });
  // Port pills (W4) are overlay art the engine never sees; hand it each
  // node's pill band so zone boxes grow around the pills.
  const bands = pageHasPills(shown) ? pillBands(shown, customNodes) : null;
  for (const n of nodes) {
    const { id, ...cfg } = n;
    const band = bands?.get(id);
    topo.node(id, fadedEmph(id, band ? { ...cfg, pillBand: band } : cfg));
  }
  // Port pills (W4): ends in pill mode are drawn by the overlay, so the
  // engine must not draw its own chip for them.
  const nodeById = new Map(page.nodes.map((n) => [n.id, n]));
  for (const l of links) {
    const { id, ...cfg } = stripPillLabels(
      page,
      resolveLinkStyle(withInterfaceLabels(l), opts.linkStyles),
      nodeById,
    );
    topo.link(id, fadedEmph(id, cfg));
  }
  for (const z of zones) {
    const { id, ...cfg } = z;
    topo.zone(id, cfg);
  }
  for (const f of flows) {
    const { id, ...cfg } = withOpenGaps(page, f);
    topo.flowPath(id, cfg);
  }
  for (const m of markers) {
    const { id, ...cfg } = m;
    topo.policyMarker(id, withMarkerIcon(cfg));
  }

  // One all-showing step + a trailing step we sit on → every element renders
  // fully with no entrance animation (the validated static-frame trick).
  const ids = [...nodes.map((n) => n.id), ...links.map((l) => l.id)];
  topo.act('all', { label: 'All' });
  topo.addStep('all', {
    act: 'all',
    name: 'All',
    focus: [],
    phases: [{ show: ids, diff: '' }],
  });
  topo.addStep('end', {
    act: 'all',
    name: 'end',
    focus: [],
    phases: [{ show: [], diff: '' }],
  });
  topo._buildIndex();
  topo.step = topo._steps.length;

  const [vx, vy, vw, vh] = page.viewBox.split(/\s+/).map(Number) as [
    number,
    number,
    number,
    number,
  ];
  // Flatten the cinematic FX so the headless SVG/PNG/flipbook match the live
  // canvas: glow survives only as the emphasis channel; ambient sheen/vignette
  // gone; a single flat backdrop fill.
  const flat = flattenViewer(topo._renderSVG(), lit ?? []);
  const art = opts.theme === 'light' ? flat : stripRoleTags(flat);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBoxAttr(page.viewBox)}" width="${vw}" height="${vh}"${ROOT_FONT_ATTR}>` +
    `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${themeBackground(opts.theme)}"/>` +
    art +
    `</svg>`
  );
}

/** Render one page to a complete, standalone SVG string (dark backdrop by default). */
export function renderPageWithEngine(
  E: EngineStatic,
  page: Page,
  customNodes: CustomNodeSpec[] = [],
  opts: RenderOptions = {},
): string {
  return withRenderScope(E, () =>
    finishProfile(
      applyRenderTheme(
        renderPageUnthemed(E, page, customNodes, opts),
        opts.theme ?? 'dark',
      ),
      opts,
    ),
  );
}

/** The last step of a render: prune unused definitions when asked to. Runs
 * after the overlays and the theme remap, so their references count. */
function finishProfile(svg: string, opts: RenderOptions): string {
  if (opts.profile === 'clean') return roundGeometry(pruneUnusedDefs(svg));
  return opts.pruneDefs ? pruneUnusedDefs(svg) : svg;
}

/** Render a document's page (default the first) to a standalone SVG string. */
export function renderDocumentWithEngine(
  E: EngineStatic,
  doc: TopologyDocument,
  pageIndex = 0,
  opts: RenderOptions = {},
): string {
  return withRenderScope(E, () =>
    renderDocumentInScope(E, doc, pageIndex, opts),
  );
}

function renderDocumentInScope(
  E: EngineStatic,
  doc: TopologyDocument,
  pageIndex: number,
  opts: RenderOptions,
): string {
  const stored = doc.pages[pageIndex];
  if (!stored) throw new Error(`page index ${pageIndex} out of range`);
  // Wire sheet: render the transformed page (panels, pinned ports), then
  // its overlay under the document overlays.
  const ws = opts.hardware ? wiresheetLayout(doc, stored, opts.hardware) : null;
  if (ws)
    for (const [type, box] of ws.types) {
      E.registerNodeType(type, {
        // The panel art comes from the layout by node id, never from the
        // node config (see WiresheetLayout.art).
        render: (x: number, y: number, cfg: { id?: string }) =>
          `<g transform="translate(${x} ${y})">${ws.art.get(cfg.id ?? '') ?? ''}</g>`,
        hitBox: box,
      });
    }
  const page = ws ? ws.page : stored;
  let svg = renderPageUnthemed(E, page, doc.customNodes, {
    ...opts,
    layers: opts.layers ?? doc.layers ?? [],
    emphasis: opts.emphasis ?? page.emphasis,
    linkStyles: opts.linkStyles ?? doc.linkStyles,
  });
  // Document-level overlays the per-page engine render doesn't know about:
  // the auto-legend (drawn into the page), then the brand palette remap over
  // the whole thing (so legend swatches match the recoloured canvas), then
  // the theme remap LAST — the palette consumes the engine's source accents,
  // so a document's brand colour is never darkened by the light theme.
  // Mirrors what the editor composites, so MCP/headless output matches the GUI.
  const overlay =
    (ws ? ws.overlay : '') +
    documentOverlaySVG(
      ws ? ws.doc : doc,
      ws ? ws.overlayPage : page,
      opts.visibleLayers,
    ) +
    // The frame's narration, as the editor draws it on the canvas.
    captionSVG(page);
  if (overlay) svg = svg.replace('</svg>', `${overlay}</svg>`);
  if (doc.palette) svg = applyPalette(svg, doc.palette);
  return finishProfile(applyRenderTheme(svg, opts.theme ?? 'dark'), opts);
}
