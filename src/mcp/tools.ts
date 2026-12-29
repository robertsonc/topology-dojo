/**
 * MCP tool definitions for Topology Dojo.
 *
 * Each tool maps directly onto the headless authoring API (`src/api`) + the
 * headless renderer (`src/server/render`), so everything the GUI can express is
 * reachable programmatically — no UI-only surfaces. The handlers are pure (they
 * take parsed args, mutate the store, and return a plain value), which keeps
 * them unit-testable without an MCP transport; `server.ts` is the thin adapter.
 *
 * Return convention: a handler returns either a string (used verbatim as text,
 * e.g. rendered SVG) or any JSON-serializable value (stringified by the server).
 */
import { COMPACT_CATALOG_NOTE, compactCatalog } from './capabilities.js';
import { z } from 'zod';
import {
  addAnchor,
  addFlowPath,
  addLink,
  addNode,
  addPage,
  addPolicyMarker,
  addZone,
  defineLayer,
  defineNodeType,
} from '../api/builder.js';
import {
  annotationCatalog,
  bundleCatalog,
  filterNodeCatalog,
  layerCatalog,
  linkCatalog,
  linkStyleCatalog,
  nodeCatalog,
  sheetCatalog,
  tierCatalog,
} from '../api/catalog.js';
import {
  SHEET_MAX_FIELDS,
  SHEET_ORIENTATIONS,
  SHEET_SIZE_IDS,
  sheetViewBox,
  type SheetConfig,
} from '../api/sheet.js';
import type { LinkAttachOptions } from '../vendor/topology-ds.js';
import { LAYER_KINDS } from '../api/layers.js';
import { defineTier } from '../api/tiers.js';
import { BUNDLE_KINDS, defineBundle } from '../api/bundles.js';
import {
  LINK_STYLE_DASHES,
  LINK_STYLE_PRESETS,
  LINK_STYLE_WIDTH_RANGE,
  defineLinkStyle,
} from '../api/link-styles.js';
import {
  removeElement,
  updateElement,
  upsertBySource,
  type SourcedKind,
} from '../api/edit.js';
import type { SourceRef } from '../api/source.js';
import type { FlowQuery, TopologyProvider } from '../connect/types.js';
import { compileFlowTopology } from '../connect/compile.js';
import { exportFlipbookHTML } from '../render/flipbook.js';
import { validateDocument } from '../api/validate.js';
import type { CatalogLoader } from '../catalog/loader.js';
import {
  catalogValidation,
  type CatalogValidation,
} from './hardware-validate.js';
import { docHasBindings } from '../api/hardware.js';
import { PANEL_SCALE_MAX, PANEL_SCALE_MIN } from '../render/wiresheet-scale.js';
import {
  analyzeLayout,
  isValidViewBox,
  layoutGuidelines,
} from '../api/layout.js';
import { tidyDocument, balanceDocument } from '../api/tidy.js';
import { layoutDocument, type LayoutAlgorithm } from '../api/autolayout.js';
import { POLICY_MARKER_TYPES } from '../api/markers.js';
import { generateTemplate, listTemplates } from '../api/templates.js';
import {
  BRANCH_LAN,
  CLOUD_HUBS,
  DETAIL_LEVELS,
  SSE_MODES,
  generateSdwan,
  SDWAN_LIMITS,
  SDWAN_VENDORS,
  TRANSPORTS,
} from '../connect/generate.js';
import type { RenderOptions } from '../render/core.js';
import { inspectPage } from '../render/inspect.js';
import { autoPlaceLabels } from '../render/label-auto.js';
import type { TopologyDocument } from '../pages/model.js';
import { convertLegacyStudio, detectLegacyStudio } from '../import/legacy.js';
import { convertMermaid, detectMermaid } from '../import/mermaid.js';
import { convertCsv, detectCsv } from '../import/csv.js';
import { defaultSpec, type CustomNodeSpec } from '../nodes/spec.js';
import {
  ABSOLUTE_GUIDANCE_TOKENS,
  MAX_GUIDANCE_RULES,
  type GuidanceResult,
  type PreferenceExplanation,
  type PreferenceSummary,
} from '../profile/guidance.js';
import { TopologyStore } from './store.js';
import {
  MAX_HTML_EXPORT_BYTES,
  MAX_SVG_EXPORT_BYTES,
  assertExportWithinLimit,
} from './rate-limit.js';
import {
  TEXT_LIMITS,
  normalizeText,
  overlongDisplayMax,
  overlongMetaMax,
  sanitizeDisplayFields,
} from '../api/text.js';
import {
  ELEMENT_KINDS,
  type ChangesResult,
  type CheckpointSummary,
  type CommitRequest,
  type CommitResult,
  type ElementKind,
  type ElementPageResult,
  type ProposalResult,
  type WorkspaceListItem,
  type WorkspaceManifest,
  type WorkspaceOperation,
} from '../workspace/model.js';
import { SHARE_PUBLIC_WARNING } from '../share/copy.js';
import type { Rasterizer } from '../export/raster.js';
import { exportTools } from './export-tools.js';
import { hardwareTools } from './hardware-tools.js';
import { pathTools } from './path-tools.js';
import { admitArgs } from './args.js';
import {
  CHECKED_TOOLS,
  checkWrite,
  pageIndexOfElement,
} from './write-checks.js';
import { withHardware } from './hardware-render.js';
import { wiresheetLayout } from '../render/wiresheet.js';
import { scaleLabel } from '../render/wiresheet-scale.js';
import { convertDrawio, detectDrawio } from '../import/drawio.js';

export interface ToolDef {
  name: string;
  description: string;
  inputShape: z.ZodRawShape;
  handler: (args: Record<string, unknown>) => unknown;
  /** Tool `_meta` (e.g. the MCP Apps view a tool opens). */
  meta?: Record<string, unknown>;
  /**
   * Reachable only as an `edit_topology` operation: not registered as a tool,
   * so its description and schema are not in every agent's `tools/list`. An
   * agent that needs it reads its arguments from `describe_operations`.
   */
  opOnly?: boolean;
}

/**
 * Document setters most diagrams never use (wiring-sheet conventions, legend,
 * palette, custom node types, element metadata). Together their definitions
 * were ~12 KB of every session's tool list; they stay fully available as
 * `edit_topology` operations.
 */
export const OP_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'set_legend',
  'set_palette',
  'set_sheet',
  'define_link_style',
  'define_tier',
  'define_bundle',
  'set_port_table',
  'define_node_type',
  'set_node_metadata',
  'set_document_title',
]);

/**
 * Runtime dependencies injected into the tools — chiefly the SVG renderer, which
 * differs by runtime (Node uses `createRequire`; the Worker uses a bundled
 * engine). Keeping it injected means `tools.ts` has no runtime-specific imports
 * and bundles cleanly for Cloudflare Workers.
 */
export interface ToolDeps {
  renderDocument: (
    doc: TopologyDocument,
    pageIndex?: number,
    opts?: RenderOptions,
  ) => string;
  /**
   * Server-side rasterizer (resvg) for PNG / PDF exports. Loaded lazily by
   * the runtime that owns the wasm (Node reads it, the Worker imports it);
   * absent → the raster formats report that they are unavailable.
   */
  rasterizer?: () => Promise<Rasterizer>;
  /** Pixel budget per rasterized page (memory bound; Worker < Node). */
  maxRasterPixels?: number;
  /**
   * Hardware catalog (hw-catalog): bundles from disk (stdio) or the ASSETS
   * binding (Worker). Absent → bound documents validate without catalog
   * rules and say so in `warnings`.
   */
  catalog?: CatalogLoader;
  /**
   * Local stdio server only: write an export to disk and return the absolute
   * path. Present → `export_topology` gains `outputPath`.
   */
  writeExport?: (path: string, bytes: Uint8Array) => Promise<string>;
  /**
   * Snapshot a document to durable storage and return a shareable link that
   * opens it in the browser editor. Only wired up where a backing store + public
   * origin exist (the Cloudflare Worker); absent for the local stdio server, in
   * which case the `share_topology` tool is not registered.
   */
  publishTopology?: (
    doc: TopologyDocument,
  ) => Promise<{ id: string; url: string }>;
  /**
   * Owner-only delete of a published `doc:<id>` snapshot. Wired with
   * `publishTopology` on the Worker; absent for the local stdio server.
   */
  unpublishTopology?: (shareId: string) => Promise<{ revoked: true }>;
  /**
   * The owner's published share links (newest first, expired pruned) — the
   * listing side of revocation, so an agent can enumerate what is live
   * before unpublish_topology. Wired with publishTopology on the Worker.
   */
  listShares?: () => Promise<
    { id: string; title: string; createdAt: number; expiresAt: number }[]
  >;
  /**
   * Live fabric data source (an SD-WAN orchestrator client or the fixture
   * mock). Wired from environment credentials by the servers — never from
   * tool arguments. When absent, the live-data tools are not registered.
   */
  provider?: TopologyProvider;
  /**
   * Read-only authoring-profile guidance (remote-only, Packet P4 / proposal
   * 0003-B). Deliberately exposes NOTHING that mutates the profile —
   * confirmation, scoping, pause, and forget stay browser-owner actions, so
   * an agent can never promote its own lesson through MCP.
   */
  profile?: {
    guidance(query: {
      archetype?: string;
      workspaceId?: string;
      lastProfileRevision?: number;
      lastGuidanceRevision?: number;
      maxTokens?: number;
    }): Promise<GuidanceResult>;
    list(): Promise<PreferenceSummary[]>;
    explain(preferenceId: string): Promise<PreferenceExplanation>;
  };
  /** Canonical owner workspace (remote-only). Keeping this injected preserves
   * the pure/local MCP server and makes the tool protocol unit-testable. */
  workspace?: {
    createEmpty(title?: string): Promise<{
      id: string;
      revision: number;
      document: TopologyDocument;
    }>;
    list(): Promise<WorkspaceListItem[]>;
    manifest(id: string): Promise<WorkspaceManifest>;
    /** The full document at the current revision (`get_workspace_document`). */
    snapshot(
      id: string,
    ): Promise<{ id: string; revision: number; document: TopologyDocument }>;
    changes(
      id: string,
      sinceRevision: number,
      limit?: number,
      includeOperations?: boolean,
    ): Promise<ChangesResult>;
    elements(
      id: string,
      pageId: string,
      ids?: string[],
      kinds?: ElementKind[],
      cursor?: number,
      limit?: number,
      sourcedOnly?: boolean,
    ): Promise<ElementPageResult>;
    propose(
      id: string,
      request: CommitRequest,
      title: string,
      rationale?: string,
    ): Promise<ProposalResult>;
    applyAgent(id: string, request: CommitRequest): Promise<CommitResult>;
    createCheckpoint(
      id: string,
      name: string,
      actorKind?: 'user' | 'agent',
    ): Promise<CheckpointSummary>;
    listCheckpoints(id: string): Promise<CheckpointSummary[]>;
  };
}

/* Reusable field fragments ------------------------------------------------- */
const topologyId = z.string().describe('Topology id.');
/** Render theme for the export tools (#264): "dark" (default) or "light". */
const renderTheme = z
  .enum(['dark', 'light'])
  .optional()
  .describe(
    'Render theme: "dark" (default, the canvas look) or "light" — light backdrop, dark text, light cards, accents darkened for contrast; for slides, docs and print.',
  );
/** The `theme` render option from parsed tool args (omitted when unset). */
function themeOpt(a: Record<string, unknown>): {
  theme?: RenderOptions['theme'];
} {
  return a.theme !== undefined
    ? { theme: a.theme as RenderOptions['theme'] }
    : {};
}
/** The most findings validate_topology lists in one result (errors first). */
export const MAX_VALIDATE_PROBLEMS = 60;

const pageIndex = z
  .number()
  .int()
  .optional()
  .describe('0-based page; default: the last page.');
/**
 * Page scope of the arrange tools (tidy / balance / layout / label placement):
 * one page, or every page when omitted. Without it an agent tidying one messy
 * page rearranged every other page of the document too.
 */
const pageScope = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe('0-based page; omit for all pages.');
/** The arrange tools' scope argument from parsed tool args. */
const scopeOf = (a: Record<string, unknown>): { pageIndex?: number } =>
  a.pageIndex === undefined ? {} : { pageIndex: Number(a.pageIndex) };

/** Zod string: reject overlong raw input, then strip controls / collapse space. */
function displayString(max: number, opts?: { multiline?: boolean }) {
  return z
    .string()
    .max(max)
    .transform((s) => normalizeText(s, opts));
}

function refineDisplayRecord(
  val: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  for (const [k, v] of Object.entries(val)) {
    const max = overlongDisplayMax(k, v);
    if (max !== null)
      ctx.addIssue({
        code: 'custom',
        path: [k],
        message: `exceeds ${max} characters`,
      });
    if (k === 'meta' && v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [mk, mv] of Object.entries(v as Record<string, unknown>)) {
        const over = overlongMetaMax(mk, mv);
        if (over)
          ctx.addIssue({
            code: 'custom',
            path: ['meta', over.path],
            message: `exceeds ${over.max} characters`,
          });
      }
    }
  }
}

function normalizeDisplayRecord(
  val: Record<string, unknown>,
): Record<string, unknown> {
  const copy = structuredClone(val);
  sanitizeDisplayFields(copy);
  return copy;
}

const extra = z
  .record(z.string(), z.unknown())
  .superRefine(refineDisplayRecord)
  .transform(normalizeDisplayRecord)
  .optional()
  .describe(
    'Any additional catalog fields for this type (see describe_capabilities).',
  );
type MetaMap = Record<string, string | number | boolean>;
const metaValue = z.union([
  displayString(TEXT_LIMITS.metaValue),
  z.number(),
  z.boolean(),
]);
const metaShape = z
  .record(z.string().max(TEXT_LIMITS.label), metaValue)
  .optional()
  .describe('Key/value node metadata (serial, version, hostname, site…).');
const patchSet = z
  .record(z.string(), z.unknown())
  .superRefine(refineDisplayRecord)
  .transform(normalizeDisplayRecord);
const layerArg = z
  .string()
  .optional()
  .describe(
    'Layer id this element belongs to (declare layers with define_layer); omit for the base layer.',
  );

const BORDER = ['dashed', 'solid', 'dotted'] as const;
const ANIMATION = ['particles', 'dashed', 'pulse'] as const;
const DIRECTION = ['forward', 'reverse', 'bidirectional'] as const;
const SPEED = ['slow', 'medium', 'fast'] as const;
const ALIGN9 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'C'] as const;
const MARKER = POLICY_MARKER_TYPES;
/** A CSS hex colour (`#rgb` or `#rrggbb`). */
const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const elementKindSchema = z.enum(ELEMENT_KINDS);
// Keep routine MCP discovery small. The strict, versioned vocabulary is
// returned on demand by describe_workspace_operations and is always validated
// again inside the document coordinator.
/** Collections whose elements can carry a `source` ref (anchors cannot). */
const SOURCED_COLLECTIONS = [
  'nodes',
  'links',
  'zones',
  'flowPaths',
  'policyMarkers',
] as const;
interface SourcedElement {
  id: string;
  label?: unknown;
  source?: { system: string; kind: string; id: string; fetchedAt?: string };
}

const compactWorkspaceOperations = z
  .array(z.record(z.string(), z.unknown()))
  .min(1)
  .max(250);

/**
 * Where `list_templates` sends an agent whose shape a template does not
 * cover: the generators build whole designs from intent, as their own tools.
 */
const TEMPLATE_GENERATORS = [
  {
    tool: 'generate_sdwan_topology',
    description:
      'SD-WAN fabrics (vendor, regions, hubs, branches, WAN transports, HA, LAN, cloud hubs, SSE) are generated from intent, not built from a template.',
  },
] as const;

/** Same-author supersede flag shared by the workspace write tools (issue #269). */
const supersedeFlag = z
  .boolean()
  .optional()
  .describe(
    'Supersede your own earlier writes: when every conflicting target was last written by your own accepted proposal or leased commit, rebase onto the current revision and apply these values over them (result carries rebased:true and superseded:[targets]). A target last written by anyone else, or a collision with a removal, still returns the attributed conflict.',
  );

/** Narrowing options shared by `get_topology` and `get_workspace_document`. */
interface TopologyViewArgs {
  summary?: unknown;
  pageIndex?: unknown;
  sources?: unknown;
  system?: unknown;
}

/**
 * The `get_topology` views over a document: the full document (the default),
 * `summary:true` (page names + element counts + layer / custom-type ids),
 * `pageIndex` (one page with the title / page count), or `sources:true`
 * (just the source-carrying elements per page, optionally for one `system`).
 * Pure over the document so a workspace snapshot can be viewed the same way.
 */
function topologyView(doc: TopologyDocument, a: TopologyViewArgs): unknown {
  if (a.sources) {
    const system = a.system === undefined ? undefined : String(a.system);
    const pages = doc.pages.map((p, index) => ({
      index,
      id: p.id,
      name: p.name,
      elements: SOURCED_COLLECTIONS.flatMap((kind) =>
        (p[kind] as unknown as SourcedElement[])
          .filter(
            (el) =>
              el.source &&
              (system === undefined || el.source.system === system),
          )
          .map((el) => ({
            id: el.id,
            kind,
            source: el.source,
            ...(typeof el.label === 'string' ? { label: el.label } : {}),
          })),
      ),
    }));
    if (a.pageIndex !== undefined) {
      const page = pages[Number(a.pageIndex)];
      if (!page)
        throw new Error(`page index ${Number(a.pageIndex)} out of range`);
      return {
        title: doc.title,
        pageCount: doc.pages.length,
        pages: [page],
      };
    }
    return { title: doc.title, pageCount: doc.pages.length, pages };
  }
  if (a.summary) {
    return {
      title: doc.title,
      pages: doc.pages.map((p, index) => ({
        index,
        name: p.name,
        viewBox: p.viewBox,
        nodes: p.nodes.length,
        links: p.links.length,
        anchors: p.anchors.length,
        zones: p.zones?.length ?? 0,
        flowPaths: p.flowPaths?.length ?? 0,
        policyMarkers: p.policyMarkers?.length ?? 0,
      })),
      ...(doc.layers?.length ? { layers: doc.layers.map((l) => l.id) } : {}),
      ...(doc.customNodes?.length
        ? { customNodeTypes: doc.customNodes.map((c) => c.typeName) }
        : {}),
    };
  }
  if (a.pageIndex !== undefined) {
    const page = doc.pages[Number(a.pageIndex)];
    if (!page)
      throw new Error(`page index ${Number(a.pageIndex)} out of range`);
    return {
      title: doc.title,
      pageCount: doc.pages.length,
      pageIndex: Number(a.pageIndex),
      page,
    };
  }
  return doc;
}

/** Build the full set of tools bound to a store and runtime deps. */
export function createTools(store: TopologyStore, deps: ToolDeps): ToolDef[] {
  const tools: ToolDef[] = [
    {
      name: 'describe_capabilities',
      description:
        'Discover what a topology can express. By default returns a compact INDEX (node/link type names, labels, categories + annotation and layer kinds) — cheap to call first. To get editable fields, pass detail:"full" (every type; fields are defined once and each type lists field keys) or narrow with types:[…] and/or query:"…" for just the matches. Pass a topologyId to include that document’s custom node types.',
      inputShape: {
        topologyId: topologyId.optional(),
        detail: z
          .enum(['index', 'full'])
          .optional()
          .describe(
            'index (default) = names/categories only; full = include every editable field.',
          ),
        types: z
          .array(z.string())
          .max(50)
          .optional()
          .describe('Return full fields for just these node/link type names.'),
        query: z
          .string()
          .optional()
          .describe(
            'Free-text node-type filter (matches type/label/category/aliases); returns full fields for the matches.',
          ),
      },
      handler: (a) => {
        const custom = a.topologyId
          ? store.get(String(a.topologyId)).customNodes
          : [];
        const types = a.types as string[] | undefined;
        const query = a.query as string | undefined;
        const full = a.detail === 'full' || !!types?.length || !!query;
        let nodes = query
          ? filterNodeCatalog(query, custom)
          : nodeCatalog(custom);
        let links = linkCatalog();
        if (types?.length) {
          const want = new Set(types);
          nodes = nodes.filter((n) => want.has(n.type));
          links = links.filter((l) => want.has(l.type));
        }
        if (full) {
          return {
            // Field definitions appear once; types list field keys.
            ...compactCatalog(nodes, links),
            note: COMPACT_CATALOG_NOTE,
            annotations: annotationCatalog(),
            layers: layerCatalog(),
            linkStyles: linkStyleCatalog(),
            sheet: sheetCatalog(),
            tiers: tierCatalog(),
            bundles: bundleCatalog(),
          };
        }
        return {
          nodeTypes: nodes.map((n) => ({
            type: n.type,
            label: n.label,
            category: n.category,
            ...(n.custom ? { custom: true } : {}),
          })),
          linkTypes: links.map((l) => ({
            type: l.type,
            label: l.label,
            ...(l.animated ? { animated: true } : {}),
          })),
          annotationKinds: annotationCatalog().map((x) => x.kind),
          layerKinds: layerCatalog().kinds,
          linkStylePresets: linkStyleCatalog().presets,
          sheetSizes: sheetCatalog().sizes,
          bundleKinds: bundleCatalog().kinds,
          ...(deps.catalog
            ? {
                hardware:
                  'Real hardware models + catalog-checked cabling: list_hardware, describe_hardware, bind_hardware, assign_interfaces, catalog_diff; export_topology cable-schedule.',
              }
            : {}),
          note: 'Index view. For editable fields, call again with detail:"full" or narrow with types:[…] / query:"…".',
        };
      },
    },
    {
      name: 'create_topology',
      description:
        'Create a new topology document (seeded with one empty page "Frame 1"). Returns its id; pass that id to subsequent tools.',
      inputShape: { title: displayString(TEXT_LIMITS.title).optional() },
      handler: (a) => {
        const { id, document } = store.create(
          a.title ? String(a.title) : undefined,
        );
        return { id, title: document.title, pages: document.pages.length };
      },
    },
    {
      name: 'list_topologies',
      description: 'List all topologies currently held by the server.',
      inputShape: {},
      handler: () => store.list(),
    },
    {
      name: 'list_templates',
      description:
        'List starter templates and their parameters for create_from_template.',
      inputShape: {},
      // Each template carries its parameter schema here, in the result,
      // where it costs nothing in the tool list (see token-budget.test.ts).
      handler: () => ({
        templates: listTemplates(),
        generators: TEMPLATE_GENERATORS,
      }),
    },
    {
      name: 'create_from_template',
      description:
        'Create a new topology from a starter template (see list_templates). Returns its id, like create_topology.',
      inputShape: {
        template: z.string().describe('Template id from list_templates.'),
        // A bare object keeps the tool list small; `generateTemplate` checks
        // every name and value and names the bad one.
        params: z
          .looseObject({})
          .optional()
          .describe('Template parameters, by name.'),
        title: displayString(TEXT_LIMITS.title).optional(),
      },
      handler: (a) => {
        const { doc, params, stats } = generateTemplate(
          String(a.template),
          a.params,
        );
        if (a.title) doc.title = String(a.title);
        const { id } = store.import(doc);
        return {
          id,
          title: doc.title,
          pages: doc.pages.length,
          params,
          stats,
        };
      },
    },
    {
      name: 'generate_sdwan_topology',
      description:
        'Generate an SD-WAN hub-and-spoke topology from intent (vendor, regions, hubs, branches, WAN transports, branch HA, branch LAN) as a new document. Vendor semantics decide tunnel and HA counts — edgeconnect: label-matched underlay tunnels (hidden layer) + one bonded overlay per appliance pair, HA pairs where both members tunnel; juniper: SRX (Mist WAN Assurance) per-path IPsec overlays, chassis clusters that tunnel from node0. LTE circuits reach the hub Internet label. detail:"site" draws one place tile per site (hubs as data centers, branches as branch offices); detail:"overview" adds one device-detail page per region, with every overview tile linked to its region page (href "#page=<id>") and a back link on each region page. cloudHub adds a cloud hub per region; sse adds an SSE PoP per region with IPsec on-ramps. Elements carry source system "synthetic". Returns the new id plus device/tunnel/link counts.',
      inputShape: {
        vendor: z.enum(SDWAN_VENDORS),
        detail: z.enum(DETAIL_LEVELS).optional(),
        regions: z
          .number()
          .int()
          .min(SDWAN_LIMITS.regions.min)
          .max(SDWAN_LIMITS.regions.max)
          .optional(),
        regionNames: z
          .array(displayString(24))
          .max(SDWAN_LIMITS.regions.max)
          .optional(),
        hubsPerRegion: z
          .number()
          .int()
          .min(SDWAN_LIMITS.hubsPerRegion.min)
          .max(SDWAN_LIMITS.hubsPerRegion.max)
          .optional()
          .describe(
            'Independent hubs per region (two hubs are not an HA pair).',
          ),
        branchesPerRegion: z
          .union([
            z
              .number()
              .int()
              .min(SDWAN_LIMITS.branchesPerRegion.min)
              .max(SDWAN_LIMITS.branchesPerRegion.max),
            z
              .array(
                z
                  .number()
                  .int()
                  .min(SDWAN_LIMITS.branchesPerRegion.min)
                  .max(SDWAN_LIMITS.branchesPerRegion.max),
              )
              .max(SDWAN_LIMITS.regions.max),
          ])
          .optional()
          .describe('One count for every region, or one per region.'),
        transports: z
          .array(z.enum(TRANSPORTS))
          .min(SDWAN_LIMITS.wanLinks.min)
          .max(SDWAN_LIMITS.wanLinks.max)
          .optional()
          .describe('Transport of each branch WAN circuit, in port order.'),
        branchHa: z.boolean().optional(),
        branchLan: z.enum(BRANCH_LAN).optional(),
        interRegionHubMesh: z.boolean().optional(),
        overlayName: displayString(32)
          .optional()
          .describe('EdgeConnect Business Intent Overlay name.'),
        cloudHub: z
          .enum(CLOUD_HUBS)
          .optional()
          .describe(
            'Add a cloud hub per region: the vendor virtual edge (EC-V / vSRX), Internet-only, BGP-peered with the provider router (AWS TGW Connect, Azure vWAN, GCP NCC + Cloud Router).',
          ),
        mapBackdrop: z
          .boolean()
          .optional()
          .describe(
            "Draw each region's map (Natural Earth countries, faint borders) behind its zone, matched by region name: North America, LATAM, AMER, Europe, Africa, EMEA, APAC (and aliases such as NA, APJ, Middle East); other names get none.",
          ),
        sse: z
          .enum(SSE_MODES)
          .optional()
          .describe(
            'SSE on-ramp: "branch" = IPsec from each branch edge to the region SSE PoP (local breakout); "hub" = from the data-center hubs (backhaul). Drawn on an "sse" layer.',
          ),
        title: displayString(TEXT_LIMITS.title).optional(),
      },
      handler: (a) => {
        const { doc, stats, intent } = generateSdwan(
          a as unknown as Parameters<typeof generateSdwan>[0],
        );
        const { id } = store.import(doc);
        return { id, title: doc.title, stats, intent };
      },
    },
    {
      name: 'get_topology',
      description:
        'Return the document JSON for a topology (the canonical, portable contract). The full document can be large: pass summary:true for a compact overview (page names + element counts), pageIndex to fetch a single page, or sources:true for just the source-carrying elements ({id, kind, source, label}) per page — the cheap input for an importer’s absent-at-source diff. Prefer those unless the whole document is really needed.',
      inputShape: {
        topologyId,
        summary: z
          .boolean()
          .optional()
          .describe('Compact overview instead of the full document.'),
        pageIndex: z
          .number()
          .int()
          .optional()
          .describe('Return only this page (with document title/page count).'),
        sources: z
          .boolean()
          .optional()
          .describe(
            'List only elements that carry a source ref (id, kind, source, label) per page — no geometry, no unsourced elements.',
          ),
        system: z
          .string()
          .max(120)
          .optional()
          .describe('With sources:true, restrict to this source.system.'),
      },
      handler: (a) => topologyView(store.get(String(a.topologyId)), a),
    },
    {
      name: 'import_topology',
      description:
        'Load a topology from document JSON (a string or object). Returns the new id. ' +
        "Also accepts a legacy Topology Studio save (the older sibling app's format), " +
        'a draw.io / diagrams.net file (.drawio XML, plain or compressed — pages, layers, ' +
        'containers→zones, shapes→typed nodes, edges with waypoints, shape data→metadata; ' +
        'geometry kept), a Mermaid flowchart (flowchart/graph text — nodes, edges, labels, ' +
        'subgraphs→zones, auto-laid-out), or CSV data ([nodes]/[links] sections or a bare ' +
        'from,to edge list), reporting any lossy-conversion warnings.',
      inputShape: {
        json: z
          .union([z.string(), z.record(z.string(), z.unknown())])
          .describe(
            'Document JSON as a string or object; or draw.io XML / Mermaid / CSV text (string).',
          ),
        title: displayString(TEXT_LIMITS.title).optional(),
        format: z
          .enum([
            'auto',
            'topology-dojo',
            'legacy-studio',
            'drawio',
            'mermaid',
            'csv',
          ])
          .optional()
          .describe(
            '"auto" (default) sniffs the input: legacy Topology Studio saves, Mermaid ' +
              'flowcharts, draw.io files and CSV are detected and converted, otherwise imports natively; ' +
              '"topology-dojo" requires the native document shape; "legacy-studio", "drawio", ' +
              '"mermaid", and "csv" force that converter, failing with a typed error ' +
              'when the input does not match.',
          ),
      },
      handler: (a) => {
        const format = (a.format as string | undefined) ?? 'auto';
        const title = a.title ? String(a.title) : undefined;

        /** The first warnings, and how many more there are. */
        const shown = (warnings: string[]) => ({
          warnings: warnings.slice(0, 20),
          ...(warnings.length > 20
            ? { warningsTruncated: warnings.length - 20 }
            : {}),
        });
        /** Load a native document, saying what of it was left out. */
        const importNative = () => {
          const lost: string[] = [];
          const { id, document } = store.import(a.json, title, lost);
          return {
            id,
            title: document.title,
            pages: document.pages.length,
            ...(lost.length ? shown(lost) : {}),
          };
        };

        if (format === 'topology-dojo') return importNative();

        // Text-based formats (Mermaid / CSV): forced, or sniffed on 'auto'
        // when the string isn't JSON.
        const asText = typeof a.json === 'string' ? a.json : null;
        const textFormat =
          format === 'mermaid' || format === 'csv' || format === 'drawio'
            ? format
            : format === 'auto' && asText !== null
              ? detectDrawio(asText)
                ? 'drawio'
                : detectMermaid(asText)
                  ? 'mermaid'
                  : detectCsv(asText)
                    ? 'csv'
                    : null
              : null;
        if (textFormat) {
          if (asText === null)
            throw new Error(`format "${textFormat}" needs a string input`);
          const result =
            textFormat === 'mermaid'
              ? convertMermaid(asText, title)
              : textFormat === 'drawio'
                ? convertDrawio(asText, title)
                : convertCsv(asText, title);
          if (!result.ok || !result.document)
            throw new Error(`${textFormat} import failed: ${result.error}`);
          const { id, document } = store.import(
            result.document as unknown as Record<string, unknown>,
            title,
          );
          return {
            id,
            title: document.title,
            pages: document.pages.length,
            converted: { from: textFormat, warnings: result.warnings },
          };
        }

        // 'auto' and 'legacy-studio' both need the parsed JSON to sniff or convert.
        let parsedJson: unknown = a.json;
        if (typeof a.json === 'string') {
          try {
            parsedJson = JSON.parse(a.json);
          } catch {
            throw new Error(
              'invalid topology document JSON — could not parse as JSON',
            );
          }
        }

        const isLegacy =
          format === 'legacy-studio' || detectLegacyStudio(parsedJson);
        if (!isLegacy) return importNative();

        const result = convertLegacyStudio(parsedJson);
        if (!result.ok) {
          throw new Error(
            `legacy Topology Studio conversion failed: ${result.error.message}`,
          );
        }
        const { id, document } = store.importDocument(result.document, title);
        return {
          id,
          title: document.title,
          pages: document.pages.length,
          format: 'legacy-studio',
          ...shown(result.warnings),
        };
      },
    },
    {
      name: 'delete_topology',
      description: 'Remove a topology from the server.',
      inputShape: { topologyId },
      handler: (a) => ({ removed: store.remove(String(a.topologyId)) }),
    },
    {
      name: 'add_page',
      description:
        'Append a new (empty) page/frame to a topology. Returns its 0-based index. duration/transition control flipbook playback (see export_flipbook).',
      inputShape: {
        topologyId,
        name: displayString(TEXT_LIMITS.name).optional(),
        viewBox: z.string().optional(),
        duration: z
          .number()
          .optional()
          .describe('Playback hold time in ms (players default to 2000).'),
        transition: z.enum(['cut', 'fade']).optional(),
      },
      handler: (a) => {
        const doc = store.get(String(a.topologyId));
        if (a.viewBox !== undefined && !isValidViewBox(String(a.viewBox)))
          throw new Error(
            `viewBox must be "minX minY width height" with a positive width and height (got "${String(a.viewBox)}")`,
          );
        const page = addPage(doc, {
          name: a.name ? String(a.name) : undefined,
          viewBox: a.viewBox ? String(a.viewBox) : undefined,
          ...(a.duration !== undefined ? { duration: Number(a.duration) } : {}),
          ...(a.transition !== undefined
            ? { transition: a.transition as 'cut' | 'fade' }
            : {}),
        });
        return { pageIndex: doc.pages.length - 1, page };
      },
    },
    {
      name: 'set_document_title',
      description: 'Rename a topology document.',
      inputShape: { topologyId, title: displayString(TEXT_LIMITS.title) },
      handler: (a) => {
        const doc = store.get(String(a.topologyId));
        doc.title = String(a.title);
        return { id: String(a.topologyId), title: doc.title };
      },
    },
    {
      name: 'set_page_properties',
      description:
        'Update an existing page’s name, viewBox (the canvas extent "minX minY width height"), playback timing (duration ms / transition) for flipbook playback, lineJumps (draw a hop where standard line links cross links drawn earlier: "arc", "gap", or "none" to clear), and/or linkAttach (the link anchor box, ON for new pages as {distribute:true}: links attach to the node’s hit box padded by `pad` and extended past the label, so a link no longer runs through the label text; `distribute` spreads a side’s endpoints into even slots; "none" = classic attachment at the icon edge; a node’s own linkAttach merges over it), and/or portLabels ("pill" draws each endpoint label as a dark pill ON the node edge at the attach point, rotated to the side — the wiring-sheet convention; pair it with linkAttach {distribute:true}; "chip" restores the classic glass chip beside the wire; a node’s own portLabels overrides it), and/or frame storytelling: caption (a one-line narration shown during playback and under exports; "" clears) and emphasis (node / link ids to spotlight — everything else on the frame dims; [] clears).',
      inputShape: {
        topologyId,
        pageIndex,
        name: displayString(TEXT_LIMITS.name).optional(),
        viewBox: z.string().optional(),
        duration: z
          .number()
          .optional()
          .describe('Playback hold time in ms (players default to 2000).'),
        transition: z.enum(['cut', 'fade']).optional(),
        lineJumps: z
          .enum(['none', 'arc', 'gap'])
          .optional()
          .describe(
            'Crossing hops for standard line links ("none" clears the setting).',
          ),
        linkAttach: z
          .union([
            z.literal('none'),
            z.object({
              pad: z
                .number()
                .min(0)
                .max(200)
                .optional()
                .describe('Box padding in px (default 6).'),
              distribute: z
                .boolean()
                .optional()
                .describe(
                  'Spread every endpoint on a node side into evenly spaced slots.',
                ),
            }),
          ])
          .optional()
          .describe(
            'Link anchor box for the page (new pages start {distribute:true}; "none" = classic attachment).',
          ),
        portLabels: z
          .enum(['chip', 'pill'])
          .optional()
          .describe(
            'Endpoint label mode: "pill" (on the node edge, wiring-sheet style) or "chip" (classic, the default).',
          ),
        view: z
          .enum(['logical', 'wiresheet'])
          .optional()
          .describe(
            '"wiresheet" draws hardware-bound nodes as their real panels with cables at the true ports (server renders: render_svg, exports, view_topology); "logical" (default) draws symbols.',
          ),
        panelScale: z
          .number()
          .min(PANEL_SCALE_MIN)
          .max(PANEL_SCALE_MAX)
          .nullable()
          .optional()
          .describe(
            'Wire-sheet scale 1:k (k = 2 draws panels at half size on the sheet); null = auto.',
          ),
        caption: displayString(TEXT_LIMITS.caption, { multiline: true })
          .optional()
          .describe(
            'One-line frame narration (playback + export subtitle); "" clears.',
          ),
        emphasis: z
          .array(z.string())
          .max(500)
          .optional()
          .describe(
            'Node / link ids spotlighted on this frame (the rest dims); [] clears.',
          ),
      },
      handler: (a) => {
        if (a.viewBox !== undefined && !isValidViewBox(String(a.viewBox)))
          throw new Error(
            `viewBox must be "minX minY width height" with a positive width and height (got "${String(a.viewBox)}")`,
          );
        const page = store.page(
          String(a.topologyId),
          a.pageIndex as number | undefined,
        );
        if (a.name !== undefined) page.name = String(a.name);
        if (a.viewBox !== undefined) page.viewBox = String(a.viewBox);
        if (a.duration !== undefined) page.duration = Number(a.duration);
        if (a.transition !== undefined)
          page.transition = a.transition as 'cut' | 'fade';
        if (a.lineJumps !== undefined) {
          if (a.lineJumps === 'none') delete page.lineJumps;
          else page.lineJumps = a.lineJumps as 'arc' | 'gap';
        }
        if (a.linkAttach !== undefined) {
          if (a.linkAttach === 'none') delete page.linkAttach;
          else {
            const la = a.linkAttach as LinkAttachOptions;
            page.linkAttach = {
              ...(la.pad !== undefined ? { pad: la.pad } : {}),
              ...(la.distribute !== undefined
                ? { distribute: la.distribute }
                : {}),
            };
          }
        }
        if (a.portLabels !== undefined) {
          if (a.portLabels === 'chip') delete page.portLabels;
          else page.portLabels = 'pill';
        }
        if (a.view !== undefined) {
          if (a.view === 'logical') delete page.view;
          else page.view = 'wiresheet';
        }
        if (a.panelScale !== undefined) {
          if (a.panelScale === null) delete page.panelScale;
          else page.panelScale = Number(a.panelScale);
        }
        if (a.caption !== undefined) {
          const caption = String(a.caption);
          if (caption) page.caption = caption;
          else delete page.caption;
        }
        if (a.emphasis !== undefined) {
          const ids = [...new Set(a.emphasis as string[])];
          const known = new Set([
            ...page.nodes.map((n) => n.id),
            ...page.links.map((l) => l.id),
          ]);
          const unknown = ids.filter((id) => !known.has(id));
          if (unknown.length)
            throw new Error(
              `emphasis names ids that are not nodes or links on this page: ${unknown.slice(0, 10).join(', ')}`,
            );
          if (ids.length) page.emphasis = ids;
          else delete page.emphasis;
        }
        return {
          name: page.name,
          viewBox: page.viewBox,
          ...(page.duration !== undefined ? { duration: page.duration } : {}),
          ...(page.transition !== undefined
            ? { transition: page.transition }
            : {}),
          ...(page.lineJumps !== undefined
            ? { lineJumps: page.lineJumps }
            : {}),
          ...(page.linkAttach !== undefined
            ? { linkAttach: page.linkAttach }
            : {}),
          ...(page.portLabels !== undefined
            ? { portLabels: page.portLabels }
            : {}),
          ...(page.view !== undefined ? { view: page.view } : {}),
          ...(page.panelScale !== undefined
            ? { panelScale: page.panelScale }
            : {}),
          ...(page.caption !== undefined ? { caption: page.caption } : {}),
          ...(page.emphasis !== undefined ? { emphasis: page.emphasis } : {}),
        };
      },
    },
    {
      name: 'set_legend',
      description:
        'Toggle and place the document’s auto-generated legend / key — a panel of the node + link symbols actually in use, drawn on the canvas and in exports. Built live from the elements present, so it stays in sync.',
      inputShape: {
        topologyId,
        show: z.boolean().describe('Draw the legend (false hides it).'),
        position: z
          .enum(['tl', 'tr', 'bl', 'br'])
          .optional()
          .describe('Corner: tl / tr / bl / br (default tl).'),
        columns: z
          .number()
          .int()
          .min(1)
          .max(8)
          .optional()
          .describe(
            'Lay the rows out across this many columns (row-major, like a sheet’s Key strip). Default 1.',
          ),
        title: displayString(TEXT_LIMITS.name)
          .optional()
          .describe('Header strip text (e.g. "Key"). Empty string clears it.'),
      },
      handler: (a) => {
        const doc = store.get(String(a.topologyId));
        const prev = doc.legend ?? {};
        const columns =
          a.columns !== undefined ? Number(a.columns) : prev.columns;
        const title =
          a.title !== undefined ? String(a.title).trim() : prev.title;
        doc.legend = {
          show: Boolean(a.show),
          ...(a.position !== undefined
            ? { position: a.position as 'tl' | 'tr' | 'bl' | 'br' }
            : prev.position
              ? { position: prev.position }
              : {}),
          ...(columns !== undefined && columns > 1 ? { columns } : {}),
          ...(title ? { title } : {}),
        };
        return { legend: doc.legend };
      },
    },
    {
      name: 'set_sheet',
      description:
        'Turn the document into a DRAWING SHEET: a standard paper size (sets every page’s viewBox at 96 dpi unless size is "custom"), a border, the document title centred at the top, and a bottom-right title block (subtitle, label/value fields such as Drawn by / Revision / Date / Size, an https logo). Drawn on the canvas and in every export, like the legend; the legend keeps inside the border (set_legend position "bl" + columns reads as the sheet’s Key). Pass clear:true to remove the sheet.',
      inputShape: {
        topologyId,
        size: z
          .enum(['custom', ...SHEET_SIZE_IDS])
          .optional()
          .describe(
            'Paper size (ansi-a … ansi-e, a4 … a1) or "custom" to keep page viewBoxes.',
          ),
        orientation: z.enum(SHEET_ORIENTATIONS).optional(),
        border: z
          .boolean()
          .optional()
          .describe('Draw the border (default true).'),
        title: z
          .boolean()
          .optional()
          .describe('Draw the document title at the top (default true).'),
        subtitle: displayString(TEXT_LIMITS.name)
          .optional()
          .describe('Title-block second line (e.g. the sheet name).'),
        fields: z
          .array(
            z.object({
              label: displayString(TEXT_LIMITS.name),
              value: displayString(TEXT_LIMITS.name),
            }),
          )
          .max(SHEET_MAX_FIELDS)
          .optional()
          .describe(
            'Title-block fields, e.g. [{label:"Drawn by",value:"K. Marshall"},{label:"Revision",value:"1"}]. Replaces the list.',
          ),
        logoHref: z
          .string()
          .max(TEXT_LIMITS.url)
          .optional()
          .describe(
            'https image drawn at the title block’s right end. Empty string clears it.',
          ),
        titleBlock: z
          .boolean()
          .optional()
          .describe(
            'Draw the title block at all (default true once any block field is set).',
          ),
        clear: z.boolean().optional().describe('Remove the sheet frame.'),
      },
      handler: (a) => {
        const doc = store.get(String(a.topologyId));
        if (a.clear) {
          delete doc.sheet;
          return { sheet: null };
        }
        const prev: SheetConfig = doc.sheet ?? {};
        const next: SheetConfig = { ...prev };
        if (a.size !== undefined) next.size = a.size as SheetConfig['size'];
        if (a.orientation !== undefined)
          next.orientation = a.orientation as SheetConfig['orientation'];
        if (a.border !== undefined) {
          if (a.border) delete next.border;
          else next.border = false;
        }
        if (a.title !== undefined) {
          if (a.title) delete next.title;
          else next.title = false;
        }
        const tb = { ...(prev.titleBlock ?? {}) };
        let touched = false;
        if (a.subtitle !== undefined) {
          touched = true;
          if (String(a.subtitle).trim()) tb.subtitle = String(a.subtitle);
          else delete tb.subtitle;
        }
        if (a.fields !== undefined) {
          touched = true;
          const fields = (a.fields as { label: string; value: string }[]).map(
            (f) => ({ label: String(f.label), value: String(f.value) }),
          );
          if (fields.length) tb.fields = fields;
          else delete tb.fields;
        }
        if (a.logoHref !== undefined) {
          touched = true;
          const href = String(a.logoHref).trim();
          if (!href) delete tb.logoHref;
          else if (!/^https:\/\//i.test(href))
            throw new Error('logoHref must be an https:// URL');
          else tb.logoHref = href;
        }
        if (a.titleBlock !== undefined) {
          touched = true;
          if (a.titleBlock) delete tb.show;
          else tb.show = false;
        }
        if (touched || prev.titleBlock) next.titleBlock = tb;
        doc.sheet = next;
        const vb = sheetViewBox(next.size, next.orientation);
        if (vb) for (const p of doc.pages) p.viewBox = vb;
        return { sheet: doc.sheet, ...(vb ? { viewBox: vb } : {}) };
      },
    },
    {
      name: 'define_link_style',
      description:
        'Declare (or update, by id) a document LINK STYLE — a wire class such as "100GBASE-DA (DAC)" with a colour (and optional stroke width / dash). Links opt in with `style: <id>` (add_link / edit_topology); an explicit link color wins over its style. The legend (set_legend) draws one line sample per style in use — the drawing sheet’s Key. Pass `preset: "ethernet-media"` to load the eleven Ethernet media classes (10G/25G/40G/50G/100G × DAC/SR/LR, NBASE-T) at once instead of inventing colours.',
      inputShape: {
        topologyId,
        styleId: z
          .string()
          .max(64)
          .optional()
          .describe(
            'Style id (re-use an id to update). Required unless preset is set.',
          ),
        label: displayString(TEXT_LIMITS.name)
          .optional()
          .describe('Key row text (falls back to the id).'),
        color: z
          .string()
          .regex(HEX)
          .optional()
          .describe('#rgb / #rrggbb colour. Required unless preset is set.'),
        width: z
          .number()
          .min(LINK_STYLE_WIDTH_RANGE[0])
          .max(LINK_STYLE_WIDTH_RANGE[1])
          .optional()
          .describe('Stroke width in px (default: the link type’s own).'),
        dash: z
          .enum(LINK_STYLE_DASHES)
          .optional()
          .describe('solid (default) / dashed / dotted.'),
        preset: z
          .enum(['ethernet-media'])
          .optional()
          .describe('Load a named starter set of styles (all entries, by id).'),
        remove: z
          .boolean()
          .optional()
          .describe('Remove the style named by styleId instead.'),
      },
      handler: (a) => {
        const doc = store.get(String(a.topologyId));
        if (a.preset) {
          for (const def of LINK_STYLE_PRESETS[String(a.preset)] ?? [])
            defineLinkStyle(doc, def);
          return { linkStyles: doc.linkStyles };
        }
        const id = a.styleId !== undefined ? String(a.styleId) : '';
        if (!id) throw new Error('styleId is required (or pass preset)');
        if (a.remove) {
          doc.linkStyles = (doc.linkStyles ?? []).filter((s) => s.id !== id);
          if (!doc.linkStyles.length) delete doc.linkStyles;
          return { linkStyles: doc.linkStyles ?? [] };
        }
        const prev = doc.linkStyles?.find((s) => s.id === id);
        const color =
          a.color !== undefined ? String(a.color).toLowerCase() : prev?.color;
        if (!color) throw new Error('color is required for a new style');
        defineLinkStyle(doc, {
          id,
          color,
          ...(a.label !== undefined
            ? { label: String(a.label) }
            : prev?.label !== undefined
              ? { label: prev.label }
              : {}),
          ...(a.width !== undefined
            ? { width: Number(a.width) }
            : prev?.width !== undefined
              ? { width: prev.width }
              : {}),
          ...(a.dash !== undefined
            ? { dash: a.dash as (typeof LINK_STYLE_DASHES)[number] }
            : prev?.dash !== undefined
              ? { dash: prev.dash }
              : {}),
        });
        return { linkStyles: doc.linkStyles };
      },
    },
    {
      name: 'set_palette',
      description:
        'Set the document brand palette — recolours the canvas accents (the engine green → accent, blue → secondary) and the app chrome, so generated topologies match a brand. Colours are #rgb / #rrggbb hex. Omit accent (or pass clear:true) to remove the palette and restore the default colours.',
      inputShape: {
        topologyId,
        accent: z
          .string()
          .regex(HEX)
          .optional()
          .describe('Primary brand colour (remaps the engine green).'),
        secondary: z
          .string()
          .regex(HEX)
          .optional()
          .describe('Secondary brand colour (remaps the engine blue).'),
        chrome: z
          .string()
          .regex(HEX)
          .optional()
          .describe('App-chrome accent override (defaults to accent).'),
        name: displayString(TEXT_LIMITS.name)
          .optional()
          .describe('Label for the palette.'),
        clear: z
          .boolean()
          .optional()
          .describe('Remove the palette and restore default colours.'),
      },
      handler: (a) => {
        const doc = store.get(String(a.topologyId));
        if (a.clear || a.accent === undefined) {
          delete doc.palette;
          return { palette: null };
        }
        doc.palette = {
          id: 'custom',
          accent: String(a.accent).toLowerCase(),
          ...(a.secondary !== undefined
            ? { secondary: String(a.secondary).toLowerCase() }
            : {}),
          ...(a.chrome !== undefined
            ? { chrome: String(a.chrome).toLowerCase() }
            : {}),
          ...(a.name !== undefined ? { name: String(a.name) } : {}),
        };
        return { palette: doc.palette };
      },
    },
    {
      name: 'add_node',
      description:
        'Add a node to a page. `type` must be a known node type (see describe_capabilities). Extra per-type fields go in `extra`.',
      inputShape: {
        topologyId,
        pageIndex,
        type: z.string(),
        x: z.number(),
        y: z.number(),
        label: displayString(TEXT_LIMITS.label).optional(),
        sublabel: displayString(TEXT_LIMITS.sublabel).optional(),
        labelWidth: z
          .number()
          .optional()
          .describe(
            'Wrap width (px) of the label block: the label and the sublabel each wrap to 2 lines at this width (absent: 24 and ~26 characters). Clamped to 40–600.',
          ),
        color: z.string().optional(),
        nodeId: z.string().optional().describe('Explicit id (else generated).'),
        meta: metaShape,
        layer: layerArg,
        tier: z
          .string()
          .max(64)
          .optional()
          .describe(
            'Tier id this node sits in (declare tiers with define_tier; the "tiered" layout rows nodes by it).',
          ),
        extra,
      },
      handler: (a) =>
        addNode(
          store.page(String(a.topologyId), a.pageIndex as number | undefined),
          {
            id: a.nodeId as string | undefined,
            type: String(a.type),
            x: Number(a.x),
            y: Number(a.y),
            ...(a.label !== undefined ? { label: String(a.label) } : {}),
            ...(a.sublabel !== undefined
              ? { sublabel: String(a.sublabel) }
              : {}),
            ...(a.labelWidth !== undefined
              ? { labelWidth: Number(a.labelWidth) }
              : {}),
            ...(a.color !== undefined ? { color: String(a.color) } : {}),
            ...(a.meta !== undefined ? { meta: a.meta as MetaMap } : {}),
            ...(a.layer !== undefined ? { layer: String(a.layer) } : {}),
            ...(a.tier !== undefined ? { tier: String(a.tier) } : {}),
            ...((a.extra as Record<string, unknown>) ?? {}),
          },
        ),
    },
    {
      name: 'set_port_table',
      description:
        'Draw (or remove) a DERIVED PORT TABLE beside one or more nodes — the cabling work order `Port | LAG | PHY | Peer|Port`, built live from the links touching each node (endpoint labels, fromBundle/toBundle, the link style’s Key label or bandwidth, the far node + port), sorted naturally. Tables sit in the page margin (`side` "w" / "e", default the nearer side), stacked so they never overlap, inside the sheet border and clear of the legend / title block. layout_topology "tiered" reserves the margin they need; validate_topology warns when one runs off the page.',
      inputShape: {
        topologyId,
        pageIndex,
        nodeIds: z.array(z.string()).min(1).max(200),
        show: z.boolean().optional().describe('Default true; false removes.'),
        side: z
          .enum(['w', 'e'])
          .optional()
          .describe('Margin the table sits in (default: the nearer side).'),
      },
      handler: (a) => {
        const page = store.page(
          String(a.topologyId),
          a.pageIndex as number | undefined,
        );
        const ids = a.nodeIds as string[];
        const out: string[] = [];
        for (const id of ids) {
          const node = page.nodes.find((n) => n.id === id);
          if (!node) throw new Error(`unknown node "${id}"`);
          if (a.show === false) delete node.portTable;
          else
            node.portTable = {
              ...(a.side !== undefined ? { side: a.side as 'w' | 'e' } : {}),
            };
          out.push(id);
        }
        return { nodeIds: out, show: a.show !== false };
      },
    },
    {
      name: 'set_node_metadata',
      description:
        'Attach free-form key/value metadata to a node — serials, software versions, hostnames, site/cluster names, etc. (string/number/boolean values). By default replaces the node’s metadata; pass merge:true to merge into the existing map.',
      inputShape: {
        topologyId,
        pageIndex,
        nodeId: z.string(),
        meta: z
          .record(z.string().max(TEXT_LIMITS.label), metaValue)
          .describe('Key/value metadata.'),
        merge: z
          .boolean()
          .optional()
          .describe('Merge into existing metadata instead of replacing.'),
      },
      handler: (a) => {
        const page = store.page(
          String(a.topologyId),
          a.pageIndex as number | undefined,
        );
        const node = page.nodes.find((n) => n.id === String(a.nodeId));
        if (!node) throw new Error(`unknown node "${String(a.nodeId)}"`);
        const incoming = a.meta as MetaMap;
        node.meta = a.merge ? { ...(node.meta ?? {}), ...incoming } : incoming;
        return { id: node.id, meta: node.meta };
      },
    },
    {
      name: 'add_link',
      description:
        'Connect two endpoints (node or anchor ids) with a link. `type` must be a known link type.',
      inputShape: {
        topologyId,
        pageIndex,
        type: z.string(),
        from: z.string(),
        to: z.string(),
        label: displayString(TEXT_LIMITS.label).optional(),
        color: z.string().optional(),
        style: z
          .string()
          .max(64)
          .optional()
          .describe(
            'Wire class: the id of a document link style (define_link_style). An explicit color wins over it.',
          ),
        fromLabel: displayString(TEXT_LIMITS.label)
          .optional()
          .describe(
            'Port / interface name at the `from` end (e.g. "xe-0/0/8").',
          ),
        toLabel: displayString(TEXT_LIMITS.label)
          .optional()
          .describe('Port / interface name at the `to` end.'),
        fromBundle: displayString(TEXT_LIMITS.label)
          .optional()
          .describe(
            'LAG / ECMP bundle name at the `from` end (e.g. "ae0"; per end, since a LAG is a per-device object). Kinds via define_bundle; undeclared = LAG.',
          ),
        toBundle: displayString(TEXT_LIMITS.label)
          .optional()
          .describe('LAG / ECMP bundle name at the `to` end.'),
        fromInterface: displayString(TEXT_LIMITS.label)
          .optional()
          .describe(
            'Hardware interface at the `from` end, in the bound model’s OS naming (e.g. "1/1/49"); checked against the hardware catalog when the node has `hw`. Drawn as the port label when fromLabel is empty.',
          ),
        toInterface: displayString(TEXT_LIMITS.label)
          .optional()
          .describe('Hardware interface at the `to` end.'),
        fromOptic: displayString(TEXT_LIMITS.label)
          .optional()
          .describe(
            'Optic in a cage port at the `from` end (an optics-table type, e.g. "10GBASE-SR").',
          ),
        toOptic: displayString(TEXT_LIMITS.label)
          .optional()
          .describe('Optic at the `to` end.'),
        labelScale: z
          .number()
          .optional()
          .describe(
            'Per-link label size multiplier (1 = default; clamped to 0.25–4).',
          ),
        labelWidth: z
          .number()
          .optional()
          .describe(
            'Wrap width (px) of the centre label; absent = auto-wrap at ~26 characters. Clamped to 40–600.',
          ),
        lineStyle: z.enum(['straight', 'orthogonal', 'curved']).optional(),
        flowSpeed: z
          .number()
          .optional()
          .describe('Animated-flow particle speed in seconds.'),
        flowParticles: z
          .number()
          .optional()
          .describe('Animated-flow particle count (1–32).'),
        reverseFlow: z
          .boolean()
          .optional()
          .describe('Reverse the flow direction.'),
        linkId: z.string().optional(),
        layer: layerArg,
        extra,
      },
      handler: (a) =>
        addLink(
          store.page(String(a.topologyId), a.pageIndex as number | undefined),
          {
            id: a.linkId as string | undefined,
            type: String(a.type),
            from: String(a.from),
            to: String(a.to),
            ...(a.label !== undefined ? { label: String(a.label) } : {}),
            ...(a.color !== undefined ? { color: String(a.color) } : {}),
            ...(a.style !== undefined ? { style: String(a.style) } : {}),
            ...(a.fromLabel !== undefined
              ? { fromLabel: String(a.fromLabel) }
              : {}),
            ...(a.toLabel !== undefined ? { toLabel: String(a.toLabel) } : {}),
            ...(a.fromBundle !== undefined
              ? { fromBundle: String(a.fromBundle) }
              : {}),
            ...(a.toBundle !== undefined
              ? { toBundle: String(a.toBundle) }
              : {}),
            ...(a.fromInterface !== undefined
              ? { fromInterface: String(a.fromInterface) }
              : {}),
            ...(a.toInterface !== undefined
              ? { toInterface: String(a.toInterface) }
              : {}),
            ...(a.fromOptic !== undefined
              ? { fromOptic: String(a.fromOptic) }
              : {}),
            ...(a.toOptic !== undefined ? { toOptic: String(a.toOptic) } : {}),
            ...(a.labelScale !== undefined
              ? { labelScale: Number(a.labelScale) }
              : {}),
            ...(a.labelWidth !== undefined
              ? { labelWidth: Number(a.labelWidth) }
              : {}),
            ...(a.lineStyle !== undefined
              ? { lineStyle: a.lineStyle as 'orthogonal' | 'curved' }
              : {}),
            ...(a.flowSpeed !== undefined
              ? { flowSpeed: Number(a.flowSpeed) }
              : {}),
            ...(a.flowParticles !== undefined
              ? { flowParticles: Number(a.flowParticles) }
              : {}),
            ...(a.reverseFlow !== undefined
              ? { reverseFlow: Boolean(a.reverseFlow) }
              : {}),
            ...(a.layer !== undefined ? { layer: String(a.layer) } : {}),
            ...((a.extra as Record<string, unknown>) ?? {}),
          },
        ),
    },
    {
      name: 'add_anchor',
      description:
        'Add a free-floating anchor point usable as a link endpoint or flow-path waypoint.',
      inputShape: {
        topologyId,
        pageIndex,
        x: z.number(),
        y: z.number(),
        anchorId: z.string().optional(),
      },
      handler: (a) =>
        addAnchor(
          store.page(String(a.topologyId), a.pageIndex as number | undefined),
          Number(a.x),
          Number(a.y),
          a.anchorId as string | undefined,
        ),
    },
    {
      name: 'add_zone',
      description:
        'Group member nodes into a labeled region (auto-sized around the members).',
      inputShape: {
        topologyId,
        pageIndex,
        nodes: z.array(z.string()).describe('Member node ids.'),
        label: displayString(TEXT_LIMITS.label).optional(),
        sublabel: displayString(TEXT_LIMITS.sublabel).optional(),
        description: displayString(TEXT_LIMITS.description, {
          multiline: true,
        }).optional(),
        color: z.string().optional(),
        borderStyle: z.enum(BORDER).optional(),
        padding: z.number().optional(),
        labelAlign: z.enum(['left', 'center', 'right']).optional(),
        parentZone: z.string().optional(),
        zoneId: z.string().optional(),
        layer: layerArg,
      },
      handler: (a) =>
        addZone(
          store.page(String(a.topologyId), a.pageIndex as number | undefined),
          {
            id: a.zoneId as string | undefined,
            nodes: (a.nodes as string[]) ?? [],
            ...(a.label !== undefined ? { label: String(a.label) } : {}),
            ...(a.sublabel !== undefined
              ? { sublabel: String(a.sublabel) }
              : {}),
            ...(a.description !== undefined
              ? { description: String(a.description) }
              : {}),
            ...(a.color !== undefined ? { color: String(a.color) } : {}),
            ...(a.borderStyle !== undefined
              ? { borderStyle: a.borderStyle as (typeof BORDER)[number] }
              : {}),
            ...(a.padding !== undefined ? { padding: Number(a.padding) } : {}),
            ...(a.labelAlign !== undefined
              ? { labelAlign: a.labelAlign as 'left' | 'center' | 'right' }
              : {}),
            ...(a.parentZone !== undefined
              ? { parentZone: String(a.parentZone) }
              : {}),
            ...(a.layer !== undefined ? { layer: String(a.layer) } : {}),
          },
        ),
    },
    {
      name: 'add_flow_path',
      description:
        'Add an animated overlay route threaded through an ordered list of node/anchor ids (≥2 waypoints). Each hop rides the drawn link between its two waypoints (curves, bus waypoints, orthogonal routes, ports); a pair with no connecting link gets a straight centre→centre hop. Set followLinks:false for plain straight segments throughout, threading anchors placed along the route into waypoints if it must still approximate one.',
      inputShape: {
        topologyId,
        pageIndex,
        waypoints: z.array(z.string()).describe('Ordered node/anchor ids.'),
        followLinks: z
          .boolean()
          .optional()
          .describe(
            'Ride the drawn link between consecutive waypoints (default true); false draws straight centre→centre segments.',
          ),
        label: displayString(TEXT_LIMITS.label).optional(),
        labelWidth: z
          .number()
          .optional()
          .describe(
            'Wrap width (px) of the label; absent = auto-wrap at ~26 characters. Clamped to 40–600.',
          ),
        labelOffset: z
          .object({ x: z.number(), y: z.number() })
          .optional()
          .describe(
            'Doc-space {x,y} shift of the label from its auto position on the longest drawn segment (same as a link labelOffset).',
          ),
        color: z.string().optional(),
        animation: z.enum(ANIMATION).optional(),
        speed: z.union([z.number(), z.enum(SPEED)]).optional(),
        direction: z.enum(DIRECTION).optional(),
        width: z.number().optional(),
        opacity: z.number().optional(),
        flowPathId: z.string().optional(),
        layer: layerArg,
      },
      handler: (a) =>
        addFlowPath(
          store.page(String(a.topologyId), a.pageIndex as number | undefined),
          {
            id: a.flowPathId as string | undefined,
            waypoints: (a.waypoints as string[]) ?? [],
            ...(a.followLinks !== undefined
              ? { followLinks: Boolean(a.followLinks) }
              : {}),
            ...(a.label !== undefined ? { label: String(a.label) } : {}),
            ...(a.labelWidth !== undefined
              ? { labelWidth: Number(a.labelWidth) }
              : {}),
            ...(a.labelOffset !== undefined
              ? { labelOffset: a.labelOffset as { x: number; y: number } }
              : {}),
            ...(a.color !== undefined ? { color: String(a.color) } : {}),
            ...(a.animation !== undefined
              ? { animation: a.animation as (typeof ANIMATION)[number] }
              : {}),
            ...(a.speed !== undefined
              ? { speed: a.speed as number | (typeof SPEED)[number] }
              : {}),
            ...(a.direction !== undefined
              ? { direction: a.direction as (typeof DIRECTION)[number] }
              : {}),
            ...(a.width !== undefined ? { width: Number(a.width) } : {}),
            ...(a.opacity !== undefined ? { opacity: Number(a.opacity) } : {}),
            ...(a.layer !== undefined ? { layer: String(a.layer) } : {}),
          },
        ),
    },
    {
      name: 'add_policy_marker',
      description:
        'Pin a badge to a node — an enforcement action (inspect/allow/deny/encrypt/…), a host OS (windows/macos/linux/ios/android/chromeos), or SSE posture (agent/agentless). `icon` overrides the default glyph.',
      inputShape: {
        topologyId,
        pageIndex,
        nodeId: z.string(),
        type: z.enum(MARKER),
        label: displayString(TEXT_LIMITS.label)
          .optional()
          .describe('Rendered under the badge at 8px, up to 2 lines.'),
        labelWidth: z
          .number()
          .optional()
          .describe(
            'Wrap width (px) of the label; absent = auto-wrap at ~26 characters. Clamped to 40–600.',
          ),
        color: z.string().optional(),
        icon: displayString(TEXT_LIMITS.label)
          .optional()
          .describe('Glyph override (default per type).'),
        align: z.enum(ALIGN9).optional(),
        flowPathId: z.string().optional(),
        markerId: z.string().optional(),
        layer: layerArg,
      },
      handler: (a) =>
        addPolicyMarker(
          store.page(String(a.topologyId), a.pageIndex as number | undefined),
          {
            id: a.markerId as string | undefined,
            nodeId: String(a.nodeId),
            type: a.type as (typeof MARKER)[number],
            ...(a.label !== undefined ? { label: String(a.label) } : {}),
            ...(a.labelWidth !== undefined
              ? { labelWidth: Number(a.labelWidth) }
              : {}),
            ...(a.color !== undefined ? { color: String(a.color) } : {}),
            ...(a.icon !== undefined ? { icon: String(a.icon) } : {}),
            ...(a.align !== undefined
              ? { align: a.align as (typeof ALIGN9)[number] }
              : {}),
            ...(a.flowPathId !== undefined
              ? { flowPathId: String(a.flowPathId) }
              : {}),
            ...(a.layer !== undefined ? { layer: String(a.layer) } : {}),
          },
        ),
    },
    {
      name: 'update_element',
      description:
        'Patch an existing element (node, link, anchor, zone, flow path, or policy marker) by its id: merge the given fields, set a field to null to clear it. The id cannot be changed. Field names come from describe_capabilities. This is how a topology is refreshed in place instead of rebuilt.',
      inputShape: {
        topologyId,
        pageIndex,
        elementId: z.string().describe('Id of the element to patch.'),
        set: patchSet.describe('Fields to merge; null clears a field.'),
      },
      handler: (a) =>
        updateElement(
          store.page(String(a.topologyId), a.pageIndex as number | undefined),
          String(a.elementId),
          (a.set as Record<string, unknown>) ?? {},
        ),
    },
    {
      name: 'remove_element',
      description:
        'Remove an element by id. By default dependents are removed or cleaned too (links on a removed endpoint, markers on a removed node, zone memberships, flow-path waypoints — a path left with <2 waypoints is removed). Pass cascade:false to leave dangling references for validate_topology to flag.',
      inputShape: {
        topologyId,
        pageIndex,
        elementId: z.string().describe('Id of the element to remove.'),
        cascade: z
          .boolean()
          .optional()
          .describe('Remove/clean dependents too (default true).'),
      },
      handler: (a) =>
        removeElement(
          store.page(String(a.topologyId), a.pageIndex as number | undefined),
          String(a.elementId),
          a.cascade !== undefined ? { cascade: Boolean(a.cascade) } : {},
        ),
    },
    {
      name: 'upsert_by_source',
      description:
        'Converge an element onto external data by its source identity (system + kind + id, e.g. an orchestrator appliance or tunnel). If an element of that kind already carries the same source, it is patched with `set` and its source ref refreshed; otherwise it is created (set must then include the kind’s required fields, e.g. type/x/y for a node). Returns created (matched vs new) and changed (false when the call was a logical no-op apart from source.fetchedAt), so an importer can count created / updated / unchanged from the results. Re-running never duplicates — the idempotent write for live importers.',
      inputShape: {
        topologyId,
        pageIndex,
        kind: z
          .enum(['node', 'link', 'zone', 'flowPath', 'policyMarker'])
          .describe('Element kind to upsert.'),
        source: z
          .object({
            // Non-empty, like the workspace twin `element.upsert`: an empty
            // component would make every such element "the same source".
            system: z
              .string()
              .min(1)
              .describe('External system, e.g. "edgeconnect".'),
            kind: z
              .string()
              .min(1)
              .describe('Object kind there, e.g. "appliance" | "tunnel".'),
            id: z.string().min(1).describe('The object’s id in that system.'),
            fetchedAt: z
              .string()
              .optional()
              .describe('Freshness timestamp (ISO 8601).'),
          })
          .describe('The external identity to match on.'),
        set: patchSet
          .optional()
          .describe('Fields to apply (see describe_capabilities).'),
      },
      handler: (a) =>
        upsertBySource(
          store.page(String(a.topologyId), a.pageIndex as number | undefined),
          a.kind as SourcedKind,
          a.source as SourceRef,
          (a.set as Record<string, unknown>) ?? {},
        ),
    },
    {
      name: 'define_bundle',
      description:
        'Declare (or update, by name) a BUNDLE name’s kind — "lag" (LACP, the default for any undeclared name), "ecmp" or "icl". Links name a bundle PER END with fromBundle / toBundle (a LAG is a per-device object: "ae0" on each switch of an ESI-LAG). In port-pill mode (set_page_properties portLabels "pill") the pills of one (node, bundle) group get an outline — solid for a LAG, dashed for ECMP — and the legend keys the kinds in use; the derived port tables print the name in their LAG column. Pass remove:true to drop the declaration.',
      inputShape: {
        topologyId,
        bundleId: z.string().max(64).describe('The bundle name (e.g. "ae0").'),
        kind: z
          .enum(BUNDLE_KINDS)
          .optional()
          .describe('lag (default) / ecmp / icl.'),
        label: displayString(TEXT_LIMITS.name)
          .optional()
          .describe('Port-table text (defaults to the name).'),
        lacp: z
          .union([z.boolean(), z.record(z.string().max(64), z.boolean())])
          .optional()
          .describe(
            'LACP on a lag bundle: true / false for every node it spans, or { nodeId: boolean } when one name spans nodes that differ. Checked against the bound model’s bond groups.',
          ),
        remove: z.boolean().optional().describe('Remove the declaration.'),
      },
      handler: (a) => {
        const doc = store.get(String(a.topologyId));
        const id = String(a.bundleId);
        if (a.remove) {
          doc.bundles = (doc.bundles ?? []).filter((b) => b.id !== id);
          if (!doc.bundles.length) delete doc.bundles;
          return { bundles: doc.bundles ?? [] };
        }
        const prev = doc.bundles?.find((b) => b.id === id);
        defineBundle(doc, {
          id,
          ...(a.kind !== undefined
            ? { kind: a.kind as (typeof BUNDLE_KINDS)[number] }
            : prev?.kind !== undefined
              ? { kind: prev.kind }
              : {}),
          ...(a.label !== undefined
            ? { label: String(a.label) }
            : prev?.label !== undefined
              ? { label: prev.label }
              : {}),
          ...(a.lacp !== undefined
            ? { lacp: a.lacp as boolean | Record<string, boolean> }
            : prev?.lacp !== undefined
              ? { lacp: prev.lacp }
              : {}),
        });
        return { bundles: doc.bundles };
      },
    },
    {
      name: 'define_tier',
      description:
        'Declare (or update, by id) a document TIER — a role row of a wiring sheet (gateways / distribution / core). Declaration order is vertical order, top → bottom; pass `before` to insert above an existing tier. Nodes opt in with `tier` (add_node / edit_topology); then layout_topology algorithm "tiered" rows them, orders each row to keep the cable fan from crossing itself, and with mirror:true places -01/-02 pairs symmetric about the page centre. Pass remove:true to drop a tier (nodes keep their tag; validate warns).',
      inputShape: {
        topologyId,
        tierId: z.string().max(64).describe('Tier id (re-use to update).'),
        name: displayString(TEXT_LIMITS.name)
          .optional()
          .describe('Display name / band caption (falls back to the id).'),
        before: z
          .string()
          .max(64)
          .optional()
          .describe('Insert above this existing tier id.'),
        remove: z.boolean().optional().describe('Remove the tier instead.'),
      },
      handler: (a) => {
        const doc = store.get(String(a.topologyId));
        const id = String(a.tierId);
        if (a.remove) {
          doc.tiers = (doc.tiers ?? []).filter((t) => t.id !== id);
          if (!doc.tiers.length) delete doc.tiers;
          return { tiers: doc.tiers ?? [] };
        }
        const prev = doc.tiers?.find((t) => t.id === id);
        defineTier(
          doc,
          {
            id,
            ...(a.name !== undefined
              ? { name: String(a.name) }
              : prev?.name !== undefined
                ? { name: prev.name }
                : {}),
          },
          a.before !== undefined ? String(a.before) : undefined,
        );
        return { tiers: doc.tiers };
      },
    },
    {
      name: 'define_layer',
      description:
        'Declare (or update, by id) a document layer — a named plane such as underlay / overlay / policy. Declaration order is z-order (bottom → top); untagged elements form the implicit base layer beneath all declared layers. Elements opt in by passing `layer` to the add_* tools; render_svg can filter with visibleLayers.',
      inputShape: {
        topologyId,
        layerId: z
          .string()
          .optional()
          .describe('Explicit id (else generated). Re-use an id to update.'),
        name: displayString(TEXT_LIMITS.name)
          .optional()
          .describe('Display name (falls back to id).'),
        kind: z
          .enum(LAYER_KINDS)
          .optional()
          .describe('Semantic role of the plane.'),
        color: z.string().optional(),
        opacity: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe(
            'Plane opacity 0–1 — dims every element on the layer (default 1).',
          ),
        defaultVisible: z
          .boolean()
          .optional()
          .describe(
            'Drawn when render_svg gets no visibleLayers (default true).',
          ),
      },
      handler: (a) =>
        defineLayer(store.get(String(a.topologyId)), {
          ...(a.layerId !== undefined ? { id: String(a.layerId) } : {}),
          ...(a.name !== undefined ? { name: String(a.name) } : {}),
          ...(a.kind !== undefined
            ? { kind: a.kind as (typeof LAYER_KINDS)[number] }
            : {}),
          ...(a.color !== undefined ? { color: String(a.color) } : {}),
          ...(a.opacity !== undefined ? { opacity: Number(a.opacity) } : {}),
          ...(a.defaultVisible !== undefined
            ? { defaultVisible: Boolean(a.defaultVisible) }
            : {}),
        }),
    },
    {
      name: 'define_node_type',
      description:
        'Define (or replace) a custom node type for a topology. `spec` is merged over sensible defaults; only `typeName` is required. The type then renders in get/validate/render and shows in describe_capabilities.',
      inputShape: {
        topologyId,
        spec: z
          .record(z.string(), z.unknown())
          .describe('Partial CustomNodeSpec; must include typeName.'),
      },
      handler: (a) => {
        const spec = (a.spec ?? {}) as Record<string, unknown>;
        if (typeof spec.typeName !== 'string' || !spec.typeName)
          throw new Error('spec.typeName is required');
        const merged: CustomNodeSpec = {
          ...defaultSpec(),
          ...spec,
        } as CustomNodeSpec;
        return defineNodeType(store.get(String(a.topologyId)), merged);
      },
    },
    {
      name: 'validate_topology',
      description:
        'Validate a topology: semantic problems (dangling refs, duplicate ids, unknown types) AND layout problems (overlapping/crowded nodes, labels, zones; off-page elements). Errors block meaning; warnings — including all layout issues — are advisory. An empty problems list means the document is clean. See layout_guidelines for the rules. When nodes are bound to hardware (`hw`), cabling is also checked against the hardware catalog per page: E_* rule codes join problems as errors (with `code`), W_* come back in `warnings`, I_* in `notes`, plus the `catalogVersion` used; unbound documents return exactly the fields above.',
      inputShape: { topologyId },
      handler: (a) => {
        const doc = store.get(String(a.topologyId));
        const semantic = validateDocument(doc);
        const layout = analyzeLayout(doc);
        const result = (hw: CatalogValidation | null) => {
          const all = [...semantic, ...(hw?.errors ?? []), ...layout];
          // A large, badly laid-out document has hundreds of findings; all of
          // them would be tens of kilobytes in the agent's context. Errors
          // come first, the list stops at MAX_VALIDATE_PROBLEMS, and the
          // true totals say how many there are.
          const errors = all.filter((p) => p.level === 'error');
          const problems =
            all.length > MAX_VALIDATE_PROBLEMS
              ? [...errors, ...all.filter((p) => p.level !== 'error')].slice(
                  0,
                  MAX_VALIDATE_PROBLEMS,
                )
              : all;
          return {
            valid: errors.length === 0,
            problems,
            ...(problems.length < all.length
              ? {
                  omitted: all.length - problems.length,
                  counts: {
                    errors: errors.length,
                    warnings: all.length - errors.length,
                  },
                }
              : {}),
            layoutClean: layout.length === 0,
            ...(hw
              ? {
                  warnings: hw.warnings,
                  notes: hw.notes,
                  ...(hw.catalogVersion
                    ? { catalogVersion: hw.catalogVersion }
                    : {}),
                }
              : {}),
          };
        };
        // Unbound documents: synchronous, and exactly the fields as before.
        if (!docHasBindings(doc)) return result(null);
        // Snapshot before awaiting the catalog, so a concurrent edit cannot
        // change the document mid-check.
        return catalogValidation(structuredClone(doc), deps.catalog).then(
          result,
        );
      },
    },
    {
      name: 'tidy_topology',
      description:
        'Tidy in place: snap nodes to the grid, push apart overlapping or crowded nodes, keep them inside the page. Locked nodes stay put. Returns how many nodes moved and the layout-warning count before/after. Run after generating, or when validate_topology reports layout issues.',
      inputShape: {
        topologyId,
        pageIndex: pageScope,
        snapToGrid: z
          .boolean()
          .optional()
          .describe('Snap nodes onto the grid first (default true).'),
        minGap: z
          .number()
          .optional()
          .describe('Target clear gap between nodes in px (default 24).'),
        keepInBounds: z
          .boolean()
          .optional()
          .describe('Keep nodes inside the page margin (default true).'),
      },
      handler: (a) =>
        tidyDocument(
          store.get(String(a.topologyId)),
          {
            ...(a.snapToGrid !== undefined
              ? { snapToGrid: Boolean(a.snapToGrid) }
              : {}),
            ...(a.minGap !== undefined ? { minGap: Number(a.minGap) } : {}),
            ...(a.keepInBounds !== undefined
              ? { keepInBounds: Boolean(a.keepInBounds) }
              : {}),
          },
          scopeOf(a),
        ),
    },
    {
      name: 'auto_place_labels',
      description:
        'Move node labels away from links: for each node, pick the compass placement (labelPlacement) whose label is crossed by the fewest links as drawn, without crowding another node or label, growing into a foreign zone, or leaving the page; below is preferred on ties. Labels placed by hand (labelOffset / labelOffsetX / labelY) are left alone. Mutates the stored topology; returns the changed count per page. generate_sdwan_topology already does this.',
      inputShape: {
        topologyId,
        pageIndex: pageScope,
      },
      handler: (a) => {
        const doc = store.get(String(a.topologyId));
        const indices =
          a.pageIndex === undefined
            ? doc.pages.map((_, i) => i)
            : [Number(a.pageIndex)];
        const pages = indices.map((i) => {
          const page = doc.pages[i];
          if (!page) throw new Error(`no page at index ${i}`);
          const { changed } = autoPlaceLabels(page, {
            customNodes: doc.customNodes,
          });
          return { pageIndex: i, changed };
        });
        return {
          changed: pages.reduce((n, p) => n + p.changed, 0),
          pages,
        };
      },
    },
    {
      name: 'layout_topology',
      description:
        'Arrange from scratch with a layout algorithm (tidy only de-overlaps existing positions). Links inform structure; zone members stay together; locked nodes stay put. A page too small for the result grows (its viewBox) rather than overlap nodes. In place; returns how many nodes moved.',
      inputShape: {
        topologyId,
        pageIndex: pageScope,
        algorithm: z
          .enum(['grid', 'hierarchical', 'circular', 'force', 'tiered'])
          .describe(
            'hierarchical = layered by link direction; grid; circular; force = force-directed; tiered = rows by the document’s declared tiers (define_tier + node.tier), each row ordered to keep the cable fan uncrossed — the wiring-sheet layout.',
          ),
        direction: z
          .enum(['TB', 'LR'])
          .optional()
          .describe('Hierarchical flow direction (default TB).'),
        spacing: z.number().optional().describe('Gap between nodes in px.'),
        tierGap: z
          .number()
          .optional()
          .describe('tiered: clear space between rows (default 140).'),
        mirror: z
          .boolean()
          .optional()
          .describe(
            'tiered: place -01/-02 (a/b) pairs symmetric about the page centre line.',
          ),
        tierZones: z
          .boolean()
          .optional()
          .describe(
            'tiered: emit (or refresh) one zone per tier, captioned at its bottom edge.',
          ),
      },
      handler: (a) =>
        layoutDocument(
          store.get(String(a.topologyId)),
          {
            algorithm: a.algorithm as LayoutAlgorithm,
            ...(a.direction !== undefined
              ? { direction: a.direction as 'TB' | 'LR' }
              : {}),
            ...(a.spacing !== undefined ? { spacing: Number(a.spacing) } : {}),
            ...(a.tierGap !== undefined ? { tierGap: Number(a.tierGap) } : {}),
            ...(a.mirror !== undefined ? { mirror: Boolean(a.mirror) } : {}),
            ...(a.tierZones !== undefined
              ? { tierZones: Boolean(a.tierZones) }
              : {}),
          },
          scopeOf(a),
        ),
    },
    {
      name: 'balance_topology',
      description:
        'Tidy, then BALANCE in place: align nodes onto shared rows/columns and centre the layout in the page. Locked nodes stay put. Run it last, then confirm with inspect_render. Returns how many nodes moved and the layout-warning count before/after.',
      inputShape: {
        topologyId,
        pageIndex: pageScope,
        alignTolerance: z
          .number()
          .optional()
          .describe(
            'Snap nodes onto a shared axis when within this many px (default ≈ grid×1.3).',
          ),
        center: z
          .boolean()
          .optional()
          .describe(
            "Centre the layout's bounding box in the page (default true).",
          ),
      },
      handler: (a) =>
        balanceDocument(
          store.get(String(a.topologyId)),
          {
            ...(a.alignTolerance !== undefined
              ? { alignTolerance: Number(a.alignTolerance) }
              : {}),
            ...(a.center !== undefined ? { center: Boolean(a.center) } : {}),
          },
          scopeOf(a),
        ),
    },
    {
      name: 'layout_guidelines',
      description:
        'Return the ground-truth layout rules (spacing minimums, grid, zone padding, margins) plus prose guidance for arranging a well-organized, overlap-free topology. Read this before generating coordinates; validate_topology checks against the same rules.',
      inputShape: {},
      handler: () => layoutGuidelines(),
    },
    {
      name: 'inspect_render',
      description:
        'Inspect the VISUAL quality of one rendered page and return a compact report (a few KB) instead of the SVG: content bounds vs the frame, clipped or overflowing text, label collisions, link crossings (those a dual-homed mesh forces are notes; avoidable ones are problems), links through unrelated nodes, overlaps and crowding. Findings are tagged problem or note, say what to change, and are capped per category with true totals in `counts`. validate_topology checks semantics and layout rules, not legibility: run this after validate/tidy/balance and before render_svg, share_topology or an export, and render once the report is clean.',
      inputShape: {
        topologyId,
        pageIndex: z
          .number()
          .int()
          .optional()
          .describe('0-based page index; defaults to 0 (like render_svg).'),
        maxFindingsPerCategory: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .describe('Cap reported findings per category (default 8).'),
      },
      handler: (a) => {
        const stored = store.get(String(a.topologyId));
        const index = (a.pageIndex as number | undefined) ?? 0;
        if (!stored.pages[index])
          throw new Error(`page index ${index} out of range`);
        return withHardware(stored, deps.catalog, (doc, hw) => {
          const page = doc.pages[index]!;
          // A wire sheet is inspected as drawn: panels, pinned ports.
          const ws = hw.hardware
            ? wiresheetLayout(doc, page, hw.hardware)
            : null;
          return {
            pageIndex: index,
            pageName: page.name,
            ...inspectPage(ws ? ws.page : page, {
              customNodes: doc.customNodes,
              ...(ws ? { wiresheet: ws } : {}),
              ...(a.maxFindingsPerCategory !== undefined
                ? { maxPerCategory: Number(a.maxFindingsPerCategory) }
                : {}),
            }),
            ...(ws
              ? {
                  wiresheet: {
                    scale: scaleLabel(ws.scale),
                    panels: ws.panels.length,
                    // A cable has two ends; one plugged in makes it a cable.
                    cables: new Set(ws.ends.map((e) => e.linkId)).size,
                    notes: ws.notes,
                  },
                }
              : {}),
            ...(hw.unavailable && page.view === 'wiresheet'
              ? { note: `wire sheet inspected as logical: ${hw.unavailable}` }
              : {}),
          };
        });
      },
    },
    {
      name: 'render_svg',
      description:
        'Render a page to a complete, standalone SVG string. `pageIndex` defaults to 0 (the first frame). `visibleLayers` restricts the output to those declared layers (untagged base elements always draw) — e.g. just the underlay, or underlay + overlay. `theme: "light"` renders for a light page (light backdrop, dark text, light cards, accents darkened for contrast) — for slides, docs and print; the default "dark" is the canvas look. NOTE: the result is large (often 10–150KB; map backdrops add far more; rejected above 2 MiB). Iterate with validate_topology and inspect_render, and render once at the end.',
      inputShape: {
        topologyId,
        pageIndex: z
          .number()
          .int()
          .optional()
          .describe('0-based page index; defaults to 0.'),
        visibleLayers: z
          .array(z.string())
          .optional()
          .describe('Layer ids to draw (omit for the layers’ defaults).'),
        theme: renderTheme,
        profile: z
          .enum(['clean', 'full'])
          .optional()
          .describe(
            'clean (default): static, only the definitions the drawing uses — far smaller. full: the animated build (flow particles, link dots).',
          ),
      },
      handler: (a) =>
        withHardware(store.get(String(a.topologyId)), deps.catalog, (doc, hw) =>
          assertExportWithinLimit(
            deps.renderDocument(doc, (a.pageIndex as number | undefined) ?? 0, {
              profile: a.profile === 'full' ? 'full' : 'clean',
              ...(a.visibleLayers !== undefined
                ? { visibleLayers: a.visibleLayers as string[] }
                : {}),
              ...themeOpt(a),
              ...(hw.hardware ? { hardware: hw.hardware } : {}),
            }),
            MAX_SVG_EXPORT_BYTES,
            'SVG',
          ),
        ),
    },
    {
      name: 'export_flipbook',
      description:
        'Export the whole document as one standalone, self-playing HTML flipbook: every page rendered to SVG, played in order on each page’s duration (default 2000ms) with cut/fade transitions, loop, play/pause, and frame dots. No external assets — save it as an .html file and open in any browser. `theme: "light"` renders every frame and the player chrome for a light page (default "dark"). Rejected above 6 MiB — for a long story, render_svg pages individually. This is how an animated multi-frame story (e.g. a flow’s setup → steady state → teardown) is delivered end to end.',
      inputShape: { topologyId, theme: renderTheme },
      handler: (a) =>
        withHardware(store.get(String(a.topologyId)), deps.catalog, (doc, hw) =>
          assertExportWithinLimit(
            exportFlipbookHTML(
              doc,
              (d, i) =>
                deps.renderDocument(d, i, {
                  // Animated, but without the unused definitions each page
                  // would otherwise repeat.
                  pruneDefs: true,
                  ...themeOpt(a),
                  ...(hw.hardware ? { hardware: hw.hardware } : {}),
                }),
              themeOpt(a),
            ),
            MAX_HTML_EXPORT_BYTES,
            'HTML',
          ),
        ),
    },
  ];

  // Batch authoring — one tool call applying many operations, so building a
  // diagram is O(1) tool calls instead of one per element (which exhausts
  // per-turn tool-call budgets in agent sessions). Dispatches to the same
  // validated handlers as the individual tools; atomic via snapshot/restore.
  // Element tools refuse what is wrong at the moment of the call (see
  // write-checks.ts), and an edit or a removal with no pageIndex goes to the
  // page that has the element. Wrapped here so a direct call and an
  // edit_topology operation behave the same.
  const BY_ELEMENT: Readonly<Record<string, string>> = {
    update_element: 'elementId',
    remove_element: 'elementId',
    set_node_metadata: 'nodeId',
  };
  for (const tool of tools) {
    const idArg = BY_ELEMENT[tool.name];
    if (!idArg && !CHECKED_TOOLS.has(tool.name)) continue;
    const handler = tool.handler;
    tool.handler = (given) => {
      let a = given;
      const doc = store.get(String(a.topologyId));
      if (idArg && a.pageIndex === undefined) {
        const found = pageIndexOfElement(doc, String(a[idArg]));
        if (found !== undefined) a = { ...a, pageIndex: found };
      }
      checkWrite(
        tool.name,
        doc,
        store.page(String(a.topologyId), a.pageIndex as number | undefined),
        a,
      );
      return handler(a);
    };
  }

  // Operations whose arguments are in the tool list (each is also a tool).
  const CORE_OPS = [
    'add_page',
    'define_layer',
    'add_node',
    'add_link',
    'add_anchor',
    'add_zone',
    'add_flow_path',
    'add_policy_marker',
    'update_element',
    'remove_element',
    'upsert_by_source',
  ] as const;
  // Operations that exist only here; `describe_operations` gives their args.
  const EXTENDED_OPS = [...OP_ONLY_TOOLS];
  const BATCH_OPS: readonly string[] = [...CORE_OPS, ...EXTENDED_OPS];
  for (const tool of tools)
    if (OP_ONLY_TOOLS.has(tool.name)) tool.opOnly = true;
  const batchTargets = new Map(
    tools
      .filter((t) => BATCH_OPS.includes(t.name))
      .map((t) => [t.name, t] as const),
  );
  /** First sentence of a description: the one-line summary of an operation. */
  const summary = (text: string): string =>
    (text.match(/^.*?[.!?](?=\s|$)/s)?.[0] ?? text).slice(0, 160);
  tools.push({
    name: 'describe_operations',
    description:
      'Arguments for edit_topology operations. With no arguments, lists every operation with a one-line summary. Pass operations:[…] for the full description and argument schema of those — needed for the operations that are not tools of their own: ' +
      EXTENDED_OPS.join(', ') +
      '.',
    inputShape: {
      operations: z
        .array(z.string())
        .max(BATCH_OPS.length)
        .optional()
        .describe('Operation names to describe in full.'),
    },
    handler: (a) => {
      const wanted = a.operations as string[] | undefined;
      if (!wanted?.length)
        return {
          operations: BATCH_OPS.map((op) => ({
            op,
            summary: summary(batchTargets.get(op)!.description),
            ...(OP_ONLY_TOOLS.has(op) ? {} : { tool: true }),
          })),
          note: 'Operations marked tool:true are also tools; their arguments are in the tool list. Call again with operations:[…] for the others.',
        };
      return {
        operations: wanted.map((op) => {
          const tool = batchTargets.get(op);
          if (!tool)
            throw new Error(
              `unknown operation "${op}" (expected one of ${BATCH_OPS.join(', ')})`,
            );
          // topologyId is inherited from the edit_topology call.
          const { topologyId: _inherited, ...shape } = tool.inputShape;
          // `io: 'input'` describes what the caller sends (several fields
          // normalise their text on the way in), as the tool list does.
          const { $schema: _draft, ...schema } = z.toJSONSchema(
            z.object(shape),
            { io: 'input', unrepresentable: 'any' },
          ) as Record<string, unknown>;
          return { op, description: tool.description, arguments: schema };
        }),
        usage:
          'edit_topology({topologyId, operations:[{op:"<name>", …arguments}]}) — topologyId and pageIndex are inherited from the call.',
      };
    },
  });
  tools.push({
    name: 'edit_topology',
    description:
      'Apply a BATCH of authoring operations to a topology in ONE call — strongly preferred over per-element tool calls when adding or editing more than a couple of elements. Each operation is {op, …args}: op is one of ' +
      CORE_OPS.join(', ') +
      ' and the remaining keys are that tool’s arguments (topologyId and pageIndex are inherited from this call; a per-op pageIndex overrides). Document settings are operations too — ' +
      EXTENDED_OPS.join(', ') +
      ' — and exist only here: get their arguments from describe_operations. Operations apply in order, so later ops can reference ids created earlier. Atomic: if any operation fails the document is left unchanged and the failing index is reported. Returns compact per-op results (ids, plus created:true|false and changed:true|false for upsert_by_source — changed is false when the op was a logical no-op apart from source.fetchedAt, so created / updated / unchanged can be counted from the results), not full elements.',
    inputShape: {
      topologyId,
      pageIndex,
      operations: z
        .array(z.record(z.string(), z.unknown()))
        .min(1)
        .max(200)
        .describe(
          'Ordered operations, e.g. [{op:"add_node", type:"ec", x:120, y:80, nodeId:"a", label:"Branch"}, {op:"add_link", type:"line", from:"a", to:"b"}].',
        ),
    },
    handler: (a) => {
      const tid = String(a.topologyId);
      const doc = store.get(tid);
      const snapshot = structuredClone(doc);
      const ops = a.operations as Record<string, unknown>[];
      const results: Record<string, unknown>[] = [];
      try {
        ops.forEach((raw, i) => {
          const { op, ...rest } = raw;
          const name = String(op ?? '');
          const tool = batchTargets.get(name);
          if (!tool)
            throw new Error(
              `operations[${i}]: unknown op "${name}" (expected one of ${BATCH_OPS.join(', ')})`,
            );
          let args: Record<string, unknown> = {
            topologyId: tid,
            // The batch's page is inherited only by operations that have one.
            ...(a.pageIndex !== undefined && 'pageIndex' in tool.inputShape
              ? { pageIndex: a.pageIndex }
              : {}),
            ...rest,
          };
          try {
            // Nothing an operation carries is dropped silently.
            args = admitArgs(tool, args);
          } catch (err) {
            throw new Error(
              `operations[${i}] (${name}): ${(err as Error).message.replace(/^invalid arguments for \S+ — /, '')}`,
            );
          }
          const parsed = z.object(tool.inputShape).safeParse(args);
          if (!parsed.success)
            throw new Error(
              `operations[${i}] (${name}): ${parsed.error.issues
                .map((is) => `${is.path.join('.') || '(args)'}: ${is.message}`)
                .join('; ')}`,
            );
          let result: unknown;
          try {
            result = tool.handler(parsed.data);
          } catch (err) {
            // Name the operation: without it a 40-operation batch fails with
            // a message that could be about any of them.
            throw new Error(
              `operations[${i}] (${name}): ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          const r = (result ?? {}) as Record<string, unknown>;
          const el = r.element as Record<string, unknown> | undefined;
          results.push({
            op: name,
            ...(typeof r.id === 'string' ? { id: r.id } : {}),
            ...(el && typeof el.id === 'string' ? { id: el.id } : {}),
            ...(typeof r.pageIndex === 'number'
              ? { pageIndex: r.pageIndex }
              : {}),
            // upsert_by_source reports whether it created or patched, and
            // whether the content actually changed; keep both so an importer
            // can count created / updated / unchanged without a pre-fetch diff.
            ...(typeof r.created === 'boolean' ? { created: r.created } : {}),
            ...(typeof r.changed === 'boolean' ? { changed: r.changed } : {}),
            // What a document setter reports about what it did: the type it
            // defined, the layer or style it declared.
            ...(typeof r.typeName === 'string' ? { typeName: r.typeName } : {}),
            ...(typeof r.kind === 'string' ? { kind: r.kind } : {}),
          });
        });
      } catch (err) {
        // Atomic: restore the pre-batch document in place (the store holds the
        // same object reference, so mutating it back undoes every applied op).
        for (const key of Object.keys(doc))
          delete (doc as unknown as Record<string, unknown>)[key];
        Object.assign(doc, snapshot);
        throw err;
      }
      return { applied: results.length, results };
    },
  });

  // Live fabric data — registered only when a provider is wired in (from env
  // credentials on the stdio server / Worker secrets remotely). All read-only:
  // the agent queries the fabric here and authors the diagram with the tools
  // above; credentials never pass through tool arguments.
  if (deps.provider) {
    const provider = deps.provider;
    const info = provider.describe();
    tools.push(
      {
        name: 'describe_data_source',
        description:
          'Describe the connected live-data source (system id, display name, capabilities). The system id is what element source refs use in `source.system`.',
        inputShape: {},
        handler: () => provider.describe(),
      },
      {
        name: 'list_appliances',
        description: `List the SD-WAN appliances/gateways known to the connected ${info.displayName} (id, hostname, serial, model, software, site, role). Use the id in source refs (kind "appliance") and flow queries.`,
        inputShape: {},
        handler: () => provider.getAppliances(),
      },
      {
        name: 'list_tunnels',
        description:
          'List fabric tunnels from the connected data source. scope "underlay" = per-WAN transport tunnels; "overlay" = bonded/logical tunnels belonging to an overlay (BIO). Endpoints are appliance ids.',
        inputShape: {
          scope: z
            .enum(['underlay', 'overlay'])
            .describe('Which plane of tunnels to list.'),
        },
        handler: (a) => provider.getTunnels(a.scope as 'underlay' | 'overlay'),
      },
      {
        name: 'get_overlay_policies',
        description:
          'List overlay / business-intent policy definitions from the connected data source (id, name, topology shape, full raw policy document).',
        inputShape: {},
        handler: () => provider.getOverlayPolicies(),
      },
      {
        name: 'list_flows',
        description:
          'Query flow tables across the fabric (or one appliance) from the connected data source. Returns active flows by default; includeEnded:true also returns ended flows still present in the tables. Filter by ip / port / application; cap with limit.',
        inputShape: {
          applianceId: z
            .string()
            .optional()
            .describe('Restrict to one appliance (see list_appliances).'),
          ip: z.string().optional().describe('Match either endpoint IP.'),
          port: z
            .number()
            .int()
            .optional()
            .describe('Match either endpoint port.'),
          application: z
            .string()
            .optional()
            .describe('Application name (substring, case-insensitive).'),
          includeEnded: z
            .boolean()
            .optional()
            .describe('Also return ended flows still in the tables.'),
          limit: z.number().int().optional().describe('Max flows to return.'),
        },
        handler: (a) => provider.getFlows(a as FlowQuery),
      },
      {
        name: 'get_flow_details',
        description:
          'Fetch full detail for one flow from its owning appliance (normalized record + the raw vendor payload, incl. overlay and tunnel usage). Address it by applianceId + flowId (+ seqNum when list_flows reported one).',
        inputShape: {
          applianceId: z.string(),
          flowId: z.string(),
          seqNum: z.number().int().optional(),
        },
        handler: (a) =>
          provider.getFlowDetails({
            applianceId: String(a.applianceId),
            flowId: String(a.flowId),
            ...(a.seqNum !== undefined ? { seqNum: Number(a.seqNum) } : {}),
          }),
      },
      {
        name: 'build_flow_topology',
        description:
          'One shot: query the live fabric and compile a complete layered topology document — appliances as nodes, sites as zones, underlay + overlay tunnels as links on their layers, and each matched flow as an animated flow path (hop-by-hop data attached) with a policy marker for the overlay that steered it. The result is laid out, tidied, validated, and stored; render it with render_svg (use visibleLayers to isolate a plane) or share it with share_topology. Flow filters work like list_flows; limit defaults to 10. Re-running creates a fresh topology — to refresh an existing one, re-run and use the new id.',
        inputShape: {
          title: displayString(TEXT_LIMITS.title).optional(),
          applianceId: z.string().optional(),
          ip: z.string().optional().describe('Match either endpoint IP.'),
          port: z.number().int().optional(),
          application: z.string().optional(),
          includeEnded: z
            .boolean()
            .optional()
            .describe('Also draw ended flows still in the tables (as traces).'),
          limit: z
            .number()
            .int()
            .optional()
            .describe('Max flows to draw (default 10).'),
        },
        handler: async (a) => {
          const [appliances, underlay, overlay, policies] = await Promise.all([
            provider.getAppliances(),
            provider.getTunnels('underlay'),
            provider.getTunnels('overlay'),
            provider.getOverlayPolicies(),
          ]);
          const flows = await provider.getFlows({
            ...(a as FlowQuery),
            limit: (a.limit as number | undefined) ?? 10,
          });
          const { document, flowsCompiled } = compileFlowTopology(
            { appliances, underlay, overlay, policies },
            flows,
            {
              system: info.system,
              ...(a.title !== undefined ? { title: String(a.title) } : {}),
            },
          );
          const { id } = store.import(document);
          const problems = validateDocument(document);
          return {
            topologyId: id,
            title: document.title,
            appliances: appliances.length,
            tunnels: underlay.length + overlay.length,
            flowsCompiled,
            valid: !problems.some((p) => p.level === 'error'),
            problems,
          };
        },
      },
    );
  }

  // Canonical shared workspace — remote-only. These tools are intentionally
  // bounded and delta-oriented: manifest → changes → targeted elements. Agents
  // propose by default; direct writes require a lease granted from the browser.
  if (deps.workspace) {
    const workspace = deps.workspace;
    const workspaceId = z
      .string()
      .describe('Workspace id (Agent Workspace panel).');
    const operationId = z
      .string()
      .min(1)
      .max(128)
      .describe('Client-generated idempotency id; reuse it when retrying.');
    tools.push(
      {
        name: 'create_workspace',
        description:
          'Create a canonical shared workspace with one empty page. Use this instead of a private draft when the result should immediately appear in the browser; subsequent agent edits are proposals by default.',
        inputShape: { title: displayString(TEXT_LIMITS.title).optional() },
        handler: async (a) => {
          const snapshot = await workspace.createEmpty(
            a.title === undefined ? undefined : String(a.title),
          );
          return {
            id: snapshot.id,
            revision: snapshot.revision,
            title: snapshot.document.title,
            pages: snapshot.document.pages.map((page) => ({
              id: page.id,
              name: page.name,
            })),
          };
        },
      },
      {
        name: 'list_workspaces',
        description:
          'List this owner’s canonical workspaces and legacy drafts. Legacy drafts (migrated: false) stay editable with the direct topology tools until the owner hands them off from the browser. Does not return document contents.',
        inputShape: {},
        handler: () => workspace.list(),
      },
      {
        name: 'get_workspace_manifest',
        description:
          'Get compact workspace status: revision, page ids/names, element counts, pending proposal count, and active lease. Only valid for ids already handed off as shared workspaces; a legacy topology id is rejected without being migrated.',
        inputShape: { workspaceId },
        handler: (a) => workspace.manifest(String(a.workspaceId)),
      },
      {
        name: 'get_workspace_document',
        description:
          'Return a shared workspace’s full document JSON at its current revision ({ id, revision, document }) — title, layers, legend, customNodes, stencils, palette and every page: the document-level state get_workspace_elements never returns. The full document can be large: pass summary:true for a compact overview (page names + element counts) or pageIndex to fetch a single page, and prefer get_workspace_manifest / get_workspace_elements unless the whole document is really needed. The direct read tools (get_topology, validate_topology, inspect_render, render_svg, export_flipbook) also accept a workspace id and serve this same revision. Only valid for ids already handed off as shared workspaces; a legacy topology id is rejected without being migrated.',
        inputShape: {
          workspaceId,
          summary: z
            .boolean()
            .optional()
            .describe('Compact overview instead of the full document.'),
          pageIndex: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe(
              'Return only this page (with document title/page count).',
            ),
        },
        handler: async (a) => {
          const snapshot = await workspace.snapshot(String(a.workspaceId));
          const base = { id: snapshot.id, revision: snapshot.revision };
          const view = topologyView(snapshot.document, {
            summary: a.summary,
            pageIndex: a.pageIndex,
          });
          if (a.summary) return { ...base, summary: view };
          if (a.pageIndex !== undefined)
            return { ...base, ...(view as Record<string, unknown>) };
          return { ...base, document: snapshot.document };
        },
      },
      {
        name: 'describe_workspace_operations',
        description:
          'Return the versioned semantic operation vocabulary and examples. Call only before a first workspace write or when operationSchemaRevision changes; do not repeat it every turn. Revision 2 adds element.upsert (source-keyed converge, the workspace twin of upsert_by_source): the coordinator resolves it into element.add or element.patch against the current document. A leased apply converges immediately. A proposal is resolved when submitted; if another revision binds the same source identity before it is accepted, acceptance reports a conflict on that source (page/<id>/source/...) instead of adding a second element — re-read get_workspace_changes, re-diff, and propose again. A conflict result also attributes every target to the last committed write behind it (conflicts[]), and a write whose conflicts are all your own earlier work can be resubmitted with supersede:true.',
        inputShape: {},
        handler: () => ({
          operationSchemaRevision: 2,
          limits: {
            maxOperations: 250,
            maxSerializedBytes: 524288,
            displayText:
              'Display strings (label, name, caption, description, body, title, meta values…) are capped per field as describe_capabilities advertises; a batch carrying one over its cap is refused whole at submit time, naming operations[i], the element/page and the field (e.g. operations[3] element "c1" label exceeds 200 characters).',
          },
          patch: {
            set: 'top-level fields to set or replace',
            unset: 'top-level optional field names to remove',
          },
          operations: {
            'document.patch': '{ type, patch }',
            'page.add': '{ type, page, afterPageId?: string|null }',
            'page.patch': '{ type, pageId, patch }',
            'page.remove': '{ type, pageId }',
            'page.reorder': '{ type, pageIds: string[] }',
            'element.add':
              '{ type, pageId, kind, element, afterElementId?: string|null }',
            'element.patch': '{ type, pageId, kind, elementId, patch }',
            'element.remove': '{ type, pageId, kind, elementId }',
            'element.reorder': '{ type, pageId, kind, elementIds: string[] }',
            'element.upsert':
              '{ type, pageId, kind (not anchors), source: { system, kind, id, fetchedAt? }, element?: fields to set (create-required fields when nothing matches; id honoured on create), afterElementId?: string|null } — normalized to element.add or element.patch by source identity',
          },
          elementKinds: ELEMENT_KINDS,
          example: {
            type: 'element.patch',
            pageId: 'page-id',
            kind: 'nodes',
            elementId: 'node-id',
            patch: { set: { label: 'Branch A', x: 240 } },
          },
          upsertExample: {
            type: 'element.upsert',
            pageId: 'page-id',
            kind: 'nodes',
            source: { system: 'netbox', kind: 'device', id: 'core1' },
            element: { type: 'router', x: 120, y: 80, label: 'core1' },
          },
          conflicts: {
            rule: 'Field-granular: a batch conflicts only where a revision committed after its baseRevision touched the same target (same field, delete-versus-edit, same source identity, order wildcards). Disjoint work rebases automatically. A patch that sets a field to the value the last committed write already set is not a conflict (identical writes commute).',
            result:
              '{ ok:false, code:"conflict", revision, message, conflictingTargets: string[], conflicts: [{ target, revision, operationId, proposalId?, author?: { kind, id, label? }, operationType, value? }] } — one entry per target naming the LAST committed write behind it; value is the committed set value for a field target (omitted for removals/adds/reorders and large values). A conflicted proposal stores the same conflicts[] (get the proposal / list proposals).',
            supersede:
              'propose_workspace_changes and apply_workspace_changes accept supersede:true: when every conflict is attributed to your own earlier work (an accepted proposal of yours or your own leased commit) and none is a page.remove/element.remove, the batch is rebased onto the current revision and your values replace the earlier ones; the ok result carries rebased:true and superseded:[targets]. A proposal submitted with supersede keeps the flag for its browser accept. Anything last written by someone else still conflicts.',
          },
        }),
      },
      {
        name: 'get_workspace_changes',
        description:
          'Get bounded changes after a last-seen revision. Defaults to compact summaries; request operations only when exact patches are needed. If checkpointRequired is true, hydrate only the relevant page/elements.',
        inputShape: {
          workspaceId,
          sinceRevision: z.number().int().min(0),
          limit: z.number().int().min(1).max(50).optional(),
          detail: z.enum(['summary', 'operations']).optional(),
        },
        handler: (a) =>
          workspace.changes(
            String(a.workspaceId),
            Number(a.sinceRevision),
            a.limit as number | undefined,
            a.detail === 'operations',
          ),
      },
      {
        name: 'get_workspace_elements',
        description:
          'Hydrate a bounded page slice instead of loading the full document. Filter by element ids and/or collections, or sourcedOnly:true for just the elements carrying a source ref (an importer’s diff input); paginate with nextCursor.',
        inputShape: {
          workspaceId,
          pageId: z.string(),
          elementIds: z.array(z.string()).max(100).optional(),
          kinds: z.array(elementKindSchema).optional(),
          cursor: z.number().int().min(0).optional(),
          limit: z.number().int().min(1).max(100).optional(),
          sourcedOnly: z
            .boolean()
            .optional()
            .describe('Only elements with a source ref.'),
        },
        handler: (a) =>
          workspace.elements(
            String(a.workspaceId),
            String(a.pageId),
            a.elementIds as string[] | undefined,
            a.kinds as ElementKind[] | undefined,
            a.cursor as number | undefined,
            a.limit as number | undefined,
            a.sourcedOnly === undefined ? undefined : Boolean(a.sourcedOnly),
          ),
      },
      {
        name: 'propose_workspace_changes',
        description:
          'Submit a named semantic change set for owner review. This is the default write path: it never mutates the canonical document until the browser user accepts it. A stale base is checked field by field: the proposal is stamped conflicted with conflicts[] attributing each target to the last committed write (revision, operationId, proposalId, author, value). When those are all your own accepted writes, resubmit with supersede:true (or ask the owner to accept with supersede) instead of rebasing by hand.',
        inputShape: {
          workspaceId,
          baseRevision: z.number().int().min(0),
          operationId,
          title: z
            .string()
            .min(1)
            .max(TEXT_LIMITS.title)
            .transform((s) => normalizeText(s)),
          rationale: displayString(TEXT_LIMITS.rationale, {
            multiline: true,
          }).optional(),
          operations: compactWorkspaceOperations,
          supersede: supersedeFlag,
        },
        handler: (a) =>
          workspace.propose(
            String(a.workspaceId),
            {
              baseRevision: Number(a.baseRevision),
              operationId: String(a.operationId),
              operations: a.operations as WorkspaceOperation[],
              ...(a.supersede === true ? { supersede: true } : {}),
            },
            String(a.title),
            a.rationale === undefined ? undefined : String(a.rationale),
          ),
      },
      {
        name: 'apply_workspace_changes',
        description:
          'Commit semantic operations directly only while the browser has granted a live lease for that page. Suggest-only is the default; without a lease use propose_workspace_changes. A conflict result attributes each target to the last committed write (conflicts[]); pass supersede:true to rebase over conflicts that are all your own earlier writes.',
        inputShape: {
          workspaceId,
          baseRevision: z.number().int().min(0),
          operationId,
          operations: compactWorkspaceOperations,
          supersede: supersedeFlag,
        },
        handler: (a) =>
          workspace.applyAgent(String(a.workspaceId), {
            baseRevision: Number(a.baseRevision),
            operationId: String(a.operationId),
            operations: a.operations as WorkspaceOperation[],
            ...(a.supersede === true ? { supersede: true } : {}),
          }),
      },
      {
        name: 'create_checkpoint',
        description:
          'Snapshot the current workspace document as a named checkpoint (e.g. before a risky batch of changes). The owner can later restore or fork it from the browser. Bounded: creating beyond the per-workspace limit fails until one is deleted.',
        inputShape: {
          workspaceId,
          name: z
            .string()
            .min(1)
            .max(TEXT_LIMITS.checkpointName)
            .transform((s) => normalizeText(s))
            .describe('A short label for later.'),
        },
        handler: (a) =>
          workspace.createCheckpoint(
            String(a.workspaceId),
            String(a.name),
            'agent',
          ),
      },
      {
        name: 'list_checkpoints',
        description:
          'List this workspace’s named checkpoints (id, name, revision, page count, author). Restore and fork remain browser-owner actions.',
        inputShape: { workspaceId },
        handler: (a) => workspace.listCheckpoints(String(a.workspaceId)),
      },
    );
  }

  // Read-only authoring-profile guidance (Packet P4 / proposal 0003-B).
  // Bounded and delta-oriented like the workspace loop: pass the last-seen
  // revisions and an unchanged profile costs one tiny notModified response.
  // There is intentionally NO tool that confirms, edits, pauses, or forgets a
  // preference — those stay browser-owner actions.
  if (deps.profile) {
    const profile = deps.profile;
    tools.push(
      {
        name: 'get_authoring_guidance',
        description:
          'Get the owner’s confirmed authoring preferences plus product guidance applicable to this task, compiled into at most 5 concise directives under a hard token budget, ordered most-specific first. Call before authoring or laying out a topology; pass profileRevision/guidanceRevision from the previous response and an unchanged profile returns notModified with no instruction body. Rules that match but exceed the budget are returned as ids with an omission count, never truncated prose.',
        inputShape: {
          archetype: z
            .string()
            .max(60)
            .optional()
            .describe(
              'Task topology archetype (e.g. multi-region-hub-spoke), when known.',
            ),
          workspaceId: z
            .string()
            .max(120)
            .optional()
            .describe(
              'Workspace being authored in, for workspace conventions.',
            ),
          lastProfileRevision: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe('profileRevision from the previous guidance response.'),
          lastGuidanceRevision: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe('guidanceRevision from the previous guidance response.'),
          maxTokens: z
            .number()
            .int()
            .min(1)
            .max(ABSOLUTE_GUIDANCE_TOKENS)
            .optional()
            .describe(
              `Raise the ${MAX_GUIDANCE_RULES}-rule response budget above the 400-token default (absolute ceiling ${ABSOLUTE_GUIDANCE_TOKENS}) when the user explicitly asks for profile inspection.`,
            ),
        },
        handler: (a) =>
          profile.guidance({
            ...(a.archetype !== undefined
              ? { archetype: String(a.archetype) }
              : {}),
            ...(a.workspaceId !== undefined
              ? { workspaceId: String(a.workspaceId) }
              : {}),
            ...(a.lastProfileRevision !== undefined
              ? { lastProfileRevision: Number(a.lastProfileRevision) }
              : {}),
            ...(a.lastGuidanceRevision !== undefined
              ? { lastGuidanceRevision: Number(a.lastGuidanceRevision) }
              : {}),
            ...(a.maxTokens !== undefined
              ? { maxTokens: Number(a.maxTokens) }
              : {}),
          }),
      },
      {
        name: 'list_authoring_preferences',
        description:
          'List the owner’s learned authoring preferences as compact summaries (id, status, scope, directive, evidence counts) for profile inspection. Read-only management support: confirmation, scoping, pause, and forget happen in the browser, never over MCP.',
        inputShape: {},
        handler: () => profile.list(),
      },
      {
        name: 'explain_authoring_preference',
        description:
          'Explain one authoring preference: scope, trigger, rationale, confidence, and an evidence summary (counts and dates only — never document content). Use it to tell the user why a rule applies; only the user can confirm or change it.',
        inputShape: {
          preferenceId: z
            .string()
            .min(1)
            .max(64)
            .describe('Preference id from guidance or the summaries list.'),
        },
        handler: (a) => profile.explain(String(a.preferenceId)),
      },
    );
  }

  // File exports (PNG / PDF / draw.io / Visio / PowerPoint / Mermaid) and the
  // MCP Apps inline view.
  tools.push(...exportTools(store, deps));
  tools.push(...pathTools(store, deps));
  if (deps.catalog) tools.push(...hardwareTools(store, deps.catalog));

  // Sharing is only available where a durable store + public origin are wired in
  // (the Worker). When present, expose a tool that snapshots the topology and
  // returns a browser link — the durable way to view what was built, immune to
  // the per-session store expiring.
  if (deps.publishTopology) {
    const publish = deps.publishTopology;
    tools.push({
      name: 'share_topology',
      description: `Publish the current topology and return a public link that opens it in the Topology Dojo editor. ${SHARE_PUBLIC_WARNING} Do not publish internal addresses, credentials, or other sensitive content. The snapshot is stored durably (it does NOT depend on the live server session). Re-run after further edits to publish an updated snapshot (a new link). Remote deployments rate-limit this tool per authenticated user (8 per 5 minutes); back off on a rate-limited error rather than retrying immediately. The publisher can list live links with list_shares and revoke one with unpublish_topology (or DELETE /api/topology/<id>).`,
      inputShape: { topologyId },
      handler: (a) => publish(store.get(String(a.topologyId))),
    });
  }
  if (deps.listShares) {
    const list = deps.listShares;
    tools.push({
      name: 'list_shares',
      description:
        'List the authenticated owner’s live published share links (id, title, createdAt, expiresAt), newest first. Expired snapshots are pruned automatically. Use before unpublish_topology to find the id to take down. Links published before owner metadata/listing existed do not appear and cannot be revoked.',
      inputShape: {},
      handler: async () => ({ shares: await list() }),
    });
  }
  if (deps.unpublishTopology) {
    const unpublish = deps.unpublishTopology;
    tools.push({
      name: 'unpublish_topology',
      description: `Revoke a public share link you published with share_topology. Deletes the KV snapshot so /v/<id> and /api/topology/<id> stop serving it. Only the publisher can revoke. Pass the 12-character share id from the URL (or the id returned by share_topology or list_shares). ${SHARE_PUBLIC_WARNING}`,
      inputShape: {
        shareId: z
          .string()
          .min(1)
          .describe(
            'Share id from share_topology (the <id> in /v/<id>), not a topologyId.',
          ),
      },
      handler: (a) => unpublish(String(a.shareId)),
    });
  }

  return tools;
}
