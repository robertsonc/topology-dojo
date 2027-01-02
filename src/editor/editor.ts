/**
 * Editor core — direct manipulation of a single page.
 *
 * Architecture: the page "art" is drawn by the vendored engine into the art
 * `<svg>` and re-rendered only when the model changes (drop / delete / undo).
 * A separate overlay `<svg>` (this module owns it) handles hit-testing,
 * selection visuals, the marquee, and drag ghosts — so dragging is smooth
 * without re-rendering the heavy art every frame.
 */
import { pageContentBounds } from '../render/content-bounds.js';
import { autoPlaceLabels } from '../render/label-auto.js';
import type { CustomNodeSpec } from '../nodes/spec.js';
import { STOCK_NODE_LABELS } from '../nodes/stock.js';
import { isFollowableHref } from '../api/page-link.js';
import {
  renderPageInto,
  type AnchorConfig,
  type BrandPalette,
  type FlowPathConfig,
  type LinkConfig,
  type NodeConfig,
  type PolicyMarkerConfig,
  type ZoneConfig,
} from '../vendor/topology-ds.js';
import { clientToUser, userToClient } from './coords.js';
import { balancePage, tidyPage } from '../api/tidy.js';
import { layoutPage, type AutoLayoutOptions } from '../api/autolayout.js';
import {
  LAYOUT_RULES,
  zoneStrays,
  nodeFootprint,
  rectGap,
} from '../api/layout.js';
import { builtinNodeLabel, isBuiltinNodeType } from '../api/builtins.js';
import { nodeLabelLines } from '../render/node-labels.js';
import { nodeLabelRect } from '../render/label-placement.js';
import { cloneAnnotations, cloneElements } from './clone.js';
import { courseBeside } from './parallel-links.js';
import {
  zoneEdgeAt,
  zoneEdgeCursor,
  zoneHandlePoints,
  zonePaddingFor,
  zoneSides,
  type ZoneEdge,
} from './zone-resize.js';
import {
  zoneMemberIds,
  zonePadding,
  type ZonePadding,
} from '../render/zone-box.js';
import { stampableLinks } from './stencil.js';
import type { Page } from '../pages/model.js';
import { cascadeEndpointRemoval, pruneEmphasis } from '../pages/cascade.js';
import { recordLinkRemoval } from '../pages/flow-gaps.js';
import type {
  ElementKind,
  FieldPatch,
  WorkspaceOperation,
} from '../workspace/model.js';
import type {
  DocumentStep,
  StepDirection,
} from '../workspace/document-step.js';
import { endPortLabel, withInterfaceLabels } from '../api/hardware.js';
import { portPills, type PortPill } from '../render/port-pills.js';
import { sameSource, type Sourced } from '../api/source.js';
import { layerPage, type LayerDef, type Layered } from '../api/layers.js';
import { captionBounds } from '../render/caption.js';
import {
  cardZoneOf,
  collapsedView,
  expandAllIds,
  zoneChevronRect,
  zoneChevronsSVG,
  zonesInside,
  type CollapsedView,
  type MergedLine,
  type ZoneCard,
} from '../render/collapse.js';
import {
  WHEEL_BURST_MS,
  fromTrackpad,
  wheelAction,
  type WheelMode,
} from './wheel.js';
import {
  distToShape,
  hitTestAnchor,
  hitTestLink,
  hitTestNode,
  hitTestNodeLabel,
  hitTestZone,
  linkPolyline,
  type LinkShape,
  drawnBounds,
  nodeCaptionRect,
  drawnHalf,
  nodesInRect,
  resolvePos,
  distToSegment,
  zoneBounds,
} from './geometry.js';
import type { BoundsRect } from '../api/geometry.js';
import type { BadgePlacement } from './problem-badges.js';
import {
  anchorBox,
  effectiveLinkAttach,
  engineHitBoxes,
} from '../render/link-attach.js';

import { drawnLinkColor, type LinkStyleDef } from '../api/link-styles.js';
import {
  CORNERS,
  cornerOf,
  resizeBox,
  resizeSpec,
  resizeTo,
  type Corner,
  type ResizeSpec,
} from './resize.js';

/** Hit boxes for the anchor-box outline (stock types; custom types default). */
const EDITOR_HIT_BOXES = engineHitBoxes();

const ACCENT = '#01a982';
/** How far a node's selection outline stands off its box, in user units. */
const OUTLINE_PAD = 6;
/** Escape a string for use inside an SVG/HTML attribute value. */
function escXmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
/** Whether a point is in a rect, edges included. */
function inRect(r: BoundsRect, p: { x: number; y: number }): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}
const MUTED = '#7d8a92';
// Match the problems panel's `.prob-error` / `.prob-warning` dot colours
// (src/styles/problems.css) so a badge and its panel row read as the same
// severity.
const PROB_ERROR = '#fc6161';
const PROB_WARN = '#e0a44a';
const LINK_TYPES = [
  'line',
  'tunnel',
  'wireguard',
  'flow',
  'wifi',
  'poe',
  'optical',
  'blocked',
  'packet',
];
const LINK_STYLES = ['straight', 'orthogonal', 'curved'];

/** One undo / redo step of a page. */
interface PageEntry {
  /** The page as it was before the step, as JSON (see `serialize`). */
  page: string;
  /**
   * True when the step resized the canvas (the page's viewBox) as part of
   * what it did: "fit page to content", or a tidy / balance that grew the
   * page. Only then does undoing or redoing the step put the canvas size
   * back. For every other step the size is left as it is now, because it is
   * otherwise edited outside history (`setViewBox`, the sheet size).
   */
  resized: boolean;
  /** What was selected then, for a step that brings it back. */
  selected?: { nodes: string[]; anchors: string[]; links: string[] };
}

/**
 * A step that changed several pages at once. Every page it concerns holds the
 * same entry, and undoing it on one takes it off all of them.
 */
interface DocumentEntry {
  document: DocumentStep;
  /** The pages whose history got it: those it changed and the one on show. */
  holders: readonly string[];
}

type HistoryEntry = PageEntry | DocumentEntry;

/** What the shell does for steps that span pages (see `DocumentEntry`). */
export interface DocumentSteps {
  /** Replace the document. False leaves document and history as they are. */
  take(step: DocumentStep, direction: StepDirection): boolean;
  /** These pages were edited after the step, so it cannot be taken now. */
  blocked(
    step: DocumentStep,
    direction: StepDirection,
    pageIds: readonly string[],
  ): void;
}

/**
 * Page fields a history step never restores, because nothing that edits them
 * pushes an undo step:
 * - `name`: `renamePage`, and the filmstrip, which writes it on the page;
 * - `view`, `panelScale`: set through the MCP page-properties tool only.
 * (`viewBox` is edited both ways; see `PageEntry.resized`. The playback
 * and presentation fields — caption, duration, transition, emphasis,
 * lineJumps, linkAttach, portLabels — all go through `updatePageProps` /
 * `applyEmphasis`, which do push a step, so they are restored.)
 */
const OUTSIDE_HISTORY: ReadonlySet<string> = new Set([
  'name',
  'view',
  'panelScale',
]);

interface DragState {
  startX: number;
  startY: number;
  /** Base positions of every moving element — nodes and anchors alike. */
  base: Map<string, { x: number; y: number }>;
  /** Subset of `base` ids that are anchors (the rest are nodes). */
  anchors: Set<string>;
  moved: boolean;
  /** The element grabbed (drives alignment/spacing guides). */
  primary: string;
  /** Effective (snapped) delta applied to the whole selection. */
  dx: number;
  dy: number;
  /**
   * Where the bends of the links INSIDE the moving block started: a link whose
   * two ends both move keeps its shape, so its waypoints move with them.
   */
  bends: Map<string, { x: number; y: number }[]>;
}

/**
 * What an inline label edit targets: an element's own label, one of a link's
 * two port (end) labels, or a flow path's label. The shell hands the kind and
 * id of a request straight back to `Editor.renameElement`.
 */
export type InlineEditKind =
  | 'node'
  | 'link'
  | 'link-from'
  | 'link-to'
  | 'zone'
  | 'flow';

/**
 * A request to edit an element's label in place (double-click gesture). The
 * editor computes what was hit and where its label anchor sits in *client*
 * coordinates; the shell (main.ts) owns the floating DOM input and commits
 * with `renameElement(kind, id, text)`. `kind: 'empty'` reports a
 * double-click on blank canvas (the quick-add gesture).
 */
export interface InlineEditRequest {
  kind: InlineEditKind | 'empty';
  /**
   * Hit element id; null for 'empty'. For 'link-from' / 'link-to' it is the
   * link's id (the kind says which end).
   */
  id: string | null;
  /** Current label text ('' when unset). */
  current: string;
  /** Anchor for the floating editor, in viewport (client) coordinates. */
  clientX: number;
  clientY: number;
  /** Model-space point of the double-click (used by quick-add placement). */
  pageX: number;
  pageY: number;
}

/**
 * A link dragged out from a node and released over empty canvas — the shell
 * offers a "create + connect" picker at the drop point (draw.io-style).
 */
export interface ConnectEmptyRequest {
  /** The source node the pending link starts from. */
  from: string;
  clientX: number;
  clientY: number;
  pageX: number;
  pageY: number;
}

type Guide =
  | { kind: 'align'; x1: number; y1: number; x2: number; y2: number }
  | {
      kind: 'spacing';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      ticks: { x: number; y: number }[];
      label: string;
      labelX: number;
      labelY: number;
    };

/** Node style keys the format painter copies (appearance, never identity). */
const NODE_FORMAT_KEYS = ['color', 'labelColor', 'opacity'] as const;
/** Link style keys the format painter copies (type + line style, never wiring). */
const LINK_FORMAT_KEYS = [
  'type',
  'color',
  'lineStyle',
  'dashed',
  'strokeWidth',
  'flowSpeed',
  'flowParticles',
  'reverseFlow',
] as const;

/**
 * Link fields an inspector edit applies to every selected link, not just the
 * primary: appearance and behaviour. Anything that is per-link data
 * (endpoints, bends, labels and their offsets, interfaces, bundles) is not
 * here, so editing it changes the primary only.
 */
const SHARED_LINK_KEYS: ReadonlySet<string> = new Set([
  ...LINK_FORMAT_KEYS,
  'style',
  'layer',
  'dots',
  'opacity',
  'labelScale',
  'cornerRadius',
  'bandwidth',
  'transport',
  'locked',
]);

/**
 * The size limits of the view window, in page units: how far in (smallest)
 * and out (largest) the wheel, the zoom buttons, a pinch and `zoomTo` go.
 */
const VIEW_W_MIN = 80;
const VIEW_W_MAX = 8000;
const VIEW_H_MIN = 53;
const VIEW_H_MAX = 5333;

/**
 * Link fields that belong to the centre label. When a node is inserted on a
 * link they stay with the first half (see `Editor.insertNodeOnLink`).
 */
const CENTRE_LABEL_KEYS: ReadonlySet<string> = new Set([
  'label',
  'labelOffset',
  'labelWidth',
]);

/** How far (x and y) a pasted or duplicated copy lands from its original. */
const CLONE_STEP = 24;

/** Elements copied as one block: whatever belongs to it travels with it. */
interface Block {
  nodes: NodeConfig[];
  links: LinkConfig[];
  anchors: AnchorConfig[];
  /** The flows that run inside the block from their first stop to the last. */
  flowPaths: FlowPathConfig[];
  /** The badges on the block's nodes. */
  policyMarkers: PolicyMarkerConfig[];
}

/** What copy and cut leave for paste. */
interface Clip extends Block {
  /**
   * Links that lead out of the block, or were taken without any block: a
   * paste joins them to the things they joined, where those are on the page.
   */
  loose: LinkConfig[];
  /**
   * The zones the block is in, each with those of its own members that were
   * taken. `whole`: everything in it was, the zones inside it included.
   */
  zones: { zone: ZoneConfig; whole: boolean }[];
  /** What was cut out of the frame's emphasis. `all`: nothing was left in it. */
  emphasis: { ids: string[]; all: boolean };
  /** Taken off the page (cut), so a paste puts it back where it belonged. */
  cut: boolean;
  /** The page it was taken from; null once another document is open. */
  home: string | null;
}

/** How much room `quickConnect` keeps from the glyphs already on the page:
 * enough that neither covers the other's caption. */
const SPOT_CLEARANCE = 40;

/** The order `clearSpot` tries directions in: down-right first, up-left last. */
const SPOT_DIRECTIONS: readonly (readonly [number, number])[] = [
  [1, 1],
  [1, 0],
  [0, 1],
  [1, -1],
  [-1, 1],
  [0, -1],
  [-1, 0],
  [-1, -1],
];

/**
 * How far into its glyph a connection dot can be grabbed, as a fraction of
 * the glyph's half-extent on that axis (see `connectionDotHit`).
 */
const DOT_DEPTH = 0.3;

/** Ring colour for `Editor.spotlight` (the Problems panel's warning amber). */
const SPOTLIGHT = '#e0a44a';

/**
 * What can be selected at one time: nodes and anchors (they drag, nudge and
 * delete as one block), with or without links, or links alone (the first is
 * the primary), or one zone.
 */
type Selection =
  | {
      nodes?: Iterable<string>;
      anchors?: Iterable<string>;
      links?: Iterable<string>;
    }
  | { zone: string };

/** Whether zone `id` is inside zone `outer`, going by who is in whom. */
function isWithin(
  id: string,
  outer: string,
  parents: ReadonlyMap<string, string | undefined>,
): boolean {
  const seen = new Set<string>();
  for (
    let up = parents.get(id);
    up !== undefined && !seen.has(up);
    up = parents.get(up)
  ) {
    if (up === outer) return true;
    seen.add(up);
  }
  return false;
}

export class Editor {
  /**
   * The selection. It has three families and at most ONE of them holds
   * anything at a time: a block of nodes + anchors (`sel`, `selAnchors`) and
   * the links selected with them (`selBlockLinks`, as Select all does), links
   * alone (`linkSel` is the primary, `linkSelExtra` the rest of a
   * multi-selection) or one zone (`zoneSel`). `anchorSel` mirrors a lone
   * selected anchor for the inspector.
   *
   * `linkSel` is null while links are part of a block, so what edits one link
   * (its handles, its inspector, swap, straighten) stays off; what covers
   * everything selected (Delete, Lock, colour) reads `selectedLinkIds()`.
   *
   * All of these are written by `setSelection` and nowhere else. A command
   * that selects something states the whole new selection there, so it can
   * never leave another family's selection behind for Delete to act on. The
   * sets are typed read-only to keep it that way.
   */
  private sel: ReadonlySet<string> = new Set<string>();
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  /**
   * Undo/redo stacks stashed per page id while other pages are edited (#204):
   * switching frames must not destroy the ability to undo edits made there.
   * Bounded: each stack is capped (see `snapshot`), and only the most recently
   * left MAX_STASHED_HISTORIES pages keep a stash (insertion-ordered eviction).
   */
  private histories = new Map<
    string,
    { undo: HistoryEntry[]; redo: HistoryEntry[] }
  >();
  private static readonly MAX_STASHED_HISTORIES = 32;
  /** Set by the shell, which owns the document this page belongs to. */
  documentSteps: DocumentSteps | null = null;
  /**
   * Gesture-native operation buffer (Packet S2). Each mutating gesture records
   * the semantic `WorkspaceOperation`(s) it just performed here, right where it
   * mutates `this.page`. The workspace commit layer drains this via
   * `takePendingOperations()` and — when the emitted ops reproduce the current
   * document exactly — commits them instead of a reconstructed snapshot diff, so
   * agent-visible history reflects the user's intent. Anything left un-emitted
   * (the long tail, plus undo/redo/page-switch) falls back to the diff adapter,
   * which is why partial coverage is safe. See `syncWorkspace`.
   */
  private pendingOps: WorkspaceOperation[] = [];
  grid = 20;
  snap = true;
  gridVisible = true;
  /** Calm canvas: render without animations (a view preference). */
  calm = false;
  /** Ambient backdrop level: 'off' | 'static' | 'animated' (a view preference). */
  ambient: 'off' | 'static' | 'animated' = 'animated';
  /** Render the canvas backdrop/grid/vignette for the light theme (#8). */
  light = false;
  /** Active brand palette — remaps the engine's accent colours on canvas (#7). */
  palette: BrandPalette | undefined = undefined;

  private drag: DragState | null = null;
  /** A drag of the selected zone's edge or corner. */
  private zoneResize: {
    id: string;
    edge: ZoneEdge;
    /** The zone's box and paddings when it was pressed. */
    box: BoundsRect;
    padding: ZonePadding;
    start: { x: number; y: number };
    moved: boolean;
  } | null = null;
  /**
   * The pointer whose press started the gesture in flight (it holds the
   * overlay's pointer capture), or null when no gesture is.
   */
  private gesturePointer: number | null = null;
  /**
   * The undo entry the gesture in flight pushed when it first changed the
   * page, and the redo stack that entry replaced: what `cancelGesture` puts
   * back so a cancelled gesture leaves no trace in history.
   */
  private gestureUndo: { entry: PageEntry; redo: HistoryEntry[] } | null = null;
  /**
   * A press on a bend handle of the selected link. `index` is the waypoint
   * being dragged; with `insert` set the press was on a segment's "+" handle
   * and the waypoint does not exist yet — it is inserted at `index`, at that
   * point, once the press turns into a drag. `moved` flips when the pointer
   * has travelled past `start` by the drag threshold: a plain click on a
   * handle changes nothing.
   */
  private wpDrag: {
    index: number;
    moved: boolean;
    start?: { x: number; y: number };
    insert?: { x: number; y: number };
  } | null = null;
  private marquee: { x0: number; y0: number; x1: number; y1: number } | null =
    null;
  /** Pan/zoom window in page coordinates (the displayed viewBox). */
  private view = { x: 0, y: 0, w: 1050, h: 700 };
  private viewInsets?: () => { right: number; bottom: number };
  private pan: { startClientX: number; startClientY: number } | null = null;
  /** What a plain wheel event does (see `setWheelMode`). */
  private wheelMode: WheelMode = 'auto';
  /** The device guess for the wheel gesture in flight, and when it last moved. */
  private wheelBurst: { trackpad: boolean; at: number } | null = null;
  /** Spacebar held → left-drag pans (hand mode), like Figma/Sketch. */
  private spaceHeld = false;
  /** Dedicated Hand tool active → left-drag pans without holding Space. */
  private handTool = false;
  private nodeSeq = 0;
  /** Smart guides computed during the current drag (alignment + spacing). */
  private guides: Guide[] = [];
  /** The pattern-filled rect backing the infinite grid (tracks the view). */
  private gridRect: SVGRectElement | null = null;
  /** Cached badge circle/text pairs so `applyView` can resize them in place
   *  as the zoom level changes (see `updateBadgeSizes`), the same trick
   *  `gridRect` uses for the grid fill. */
  private badgeEls: { circle: SVGCircleElement; text: SVGTextElement }[] = [];
  /** Active tool: select/move, draw-link, or drop-anchor. */
  tool: 'select' | 'link' | 'anchor' = 'select';
  private linkStart: string | null = null;
  /** Where the press that chose `linkStart` went down (client pixels), until
   * its release: a press dragged to another element links the two. */
  private linkPress: { x: number; y: number } | null = null;
  private linkCursor: { x: number; y: number } | null = null;
  /**
   * A link being dragged out from a node's edge while the Select tool is active
   * (so you don't have to switch to the Link tool). `moved` flips once the drag
   * passes a small threshold; a press that never moves falls through to a plain
   * click-select.
   */
  private dragLink: {
    from: string;
    start: { x: number; y: number };
    cursor: { x: number; y: number };
    moved: boolean;
    /** Set when the drag started on a quick-connect chevron (its direction). */
    dir?: 'n' | 'e' | 's' | 'w';
  } | null = null;
  /**
   * A link label being repositioned by drag — the centre label or an endpoint
   * (port) label. The drag accumulates a doc-space delta into the link's
   * label/from/toLabelOffset, so the chip follows the cursor regardless of the
   * engine's per-type default placement. `moved` gates the undo snapshot.
   */
  private labelDrag: {
    lid: string;
    which: 'centre' | 'from' | 'to';
    ox: number;
    oy: number;
    startX: number;
    startY: number;
    moved: boolean;
    /** The label's rendered centre at drag start (doc coords), for guides. */
    basePos: { x: number; y: number } | null;
    /** Other labels' rendered centres at drag start, for alignment snapping. */
    others: { x: number; y: number }[];
  } | null = null;
  /** Transient guides drawn while dragging a label (tether home + alignment). */
  private labelGuides: {
    kind: 'tether' | 'align';
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }[] = [];
  /** Node currently under the cursor in Select mode (drives connection dots). */
  private hoverNode: string | null = null;
  /** Elements ringed by `spotlight` (a Problems-panel click), until cleared. */
  private spotlit: { kind: 'node' | 'link' | 'zone'; id: string }[] = [];
  private spotlightTimer: ReturnType<typeof setTimeout> | undefined;
  private _linkSel: string | null = null;
  /**
   * Links selected alongside `linkSel` (Shift / Ctrl / Cmd-click). `linkSel`
   * stays the primary: it owns the inspector and the bend / end handles.
   * Deleting and style edits apply to the whole set.
   */
  private linkSelExtra: ReadonlySet<string> = new Set<string>();
  /** Links selected together with nodes or anchors (see `sel`). */
  private selBlockLinks: ReadonlySet<string> = new Set<string>();
  /** The primary selected link (read-only: see `setSelection`). */
  private get linkSel(): string | null {
    return this._linkSel;
  }
  private linkSeq = 0;
  /**
   * The single selected anchor (drives the inspector). Mirrors `selAnchors`
   * when exactly one anchor and no nodes are selected; null otherwise.
   */
  private anchorSel: string | null = null;
  /** Multi-selection of anchors (parallel to `sel` for nodes). */
  private selAnchors: ReadonlySet<string> = new Set<string>();
  private anchorSeq = 0;
  private zoneSeq = 0;
  private flowSeq = 0;
  private markerSeq = 0;
  /** The selected zone region (clicked on canvas), or null. */
  private zoneSel: string | null = null;
  /**
   * A press on a zone's empty interior, until it is clear what it becomes: a
   * drag moves the zone, a release in place selects it.
   */
  private zonePress: string | null = null;
  /**
   * Set with `zonePress` when the press was on a collapsed zone's card:
   * released in place it expands the zone (with Alt, every zone inside it
   * too) where a press on a frame's empty space only selects.
   */
  private cardPress: { inside: boolean } | null = null;
  /**
   * The card a click has just expanded, so a double-click can take that back
   * and rename the zone: the first click of a double-click is a click.
   */
  private cardOpened: {
    zoneId: string;
    ids: string[];
    step: PageEntry;
    at: number;
  } | null = null;
  /**
   * Rendered link geometry sampled from the art DOM (id → polylines), filled
   * lazily per link and dropped whenever the art re-renders. Lets hit-testing
   * and the selection highlight follow the route actually drawn (orthogonal
   * auto-routes, curves, parallel fan-out) instead of the centre-to-centre line.
   */
  private linkShapes = new Map<string, LinkShape | null>();
  /** See `linkGroups`; null until it is asked for after an art render. */
  private linkGroupIndex: Map<string, Element[]> | null = null;
  /** Dragging one end of the selected link to re-attach it elsewhere. */
  private endDrag: {
    lid: string;
    end: 'from' | 'to';
    start: { x: number; y: number };
    cursor: { x: number; y: number };
    moved: boolean;
  } | null = null;
  /** Dragging a corner handle of the selected node to resize it. */
  private resize: {
    id: string;
    spec: ResizeSpec;
    corner: Corner;
    /** The box when the drag began, and where in the handle it was grabbed. */
    box: BoundsRect;
    grab: { x: number; y: number };
    start: { x: number; y: number };
    moved: boolean;
  } | null = null;
  /** Copy/paste buffer (cloned elements, page-independent). */
  private clipboard: Clip | null = null;
  /** Format-painter buffer: a copied node/link style to brush onto others. */
  private formatClip: {
    kind: 'node' | 'link';
    style: Record<string, unknown>;
  } | null = null;
  /** True while a run of arrow-nudges is coalescing into one undo entry. */
  private nudgeActive = false;
  private nudgeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Pending coalesced art render (rAF handle), or 0 when none is queued. */
  private artRaf = 0;
  /** Inline label-edit requests (double-click) go to the shell through this. */
  private onInlineEdit: ((req: InlineEditRequest) => void) | null = null;
  /** Link-to-empty-canvas releases go to the shell through this (quick-connect). */
  private onConnectEmpty: ((req: ConnectEmptyRequest) => void) | null = null;
  /** Ctrl/Cmd+click on an element with an `href` opens it through this. */
  private onOpenHref: ((href: string) => void) | null = null;
  /** Live touch points (pointerId → client position) for pinch detection. */
  private touches = new Map<number, { x: number; y: number }>();
  /** Active two-finger pinch: the gesture's start geometry + start view. */
  private pinch: {
    startDist: number;
    startMid: { x: number; y: number };
    startView: { x: number; y: number; w: number; h: number };
  } | null = null;

  constructor(
    private art: SVGSVGElement,
    private overlay: SVGSVGElement,
    public page: Page,
    /** Called after any change that should re-sync external UI (e.g. thumbnails). */
    private onChange: () => void = () => {},
    /** Called whenever the selection size changes (drives the align toolbar). */
    private onSelect: (count: number) => void = () => {},
    /** Called when the selected link changes (drives the link toolbar). */
    private onLinkSelect: (linkId: string | null) => void = () => {},
    /** Called when the selected anchor changes (drives the anchor inspector). */
    private onAnchorSelect: (anchorId: string | null) => void = () => {},
    /** Called whenever the view (pan/zoom/page) changes (drives the status bar). */
    private onView: () => void = () => {},
    /** Called when the selected zone changes (drives the zone inspector). */
    private onZoneSelect: (zoneId: string | null) => void = () => {},
  ) {
    this.view = this.computeFitView();
    this.bind();
    this.renderArt();
    this.renderOverlay();
  }

  /**
   * Switch to editing a different page (resets selection + view). History is
   * per-page: the outgoing page's undo/redo stacks are stashed under its id
   * and the incoming page's stacks restored (empty if none), so a frame switch
   * never destroys history (#204).
   */
  setPage(page: Page): void {
    if (page !== this.page) {
      this.stashHistory();
      const stashed = this.histories.get(page.id);
      this.histories.delete(page.id);
      this.undoStack = stashed?.undo ?? [];
      this.redoStack = stashed?.redo ?? [];
    }
    this.page = page;
    this.endNudgeRun(); // a nudge run never continues on another page
    // The fresh page starts with nothing selected; the shell is told below,
    // unconditionally, because the page itself changed.
    this.setSelection(null, true);
    // A page switch (or a whole-document open) changes the commit baseline; any
    // ops buffered for the old page are dropped so the sync cleanly falls back
    // to the snapshot diff rather than committing stale intent.
    this.pendingOps = [];
    this.drag = null;
    this.resize = null;
    this.zoneResize = null;
    this.marquee = null;
    this.wpDrag = null;
    this.labelDrag = null;
    this.gesturePointer = null;
    this.gestureUndo = null;
    this.linkStart = null;
    this.linkPress = null;
    this.dragLink = null;
    this.endDrag = null;
    this.zonePress = null;
    this.cardPress = null;
    this.hoverNode = null;
    this.emphasisPreview = null; // a preview belongs to the page it was made on
    this.dropLink = null;
    this.view = this.computeFitView();
    this.renderArt();
    this.renderOverlay();
    this.fireSelect();
    this.fireLinkSelect();
    this.fireAnchorSelect();
    this.fireZoneSelect();
  }

  /** Re-render the current page (e.g. after a custom node type changed). */
  refresh(): void {
    this.renderArt();
    this.renderOverlay();
  }

  /** Arrange the current page with a layout algorithm (grid/hierarchical/…). */
  layout(opts: AutoLayoutOptions): void {
    const size = this.page.viewBox;
    const changed = this.attempt(() => {
      const moved = layoutPage(this.page, opts) > 0;
      const grew = this.page.viewBox !== size;
      if (grew) this.markResized();
      return moved || grew;
    });
    if (!changed) return;
    // A page that grew has parts the view may not show: frame it afresh.
    if (this.page.viewBox !== size) this.resetView();
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }

  /** Auto-arrange the current page (grid-snap + de-overlap); page grows to fit. */
  tidy(): void {
    const changed = this.attempt(() => {
      // Don't clamp into the page — the page is effectively unlimited and
      // grows to wrap the result, so a big topology spreads out instead of
      // being squeezed.
      const moved = tidyPage(this.page, { keepInBounds: false });
      const grew = this.growPageToFit();
      if (grew) this.markResized();
      return moved > 0 || grew;
    });
    if (!changed) return;
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }

  /**
   * Move node labels away from links (render/label-auto): one undo step;
   * returns how many labels moved. Hand-placed labels are left alone.
   */
  autoLabels(customNodes?: CustomNodeSpec[]): number {
    let changed = 0;
    const any = this.attempt(() => {
      changed = autoPlaceLabels(this.page, {
        ...(customNodes ? { customNodes } : {}),
      }).changed;
      return changed > 0;
    });
    if (!any) return 0;
    this.renderArt();
    this.renderOverlay();
    this.onChange();
    return changed;
  }

  /** Balance the layout: de-overlap, align rows/columns, centre; page grows to fit. */
  balance(): void {
    const changed = this.attempt(() => {
      const moved =
        tidyPage(this.page, { keepInBounds: false }) + balancePage(this.page);
      const grew = this.growPageToFit();
      if (grew) this.markResized();
      return moved > 0 || grew;
    });
    if (!changed) return;
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }

  /**
   * Resize the page (viewBox) to wrap all content with a margin — the manual
   * "make the frame match what I've drawn" action. Grows or shrinks, and reframes
   * the view to show the result. Undoable; a no-op when already a tight fit.
   */
  fitPageToContent(): void {
    const b = this.contentBounds();
    if (!b) return;
    const M = 48;
    const vb = `${Math.round(b.x - M)} ${Math.round(b.y - M)} ${Math.round(b.w + 2 * M)} ${Math.round(b.h + 2 * M)}`;
    if (vb === this.page.viewBox) return;
    this.snapshot();
    this.markResized();
    this.setViewBox(vb);
  }

  /**
   * Grow the page (viewBox) so it contains all content + a margin — never
   * shrinks. Used by the layout tools so arranging a large topology expands the
   * page instead of cramming the nodes inward. Returns true if the page changed.
   */
  private growPageToFit(): boolean {
    const b = this.contentBounds();
    if (!b) return false;
    const M = 40;
    const [vx, vy, vw, vh] = this.page.viewBox.split(/\s+/).map(Number) as [
      number,
      number,
      number,
      number,
    ];
    const minX = Math.min(vx, Math.round(b.x - M));
    const minY = Math.min(vy, Math.round(b.y - M));
    const maxX = Math.max(vx + vw, Math.round(b.x + b.w + M));
    const maxY = Math.max(vy + vh, Math.round(b.y + b.h + M));
    const nvb = `${minX} ${minY} ${maxX - minX} ${maxY - minY}`;
    if (nvb === this.page.viewBox) return false;
    this.page.viewBox = nvb;
    return true;
  }

  /** Reset pan/zoom to frame the page's content (falls back to the page box). */
  resetView(): void {
    this.view = this.computeFitView();
    this.applyView();
  }

  /**
   * Supply the on-screen insets (px) taken by floating panels (inspector,
   * minimap) so fit-to-content frames the *visible* canvas area rather than
   * tucking edge content behind a panel. Optional; defaults to no insets.
   */
  setViewInsets(fn: () => { right: number; bottom: number }): void {
    this.viewInsets = fn;
  }

  /** Axis-aligned bounds of all drawn content (nodes, their labels, anchors
   * and zone boxes), or null for an empty page. */
  contentBounds(): {
    x: number;
    y: number;
    w: number;
    h: number;
  } | null {
    return pageContentBounds(this.page);
  }

  /**
   * Compute a view that frames the page's content (with padding), scaled so the
   * content fits the *visible* canvas area — the overlay minus any panel insets
   * — and centred within it. Falls back to the page viewBox when the page is
   * empty or the canvas hasn't been laid out yet.
   */
  private computeFitView(): { x: number; y: number; w: number; h: number } {
    const b = this.contentBounds();
    if (!b) return parseViewBox(this.page.viewBox);
    // The caption stands at the foot of the page, wherever the drawing is.
    const c = captionBounds(this.page);
    if (!c) return this.frameView(b);
    const x = Math.min(b.x, c.x);
    const y = Math.min(b.y, c.y);
    return this.frameView({
      x,
      y,
      w: Math.max(b.x + b.w, c.x + c.w) - x,
      h: Math.max(b.y + b.h, c.y + c.h) - y,
    });
  }

  /**
   * The view that frames a box of page content with padding, centred in the
   * visible part of the canvas (see `setViewInsets`). `maxZoom` caps how far
   * it zooms in (1 = 100%): framing one small node should not blow it up.
   */
  private frameView(
    b: BoundsRect,
    maxZoom = Infinity,
  ): { x: number; y: number; w: number; h: number } {
    const pad = Math.max(40, 0.06 * Math.max(b.w, b.h));
    const cw = b.w + 2 * pad;
    const ch = b.h + 2 * pad;
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const rect = this.overlay.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0)
      return { x: cx - cw / 2, y: cy - ch / 2, w: cw, h: ch };
    const insets = this.viewInsets?.() ?? { right: 0, bottom: 0 };
    const visW = Math.max(1, rect.width - Math.max(0, insets.right));
    const visH = Math.max(1, rect.height - Math.max(0, insets.bottom));
    // Page units per pixel needed to fit the content into the visible sub-rect.
    const scale = Math.max(cw / visW, ch / visH, 1 / maxZoom);
    // The view spans the whole canvas element at that scale; the content is
    // centred over the visible region, leaving the panel gutters as empty canvas.
    const visCenterX = (rect.width - Math.max(0, insets.right)) / 2;
    const visCenterY = (rect.height - Math.max(0, insets.bottom)) / 2;
    return {
      x: cx - visCenterX * scale,
      y: cy - visCenterY * scale,
      w: rect.width * scale,
      h: rect.height * scale,
    };
  }

  /**
   * Frame the selection: the selected nodes with their captions, the selected
   * anchors, the selected links along their drawn route, or the selected
   * zone. Zooms out as far as needed to show it all and in to 100% at most.
   * Returns false, changing nothing, when nothing is selected.
   */
  zoomToSelection(): boolean {
    const b = this.selectionBounds();
    if (!b) return false;
    this.view = this.frameView(b, 1);
    this.applyView();
    return true;
  }

  /** The box around everything selected, as drawn; null with no selection. */
  private selectionBounds(): BoundsRect | null {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    const grow = (r: BoundsRect): void => {
      x0 = Math.min(x0, r.x);
      y0 = Math.min(y0, r.y);
      x1 = Math.max(x1, r.x + r.w);
      y1 = Math.max(y1, r.y + r.h);
    };
    for (const n of this.page.nodes) {
      if (!this.sel.has(n.id)) continue;
      grow(drawnBounds(n));
      const caption = nodeCaptionRect(n, 0);
      if (caption) grow(caption);
    }
    for (const a of this.page.anchors)
      if (this.selAnchors.has(a.id)) grow({ x: a.x, y: a.y, w: 0, h: 0 });
    const links = new Set(this.selectedLinkIds());
    for (const link of this.page.links) {
      if (!links.has(link.id)) continue;
      const route = this.linkShape(link.id) ?? [linkPolyline(this.page, link)];
      for (const poly of route)
        for (const p of poly) grow({ x: p.x, y: p.y, w: 0, h: 0 });
    }
    const zone = this.getSelectedZone();
    const zb = zone ? this.zoneRect(zone) : null;
    if (zb) grow(zb);
    return Number.isFinite(x0)
      ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
      : null;
  }

  /**
   * Set the zoom to an absolute scale: 1 is 100%, one page unit per CSS pixel
   * (the number `zoom()` reports). The middle of the viewport stays where it
   * is, and the scale is held to the same limits as the wheel and the zoom
   * buttons.
   */
  zoomTo(scale: number): void {
    if (!Number.isFinite(scale) || scale <= 0) return;
    const rect = this.overlay.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const cx = this.view.x + this.view.w / 2;
    const cy = this.view.y + this.view.h / 2;
    const w = clamp(rect.width / scale, VIEW_W_MIN, VIEW_W_MAX);
    const h = clamp(rect.height / scale, VIEW_H_MIN, VIEW_H_MAX);
    this.view = { x: cx - w / 2, y: cy - h / 2, w, h };
    this.applyView();
  }

  /**
   * What a plain wheel event (no Ctrl / Cmd / Shift) does on the canvas:
   * 'zoom' zooms at the cursor, 'pan' scrolls the view, and 'auto' (the
   * default) tells a mouse wheel from a trackpad for each event, zooming on
   * the first and panning on the second. Ctrl / Cmd + wheel always zooms and
   * Shift + wheel always pans sideways.
   */
  setWheelMode(mode: WheelMode): void {
    this.wheelMode = mode;
  }
  /** The current wheel mode (see `setWheelMode`). */
  getWheelMode(): WheelMode {
    return this.wheelMode;
  }

  /** Convert a viewport (client) point to page coordinates. */
  clientToPage(clientX: number, clientY: number): { x: number; y: number } {
    return clientToUser(this.overlay, clientX, clientY);
  }

  /** The current pan/zoom window (page coordinates) — drives the minimap. */
  getView(): { x: number; y: number; w: number; h: number } {
    return { ...this.view };
  }

  /** Center the view on a page point, keeping the current zoom. */
  panTo(cx: number, cy: number): void {
    this.view.x = cx - this.view.w / 2;
    this.view.y = cy - this.view.h / 2;
    this.applyView();
  }

  /** Select a single node and center the view on it (Find / jump-to-element). */
  focusNode(id: string): void {
    this.selectElement('node', id, { center: true });
  }

  /** Select a single link and center the view on its midpoint (click-to-locate). */
  focusLink(id: string): void {
    this.selectElement('link', id, { center: true });
  }

  /**
   * Make one element of the current page the whole selection, by id. With
   * `center` the view also pans to put it in the middle, at the current
   * zoom; without it the view stays where it is. Returns false, leaving the
   * selection alone, when the page has no such element (Find calls this
   * after switching to the page a match is on).
   */
  selectElement(
    kind: 'node' | 'link' | 'zone' | 'anchor',
    id: string,
    opts: { center?: boolean } = {},
  ): boolean {
    // Behind a collapsed zone's card: nothing of it is there to select. The
    // card is ringed and brought into view, and the host is told which zone
    // to open (it never opens by itself).
    const behind = this.collapsedZoneOf(kind, id);
    if (behind !== null) {
      this.setSelection(null);
      const card = this.collapseView().cards.find((c) => c.zoneId === behind);
      if (opts.center && card)
        this.panTo(
          card.rect.x + card.rect.w / 2,
          card.rect.y + card.rect.h / 2,
        );
      this.ring([{ kind: 'zone', id: behind }]);
      this.spotlightTimer = setTimeout(() => this.clearSpotlight(), 6000);
      this.onCollapsedTarget(id, behind);
      return true;
    }
    const hidden = this.hiddenLayerOf(id);
    let middle: { x: number; y: number } | null = null;
    if (kind === 'node' || kind === 'anchor') {
      const el = (kind === 'node' ? this.page.nodes : this.page.anchors).find(
        (e) => e.id === id,
      );
      if (!el) return false;
      this.setSelection(kind === 'node' ? { nodes: [id] } : { anchors: [id] });
      middle = { x: el.x, y: el.y };
    } else if (kind === 'link') {
      const link = this.page.links.find((l) => l.id === id);
      if (!link) return false;
      this.setSelection({ links: [id] });
      const a = resolvePos(this.page, link.from);
      const b = resolvePos(this.page, link.to);
      if (a && b) middle = midpoint(a, b);
    } else {
      const zone = this.page.zones.find((z) => z.id === id);
      if (!zone) return false;
      this.setSelection({ zone: id });
      const b = this.zoneRect(zone) ?? zoneBounds(this.page, zone);
      if (b) middle = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    }
    if (hidden) {
      this.setSelection(null);
      this.onHiddenTarget(id, hidden);
    }
    if (opts.center && middle) this.panTo(middle.x, middle.y);
    this.renderOverlay();
    return true;
  }

  /**
   * Called when something asked to select an element that is not drawn, with
   * the layer that hides it. The host says so and offers to show the layer.
   */
  onHiddenTarget: (id: string, layer: string) => void = () => {};

  /**
   * Called when something asked to select an element that is behind a
   * collapsed zone's card, with that zone. The host says so and offers to
   * expand it.
   */
  onCollapsedTarget: (id: string, zoneId: string) => void = () => {};

  /** The hidden layer an element of this page is on, or null when it shows. */
  private hiddenLayerOf(id: string): string | null {
    if (this.shown(id)) return null;
    const { nodes, links, zones } = this.page;
    const el = (id: string): (Layered & { id: string }) | undefined =>
      nodes.find((n) => n.id === id) ??
      links.find((l) => l.id === id) ??
      zones.find((z) => z.id === id);
    // A link also goes when the layer of a node at one of its ends does.
    const link = links.find((l) => l.id === id);
    const drawn = new Set(this.hitPage().nodes.map((n) => n.id));
    const end = link
      ? [link.from, link.to].find(
          (e) => nodes.some((n) => n.id === e) && !drawn.has(e),
        )
      : undefined;
    return el(end ?? id)?.layer ?? null;
  }

  /**
   * Enter/leave spacebar pan ("hand") mode: while held, a left-drag pans the
   * canvas instead of selecting, and the cursor shows a grab hand.
   */
  setSpacePan(on: boolean): void {
    if (this.spaceHeld === on) return;
    this.spaceHeld = on;
    // Don't fight an in-progress drag's "grabbing" cursor.
    if (!this.pan) this.overlay.style.cursor = on ? 'grab' : this.handCursor();
  }

  /**
   * The dedicated Hand (pan) tool: a sticky version of spacebar-pan. While on,
   * a left-drag pans the canvas (like holding Space) until toggled off. The
   * keyboard pan still works regardless.
   */
  setHandTool(on: boolean): void {
    if (this.handTool === on) return;
    this.handTool = on;
    if (!this.pan) this.overlay.style.cursor = this.handCursor();
  }
  /** Whether the sticky Hand tool is currently active. */
  isHandActive(): boolean {
    return this.handTool;
  }
  /** Resting cursor for the overlay given the current pan affordances. */
  private handCursor(): string {
    return this.spaceHeld || this.handTool ? 'grab' : '';
  }

  /* ── page properties ──────────────────────────────────────────── */

  /**
   * Set the page's viewBox (canvas extent) and reframe to it. Not placed on the
   * undo stack — a structural change like the filmstrip rename, kept out so that
   * undoing node edits never resets pan/zoom. Undoing an earlier step does not
   * bring the old size back either (see `PageEntry.resized`).
   */
  setViewBox(vb: string): void {
    if (this.page.viewBox !== vb) this.emitPagePatch({ set: { viewBox: vb } });
    this.page.viewBox = vb;
    this.view = parseViewBox(vb);
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }

  /** Rename the current page (shown in the filmstrip). Not on the undo stack. */
  renamePage(name: string): void {
    if (this.page.name !== name) this.emitPagePatch({ set: { name } });
    this.page.name = name;
    this.onChange();
  }

  /**
   * Patch the page's storytelling/playback fields (caption / duration /
   * transition). Undoable — unlike name/viewBox these are frame content, and
   * history must restore them (#205). `undefined` clears a field. Pass
   * `commit=false` during continuous edits (caption typing) so a run of
   * keystrokes snapshots once, mirroring `updateNode`.
   */
  updatePageProps(
    patch: Partial<
      Pick<
        Page,
        | 'caption'
        | 'duration'
        | 'transition'
        | 'lineJumps'
        | 'linkAttach'
        | 'portLabels'
      >
    >,
    commit = true,
  ): void {
    const keys = Object.keys(patch) as (keyof typeof patch)[];
    const before: Record<string, unknown> = {};
    for (const key of keys) before[key] = this.page[key];
    const fp = this.patchFromChange(before, patch, keys);
    if (!fp) return;
    if (commit) this.snapshot();
    for (const key of keys) {
      if (patch[key] === undefined) delete this.page[key];
      else (this.page as unknown as Record<string, unknown>)[key] = patch[key];
    }
    this.emitPagePatch(fp);
    // lineJumps / linkAttach / portLabels change the drawn art itself (the
    // engine's chips come off in pill mode), not just the overlay.
    if (
      keys.includes('lineJumps') ||
      keys.includes('linkAttach') ||
      keys.includes('portLabels')
    )
      this.renderArt();
    this.renderOverlay(); // caption renders via the overlayExtra hook
    this.onChange();
  }

  /* ── rendering ────────────────────────────────────────────────── */

  /** Apply the current pan/zoom window to both layers' viewBox. */
  private applyView(): void {
    this.normalizeView();
    const vb = `${this.view.x} ${this.view.y} ${this.view.w} ${this.view.h}`;
    this.art.setAttribute('viewBox', vb);
    this.overlay.setAttribute('viewBox', vb);
    this.updateGridFill();
    this.updateBadgeSizes();
    this.onView();
  }

  /**
   * Expand the view to the canvas element's aspect ratio (keeping its centre) so
   * the SVG's preserveAspectRatio='meet' has nothing to letterbox. Without this
   * the art + grid get boxed into a centred band whenever the page aspect ratio
   * differs from the viewport — which reads as a hard "canvas edge" and breaks
   * the infinite-canvas feel. The page bounds still drive export; only what's
   * shown on screen is widened to fill. Idempotent: a view already at the right
   * aspect (or one only panned/zoomed) is left unchanged.
   */
  private normalizeView(): void {
    const rect = this.overlay.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const screen = rect.width / rect.height;
    const view = this.view.w / this.view.h;
    if (Math.abs(view - screen) < 1e-3) return;
    if (view < screen) {
      const nw = this.view.h * screen;
      this.view.x -= (nw - this.view.w) / 2;
      this.view.w = nw;
    } else {
      const nh = this.view.w / screen;
      this.view.y -= (nh - this.view.h) / 2;
      this.view.h = nh;
    }
  }

  /** Re-fit the view to the (possibly resized) canvas element. */
  resync(): void {
    this.applyView();
  }

  /**
   * App-supplied extra render options (e.g. declared layers + their
   * visibility/opacity, B.3) merged into every art render. The `calm` flag is
   * always applied on top.
   */
  private renderOpts: (() => Record<string, unknown>) | null = null;
  /** View-only emphasis drawn in place of the frame's own (previewEmphasis). */
  private emphasisPreview: string[] | null = null;
  /** The link marked as where a drop would land (see `setDropLink`). */
  private dropLink: string | null = null;
  setRenderOpts(fn: (() => Record<string, unknown>) | null): void {
    this.renderOpts = fn;
    this.renderArt();
  }
  /** Re-paint art + overlay (e.g. after a layer's visibility/opacity changed). */
  rerender(): void {
    this.dropHidden();
    this.renderArt();
    this.renderOverlay();
  }

  /**
   * Let go of what is not drawn (its layer was hidden, or it was moved to a
   * hidden one): a selection nobody can see still had its handles and its
   * bar on the canvas, and Delete would have reached it.
   */
  private dropHidden(): void {
    this.pruneSelection();
    if (this.hoverNode && !this.shown(this.hoverNode)) this.hoverNode = null;
  }

  /** Whether a node, link or zone of this page is drawn: its layer shows. */
  private shown(id: string): boolean {
    const page = this.hitPage();
    return (
      [page.nodes, page.links, page.zones].some((all) =>
        all.some((e) => e.id === id),
      ) || this.collapseView().cards.some((c) => c.zoneId === id)
    );
  }

  private renderArt(): void {
    // A pending coalesced render is now redundant — this draws current state.
    if (this.artRaf) {
      cancelAnimationFrame(this.artRaf);
      this.artRaf = 0;
    }
    this.linkShapes.clear();
    this.linkGroupIndex = null;
    this.pills = null;
    renderPageInto(this.art, this.page, this.artOptions());
    // renderPageInto resets the art viewBox to the page's; re-apply the view.
    this.applyView();
  }

  /** What every art render is drawn with. */
  private artOptions(): Record<string, unknown> {
    return {
      ...this.renderOpts?.(),
      // A preview (see `previewEmphasis`) is drawn in place of the frame's own
      // emphasis while it is set; the frame's is untouched.
      emphasis: this.emphasisPreview ?? this.page.emphasis,
      calm: this.calm,
      ambient: this.ambient,
      theme: this.light ? 'light' : 'dark',
      palette: this.palette,
    };
  }

  /**
   * Coalesce art re-renders during continuous interaction (anchor drag, held
   * arrow-nudges, live inspector edits) to at most one per animation frame. The
   * art is the heavy layer — a full engine rebuild + innerHTML swap — so firing
   * it on every pointermove/keystroke is the main source of edit lag on large
   * topologies. The lightweight overlay still updates synchronously, so
   * selection/handles track the cursor with no perceptible delay.
   */
  private scheduleArt(): void {
    if (this.artRaf) return;
    this.artRaf = requestAnimationFrame(() => {
      this.artRaf = 0;
      this.linkShapes.clear();
      this.linkGroupIndex = null;
      renderPageInto(this.art, this.page, this.artOptions());
      this.applyView();
    });
  }

  /** Toggle the calm canvas (animations off) and re-render. */
  setCalm(on: boolean): void {
    this.calm = on;
    this.renderArt();
  }

  /** Set the ambient backdrop level (off/static/animated) and re-render. */
  setAmbient(level: 'off' | 'static' | 'animated'): void {
    this.ambient = level;
    this.renderArt();
  }

  /** Render the canvas for the light or dark theme and re-render (#8). */
  setLight(on: boolean): void {
    this.light = on;
    this.renderArt();
  }

  /** Set the active brand palette (or undefined for the default) and re-render (#7). */
  setPalette(palette: BrandPalette | undefined): void {
    this.palette = palette;
    this.renderArt();
  }

  /**
   * The grid as a single cell tiled (in page coordinates) over a rect that
   * covers the viewport — an "infinite" canvas grid rather than one clipped to
   * the page bounds. The fill rect tracks the pan/zoom window (see
   * `updateGridFill`, called from `applyView`), so the grid keeps filling the
   * screen wherever you scroll. Neutral grey so it reads on dark and light.
   */
  private gridSvg(): string {
    if (!this.gridVisible) return '';
    const g = this.grid;
    const e = this.gridExtent();
    return (
      `<defs><pattern id="tds-grid" width="${g}" height="${g}" patternUnits="userSpaceOnUse">` +
      `<path d="M${g} 0 V ${g} M 0 ${g} H ${g}" stroke="${MUTED}" stroke-opacity="0.18" stroke-width="1" fill="none"/>` +
      `</pattern></defs>` +
      `<rect class="tds-grid" x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" fill="url(#tds-grid)"/>`
    );
  }

  /**
   * Grid fill extent: the current view padded by a full viewport on each side
   * and snapped to the grid, so a fast pan still lands on gridded area before
   * the next `applyView` refresh catches up.
   */
  private gridExtent(): { x: number; y: number; w: number; h: number } {
    const g = this.grid;
    const { x, y, w, h } = this.view;
    return {
      x: Math.floor((x - w) / g) * g,
      y: Math.floor((y - h) / g) * g,
      w: w * 3,
      h: h * 3,
    };
  }

  /**
   * Keep the grid fill covering the viewport as the view pans/zooms — a cheap
   * attribute update on the existing rect, with no overlay rebuild (so panning
   * stays smooth).
   */
  private updateGridFill(): void {
    const r = this.gridRect;
    if (!r) return;
    const e = this.gridExtent();
    r.setAttribute('x', String(e.x));
    r.setAttribute('y', String(e.y));
    r.setAttribute('width', String(e.w));
    r.setAttribute('height', String(e.h));
  }

  /**
   * Keep problem badges at a legible on-screen size as the view pans/zooms —
   * a cheap attribute update on the cached badge shapes, with no overlay
   * rebuild (same trick as `updateGridFill`). Without this, `badgeRadius`
   * would only be recomputed the next time something else forces a full
   * `renderOverlay` (a selection/hover/edit), so a plain wheel-zoom would
   * leave badges shrinking/growing with the canvas instead of staying put.
   */
  private updateBadgeSizes(): void {
    if (this.badgeEls.length === 0) return;
    const r = this.badgeRadius();
    const fontSize = r * 1.15;
    for (const { circle, text } of this.badgeEls) {
      circle.setAttribute('r', String(r));
      text.setAttribute('font-size', String(fontSize));
    }
  }

  private selectionSvg(): string {
    let out = '';
    for (const id of this.sel) {
      const n = this.page.nodes.find((m) => m.id === id);
      if (!n) continue;
      const b = drawnBounds(n);
      const p = OUTLINE_PAD;
      if (n.locked === true) {
        // Locked: muted dashed outline, no drag handles, a small lock glyph.
        out +=
          `<rect x="${b.x - p}" y="${b.y - p}" width="${b.w + p * 2}" height="${b.h + p * 2}" fill="none" stroke="${MUTED}" stroke-width="1.5" stroke-dasharray="3 3" rx="4"/>` +
          `<text x="${b.x + b.w + p - 2}" y="${b.y - p}" text-anchor="end" font-size="11" fill="${MUTED}">🔒</text>`;
        continue;
      }
      out += `<rect x="${b.x - p}" y="${b.y - p}" width="${b.w + p * 2}" height="${b.h + p * 2}" fill="none" stroke="${ACCENT}" stroke-width="1.5" rx="4"/>`;
      // Experimental link anchor box: a faint dashed outline of the box the
      // node's links attach to (its label side extended past the label).
      const la = effectiveLinkAttach(this.page.linkAttach, n);
      if (la) {
        const ab = anchorBox(n, la.pad, EDITOR_HIT_BOXES);
        out += `<rect x="${ab.x}" y="${ab.y}" width="${ab.w}" height="${ab.h}" fill="none" stroke="${ACCENT}" stroke-width="1" stroke-dasharray="4 3" opacity="0.55" rx="3"/>`;
      }
    }
    return out + this.resizeHandlesSvg();
  }

  /**
   * The node the corner handles are on: the one selected element, when it is
   * an unlocked node whose type has a size. Handles are drawn for no other,
   * so a square on a corner always means "drag me".
   */
  private resizable(): { node: NodeConfig; spec: ResizeSpec } | null {
    if (this.tool !== 'select' || this.selectionCount() !== 1) return null;
    const node = this.getSelectedNode();
    if (!node || node.locked === true) return null;
    const spec = resizeSpec(node);
    return spec && { node, spec };
  }

  /** The handles of a node: on the corners of its selection outline. */
  private resizeHandles(
    node: NodeConfig,
  ): { corner: Corner; x: number; y: number }[] {
    const b = resizeBox(node);
    const outline = {
      x: b.x - OUTLINE_PAD,
      y: b.y - OUTLINE_PAD,
      w: b.w + OUTLINE_PAD * 2,
      h: b.h + OUTLINE_PAD * 2,
    };
    return CORNERS.map((corner) => ({ corner, ...cornerOf(outline, corner) }));
  }

  private resizeHandlesSvg(): string {
    const target = this.resizable();
    if (!target) return '';
    const s = this.handleSize() * 0.6;
    return this.resizeHandles(target.node)
      .map(
        (h) =>
          `<rect data-resize="${h.corner}" x="${h.x - s}" y="${h.y - s}" width="${s * 2}" height="${s * 2}" rx="1" fill="${ACCENT}" stroke="#fff" stroke-width="1"/>`,
      )
      .join('');
  }

  /**
   * The corner handle a press at `p` would grab. The grab reaches past the
   * drawn square, but never into the node: zoomed far out it would cover all
   * of a small one, which could then no longer be dragged or double-clicked.
   */
  private resizeHandleAt(p: {
    x: number;
    y: number;
  }): { node: NodeConfig; spec: ResizeSpec; corner: Corner } | null {
    const target = this.resizable();
    if (!target || rectHolds(resizeBox(target.node), p)) return null;
    const tol = this.handleSize() * 1.2;
    const handle = this.resizeHandles(target.node)
      .map((h) => ({
        ...h,
        off: Math.max(Math.abs(p.x - h.x), Math.abs(p.y - h.y)),
      }))
      .filter((h) => h.off <= tol)
      .sort((a, b) => a.off - b.off)[0];
    return handle ? { ...target, corner: handle.corner } : null;
  }

  /** Resize the grabbed node so its corner is under the pointer. */
  private applyResize(e: PointerEvent): void {
    const rs = this.resize!;
    const p = clientToUser(this.overlay, e.clientX, e.clientY);
    if (!rs.moved) {
      // Still a click until the pointer has travelled.
      if (dist(p, rs.start) <= this.dragSlop()) return;
      this.snapshotForGesture();
      rs.moved = true;
    }
    const node = this.page.nodes.find((n) => n.id === rs.id);
    if (!node) return;
    const next = resizeTo(
      node,
      rs.spec,
      rs.box,
      rs.corner,
      { x: this.snapVal(p.x - rs.grab.x), y: this.snapVal(p.y - rs.grab.y) },
      { keepRatio: e.shiftKey, fromCentre: e.altKey },
    );
    Object.assign(node, { x: next.x, y: next.y }, next.size);
    this.scheduleArt();
    this.renderOverlay();
  }

  private guidesSvg(): string {
    if (this.guides.length === 0) return '';
    let out = '';
    for (const g of this.guides) {
      if (g.kind === 'align') {
        out += `<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" stroke="#ff5db1" stroke-width="1" stroke-dasharray="6 4" opacity="0.9"/>`;
      } else {
        out += `<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" stroke="#ff5db1" stroke-width="1" opacity="0.8"/>`;
        for (const t of g.ticks)
          out += `<line x1="${t.x - 3}" y1="${t.y - 3}" x2="${t.x + 3}" y2="${t.y + 3}" stroke="#ff5db1" stroke-width="1.2"/><line x1="${t.x - 3}" y1="${t.y + 3}" x2="${t.x + 3}" y2="${t.y - 3}" stroke="#ff5db1" stroke-width="1.2"/>`;
        out += `<text x="${g.labelX}" y="${g.labelY}" fill="#ff8ccb" font-size="11" font-family="ui-monospace,monospace" text-anchor="middle">${g.label}</text>`;
      }
    }
    return out;
  }

  /** Guides shown while dragging a label: a tether to its home + align lines. */
  private labelGuidesSvg(): string {
    if (this.labelGuides.length === 0) return '';
    let out = '';
    for (const g of this.labelGuides) {
      if (g.kind === 'tether') {
        out +=
          `<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" stroke="${ACCENT}" stroke-width="1" stroke-dasharray="3 3" opacity="0.7"/>` +
          `<circle cx="${g.x1}" cy="${g.y1}" r="2.5" fill="none" stroke="${ACCENT}" stroke-width="1" opacity="0.8"/>`;
      } else {
        out += `<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" stroke="#ff5db1" stroke-width="1" stroke-dasharray="6 4" opacity="0.9"/>`;
      }
    }
    return out;
  }

  private marqueeSvg(): string {
    if (!this.marquee) return '';
    const { x0, y0, x1, y1 } = this.marquee;
    return `<rect x="${Math.min(x0, x1)}" y="${Math.min(y0, y1)}" width="${Math.abs(x1 - x0)}" height="${Math.abs(y1 - y0)}" fill="${ACCENT}" fill-opacity="0.06" stroke="${ACCENT}" stroke-dasharray="5 4" stroke-width="1"/>`;
  }

  /** Highlight the selected zone's region (a dashed accent frame). */
  /**
   * Ring every element a problem refers to and bring them into view, so it is
   * obvious WHAT the problem is about — not just the first element it names.
   * The rings fade after a few seconds, or on the next press / Esc. Purely a
   * view aid: nothing is selected or changed.
   */
  spotlight(
    targets: { kind: 'node' | 'link' | 'zone'; id: string }[],
    holdMs = 6000,
  ): void {
    clearTimeout(this.spotlightTimer);
    targets = this.drawnTargets(targets);
    this.spotlit = targets.filter((t) => this.shown(t.id));
    const boxes = targets
      .map((t) => this.spotlightBox(t))
      .filter((b): b is BoundsRect => b !== null);
    if (boxes.length) {
      const x0 = Math.min(...boxes.map((b) => b.x));
      const y0 = Math.min(...boxes.map((b) => b.y));
      const x1 = Math.max(...boxes.map((b) => b.x + b.w));
      const y1 = Math.max(...boxes.map((b) => b.y + b.h));
      // Zoom out only when the elements don't fit the current view.
      const k =
        Math.max((x1 - x0) / this.view.w, (y1 - y0) / this.view.h) * 1.25;
      if (k > 1) {
        this.view.w *= k;
        this.view.h *= k;
      }
      this.panTo((x0 + x1) / 2, (y0 + y1) / 2);
    }
    this.renderOverlay();
    if (targets.length)
      this.spotlightTimer = setTimeout(() => this.clearSpotlight(), holdMs);
  }

  /** Ring elements where they are, without moving the view, until cleared. */
  ring(targets: { kind: 'node' | 'link' | 'zone'; id: string }[]): void {
    clearTimeout(this.spotlightTimer);
    this.spotlit = this.drawnTargets(targets).filter((t) => this.shown(t.id));
    this.renderOverlay();
  }

  /**
   * Targets as they are drawn: one behind a collapsed zone's card is the
   * card, once however many of them it stands for. A collapsed zone never
   * opens by itself; the ring says where to look.
   */
  private drawnTargets(
    targets: { kind: 'node' | 'link' | 'zone'; id: string }[],
  ): { kind: 'node' | 'link' | 'zone'; id: string }[] {
    const view = this.collapseView();
    if (!view.cards.length) return targets;
    const out = new Map<
      string,
      { kind: 'node' | 'link' | 'zone'; id: string }
    >();
    for (const t of targets) {
      const zone = cardZoneOf(view, t.kind, t.id);
      const drawn = zone ? { kind: 'zone' as const, id: zone } : t;
      out.set(`${drawn.kind}:${drawn.id}`, drawn);
    }
    return [...out.values()];
  }

  /** Remove the problem rings (no-op when there are none). */
  clearSpotlight(): void {
    clearTimeout(this.spotlightTimer);
    if (!this.spotlit.length) return;
    this.spotlit = [];
    this.renderOverlay();
  }

  private spotlightBox(t: {
    kind: 'node' | 'link' | 'zone';
    id: string;
  }): BoundsRect | null {
    if (t.kind === 'node') {
      const n = this.page.nodes.find((m) => m.id === t.id);
      return n ? drawnBounds(n) : null;
    }
    if (t.kind === 'zone') {
      const z = this.page.zones.find((m) => m.id === t.id);
      return z ? this.zoneRect(z) : null;
    }
    const link = this.page.links.find((l) => l.id === t.id);
    const pts = link ? linkPolyline(this.page, link) : [];
    if (!pts.length) return null;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }

  private spotlightSvg(): string {
    if (!this.spotlit.length) return '';
    const s = this.handleSize();
    const pulse = `<animate attributeName="stroke-opacity" values="1;0.25;1" dur="1.1s" repeatCount="indefinite"/>`;
    let out = '';
    for (const t of this.spotlit) {
      if (t.kind === 'link') {
        const link = this.page.links.find((l) => l.id === t.id);
        if (!link) continue;
        const route = linkPolyline(this.page, link);
        for (const poly of this.linkShape(link.id) ?? [route]) {
          if (poly.length < 2) continue;
          const d = 'M' + poly.map((p) => `${p.x},${p.y}`).join(' L');
          out += `<path data-spotlight="link" d="${d}" fill="none" stroke="${SPOTLIGHT}" stroke-width="${s * 0.9}" stroke-linecap="round" pointer-events="none">${pulse}</path>`;
        }
        continue;
      }
      const b = this.spotlightBox(t);
      if (!b) continue;
      const pad = t.kind === 'node' ? s * 1.4 : 0;
      out += `<rect data-spotlight="${t.kind}" x="${b.x - pad}" y="${b.y - pad}" width="${b.w + 2 * pad}" height="${b.h + 2 * pad}" rx="${s}" fill="${SPOTLIGHT}" fill-opacity="0.08" stroke="${SPOTLIGHT}" stroke-width="${s * 0.45}" pointer-events="none">${pulse}</rect>`;
    }
    return out;
  }

  private zoneSelSvg(): string {
    if (this.zoneSel === null) return '';
    const zone = this.page.zones.find((z) => z.id === this.zoneSel);
    if (!zone) return '';
    const b = this.zoneRect(zone);
    if (!b) return '';
    let out =
      `<rect data-zone-sel="" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="8" ` +
      `fill="${ACCENT}" fill-opacity="0.06" stroke="${ACCENT}" stroke-width="2" ` +
      `stroke-dasharray="6 4" pointer-events="none"/>`;
    // A card has no members to frame and no padding to drag.
    if (this.isCard(zone.id)) return out;
    // Who belongs: members get a frame, a node that only stands inside gets a
    // dashed amber one.
    const members = new Set(zoneMemberIds(this.page, zone.id));
    const strays = new Set(zoneStrays(this.hitPage(), zone).map((n) => n.id));
    const px = this.handleSize() / 7;
    for (const n of this.hitPage().nodes) {
      const stray = strays.has(n.id);
      if (!stray && !members.has(n.id)) continue;
      const r = drawnBounds(n);
      const pad = 5 * px;
      out +=
        `<rect data-zone-${stray ? 'stray' : 'member'}="${escXmlAttr(n.id)}" x="${r.x - pad}" y="${r.y - pad}" ` +
        `width="${r.w + 2 * pad}" height="${r.h + 2 * pad}" rx="${6 * px}" fill="none" ` +
        `stroke="${stray ? PROB_WARN : ACCENT}" stroke-width="${1.5 * px}"` +
        `${stray ? ` stroke-dasharray="${4 * px} ${3 * px}"` : ''} pointer-events="none"/>`;
    }
    // Handles: the edges and corners drag the zone's padding.
    const s = 4 * px;
    for (const [x, y] of zoneHandlePoints(b))
      out += `<rect data-zone-handle="" x="${x - s}" y="${y - s}" width="${2 * s}" height="${2 * s}" rx="${px}" fill="#0b0e14" stroke="${ACCENT}" stroke-width="${1.5 * px}" pointer-events="none"/>`;
    return out;
  }

  /**
   * The edge or corner of the selected zone that a press at `p` would grab, if
   * any. Whatever is drawn over the frame there wins: a node or an anchor, or
   * a link that leads out of the zone.
   */
  private zoneEdgeAt(p: { x: number; y: number }): ZoneEdge | null {
    const zone = this.getSelectedZone();
    const box = zone && !this.isCard(zone.id) ? this.zoneRect(zone) : null;
    const edge = box ? zoneEdgeAt(box, p, this.handleSize()) : null;
    if (!edge || this.nodeAt(p) || this.linkAt(p)) return null;
    return hitTestAnchor(this.hitPage(), p.x, p.y, this.anchorHitPad())
      ? null
      : edge;
  }

  /** A drag of a zone's edge or corner: sets the padding on those sides. */
  private applyZoneResize(e: PointerEvent): void {
    const zr = this.zoneResize!;
    const zone = this.page.zones.find((z) => z.id === zr.id);
    if (!zone) return;
    const p = clientToUser(this.overlay, e.clientX, e.clientY);
    if (!zr.moved) {
      if (dist(p, zr.start) <= this.dragSlop()) return;
      this.snapshotForGesture();
      zr.moved = true;
    }
    Object.assign(
      zone,
      zonePaddingFor(
        zr.edge,
        zr.box,
        zr.padding,
        { x: p.x - zr.start.x, y: p.y - zr.start.y },
        (v) => this.snapVal(v),
      ),
    );
    this.scheduleArt();
    this.renderOverlay();
  }

  /**
   * Mark a link as the place a drop would land: while a palette item is
   * dragged over it, the link is drawn highlighted so it is plain the node
   * will be inserted INTO it, not placed beside it. `null` clears the mark.
   * A view aid only: nothing is selected or changed.
   */
  setDropLink(id: string | null): void {
    if (id === this.dropLink) return;
    this.dropLink = id;
    this.renderOverlay();
  }

  private dropLinkSvg(): string {
    if (!this.dropLink) return '';
    const link = this.page.links.find((l) => l.id === this.dropLink);
    if (!link) return '';
    const pts = linkPolyline(this.page, link);
    if (pts.length < 2) return '';
    let out = '';
    for (const poly of this.linkShape(link.id) ?? [pts]) {
      if (poly.length < 2) continue;
      const d = 'M' + poly.map((p) => `${p.x},${p.y}`).join(' L');
      out += `<path data-drop-link="${escXmlAttr(link.id)}" d="${d}" fill="none" stroke="${ACCENT}" stroke-width="5" stroke-dasharray="10 6" stroke-linecap="round" opacity="0.85" pointer-events="none"/>`;
    }
    return out;
  }

  /** The highlight of links that show no handles, along their drawn routes. */
  private linkHighlights(ids: ReadonlySet<string>): string {
    if (ids.size === 0) return '';
    let out = '';
    for (const link of this.hitPage().links) {
      if (!ids.has(link.id)) continue;
      // One path per link, however many strokes it is drawn with.
      const d = (this.linkShape(link.id) ?? [linkPolyline(this.page, link)])
        .filter((poly) => poly.length >= 2)
        .map((poly) => 'M' + poly.map((p) => `${p.x},${p.y}`).join(' L'))
        .join(' ');
      if (d)
        out += `<path data-link-sel="${escXmlAttr(link.id)}" d="${d}" fill="none" stroke="${ACCENT}" stroke-width="3" opacity="0.5"/>`;
    }
    return out;
  }

  private linkSelSvg(): string {
    // Links selected with nodes. Not while the block is being dragged: every
    // route would have to be measured again on every frame.
    if (!this.linkSel)
      return this.drag?.moved ? '' : this.linkHighlights(this.selBlockLinks);
    const link = this.page.links.find((l) => l.id === this.linkSel);
    if (!link) return '';
    const pts = linkPolyline(this.page, link);
    if (pts.length < 2) return '';
    // Highlight the route as drawn (orthogonal/curved/fanned-out), falling
    // back to the from → waypoints → to polyline when it can't be measured.
    const shape = this.linkShape(link.id) ?? [pts];
    let out = '';
    for (const poly of shape) {
      if (poly.length < 2) continue;
      const d = 'M' + poly.map((p) => `${p.x},${p.y}`).join(' L');
      out += `<path d="${d}" fill="none" stroke="${ACCENT}" stroke-width="3" opacity="0.5"/>`;
    }
    // The rest of a multi-selection: the same highlight, no handles.
    out += this.linkHighlights(this.linkSelExtra);
    const s = this.handleSize();
    // Endpoint handles: drag one onto another node/anchor to re-attach that
    // end (hidden while that end is mid-drag; locked links show no handles).
    const ends = this.linkEnds(link);
    if (ends && !link.locked)
      for (const which of ['from', 'to'] as const) {
        if (this.endDrag?.moved && this.endDrag.end === which) continue;
        const p = ends[which];
        out += `<circle data-link-end="${which}" cx="${p.x}" cy="${p.y}" r="${s * 0.75}" fill="#0b0e14" stroke="${ACCENT}" stroke-width="2"/>`;
      }
    // A locked link takes no bend edits, so it shows no bend handles either.
    if (link.locked) return out;
    // "Add a bend" handles: hollow circle with a + on each segment.
    const adds = this.bendAddPoints(link, pts);
    for (let k = 0; k < adds.length; k++) {
      const m = adds[k]!;
      out +=
        `<circle data-wp-add="${k}" cx="${m.x}" cy="${m.y}" r="${s * 0.85}" fill="#0b0e14" fill-opacity="0.75" stroke="${ACCENT}" stroke-width="1.5"/>` +
        `<path d="M${m.x - s * 0.45},${m.y} h${s * 0.9} M${m.x},${m.y - s * 0.45} v${s * 0.9}" stroke="${ACCENT}" stroke-width="1.5"/>`;
    }
    // Waypoint handles (draggable squares).
    for (let i = 1; i < pts.length - 1; i++) {
      const p = pts[i]!;
      out += `<rect data-wp="${i - 1}" x="${p.x - s}" y="${p.y - s}" width="${s * 2}" height="${s * 2}" rx="2" fill="${ACCENT}" stroke="#fff" stroke-width="1"/>`;
    }
    return out;
  }

  /** Half-size of an interaction handle, in user units (≈7 screen px). */
  private handleSize(): number {
    const wpx = this.overlay.getBoundingClientRect().width || 1;
    return Math.max(3, (7 * this.view.w) / wpx);
  }

  /**
   * Click tolerance for grabbing an anchor, in user units. Anchors are tiny
   * (≈5px) link endpoints; a fixed user-space pad makes them un-clickable when
   * zoomed out, which reads as "linking to anchors doesn't work". Scale the pad
   * to a constant ≈14 screen px (min 8 user units) so they stay easy to hit.
   */
  private anchorHitPad(): number {
    const wpx = this.overlay.getBoundingClientRect().width || 1;
    return Math.max(8, (14 * this.view.w) / wpx);
  }

  /* ── hit-testing (layer-aware, route-aware) ────────────────────── */

  /**
   * The page as the user sees it, for hit-testing: elements on hidden layers
   * dropped and the rest in paint order (base first, then declared layers
   * bottom → top), so the element drawn on top is the one a click lands on.
   */
  private hitPage(): Page {
    const view = this.collapseView();
    if (!view.cards.length) return view.page;
    // A card's stand-in node and a merged line are drawn, and are not
    // elements of the page: they have hit-tests of their own (`cardAt`,
    // `mergedLineAt`), so nothing that selects, drags or deletes meets them.
    const standIns = new Set(view.cards.map((c) => c.nodeId));
    const merged = new Set(view.merged.map((m) => m.id));
    return {
      ...view.page,
      nodes: view.page.nodes.filter((n) => !standIns.has(n.id)),
      links: view.page.links.filter((l) => !merged.has(l.id)),
    };
  }

  /**
   * What the collapsed zones make of the page the layers leave: the cards,
   * the merged lines and the page as drawn (see render/collapse).
   */
  private collapseView(): CollapsedView {
    return collapsedView(this.layeredPage());
  }

  /**
   * The page as drawn, the stand-in nodes of cards and the merged lines
   * included: a zone's frame is measured on it, because a card inside is one
   * of the things the frame goes round.
   */
  private drawnPage(): Page {
    return this.collapseView().page;
  }

  /** The page with what is on a hidden layer dropped, in paint order. */
  private layeredPage(): Page {
    const opts = this.renderOpts?.() ?? {};
    const layers = (opts.layers as LayerDef[] | undefined) ?? [];
    const visible = opts.visibleLayers as string[] | undefined;
    if (!layers.length && !visible) return this.page;
    const page = layerPage(this.page, layers, visible);
    if (
      page.links.length === this.page.links.length &&
      page.flowPaths.length === this.page.flowPaths.length
    )
      return page;
    // An anchor has no layer: it goes with the links that end on it and the
    // flows that pass through it, and shows while any of them does.
    const uses = (p: Page): Set<string> =>
      new Set([
        ...p.links.flatMap((l) => [l.from, l.to]),
        ...p.flowPaths.flatMap((f) => f.waypoints ?? []),
      ]);
    const used = uses(this.page);
    const seen = uses(page);
    page.anchors = page.anchors.filter(
      (a) => seen.has(a.id) || !used.has(a.id),
    );
    return page;
  }

  /**
   * A zone's box as it is drawn: round the members that show, or its card
   * when it is collapsed. Null for a zone that is not drawn (nothing of it
   * shows, or a zone around it is collapsed).
   */
  private zoneRect(zone: ZoneConfig): BoundsRect | null {
    const view = this.collapseView();
    const card = view.cards.find((c) => c.zoneId === zone.id);
    return card ? card.rect : zoneBounds(view.page, zone);
  }

  /** The card of a collapsed zone under `p` (the one drawn on top). */
  private cardAt(p: { x: number; y: number }): ZoneCard | null {
    const { cards } = this.collapseView();
    for (let i = cards.length - 1; i >= 0; i--)
      if (inRect(cards[i]!.rect, p)) return cards[i]!;
    return null;
  }

  /** The merged line under `p`, measured like a link against its route. */
  private mergedLineAt(p: { x: number; y: number }): MergedLine | null {
    const view = this.collapseView();
    if (!view.merged.length) return null;
    const ids = new Set(view.merged.map((m) => m.id));
    const id = hitTestLink(
      { ...view.page, links: view.page.links.filter((l) => ids.has(l.id)) },
      p.x,
      p.y,
      this.linkHitPad(),
      (lid) => this.linkShape(lid),
    );
    return view.merged.find((m) => m.id === id) ?? null;
  }

  /**
   * The expanded zone whose chevron is under `p`. The chevron is a small
   * target, so it takes a press a little outside its box too.
   */
  private zoneChevronAt(p: { x: number; y: number }): string | null {
    const page = this.drawnPage();
    const pad = Math.max(2, this.handleSize() / 4);
    // Last drawn is on top: an inner zone's chevron before the outer one's.
    for (let i = page.zones.length - 1; i >= 0; i--) {
      const zone = page.zones[i]!;
      const frame = zoneBounds(page, zone);
      if (!frame) continue;
      const r = zoneChevronRect(frame, zone);
      if (
        inRect(
          { x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad },
          p,
        )
      )
        return zone.id;
    }
    return null;
  }

  /** The chevron every expanded zone carries: a click on it collapses. */
  private zoneChevronsSvg(): string {
    const art = zoneChevronsSVG(this.drawnPage());
    return art ? `<g pointer-events="none">${art}</g>` : '';
  }

  /** The node under `p`: its glyph first, then its caption (label). */
  private nodeAt(p: { x: number; y: number }): string | null {
    const page = this.hitPage();
    return hitTestNode(page, p.x, p.y) ?? hitTestNodeLabel(page, p.x, p.y);
  }

  /** The link under `p`, measured against its rendered route. */
  private linkAt(p: { x: number; y: number }): string | null {
    return hitTestLink(this.hitPage(), p.x, p.y, this.linkHitPad(), (id) =>
      this.linkShape(id),
    );
  }

  /** The zone whose empty region holds `p` (zones are always the bottom layer). */
  private zoneAt(p: { x: number; y: number }): string | null {
    return hitTestZone(this.drawnPage(), p.x, p.y);
  }

  /** Link pick tolerance: ≈9 screen px, never under 7 user units. */
  private linkHitPad(): number {
    const wpx = this.overlay.getBoundingClientRect().width || 1;
    return Math.max(7, (9 * this.view.w) / wpx);
  }

  /**
   * A link's drawn geometry, sampled from its `<g data-tds-link>` group in the
   * art (cached until the next art render). Undefined when the art has no
   * measurable geometry for it (e.g. no layout engine, as in unit tests) —
   * callers then fall back to the from → waypoints → to polyline.
   */
  private linkShape(id: string): LinkShape | undefined {
    if (!this.linkShapes.has(id)) this.linkShapes.set(id, this.measureLink(id));
    return this.linkShapes.get(id) ?? undefined;
  }

  /** The art's link groups by link id, looked up once per art render. */
  private linkGroups(): Map<string, Element[]> {
    if (this.linkGroupIndex) return this.linkGroupIndex;
    const index = new Map<string, Element[]>();
    for (const g of this.art.querySelectorAll('g[data-tds-link]')) {
      const id = g.getAttribute('data-tds-link') ?? '';
      const list = index.get(id);
      if (list) list.push(g);
      else index.set(id, [g]);
    }
    this.linkGroupIndex = index;
    return index;
  }

  private measureLink(id: string): LinkShape | null {
    const artCtm = this.art.getScreenCTM?.();
    if (!artCtm) return null;
    let inv: DOMMatrix;
    try {
      inv = artCtm.inverse();
    } catch {
      return null; // zero-size canvas — nothing measurable
    }
    const shape: LinkShape = [];
    for (const g of this.linkGroups().get(id) ?? []) {
      for (const el of g.querySelectorAll<SVGGeometryElement>(
        'path, line, polyline',
      )) {
        if (el.closest('text, defs, marker, mask, clipPath')) continue;
        if (typeof el.getTotalLength !== 'function') continue;
        const ctm = el.getScreenCTM?.();
        if (!ctm) continue;
        let len: number;
        try {
          len = el.getTotalLength();
        } catch {
          continue; // not rendered (display:none) — no geometry
        }
        if (!Number.isFinite(len) || len <= 0) continue;
        const m = inv.multiply(ctm);
        // A straight stroke is its two ends; anything else is sampled.
        const straight =
          el.tagName === 'line' ||
          /^\s*M[^A-Za-z]+L[^A-Za-z]+$/.test(el.getAttribute('d') ?? '');
        const n = straight ? 1 : Math.min(240, Math.max(2, Math.ceil(len / 5)));
        const pts: { x: number; y: number }[] = [];
        for (let k = 0; k <= n; k++) {
          const q = el.getPointAtLength((len * k) / n);
          pts.push({
            x: m.a * q.x + m.c * q.y + m.e,
            y: m.b * q.x + m.d * q.y + m.f,
          });
        }
        shape.push(pts);
      }
    }
    return shape.length ? shape : null;
  }

  /**
   * Where the selected link's endpoint handles sit: on the rendered route's
   * ends (the node edge the line attaches to) when measurable, else pulled
   * from the endpoint's centre to its glyph edge along the first/last segment
   * — so grabbing a handle never competes with dragging the node body.
   */
  private linkEnds(link: LinkConfig): {
    from: { x: number; y: number };
    to: { x: number; y: number };
  } | null {
    const pts = linkPolyline(this.page, link);
    if (pts.length < 2) return null;
    const a = pts[0]!,
      b = pts[pts.length - 1]!;
    const shape = this.linkShape(link.id);
    if (shape) {
      // The longest drawn stroke is the wire itself (arrowheads, crossing
      // hops and decorations are short); orient it by proximity to `from`.
      const main = longestStroke(shape);
      const s0 = main[0]!,
        s1 = main[main.length - 1]!;
      return dist(s0, a) + dist(s1, b) <= dist(s0, b) + dist(s1, a)
        ? { from: s0, to: s1 }
        : { from: s1, to: s0 };
    }
    return {
      from: this.edgePoint(link.from, a, pts[1]!),
      to: this.edgePoint(link.to, b, pts[pts.length - 2]!),
    };
  }

  /** The point where the ray centre → toward leaves the node's glyph box. */
  private edgePoint(
    id: string,
    c: { x: number; y: number },
    toward: { x: number; y: number },
  ): { x: number; y: number } {
    const n = this.page.nodes.find((m) => m.id === id);
    if (!n) return c; // anchors are points
    const h = drawnHalf(n);
    const dx = toward.x - c.x,
      dy = toward.y - c.y;
    const len = Math.hypot(dx, dy);
    if (!len) return c;
    const ux = dx / len,
      uy = dy / len;
    const t = Math.min(
      len,
      1 / Math.max(Math.abs(ux) / (h.w || 1), Math.abs(uy) / (h.h || 1)) + 3,
    );
    return { x: c.x + ux * t, y: c.y + uy * t };
  }

  /** Which end handle of the selected link (if any) is under `p`. */
  private endpointHit(p: { x: number; y: number }): 'from' | 'to' | null {
    const link = this.page.links.find((l) => l.id === this.linkSel);
    if (!link || link.locked) return null;
    const ends = this.linkEnds(link);
    if (!ends) return null;
    // Forgiving, except on a port pill: there only the handle as it is drawn
    // counts, and the rest of the pill is the port's name.
    const tol = this.handleSize() * (this.pillAt(p) ? 0.75 : 1.6);
    const df = dist(p, ends.from),
      dt = dist(p, ends.to);
    if (Math.min(df, dt) > tol) return null;
    return df <= dt ? 'from' : 'to';
  }

  /**
   * Re-attach one end of a link to another node or anchor. A pinned port on
   * that end is dropped (it described a side of the old endpoint); waypoints
   * are kept. Refuses unknown targets and self-loops. Returns true on change.
   */
  reconnectLink(linkId: string, end: 'from' | 'to', target: string): boolean {
    const link = this.page.links.find((l) => l.id === linkId);
    if (!link || link[end] === target) return false;
    const other = end === 'from' ? link.to : link.from;
    if (target === other) return false;
    if (!resolvePos(this.page, target)) return false;
    this.snapshot();
    link[end] = target;
    const portKey = end === 'from' ? 'fromPort' : 'toPort';
    const hadPort = link[portKey] !== undefined;
    delete link[portKey];
    this.emitPatch('links', link.id, {
      set: { [end]: target },
      ...(hadPort ? { unset: [portKey] } : {}),
    });
    this.renderArt();
    this.renderOverlay();
    this.onChange();
    this.fireLinkSelect();
    return true;
  }

  /** Overlay art for an endpoint drag: rubber band + target highlight. */
  private endDragSvg(): string {
    const ed = this.endDrag;
    if (!ed || !ed.moved) return '';
    const link = this.page.links.find((l) => l.id === ed.lid);
    if (!link) return '';
    const fixed = resolvePos(
      this.page,
      ed.end === 'from' ? link.to : link.from,
    );
    if (!fixed) return '';
    let out = `<line x1="${fixed.x}" y1="${fixed.y}" x2="${ed.cursor.x}" y2="${ed.cursor.y}" stroke="${ACCENT}" stroke-width="2" stroke-dasharray="5 4" opacity="0.85"/>`;
    const target = this.endDropTarget(ed.cursor);
    if (target) {
      const n = this.page.nodes.find((m) => m.id === target);
      if (n) {
        const b = drawnBounds(n);
        out += `<rect x="${b.x - 6}" y="${b.y - 6}" width="${b.w + 12}" height="${b.h + 12}" rx="6" fill="${ACCENT}" fill-opacity="0.1" stroke="${ACCENT}" stroke-width="2"/>`;
      } else {
        const a = resolvePos(this.page, target)!;
        out += `<circle cx="${a.x}" cy="${a.y}" r="${this.handleSize() * 1.4}" fill="none" stroke="${ACCENT}" stroke-width="2"/>`;
      }
    }
    out += `<circle cx="${ed.cursor.x}" cy="${ed.cursor.y}" r="${this.handleSize() * 0.7}" fill="${ACCENT}"/>`;
    return out;
  }

  /** A valid re-attach target under `p` for the endpoint being dragged. */
  private endDropTarget(
    p: { x: number; y: number },
    ed = this.endDrag,
  ): string | null {
    if (!ed) return null;
    const link = this.page.links.find((l) => l.id === ed.lid);
    if (!link) return null;
    const t =
      this.nodeAt(p) ??
      hitTestAnchor(this.hitPage(), p.x, p.y, this.anchorHitPad());
    const other = ed.end === 'from' ? link.to : link.from;
    return t && t !== other ? t : null;
  }

  private linkPreviewSvg(): string {
    // The Link tool's click-then-click preview…
    let a: { x: number; y: number } | null = null;
    let c: { x: number; y: number } | null = null;
    if (this.tool === 'link' && this.linkStart && this.linkCursor) {
      a = resolvePos(this.page, this.linkStart);
      c = this.linkCursor;
    } else if (this.dragLink && this.dragLink.moved) {
      // …or a link dragged out from a node's edge in Select mode.
      a = resolvePos(this.page, this.dragLink.from);
      c = this.dragLink.cursor;
    }
    if (!a || !c) return '';
    return `<line x1="${a.x}" y1="${a.y}" x2="${c.x}" y2="${c.y}" stroke="${ACCENT}" stroke-width="2" stroke-dasharray="5 4" opacity="0.8"/>`;
  }

  /** Movement threshold (user units) before a press becomes a link drag. */
  private nodeEdgeBand(): number {
    const wpx = this.overlay.getBoundingClientRect().width || 1;
    return Math.max(4, (8 * this.view.w) / wpx);
  }

  /**
   * How far a press on a handle must travel before it counts as a drag, in
   * user units (≈4 screen px, never under 3 units). Below it the gesture is
   * a click, and a click on a handle edits nothing.
   */
  private dragSlop(): number {
    const wpx = this.overlay.getBoundingClientRect().width || 1;
    return Math.max(3, (4 * this.view.w) / wpx);
  }

  /** Connection-dot radius in user units (≈5 screen px). */
  private dotRadius(): number {
    const wpx = this.overlay.getBoundingClientRect().width || 1;
    return Math.max(3, (5 * this.view.w) / wpx);
  }

  /**
   * The edge-midpoint connection points of a node, in user units, each with
   * the outward direction of the edge it sits on. A dot that would sit on the
   * node's own caption is left out: the caption owns that spot (a press there
   * selects, drags or renames the node), so a dot drawn on it could never be
   * grabbed.
   */
  private connectionDots(
    id: string,
  ): { x: number; y: number; ox: number; oy: number }[] {
    const n = this.page.nodes.find((m) => m.id === id);
    if (!n) return [];
    const b = drawnBounds(n);
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const caption = nodeCaptionRect(n);
    return [
      { x: cx, y: b.y, ox: 0, oy: -1 }, // top
      { x: b.x + b.w, y: cy, ox: 1, oy: 0 }, // right
      { x: cx, y: b.y + b.h, ox: 0, oy: 1 }, // bottom
      { x: b.x, y: cy, ox: -1, oy: 0 }, // left
    ].filter((d) => !caption || !rectHolds(caption, d));
  }

  /**
   * If `p` lands on a connection dot of the hovered or a selected node, return
   * that node's id (so a link can be dragged out from it), else null.
   *
   * Outside the glyph and along its edge the grab distance is forgiving (≈9
   * screen px). INTO the glyph a dot reaches only as far as it is drawn, and
   * never more than `DOT_DEPTH` of the way to the centre: a fixed-size box
   * there covers the whole of a thin or zoomed-out node, and then the node
   * can no longer be dragged or double-clicked by its middle. `body` is the
   * node whose glyph holds `p`, if any: inside another node's glyph that node
   * wins, whatever dot of a neighbour reaches over it.
   */
  private connectionDotHit(
    p: { x: number; y: number },
    body: string | null = null,
  ): string | null {
    const reach = this.dotRadius() * 1.8;
    const ids = new Set<string>(this.sel);
    if (this.hoverNode) ids.add(this.hoverNode);
    for (const id of ids) {
      if (body !== null && body !== id) continue;
      const n = this.page.nodes.find((m) => m.id === id);
      if (!n) continue;
      const h = drawnHalf(n);
      for (const d of this.connectionDots(id)) {
        // Distance from the dot along the edge's outward direction (negative
        // = into the glyph) and sideways along the edge.
        const out = (p.x - d.x) * d.ox + (p.y - d.y) * d.oy;
        const along =
          Math.abs((p.x - d.x) * d.oy) + Math.abs((p.y - d.y) * d.ox);
        const depth = Math.min(
          this.dotRadius(),
          (d.ox !== 0 ? h.w : h.h) * DOT_DEPTH,
        );
        if (along <= reach && out <= reach && out >= -depth) return id;
      }
    }
    return null;
  }

  /**
   * The node to treat as "hovered": the one under the cursor, or one whose
   * connection dot / quick-connect chevron the cursor is poised over (so the
   * affordances stay reachable even though they sit outside the node's body).
   * A node on a hidden layer has none.
   */
  private hoverNodeAt(p: { x: number; y: number }): string | null {
    const direct = this.nodeAt(p);
    if (direct) return direct;
    // On the way to a chevron that a pill pushed out.
    const pill = this.pillAt(p);
    if (pill) return pill.nodeId;
    const r = this.dotRadius() * 1.8;
    const { nodes } = this.hitPage();
    for (let i = nodes.length - 1; i >= 0; i--) {
      const id = nodes[i]!.id;
      for (const d of this.connectionDots(id)) {
        if (Math.abs(p.x - d.x) <= r && Math.abs(p.y - d.y) <= r) return id;
      }
      for (const c of this.chevrons(id)) {
        if (Math.abs(p.x - c.x) <= r * 1.4 && Math.abs(p.y - c.y) <= r * 1.4)
          return id;
      }
    }
    return null;
  }

  /**
   * The port pills drawn on the page (the port labels of an end in pill mode),
   * by the node they sit on. The shell draws them over the art, so they are
   * not among the art's label texts (see `linkLabelBoxes`). Kept from one
   * paint to the next: the pointer asks for them on every move.
   */
  private pills: ReadonlyMap<string, readonly PortPill[]> | null = null;
  private drawnPills(): ReadonlyMap<string, readonly PortPill[]> {
    if (this.pills) return this.pills;
    const byNode = new Map<string, PortPill[]>();
    for (const pill of portPills(this.hitPage())) {
      const list = byNode.get(pill.nodeId);
      if (list) list.push(pill);
      else byNode.set(pill.nodeId, [pill]);
    }
    return (this.pills = byNode);
  }

  /** The port pill drawn under `p`, the one on top first, or null. */
  private pillAt(p: { x: number; y: number }): PortPill | null {
    const under = [...this.drawnPills().values()]
      .flat()
      .filter((pill) => rectHolds(pill.rect, p));
    return under.at(-1) ?? null;
  }

  /* ── quick-connect chevrons (create + connect the next node) ─────── */

  /**
   * The four directional quick-connect chevrons of a node, floating just
   * beyond its connection dots. Clicking one creates a same-type node in that
   * direction, linked back; dragging from one draws a link like the dots do.
   */
  private chevrons(
    id: string,
  ): { x: number; y: number; dir: 'n' | 'e' | 's' | 'w' }[] {
    const n = this.page.nodes.find((m) => m.id === id);
    if (!n) return [];
    const b = drawnBounds(n);
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const off = this.dotRadius() * 4.2;
    const out: { x: number; y: number; dir: 'n' | 'e' | 's' | 'w' }[] = [
      { x: cx, y: b.y - off, dir: 'n' },
      { x: b.x + b.w + off, y: cy, dir: 'e' },
      { x: cx, y: b.y + b.h + off, dir: 's' },
      { x: b.x - off, y: cy, dir: 'w' },
    ];
    // A chevron whose press area would overlap the node's own caption moves
    // out past the caption (wherever the caption is placed). Left where it
    // was, a click on the node's name would create a node instead of
    // selecting it, and the chevron would be drawn over the text.
    const caption = nodeCaptionRect(n);
    if (caption) {
      const r = this.chevronGrab();
      for (const c of out) {
        if (
          c.x + r < caption.x ||
          c.x - r > caption.x + caption.w ||
          c.y + r < caption.y ||
          c.y - r > caption.y + caption.h
        )
          continue;
        if (c.dir === 'n') c.y = caption.y - r;
        else if (c.dir === 's') c.y = caption.y + caption.h + r;
        else if (c.dir === 'w') c.x = caption.x - r;
        else c.x = caption.x + caption.w + r;
      }
    }
    // The same for the port pills on the node's edges: a click on a port name
    // is not a click on the arrow.
    const r = this.chevronGrab();
    for (const { side, rect } of this.drawnPills().get(id) ?? [])
      for (const c of out) {
        if (c.dir !== side) continue;
        const upright = side === 'n' || side === 's';
        const beside = upright
          ? c.x + r <= rect.x || c.x - r >= rect.x + rect.w
          : c.y + r <= rect.y || c.y - r >= rect.y + rect.h;
        if (beside) continue;
        if (side === 'n') c.y = Math.min(c.y, rect.y - r);
        else if (side === 's') c.y = Math.max(c.y, rect.y + rect.h + r);
        else if (side === 'w') c.x = Math.min(c.x, rect.x - r);
        else c.x = Math.max(c.x, rect.x + rect.w + r);
      }
    return out;
  }

  /** Half-size of a chevron's press area, in user units (≈12 screen px). */
  private chevronGrab(): number {
    return this.dotRadius() * 2.4;
  }

  /** The chevron (node + direction) under `p`, on hovered/selected nodes. */
  private chevronHit(p: {
    x: number;
    y: number;
  }): { id: string; dir: 'n' | 'e' | 's' | 'w' } | null {
    const r = this.chevronGrab();
    for (const id of this.chevronNodeIds()) {
      for (const c of this.chevrons(id)) {
        if (Math.abs(p.x - c.x) <= r && Math.abs(p.y - c.y) <= r)
          return { id, dir: c.dir };
      }
    }
    return null;
  }

  /**
   * The connect affordance a press at `p` would grab: a quick-connect chevron
   * (`dir` set) or a connection dot, on a hovered or selected node. Three
   * things under the pointer win over both, because they are what the user
   * is pointing at: a node caption (the press selects, drags or renames that
   * node), a port pill (the press selects its link, a double-click edits the
   * port) and the glyph of a different node than the affordance belongs to
   * (a neighbour's dot or chevron reaching over a node must not swallow a
   * press on it).
   */
  private connectAffordanceAt(p: {
    x: number;
    y: number;
  }): { id: string; dir?: 'n' | 'e' | 's' | 'w' } | null {
    const page = this.hitPage();
    if (hitTestNodeLabel(page, p.x, p.y) !== null) return null;
    if (this.pillAt(p)) return null;
    const body = hitTestNode(page, p.x, p.y, 0);
    const chevron = this.chevronHit(p);
    if (chevron && (body === null || body === chevron.id)) return chevron;
    const dot = this.connectionDotHit(p, body);
    return dot === null ? null : { id: dot };
  }

  /**
   * The box a sole selected node's quick-connect chevrons are drawn and
   * pressed in, in user units, or null when the node shows none. The shell's
   * selection bar keeps clear of it, so the bar never covers a chevron.
   */
  quickConnectBox(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
  } | null {
    if (this.tool !== 'select' || this.sel.size !== 1) return null;
    const marks = this.chevrons([...this.sel][0]!);
    if (marks.length === 0) return null;
    // The glyph's halo and its press area, whichever reaches further.
    const r = Math.max(this.chevronGrab(), this.dotRadius() * 2.25);
    return {
      left: Math.min(...marks.map((c) => c.x)) - r,
      top: Math.min(...marks.map((c) => c.y)) - r,
      right: Math.max(...marks.map((c) => c.x)) + r,
      bottom: Math.max(...marks.map((c) => c.y)) + r,
    };
  }

  /** Nodes that show chevrons: the hovered node + a sole selected node. */
  private chevronNodeIds(): string[] {
    const ids = new Set<string>();
    if (this.hoverNode) ids.add(this.hoverNode);
    if (this.sel.size === 1) ids.add([...this.sel][0]!);
    return [...ids].filter((id) => this.page.nodes.some((n) => n.id === id));
  }

  /** Chevron glyphs (outward-pointing triangles) for the overlay. */
  private chevronsSvg(): string {
    if (this.tool !== 'select' || this.dragLink || this.drag || this.marquee)
      return '';
    const s = this.dotRadius() * 1.5;
    let out = '';
    for (const id of this.chevronNodeIds()) {
      for (const c of this.chevrons(id)) {
        const rot = { n: 0, e: 90, s: 180, w: 270 }[c.dir];
        out +=
          `<g data-qc="${c.dir}" transform="translate(${c.x},${c.y}) rotate(${rot})" opacity="0.85">` +
          `<circle r="${s * 1.5}" fill="${ACCENT}" fill-opacity="0.10"/>` +
          `<path d="M0,${-s} L${s * 0.85},${s * 0.6} L${-s * 0.85},${s * 0.6} Z" fill="${ACCENT}"/>` +
          `</g>`;
      }
    }
    return out;
  }

  /** Register the shell's "link released over empty canvas" handler. */
  setConnectEmptyHandler(
    fn: ((req: ConnectEmptyRequest) => void) | null,
  ): void {
    this.onConnectEmpty = fn;
  }

  /** Register the shell's hyperlink opener (Ctrl/Cmd+click on href). */
  setOpenHrefHandler(fn: ((href: string) => void) | null): void {
    this.onOpenHref = fn;
  }

  /**
   * Create a node of `type` at (x, y) linked from `fromId`, as ONE undo step
   * and one gesture batch — the quick-connect commit shared by chevron clicks
   * and the drag-to-empty picker. Selects the new node and opens its inline
   * label editor so a "next hop" is one gesture + typing.
   */
  quickConnectTo(
    fromId: string,
    type: string,
    x: number,
    y: number,
    style?: { color?: string },
  ): string | null {
    const from = this.page.nodes.find((n) => n.id === fromId);
    if (!from) return null;
    this.snapshot();
    const nid = `n${Date.now().toString(36)}${(this.nodeSeq++).toString(36)}`;
    const node: NodeConfig = {
      id: nid,
      type,
      x: this.snapVal(x),
      y: this.snapVal(y),
      label: defaultLabel(type),
      ...(style?.color ? { color: style.color } : {}),
    };
    this.page.nodes.push(node);
    const lid = `l${Date.now().toString(36)}${(this.linkSeq++).toString(36)}`;
    this.page.links.push({ id: lid, type: 'line', from: fromId, to: nid });
    this.emitAdds('nodes', [{ id: nid }]);
    this.emitAdds('links', [{ id: lid }]);
    this.renderArt();
    this.onChange();
    this.setSelection({ nodes: [nid] });
    this.renderOverlay();
    // Hand the fresh node straight to the inline label editor.
    this.onInlineEdit?.(this.nodeEditRequest(node));
    return nid;
  }

  /**
   * Chevron click: create a same-type node one pitch away in `dir`, linked
   * back to the source. Steps further along `dir` while the spot is occupied.
   */
  quickConnect(fromId: string, dir: 'n' | 'e' | 's' | 'w'): string | null {
    const src = this.page.nodes.find((n) => n.id === fromId);
    if (!src) return null;
    const h = drawnHalf(src);
    const pitchX = Math.max(180, h.w * 2 + 110);
    const pitchY = Math.max(140, h.h * 2 + 90);
    const step = {
      n: { dx: 0, dy: -pitchY },
      e: { dx: pitchX, dy: 0 },
      s: { dx: 0, dy: pitchY },
      w: { dx: -pitchX, dy: 0 },
    }[dir];
    let x = src.x + step.dx;
    let y = src.y + step.dy;
    for (
      let i = 0;
      i < 6 && hitTestNode(this.page, x, y, SPOT_CLEARANCE);
      i++
    ) {
      x += step.dx * 0.75;
      y += step.dy * 0.75;
    }
    return this.quickConnectTo(fromId, src.type, x, y, {
      color: src.color as string | undefined,
    });
  }

  /** Connection dots drawn on the hovered / selected node(s) in Select mode. */
  private connectionDotsSvg(): string {
    if (this.tool !== 'select' || this.dragLink || this.drag || this.marquee)
      return '';
    const r = this.dotRadius();
    const ids = new Set<string>(this.sel);
    if (this.hoverNode) ids.add(this.hoverNode);
    let out = '';
    for (const id of ids) {
      for (const d of this.connectionDots(id)) {
        out += `<circle cx="${d.x}" cy="${d.y}" r="${r}" fill="#0b0e14" stroke="${ACCENT}" stroke-width="1.5"/>`;
      }
    }
    return out;
  }

  /**
   * A transparent rect spanning the whole viewBox. An svg root only dispatches
   * pointer/context events over painted geometry; this backdrop ensures empty
   * canvas regions still receive them (marquee starts, right-click menus).
   */
  private backdropSvg(): string {
    const [x, y, w, h] = this.page.viewBox.split(' ').map(Number) as [
      number,
      number,
      number,
      number,
    ];
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="transparent"/>`;
  }

  /**
   * Anchors as small diamond handles (the engine doesn't draw them). Always
   * visible so they can be seen, selected, moved, and used as link endpoints;
   * the selected one is highlighted.
   */
  private anchorsSvg(): string {
    let out = '';
    for (const a of this.hitPage().anchors) {
      const sel = a.id === this.anchorSel || this.selAnchors.has(a.id);
      const c = sel ? ACCENT : MUTED;
      const r = 5;
      out +=
        `<g data-anchor-id="${escXmlAttr(a.id)}">` +
        `<path d="M${a.x},${a.y - r} L${a.x + r},${a.y} L${a.x},${a.y + r} L${a.x - r},${a.y} Z" fill="${sel ? ACCENT : 'none'}" fill-opacity="${sel ? 0.25 : 0}" stroke="${c}" stroke-width="1.5"/>` +
        `<circle cx="${a.x}" cy="${a.y}" r="1.5" fill="${c}"/>` +
        `</g>`;
    }
    return out;
  }

  /**
   * Extra static SVG appended to the overlay each render — a hook for app-level
   * decorations that should track the canvas (e.g. the auto-legend). Drawn
   * beneath interactive handles so it never blocks selection.
   */
  private overlayExtra: (() => string) | null = null;
  setOverlayExtra(fn: (() => string) | null): void {
    this.overlayExtra = fn;
    this.renderOverlay();
  }
  /** Re-paint the overlay (e.g. after the legend config changed). */
  redrawOverlay(): void {
    this.renderOverlay();
  }

  /**
   * On-canvas problem badges (Packet B1) — placements computed by the host
   * from `validateDocument`/`analyzeLayout` output (see `problem-badges.ts`
   * and `renderProblems()` in `main.ts`). Empty when the badge toggle is off
   * or the page has no locatable problems.
   */
  private badges: BadgePlacement[] = [];
  /**
   * Fired when a badge is clicked — the host selects the element (reusing the
   * same `focusNode`/`focusLink`/`focusZone` path the problems panel uses)
   * and can scroll the matching panel row into view. Kept out of the editor
   * itself so the panel-scrolling stays a host (main.ts) concern.
   */
  private onBadgeClick:
    | ((kind: BadgePlacement['kind'], id: string) => void)
    | null = null;

  /** Feed this page's current problem badges; pass `[]` to hide them. */
  setBadges(placements: BadgePlacement[]): void {
    this.badges = placements;
    // The badge that was hovered went with the old list.
    this.hoverBadge = null;
    this.renderOverlay();
  }
  /** Register the host's badge-click handler (selection + panel scroll). */
  setOnBadgeClick(
    cb: ((kind: BadgePlacement['kind'], id: string) => void) | null,
  ): void {
    this.onBadgeClick = cb;
  }
  /** Badge hit-target radius in user units (~9 screen px, counter-scaled like
   *  connection dots — see `dotRadius` — so the glyph + count stay legible at
   *  any zoom level). */
  private badgeRadius(): number {
    const wpx = this.overlay.getBoundingClientRect().width || 1;
    return Math.max(6, (9 * this.view.w) / wpx);
  }
  /** The badge (if any) under point `p`, topmost-drawn first. */
  private hitTestBadge(p: { x: number; y: number }): BadgePlacement | null {
    if (this.badges.length === 0) return null;
    const r = this.badgeRadius();
    for (let i = this.badges.length - 1; i >= 0; i--) {
      const b = this.badges[i]!;
      if (Math.hypot(p.x - b.x, p.y - b.y) <= r) return b;
    }
    return null;
  }
  /**
   * Badges as small circles with a ⚠ glyph (single problem) or a count
   * (folded problems), error vs. warning coloured to match the problems
   * panel. Drawn above the art and the auto-legend, below the interactive
   * selection/anchor/connection-dot handles, in the same layer position the
   * `overlayExtra` hook already occupies for app-level decorations. The
   * group is `pointer-events: none` except each badge's own hit circle, so
   * badges never intercept drags, the marquee, or waypoint gestures aimed at
   * geometry beneath them.
   */
  private badgesSvg(): string {
    if (this.badges.length === 0) return '';
    const r = this.badgeRadius();
    const fontSize = r * 1.15;
    let out = '<g pointer-events="none">';
    for (const b of this.badges) {
      const color = b.level === 'error' ? PROB_ERROR : PROB_WARN;
      const label =
        b.count > 1 ? (b.count > 99 ? '99+' : String(b.count)) : '⚠';
      // Element ids come from documents (shared/imported — untrusted) and
      // are not sanitized by parseDoc, so escape before interpolating into
      // innerHTML-bound markup.
      out +=
        `<g pointer-events="auto" style="cursor:pointer" data-badge-kind="${b.kind}" data-badge-id="${escXmlAttr(b.id)}">` +
        `<circle cx="${b.x}" cy="${b.y}" r="${r}" fill="${color}" stroke="#0b0e14" stroke-width="1.5"/>` +
        `<text x="${b.x}" y="${b.y}" text-anchor="middle" dominant-baseline="central" font-size="${fontSize}" font-weight="700" fill="#0b0e14">${label}</text>` +
        `</g>`;
    }
    out += '</g>';
    return out;
  }

  private renderOverlay(): void {
    this.pills = null;
    this.overlay.innerHTML =
      this.backdropSvg() +
      this.gridSvg() +
      (this.overlayExtra?.() ?? '') +
      this.badgesSvg() +
      this.guidesSvg() +
      this.labelGuidesSvg() +
      this.zoneChevronsSvg() +
      this.cardMatchesSvg() +
      this.zoneSelSvg() +
      this.spotlightSvg() +
      this.anchorsSvg() +
      this.linkSelSvg() +
      this.dropLinkSvg() +
      this.selectionSvg() +
      this.connectionDotsSvg() +
      this.chevronsSvg() +
      this.marqueeSvg() +
      this.linkPreviewSvg() +
      this.endDragSvg();
    // Cache the grid fill so applyView can track it without rebuilding the overlay.
    this.gridRect = this.overlay.querySelector<SVGRectElement>('rect.tds-grid');
    // Cache the badge shapes the same way, so a zoom step can resize them
    // in place (see `updateBadgeSizes`) instead of paying for a full rebuild.
    this.badgeEls = Array.from(
      this.overlay.querySelectorAll<SVGGElement>('[data-badge-id]'),
    ).map((g) => ({
      circle: g.querySelector('circle')!,
      text: g.querySelector('text')!,
    }));
    this.syncHoverTitle();
  }

  /** The problem badge under the pointer, if any. */
  private hoverBadge: BadgePlacement | null = null;

  /**
   * The browser tooltip over the canvas: what the problem badge under the
   * pointer is about, or in full what the caption of the node there cuts short
   * (its name, its second line), else nothing. It sits on the canvas's host
   * because the overlay's own children are rebuilt all the time.
   */
  private syncHoverTitle(): void {
    const host = this.overlay.parentElement;
    if (!host) return;
    const n = this.hoverNode
      ? this.page.nodes.find((m) => m.id === this.hoverNode)
      : undefined;
    const cut = n && nodeLabelRect(n) ? nodeLabelLines(n) : null;
    const whole = [
      ...(cut?.labelCut ? [n!.label] : []),
      ...(cut?.sublabelCut ? [n!.sublabel] : []),
    ];
    const title = this.hoverBadge?.messages.join('\n') ?? whole.join('\n');
    if (host.title !== title) host.title = title;
  }

  /* ── history ──────────────────────────────────────────────────── */

  /** True when there is at least one state to undo back to. */
  canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  /** True when an undone state can be re-applied. */
  canRedo(): boolean {
    return this.redoStack.length > 0;
  }
  /** Depth of the undo stack — drives the "History: N" status readout. */
  historyDepth(): number {
    return this.undoStack.length;
  }

  private snapshot(): PageEntry {
    this.nudgeActive = false; // any new snapshot ends a nudge-coalescing run
    const entry = this.capture(false);
    entry.selected = {
      nodes: [...this.sel],
      anchors: [...this.selAnchors],
      links: this.selectedLinkIds(),
    };
    this.undoStack.push(entry);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    return entry;
  }

  /** The page as it is now, as a history entry. */
  private capture(resized: boolean): PageEntry {
    return { page: JSON.stringify(serialize(this.page)), resized };
  }

  /**
   * Mark the step just pushed as one that resizes the canvas itself ("fit
   * page to content", a tidy that grows the page), so undoing it puts the old
   * size back. See `PageEntry.resized`.
   */
  private markResized(): void {
    const step = this.undoStack[this.undoStack.length - 1];
    if (step && 'resized' in step) step.resized = true;
  }

  /**
   * Run an edit that may turn out to change nothing (a tidy of an already
   * tidy page). The edit works on the live page, so its undo step has to be
   * pushed first; when the edit reports no change, history is put back
   * exactly as it was — the undo stack, the redo stack the push had cleared,
   * and a nudge run it had ended. Returns what the edit returned.
   */
  private attempt(edit: () => boolean): boolean {
    const undo = [...this.undoStack];
    const redo = this.redoStack;
    const nudging = this.nudgeActive;
    this.snapshot();
    if (edit()) return true;
    this.undoStack = undo;
    this.redoStack = redo;
    this.nudgeActive = nudging;
    return false;
  }

  /** Park the live stacks under the current page's id (see `setPage`). */
  private stashHistory(): void {
    this.histories.delete(this.page.id);
    if (this.undoStack.length === 0 && this.redoStack.length === 0) return;
    this.histories.set(this.page.id, {
      undo: this.undoStack,
      redo: this.redoStack,
    });
    while (this.histories.size > Editor.MAX_STASHED_HISTORIES) {
      const oldest = this.histories.keys().next().value;
      if (oldest === undefined) break;
      this.histories.delete(oldest);
    }
  }

  /** Forget a page's stashed history — call when the page is deleted for good. */
  dropPageHistory(pageId: string): void {
    this.histories.delete(pageId);
  }

  /**
   * Forget ALL history: the live stacks and every page's stash. Call BEFORE
   * `setPage` when the whole document is replaced (new, open, template,
   * generate, import, share link). History is kept per page id and ids repeat
   * across documents (an imported page is always `p1`, a generated fabric
   * `sdwan`), so history kept from the previous document would be replayed
   * into the new one: one Ctrl+Z and the new diagram becomes the old.
   */
  resetHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.histories.clear();
    this.nudgeActive = false;
    clearTimeout(this.nudgeTimer);
  }

  /**
   * Call before `setPage` when another document takes the place of this one:
   * its history goes, and what is on the clipboard no longer has a page to go
   * back to. Ids repeat across documents (see `resetHistory`), so a zone or a
   * node here with the same id is not the one it was taken from.
   */
  leaveDocument(): void {
    this.resetHistory();
    if (this.clipboard) this.clipboard.home = null;
  }

  /**
   * Record a change to several pages, already made, as one undo step on each
   * page it changed and on the page being shown, so Ctrl+Z right after it
   * takes it back wherever the person is looking.
   */
  pushDocumentStep(step: DocumentStep): void {
    this.endNudgeRun();
    const exists = new Set(step.after.pages.map((page) => page.id));
    const holders = [...new Set([this.page.id, ...step.pageIds])].filter((id) =>
      exists.has(id),
    );
    // One entry for all: that is how the pages know it is the same step.
    const entry: DocumentEntry = { document: step, holders };
    for (const id of holders) {
      const history = this.historyOf(id);
      history.undo.push(entry);
      if (history.undo.length > 100) history.undo.shift();
      if (id === this.page.id) this.redoStack = [];
      else this.histories.set(id, { undo: history.undo, redo: [] });
    }
  }

  /**
   * A step that spans pages, and where it stands: `undo` when it is in effect,
   * `redo` when it has been undone. `next` says that it is the next one on
   * every page that holds it. Null when no page remembers it.
   */
  documentStep(
    id: string,
  ): { step: DocumentStep; state: StepDirection; next: boolean } | null {
    const pages = [this.page.id, ...this.histories.keys()];
    for (const state of ['undo', 'redo'] as const)
      for (const page of pages)
        for (const entry of this.historyOf(page)[state])
          if ('document' in entry && entry.document.id === id)
            return {
              step: entry.document,
              state,
              next: this.pagesPast(entry, state).length === 0,
            };
    return null;
  }

  /** Undo the step `id` when it is the next one, whatever page is shown. */
  undoDocumentStep(id: string): boolean {
    if (this.gestureActive()) return false;
    for (const page of [this.page.id, ...this.histories.keys()]) {
      const entry = this.historyOf(page).undo.at(-1);
      if (!entry || !('document' in entry) || entry.document.id !== id)
        continue;
      this.endNudgeRun();
      return this.takeDocumentEntry(entry, 'undo');
    }
    return false;
  }

  /** A page's stacks, wherever they are kept at the moment. */
  private historyOf(pageId: string): {
    undo: HistoryEntry[];
    redo: HistoryEntry[];
  } {
    return pageId === this.page.id
      ? { undo: this.undoStack, redo: this.redoStack }
      : (this.histories.get(pageId) ?? { undo: [], redo: [] });
  }

  /**
   * Undo or redo a step on all pages that hold it. It has to be the next one
   * on each of them: anything on top was made with the step in place, as a
   * snapshot that would bring it back.
   */
  private takeDocumentEntry(
    entry: DocumentEntry,
    direction: StepDirection,
  ): boolean {
    const { document: step, holders } = entry;
    const later = this.pagesPast(entry, direction);
    if (later.length) {
      this.documentSteps?.blocked(step, direction, later);
      return false;
    }
    // The shell loads the resulting document, which may put another page on
    // the canvas; the stacks move with their page ids.
    const taken = this.documentSteps?.take(step, direction) ?? false;
    // A refused undo is let go of: it would be refused each time, and the
    // person's own earlier steps under it could never be reached.
    if (!taken && direction === 'redo') return false;
    const other = direction === 'undo' ? 'redo' : 'undo';
    for (const id of holders) {
      const history = this.historyOf(id);
      if (history[direction].at(-1) !== entry) continue;
      history[direction].pop();
      if (taken) history[other].push(entry);
    }
    this.afterHistoryStep();
    return taken;
  }

  /** The holders of a step for which it is not the next one. A page whose
   * history is gone, because it was deleted, holds nothing. */
  private pagesPast(
    entry: DocumentEntry,
    direction: StepDirection,
  ): readonly string[] {
    return entry.holders.filter((id) => {
      const history = this.historyOf(id);
      return (
        history[direction].at(-1) !== entry &&
        history.undo.length + history.redo.length > 0
      );
    });
  }

  /* ── gesture → operation funnel (Packet S2) ───────────────────────
   *
   * The single seam through which gestures publish the semantic operation(s)
   * they performed. Helpers build an op (and are colocated so op construction
   * is not scattered). Correctness rests on one invariant: applying the drained
   * ops to the pre-edit document must reproduce the current document — the
   * commit layer's referee checks exactly this and falls back to the snapshot
   * diff otherwise, so an incomplete or wrong emission can never corrupt
   * history, only miss an intent-faithful label. */

  /** Drain the buffered operations (the commit layer calls this each sync). */
  takePendingOperations(): WorkspaceOperation[] {
    const ops = this.pendingOps;
    this.pendingOps = [];
    return ops;
  }

  private emit(op: WorkspaceOperation): void {
    this.pendingOps.push(op);
  }

  /** Emit `element.add` for freshly-inserted elements, in insertion order, with
   * each anchored after the element now preceding it (null ⇒ first) — matching
   * how `diffDocuments` positions an add. */
  private emitAdds(kind: ElementKind, added: readonly { id: string }[]): void {
    const coll = this.page[kind] as unknown as { id: string }[];
    for (const el of added) {
      const idx = coll.findIndex((e) => e.id === el.id);
      if (idx < 0) continue;
      this.emit({
        type: 'element.add',
        pageId: this.page.id,
        kind,
        // Clone the element as it now sits in the page (full fields), never the
        // id-only stub some call sites pass to name it.
        element: structuredClone(coll[idx]) as Record<string, unknown>,
        afterElementId: idx > 0 ? coll[idx - 1]!.id : null,
      });
    }
  }

  private emitRemoves(kind: ElementKind, ids: readonly string[]): void {
    for (const id of ids)
      this.emit({
        type: 'element.remove',
        pageId: this.page.id,
        kind,
        elementId: id,
      });
  }

  private emitPatch(kind: ElementKind, id: string, patch: FieldPatch): void {
    // Continuous edits (typing in the inspector, a live drag) call this once per
    // frame/keystroke against the same element. Fold such a patch into the
    // buffer's tail when it targets that same element so one gesture yields one
    // patch, not dozens — the merged result is the same final field state.
    const tail = this.pendingOps.at(-1);
    if (
      tail &&
      tail.type === 'element.patch' &&
      tail.pageId === this.page.id &&
      tail.kind === kind &&
      tail.elementId === id
    ) {
      const set = { ...(tail.patch.set ?? {}), ...(patch.set ?? {}) };
      const unset = new Set([
        ...(tail.patch.unset ?? []),
        ...(patch.unset ?? []),
      ]);
      // A field set by the newer patch is no longer unset, and vice versa.
      for (const key of Object.keys(patch.set ?? {})) unset.delete(key);
      for (const key of patch.unset ?? []) delete set[key];
      tail.patch = {
        ...(Object.keys(set).length ? { set } : {}),
        ...(unset.size ? { unset: [...unset] } : {}),
      };
      return;
    }
    this.emit({
      type: 'element.patch',
      pageId: this.page.id,
      kind,
      elementId: id,
      patch,
    });
  }

  /** Emit `element.reorder` for a collection's current order. */
  private emitReorder(kind: ElementKind): void {
    const ids = (this.page[kind] as unknown as { id: string }[]).map(
      (e) => e.id,
    );
    this.emit({
      type: 'element.reorder',
      pageId: this.page.id,
      kind,
      elementIds: ids,
    });
  }

  private emitPagePatch(patch: FieldPatch): void {
    this.emit({ type: 'page.patch', pageId: this.page.id, patch });
  }

  /** Build a minimal `FieldPatch` for the `keys` that actually changed between
   * `before` and `after` (set for new values, unset for removed ones) — mirrors
   * the field-granular diff so an emitted patch equals the referee's. Returns
   * null when nothing changed. */
  private patchFromChange(
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    keys: readonly string[],
  ): FieldPatch | null {
    const set: Record<string, unknown> = {};
    const unset: string[] = [];
    for (const key of keys) {
      if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
      if (after[key] === undefined) unset.push(key);
      else set[key] = structuredClone(after[key]);
    }
    if (!Object.keys(set).length && !unset.length) return null;
    return {
      ...(Object.keys(set).length ? { set } : {}),
      ...(unset.length ? { unset } : {}),
    };
  }

  /** Apply `patch` to the sole/selected element of `kind` and emit the matching
   * `element.patch` for exactly the fields that changed. Shared by the
   * inspector updaters so they don't each re-derive the delta. */
  private assignAndEmit(
    kind: ElementKind,
    target: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): void {
    const keys = Object.keys(patch);
    const before: Record<string, unknown> = {};
    for (const key of keys) before[key] = target[key];
    Object.assign(target, patch);
    const fp = this.patchFromChange(before, target, keys);
    if (fp) this.emitPatch(kind, target.id as string, fp);
  }

  private newNodeId(): string {
    return `n${Date.now().toString(36)}${(this.nodeSeq++).toString(36)}`;
  }
  private newLinkId(): string {
    return `l${Date.now().toString(36)}${(this.linkSeq++).toString(36)}`;
  }
  private newZoneId(): string {
    return `z${Date.now().toString(36)}${(this.zoneSeq++).toString(36)}`;
  }
  private newFlowPathId(): string {
    return `fp${Date.now().toString(36)}${(this.flowSeq++).toString(36)}`;
  }
  private newMarkerId(): string {
    return `pm${Date.now().toString(36)}${(this.markerSeq++).toString(36)}`;
  }
  private newAnchorId(): string {
    return `a${Date.now().toString(36)}${(this.anchorSeq++).toString(36)}`;
  }

  /**
   * Put the page back to a history entry. Fields that are edited outside
   * history keep their current value (see `OUTSIDE_HISTORY`), and so does the
   * canvas size unless the step resized the canvas itself: a snapshot holds
   * the whole page, and restoring all of it used to undo a page rename or a
   * canvas resize made AFTER the step being undone.
   */
  private restore(entry: PageEntry): void {
    const p = JSON.parse(entry.page) as Record<string, unknown>;
    const page = this.page as unknown as Record<string, unknown>;
    // serialize() emits every mutable page field (undefined included), so its
    // key set is the complete field list; a key absent from the stored JSON is
    // an optional field that was unset and must be deleted, not skipped.
    for (const key of Object.keys(serialize(this.page))) {
      if (OUTSIDE_HISTORY.has(key)) continue;
      if (key === 'viewBox' && !entry.resized) continue;
      if (p[key] === undefined) delete page[key];
      else page[key] = p[key];
    }
  }

  undo(): void {
    // Not while a button is held: the gesture in flight owns the newest
    // undo entry (or is about to push one), and stepping through history
    // under it leaves the drag impossible to undo.
    if (this.gestureActive()) return;
    const prev = this.undoStack.at(-1);
    if (prev === undefined) return;
    this.endNudgeRun();
    if ('document' in prev) {
      this.takeDocumentEntry(prev, 'undo');
      return;
    }
    this.undoStack.pop();
    // Undo/redo replace the page wholesale; emitting precise inverse ops isn't
    // worth the risk, so we drop any buffered intent and let the sync fall back
    // to the snapshot diff, which computes the correct net delta.
    this.pendingOps = [];
    const redo = this.capture(prev.resized);
    // Kept through a redo, for the next undo of the same step.
    if (prev.selected) redo.selected = prev.selected;
    this.redoStack.push(redo);
    const before = this.elementIds();
    this.restore(prev);
    // What was deleted while selected comes back selected.
    const back = prev.selected && this.elementIds();
    if (
      back &&
      [prev.selected!.nodes, prev.selected!.anchors, prev.selected!.links].some(
        (ids) => ids.some((id) => back.has(id) && !before.has(id)),
      )
    )
      this.setSelection(prev.selected!, true);
    this.renderArt();
    this.onChange();
    this.afterHistoryStep();
  }

  /** The ids of everything on the page that can be selected as a block. */
  private elementIds(): Set<string> {
    const { nodes, anchors, links } = this.page;
    return new Set([...nodes, ...anchors, ...links].map((el) => el.id));
  }

  redo(): void {
    if (this.gestureActive()) return; // see undo
    const next = this.redoStack.at(-1);
    if (next === undefined) return;
    this.endNudgeRun();
    if ('document' in next) {
      this.takeDocumentEntry(next, 'redo');
      return;
    }
    this.redoStack.pop();
    this.pendingOps = [];
    const undo = this.capture(next.resized);
    if (next.selected) undo.selected = next.selected;
    this.undoStack.push(undo);
    this.restore(next);
    this.renderArt();
    this.onChange();
    this.afterHistoryStep();
  }

  /**
   * End a run of arrow-key nudges, so the next nudge pushes its own undo
   * step. Undo and redo call it: a nudge made right after an undo used to
   * join the run the undo had just reverted, pushed no step of its own, and
   * could not be undone.
   */
  private endNudgeRun(): void {
    this.nudgeActive = false;
    clearTimeout(this.nudgeTimer);
  }

  /**
   * After undo / redo replaced the page: the selection stays, minus whatever
   * no longer exists (a link whose creation was just undone must not stay
   * "selected"). Clearing it instead would send the next arrow key to "flip
   * the page" in the middle of a nudge → undo → nudge. The shell is told in
   * any case, since what it shows of the selection may have changed.
   */
  private afterHistoryStep(): void {
    this.pruneSelection();
    this.renderOverlay();
    this.fireSelect();
  }

  /* ── mutations ────────────────────────────────────────────────── */

  /**
   * A place near (x, y) for new nodes that were not dropped at a point the
   * user chose (a palette click, a stencil stamp): (x, y) itself, or the
   * nearest spot around it where each of them, caption included, keeps the
   * distance the Problems panel asks for (`LAYOUT_RULES.minNodeGap`) from
   * every node already there. Without it every add lands on the view centre and
   * a second click looks as if nothing happened. The search goes ring by
   * ring, down-right first (where a pasted copy also goes), so the new nodes
   * gather around the middle of the view instead of marching out of it.
   * `block` holds the new nodes, their positions as offsets from (x, y);
   * hidden-layer nodes are not in the way.
   */
  private clearSpot(
    x: number,
    y: number,
    block: readonly NodeConfig[],
  ): { x: number; y: number } {
    const blocked = this.crowdedBy(block);
    // Tried as it will be stored: snapping can move a spot closer to a node.
    const at = (cx: number, cy: number): { x: number; y: number } => ({
      x: this.snapVal(cx),
      y: this.snapVal(cy),
    });
    const nearest = (): { x: number; y: number } => {
      const middle = at(x, y);
      if (!blocked(middle)) return middle;
      const RINGS = 12;
      for (let ring = 1; ring <= RINGS; ring++)
        for (const [dx, dy] of SPOT_DIRECTIONS) {
          const spot = at(
            middle.x + dx * ring * CLONE_STEP,
            middle.y + dy * ring * CLONE_STEP,
          );
          if (!blocked(spot)) return spot;
        }
      // Crowded all around: keep stepping down-right, clear of the search.
      const out = (RINGS + 1) * CLONE_STEP;
      return at(middle.x + out, middle.y + out);
    };
    return nearest();
  }

  /** Whether a block of new nodes placed at a point comes too close to a node
   * on the page, by the Problems panel's rule. */
  private crowdedBy(
    block: readonly NodeConfig[],
  ): (p: { x: number; y: number }) => boolean {
    const taken = this.hitPage().nodes.map(nodeFootprint);
    const adding = block.map(nodeFootprint);
    return (p) =>
      adding.some((f) => {
        const box = { ...f, x: f.x + p.x, y: f.y + p.y };
        return taken.some((t) => rectGap(box, t) < LAYOUT_RULES.minNodeGap);
      });
  }
  private crowded(
    block: readonly NodeConfig[],
    p: { x: number; y: number },
  ): boolean {
    return this.crowdedBy(block)(p);
  }

  /**
   * Add a node of `type` and select it for dragging. It goes to the middle of
   * the view, or beside it while that spot is taken (see `clearSpot`); an
   * `extra` carrying x / y places it exactly there instead.
   */
  addNode(type: string, label?: string, extra?: Partial<NodeConfig>): void {
    this.snapshot();
    const id = `n${Date.now().toString(36)}${(this.nodeSeq++).toString(36)}`;
    const node: NodeConfig = {
      id,
      type,
      x: 0,
      y: 0,
      label: label ?? defaultLabel(type),
      ...extra,
    };
    const spot = this.clearSpot(
      this.view.x + this.view.w / 2,
      this.view.y + this.view.h / 2,
      [{ ...node, x: 0, y: 0 }],
    );
    this.page.nodes.push({ ...node, ...spot, ...extra });
    this.emitAdds('nodes', [{ id }]);
    this.renderArt();
    this.onChange();
    this.setSelection({ nodes: [id] });
    this.renderOverlay();
  }

  /**
   * Add a node of `type` at a page point the user chose (a palette item
   * dropped on the canvas), snapped to the grid as a dragged node would be.
   * `extra` sets further fields (a palette tile's variant); the point wins
   * over any position in it. The new node is selected. One undo step.
   * Returns its id.
   */
  addNodeAt(
    type: string,
    at: { x: number; y: number },
    label?: string,
    extra?: Partial<NodeConfig>,
  ): string {
    this.snapshot();
    const id = this.newNodeId();
    this.page.nodes.push({
      label: label ?? defaultLabel(type),
      ...extra,
      id,
      type,
      x: this.snapVal(at.x),
      y: this.snapVal(at.y),
    });
    this.emitAdds('nodes', [{ id }]);
    this.renderArt();
    this.onChange();
    this.setSelection({ nodes: [id] });
    this.renderOverlay();
    return id;
  }

  /**
   * The link drawn under a viewport (client) point, picked along its rendered
   * route, or null. For drop targets: "would a node dropped here land on a
   * link?" A point on a node or an anchor is on that element, not on the
   * links that run in under it, so it reports no link.
   */
  linkAtClient(clientX: number, clientY: number): string | null {
    const p = clientToUser(this.overlay, clientX, clientY);
    if (this.nodeAt(p)) return null;
    if (hitTestAnchor(this.hitPage(), p.x, p.y, this.anchorHitPad()))
      return null;
    return this.linkAt(p);
  }

  /**
   * Put a new node of `type` INTO a link: A—B becomes A—new—B. The link keeps
   * its id as the first half (A to the new node); the second half (the new
   * node to B) is a copy of it with a fresh id, so both look like the link
   * did: type, style, colour, layer, line style and the rest of its
   * appearance and metadata. What belongs to one END stays with that end:
   * every `from…` field on the first half, every `to…` field on the second.
   * Bends before the point stay on the first half, bends after it go to the
   * second, and the centre label stays on the first half. One undo step.
   * Returns the new node's id, or null when the link does not exist or is
   * locked.
   */
  insertNodeOnLink(
    linkId: string,
    type: string,
    at: { x: number; y: number },
    extra?: Partial<NodeConfig>,
  ): string | null {
    const index = this.page.links.findIndex((l) => l.id === linkId);
    const link = this.page.links[index];
    if (!link || link.locked === true) return null;
    // How many bends come before the point: the stretch of the link nearest
    // to it is the one being cut.
    const bends = link.waypoints ?? [];
    const pts = linkPolyline(this.page, link);
    let cut = bends.length;
    let nearest = Infinity;
    for (let k = 0; k < pts.length - 1; k++) {
      const d = distToShape(at.x, at.y, [[pts[k]!, pts[k + 1]!]]);
      if (d < nearest) {
        nearest = d;
        cut = k;
      }
    }
    this.snapshot();
    const node: NodeConfig = {
      label: defaultLabel(type),
      ...extra,
      id: this.newNodeId(),
      type,
      x: this.snapVal(at.x),
      y: this.snapVal(at.y),
    };
    this.page.nodes.push(node);
    this.emitAdds('nodes', [node]);
    const first = link as Record<string, unknown>;
    const before = { ...first };
    // The second half starts as a copy, then gives up what stays behind: the
    // `from` end's data, the centre label, and the link's identity in an
    // external system (two links must not both claim one source record).
    const second: Record<string, unknown> = {
      ...structuredClone(first),
      id: this.newLinkId(),
      from: node.id,
    };
    for (const key of Object.keys(second))
      if (
        /^from[A-Z]/.test(key) ||
        CENTRE_LABEL_KEYS.has(key) ||
        key === 'source'
      )
        delete second[key];
    const changed = ['to', 'waypoints'];
    for (const key of Object.keys(first))
      if (/^to[A-Z]/.test(key)) {
        delete first[key];
        changed.push(key);
      }
    link.to = node.id;
    if (cut > 0) link.waypoints = bends.slice(0, cut);
    else delete link.waypoints;
    if (cut < bends.length)
      second.waypoints = structuredClone(bends.slice(cut));
    else delete second.waypoints;
    const fp = this.patchFromChange(before, first, changed);
    if (fp) this.emitPatch('links', link.id, fp);
    // Right above the first half, so the two halves keep the link's place
    // in the drawing order.
    this.page.links.splice(index + 1, 0, second as unknown as LinkConfig);
    this.emitAdds('links', [{ id: second.id as string }]);
    // A spotlighted link stays spotlighted from end to end.
    if (this.page.emphasis?.includes(link.id)) {
      this.page.emphasis = [
        ...this.page.emphasis,
        node.id,
        second.id as string,
      ];
      this.emitPagePatch({ set: { emphasis: [...this.page.emphasis] } });
    }
    this.renderArt();
    this.onChange();
    this.setSelection({ nodes: [node.id] });
    this.renderOverlay();
    return node.id;
  }

  /**
   * Delete the selection. Locked nodes and links are left on the page (and
   * stay selected, so it is plain why they are still there): lock protects an
   * element from Delete as it does from a drag. A locked link still goes when
   * one of its endpoints is deleted, since it cannot exist without it.
   */
  deleteSelected(): void {
    const doomed = this.deletable();
    // Nothing that Delete would remove (nothing selected, everything locked,
    // or ids that are no longer on the page): no undo step to push.
    if (
      doomed.nodes.size === 0 &&
      doomed.links.size === 0 &&
      doomed.anchors.size === 0 &&
      doomed.zone === null
    )
      return;
    this.snapshot();
    // Snapshot the collections touched by the cascade so we can emit exact
    // removes (direct + cascade) and zone-membership patches afterward.
    const beforeNodes = this.page.nodes.map((n) => n.id);
    const beforeLinks = this.page.links.map((l) => l.id);
    const beforeAnchors = this.page.anchors.map((a) => a.id);
    const beforeZones = this.page.zones.map((z) => ({
      id: z.id,
      nodes: [...(z.nodes ?? [])],
    }));
    const beforeFlows = this.page.flowPaths.map((f) => ({
      id: f.id,
      snap: structuredClone({
        waypoints: f.waypoints,
        hops: f.hops,
        gaps: f.gaps,
      }) as Record<string, unknown>,
    }));
    const beforeMarkers = this.page.policyMarkers.map((m) => ({
      id: m.id,
      snap: { flowPathId: m.flowPathId } as Record<string, unknown>,
    }));
    const beforeEmphasis = JSON.stringify(this.page.emphasis ?? null);
    // Callouts that point at something: the cascade clears the pointer of
    // one whose target is deleted.
    const pointing = new Set(
      this.page.nodes
        .filter((n) => n.type === 'callout' && n.target !== undefined)
        .map((n) => n.id),
    );
    // Deleting a zone removes the region annotation only — its member nodes
    // (and their links) stay on the canvas.
    if (doomed.zone !== null)
      this.page.zones = this.page.zones.filter((z) => z.id !== doomed.zone);
    if (doomed.links.size > 0) {
      const lost = this.page.links.filter((l) => doomed.links.has(l.id));
      this.page.links = this.page.links.filter((l) => !doomed.links.has(l.id));
      recordLinkRemoval(this.page, lost);
    }
    if (doomed.anchors.size > 0)
      this.page.anchors = this.page.anchors.filter(
        (a) => !doomed.anchors.has(a.id),
      );
    if (doomed.nodes.size > 0)
      this.page.nodes = this.page.nodes.filter((n) => !doomed.nodes.has(n.id));
    // Cascade — the shared endpoint-removal semantics (pages/cascade.ts, also
    // behind the headless remove_element API): links, policy markers, zone
    // memberships, and flow-path waypoints/hops of vanished endpoints; a
    // touched path left with fewer than two waypoints goes too (#215).
    const nowNodeIds = new Set(this.page.nodes.map((n) => n.id));
    const nowAnchorIds = new Set(this.page.anchors.map((a) => a.id));
    cascadeEndpointRemoval(
      this.page,
      new Set([
        ...beforeNodes.filter((id) => !nowNodeIds.has(id)),
        ...beforeAnchors.filter((id) => !nowAnchorIds.has(id)),
      ]),
    );
    // A link deleted on its own leaves the frame's emphasis list as well (the
    // cascade does the same for nodes, anchors and the links they take along):
    // a list left holding only ids that no longer exist dims the whole frame.
    pruneEmphasis(this.page, doomed.links);
    if (JSON.stringify(this.page.emphasis ?? null) !== beforeEmphasis)
      this.emitPagePatch(
        this.page.emphasis
          ? { set: { emphasis: [...this.page.emphasis] } }
          : { unset: ['emphasis'] },
      );
    // Emit the semantic delete: one remove per element that vanished (direct or
    // via cascade), then a patch for any zone whose membership was pruned.
    const nowNodes = new Set(this.page.nodes.map((n) => n.id));
    const nowLinks = new Set(this.page.links.map((l) => l.id));
    const nowAnchors = new Set(this.page.anchors.map((a) => a.id));
    const nowZones = new Set(this.page.zones.map((z) => z.id));
    this.emitRemoves(
      'nodes',
      beforeNodes.filter((id) => !nowNodes.has(id)),
    );
    this.emitRemoves(
      'links',
      beforeLinks.filter((id) => !nowLinks.has(id)),
    );
    this.emitRemoves(
      'anchors',
      beforeAnchors.filter((id) => !nowAnchors.has(id)),
    );
    this.emitRemoves(
      'zones',
      beforeZones.filter((z) => !nowZones.has(z.id)).map((z) => z.id),
    );
    const nowFlows = new Set(this.page.flowPaths.map((f) => f.id));
    const nowMarkers = new Set(this.page.policyMarkers.map((m) => m.id));
    this.emitRemoves(
      'flowPaths',
      beforeFlows.filter((f) => !nowFlows.has(f.id)).map((f) => f.id),
    );
    this.emitRemoves(
      'policyMarkers',
      beforeMarkers.filter((m) => !nowMarkers.has(m.id)).map((m) => m.id),
    );
    for (const z of this.page.zones) {
      const was = beforeZones.find((b) => b.id === z.id);
      if (was && JSON.stringify(was.nodes) !== JSON.stringify(z.nodes ?? []))
        this.emitPatch('zones', z.id, {
          set: { nodes: structuredClone(z.nodes ?? []) },
        });
    }
    for (const f of this.page.flowPaths) {
      const was = beforeFlows.find((b) => b.id === f.id);
      const fp =
        was &&
        this.patchFromChange(
          was.snap,
          f as unknown as Record<string, unknown>,
          ['waypoints', 'hops', 'gaps'],
        );
      if (fp) this.emitPatch('flowPaths', f.id, fp);
    }
    for (const m of this.page.policyMarkers) {
      const was = beforeMarkers.find((b) => b.id === m.id);
      const fp =
        was &&
        this.patchFromChange(
          was.snap,
          m as unknown as Record<string, unknown>,
          ['flowPathId'],
        );
      if (fp) this.emitPatch('policyMarkers', m.id, fp);
    }
    for (const n of this.page.nodes)
      if (pointing.has(n.id) && n.target === undefined)
        this.emitPatch('nodes', n.id, { unset: ['target'] });
    this.renderArt();
    this.onChange();
    // What was deleted leaves the selection; locked survivors stay in it.
    this.pruneSelection();
    this.renderOverlay();
    this.fireSelect();
  }

  /**
   * What Delete would remove right now: the selected elements that exist on
   * the page and are not locked.
   */
  private deletable(): {
    nodes: Set<string>;
    links: Set<string>;
    anchors: Set<string>;
    zone: string | null;
  } {
    const links = new Set(this.selectedLinkIds());
    return {
      nodes: new Set(
        this.page.nodes
          .filter((n) => this.sel.has(n.id) && n.locked !== true)
          .map((n) => n.id),
      ),
      links: new Set(
        this.page.links
          .filter((l) => links.has(l.id) && l.locked !== true)
          .map((l) => l.id),
      ),
      anchors: new Set(
        this.page.anchors
          .filter((a) => this.selAnchors.has(a.id))
          .map((a) => a.id),
      ),
      zone:
        this.zoneSel !== null &&
        this.page.zones.some((z) => z.id === this.zoneSel)
          ? this.zoneSel
          : null,
    };
  }

  /**
   * Esc: cancel the gesture in flight if there is one (the drag is taken
   * back and the selection stays); otherwise clear the node + link + anchor
   * + zone selection.
   */
  clearSelection(): void {
    if (this.cancelGesture()) return;
    this.clearSpotlight();
    const had = this.selectionCount() > 0 || this.zoneSel !== null;
    this.setSelection(null);
    if (had) this.renderOverlay();
  }

  /* ── per-frame emphasis (Phase 2.2) ───────────────────────────── */

  /** Element ids spotlighted on this frame (others render dimmed). */
  getEmphasis(): string[] {
    return this.page.emphasis ?? [];
  }
  isEmphasized(id: string): boolean {
    return (this.page.emphasis ?? []).includes(id);
  }
  private applyEmphasis(ids: string[]): void {
    this.snapshot();
    if (ids.length) this.page.emphasis = ids;
    else delete this.page.emphasis;
    this.emitPagePatch(
      ids.length ? { set: { emphasis: [...ids] } } : { unset: ['emphasis'] },
    );
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }
  /**
   * Make `ids` the frame's emphasis, as one undo step: these are spotlit and
   * everything else is dimmed. An empty list clears it. Ids that are not a
   * node or a link of the page are dropped; nothing is pushed on the undo
   * stack when the frame already has exactly this emphasis.
   */
  setEmphasis(ids: readonly string[]): void {
    const known = this.emphasizable();
    const next = [...new Set(ids)].filter((id) => known.has(id));
    if (JSON.stringify(next) === JSON.stringify(this.page.emphasis ?? []))
      return;
    this.applyEmphasis(next);
  }

  /**
   * Draw the page as if `ids` were its emphasis, without changing the
   * document: nothing is stored, nothing goes on the undo stack, and exports
   * and the saved file still carry the frame's own emphasis. `null` ends the
   * preview. Switching pages ends it too.
   */
  previewEmphasis(ids: readonly string[] | null): void {
    const known = this.emphasizable();
    const next = ids === null ? null : ids.filter((id) => known.has(id));
    if (JSON.stringify(next) === JSON.stringify(this.emphasisPreview)) return;
    this.emphasisPreview = next;
    this.renderArt();
  }

  /** The ids being previewed, or null when there is no preview. */
  emphasisPreviewIds(): string[] | null {
    return this.emphasisPreview ? [...this.emphasisPreview] : null;
  }

  /** Ids emphasis can name: the page's nodes and links. */
  private emphasizable(): Set<string> {
    return new Set([
      ...this.page.nodes.map((n) => n.id),
      ...this.page.links.map((l) => l.id),
    ]);
  }

  /** Add the current selection (nodes + the selected link) to the emphasis set. */
  emphasizeSelection(): void {
    const next = new Set(this.page.emphasis ?? []);
    for (const id of this.sel) next.add(id);
    for (const id of this.selectedLinkIds()) next.add(id);
    if (next.size === (this.page.emphasis?.length ?? 0)) return;
    this.applyEmphasis([...next]);
  }
  /** Toggle a single element's membership in the emphasis set. */
  toggleEmphasis(id: string): void {
    const next = new Set(this.page.emphasis ?? []);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.applyEmphasis([...next]);
  }
  /** Clear the frame's emphasis (everything full again). */
  clearEmphasis(): void {
    if (!this.page.emphasis?.length) return;
    this.applyEmphasis([]);
  }

  /**
   * Hit-test at a client (screen) point and make that element the selection,
   * returning what was hit. Used by the right-click context menu so the menu
   * acts on whatever is under the cursor. An element under the cursor that is
   * already part of the selection leaves the selection as it is (so a menu
   * can act on a multi-selection); otherwise the selection is replaced with
   * the single hit.
   *
   * The shell has menus for nodes, links and the empty canvas. An anchor or a
   * link is reported as 'node' when nodes are selected with it (that menu acts
   * on the whole block); a lone anchor and a zone's empty region as 'empty'.
   */
  pickAt(
    clientX: number,
    clientY: number,
  ): { kind: 'node' | 'link' | 'empty'; id: string | null } {
    const p = clientToUser(this.overlay, clientX, clientY);
    // A collapsed zone's card is its zone, and is drawn over everything: the
    // menu is the zone's (there is no empty region to click it by).
    const card = this.cardAt(p);
    if (card) {
      if (this.zoneSel !== card.zoneId)
        this.setSelection({ zone: card.zoneId });
      this.renderOverlay();
      return { kind: 'empty', id: null };
    }
    const node = this.nodeAt(p);
    if (node) {
      if (!this.sel.has(node)) this.setSelection({ nodes: [node] });
      this.renderOverlay();
      return { kind: 'node', id: node };
    }
    const anchor = hitTestAnchor(this.hitPage(), p.x, p.y, this.anchorHitPad());
    if (anchor) {
      if (!this.selAnchors.has(anchor))
        this.setSelection({ anchors: [anchor] });
      this.renderOverlay();
      const lead = this.selectedNodeIds()[0];
      return lead === undefined
        ? { kind: 'empty', id: null }
        : { kind: 'node', id: lead };
    }
    const link = this.linkAt(p);
    if (link) {
      // One of several selected links: all stay selected, and the one under
      // the pointer becomes the primary, so the menu's single-link commands
      // (swap, straighten) and the inspector act on the link that was
      // right-clicked while Delete and Lock still cover them all.
      const links = this.selectedLinkIds();
      const lead = this.selectedNodeIds()[0];
      if (lead !== undefined && links.includes(link)) {
        // Selected together with nodes: the menu of the whole block.
        this.renderOverlay();
        return { kind: 'node', id: lead };
      }
      this.setSelection({
        links: links.includes(link)
          ? [link, ...links.filter((id) => id !== link)]
          : [link],
      });
      this.renderOverlay();
      return { kind: 'link', id: link };
    }
    // Empty canvas — clear the selection, unless it is the zone whose empty
    // region the pointer is in (that region is where a zone is clicked).
    const zone = this.zoneAt(p);
    if (zone === null || zone !== this.zoneSel) this.setSelection(null);
    this.renderOverlay();
    return { kind: 'empty', id: null };
  }

  /* ── clipboard / duplicate / select-all ───────────────────────── */

  /**
   * Select every node, link and anchor the user can see. What is on a hidden
   * layer is left out, here and in every other select-by command and the
   * marquee: a Delete or a drag must never reach what is not drawn.
   */
  selectAll(): void {
    const page = this.hitPage();
    this.setSelection({
      nodes: page.nodes.map((n) => n.id),
      anchors: page.anchors.map((a) => a.id),
      links: page.links.map((l) => l.id),
    });
    this.renderOverlay();
  }

  /* ── select by / filter ───────────────────────────────────────── */

  /**
   * Select everything visible that is like the first selected node, and (when
   * links are selected) like the first selected link. The reference link stays
   * the primary one, so the inspector keeps showing it.
   */
  private selectLike(
    sameNode: (n: NodeConfig, ref: NodeConfig) => boolean,
    sameLink: (l: LinkConfig, ref: LinkConfig) => boolean,
  ): void {
    const page = this.hitPage();
    const node = this.page.nodes.find((n) => this.sel.has(n.id));
    const linkId = this.selectedLinkIds()[0];
    const link = this.page.links.find((l) => l.id === linkId);
    if (!node && !link) return;
    const links = link ? page.links.filter((l) => sameLink(l, link)) : [];
    this.setSelection({
      nodes: node
        ? page.nodes.filter((n) => sameNode(n, node)).map((n) => n.id)
        : [],
      links: [
        ...links.filter((l) => l === link),
        ...links.filter((l) => l !== link),
      ].map((l) => l.id),
    });
    this.renderOverlay();
  }

  /** Select every node / link of the (first) selected one's type. */
  selectSameType(): void {
    this.selectLike(
      (n, ref) => n.type === ref.type,
      (l, ref) => l.type === ref.type,
    );
  }

  /**
   * Select every node / link of the (first) selected one's colour. Links are
   * compared by the colour they are drawn in, whether it is their own, their
   * link style's or their type's default.
   */
  selectSameColor(): void {
    const styles = this.renderOpts?.().linkStyles as LinkStyleDef[] | undefined;
    this.selectLike(
      (n, ref) => n.color === ref.color,
      (l, ref) => drawnLinkColor(l, styles) === drawnLinkColor(ref, styles),
    );
  }

  /**
   * Select what is not selected and drop what is. Among nodes while only nodes
   * are selected and among links while only links are; otherwise (a mix, or
   * nothing) among everything on the page.
   */
  invertSelection(): void {
    const page = this.hitPage();
    const links = new Set(this.selectedLinkIds());
    const block = this.sel.size + this.selAnchors.size > 0;
    const mixed = links.size > 0 === block;
    const rest = (
      all: readonly { id: string }[],
      had: ReadonlySet<string>,
    ): string[] => all.map((e) => e.id).filter((id) => !had.has(id));
    this.setSelection({
      nodes: mixed || block ? rest(page.nodes, this.sel) : [],
      anchors: mixed ? rest(page.anchors, this.selAnchors) : [],
      links: mixed || !block ? rest(page.links, links) : [],
    });
    this.renderOverlay();
  }

  /**
   * Grow the selection by one hop: add every node linked to a selected node,
   * and the nodes (or anchors) a selected link joins. Repeatable — press again
   * to keep expanding across the connected component.
   */
  growConnected(): void {
    const links = new Set(this.selectedLinkIds());
    if (this.sel.size === 0 && links.size === 0) return;
    const nodes = new Set(this.sel);
    const anchors = new Set(this.selAnchors);
    // Follow only links that are drawn, to nodes that are drawn.
    const page = this.hitPage();
    const drawn = new Set(page.nodes.map((n) => n.id));
    const points = new Set(page.anchors.map((a) => a.id));
    for (const l of page.links) {
      const picked = links.has(l.id);
      for (const [end, other] of [
        [l.from, l.to],
        [l.to, l.from],
      ] as const) {
        if ((picked || this.sel.has(other)) && drawn.has(end)) nodes.add(end);
        if (picked && points.has(end)) anchors.add(end);
      }
    }
    this.setSelection({ nodes, anchors, links });
    this.renderOverlay();
  }

  /**
   * Current zoom (1 = 100%): CSS pixels per page unit, the scale `zoomTo`
   * sets. Measured against the screen and not against the page's own width,
   * so 100% is the same on-screen size whatever the canvas extent is and
   * resizing the page does not change the readout.
   */
  zoom(): number {
    const width = this.overlay.getBoundingClientRect().width;
    if (width > 0) return width / this.view.w;
    // Not laid out yet: the page's width stands in for the canvas's.
    const [, , pw] = parseVB(this.page.viewBox);
    return pw / this.view.w;
  }

  /**
   * Scale the view by `factor` about its centre (same limits as wheel zoom).
   * factor < 1 zooms in (the window shrinks), > 1 zooms out. Drives the
   * on-canvas zoom +/− buttons.
   */
  zoomBy(factor: number): void {
    const cx = this.view.x + this.view.w / 2;
    const cy = this.view.y + this.view.h / 2;
    const w = clamp(this.view.w * factor, VIEW_W_MIN, VIEW_W_MAX);
    const h = clamp(this.view.h * factor, VIEW_H_MIN, VIEW_H_MAX);
    this.view = { x: cx - w / 2, y: cy - h / 2, w, h };
    this.applyView();
  }
  /** Step zoom in (button +). */
  zoomIn(): void {
    this.zoomBy(1 / 1.25);
  }
  /** Step zoom out (button −). */
  zoomOut(): void {
    this.zoomBy(1.25);
  }

  /**
   * What copy, cut and duplicate take with them: the selected nodes and
   * anchors, the links that stay whole inside that block, the anchors those
   * links end on, the flows that stay whole inside it, and the policy markers
   * on its nodes. An anchor is a wire's loose end: a link from a
   * selected element to an anchor travels with the element, and takes the
   * anchor along whether or not it was selected itself. A link to a node
   * that is not selected is left behind, as before.
   */
  private carried(): Block | null {
    if (this.sel.size === 0 && this.selAnchors.size === 0) return null;
    const picked = (id: string): boolean =>
      this.sel.has(id) || this.selAnchors.has(id);
    const anchorIds = new Set(this.page.anchors.map((a) => a.id));
    const taken = new Set(this.selAnchors);
    const links = this.page.links.filter((l) => {
      const from = picked(l.from);
      const to = picked(l.to);
      const whole =
        (from || anchorIds.has(l.from)) &&
        (to || anchorIds.has(l.to)) &&
        (from || to);
      if (whole)
        for (const end of [l.from, l.to])
          if (anchorIds.has(end)) taken.add(end);
      return whole;
    });
    const nodes = this.page.nodes.filter((n) => this.sel.has(n.id));
    const anchors = this.page.anchors.filter((a) => taken.has(a.id));
    const inside = new Set([...nodes, ...anchors].map((el) => el.id));
    return {
      nodes,
      links,
      anchors,
      flowPaths: this.page.flowPaths.filter(
        (f) =>
          f.waypoints?.length > 0 && f.waypoints.every((id) => inside.has(id)),
      ),
      policyMarkers: this.page.policyMarkers.filter((m) =>
        this.sel.has(m.nodeId),
      ),
    };
  }

  /** The clipboard for `block` and the `loose` links; null when both are empty. */
  private clip(
    block: Block | null,
    loose: LinkConfig[],
    cut: boolean,
  ): Clip | null {
    if (!block && loose.length === 0) return null;
    const { nodes, links, anchors } = block ?? {
      nodes: [],
      links: [],
      anchors: [],
    };
    const taken = new Set(
      [...nodes, ...links, ...anchors, ...loose].map((el) => el.id),
    );
    const lit = this.page.emphasis ?? [];
    // Nodes only: an anchor is not a zone member, also where one is listed.
    const picked = new Set(nodes.map((n) => n.id));
    const here = new Set(this.page.nodes.map((n) => n.id));
    return structuredClone({
      nodes,
      links,
      anchors,
      flowPaths: block?.flowPaths ?? [],
      policyMarkers: block?.policyMarkers ?? [],
      loose,
      zones: this.page.zones.flatMap((zone) => {
        const inside = (zone.nodes ?? []).filter((id) => picked.has(id));
        // What a zone holds is also what the zones inside it hold.
        const all = zoneMemberIds(this.page, zone.id).filter((id) =>
          here.has(id),
        );
        const whole = all.length > 0 && all.every((id) => picked.has(id));
        return inside.length || whole
          ? [{ zone: { ...zone, nodes: inside }, whole }]
          : [];
      }),
      emphasis: {
        ids: lit.filter((id) => taken.has(id)),
        all: lit.every((id) => taken.has(id)),
      },
      cut,
      home: this.page.id,
    });
  }

  /**
   * Copy the selection (see `carried`) into the clipboard, every selected
   * link included (see `loosePicked`).
   */
  copySelection(): void {
    const block = this.carried();
    const clip = this.clip(block, this.loosePicked(block), false);
    if (clip) this.clipboard = clip;
  }

  /** The selected links, in page order. */
  private pickedLinks(): LinkConfig[] {
    const ids = new Set(this.selectedLinkIds());
    return this.page.links.filter((l) => ids.has(l.id));
  }

  /** The selected links that are not in the block: they lead out of it, or
   * have nothing to do with it. */
  private loosePicked(block: Block | null): LinkConfig[] {
    const whole = new Set(block?.links);
    return this.pickedLinks().filter((l) => !whole.has(l));
  }

  /**
   * Copy then delete the selection, every selected link included: one that
   * leads out of the block, or is selected on its own, is kept as a loose link
   * (see `Clip`). What went to the clipboard leaves the page: besides the
   * selection, an anchor that was only carried along goes
   * too when the cut leaves it without any link (it would stay behind as a
   * stray point, and the paste brings back its copy). Locked elements are
   * copied but stay where they are (see `deleteSelected`).
   */
  cut(): void {
    const block = this.carried();
    const clip = this.clip(block, this.loosePicked(block), true);
    if (!clip) return;
    this.clipboard = clip;
    // The links the delete below takes with it: those with an end that goes
    // (a locked node stays, and so do its links).
    const doomed = this.deletable();
    const goes = (id: string): boolean =>
      doomed.nodes.has(id) || doomed.anchors.has(id);
    const orphaned = (block?.anchors ?? [])
      .filter((a) => !this.selAnchors.has(a.id))
      .filter((a) =>
        this.page.links.every(
          (l) =>
            (l.from !== a.id && l.to !== a.id) ||
            goes(l.from === a.id ? l.to : l.from),
        ),
      );
    this.setSelection({
      nodes: this.sel,
      anchors: [...this.selAnchors, ...orphaned.map((a) => a.id)],
      links: this.selectedLinkIds(),
    });
    this.deleteSelected();
  }

  /** Whether the clipboard holds something that `paste()` would place. */
  canPaste(): boolean {
    const clip = this.clipboard;
    if (!clip) return false;
    return (
      clip.nodes.length + clip.anchors.length > 0 ||
      this.looseCopies(clip).length > 0
    );
  }

  /**
   * Paste the clipboard, selecting the copies. Where they land:
   * - `inPlace`: at the coordinates they were copied from, exactly (it wins
   *   over `at`);
   * - `at`: as a block centred on that page point ("Paste here");
   * - neither: beside where they were copied from, at the nearest place where
   *   they crowd nothing, as Duplicate does (see `cloneShift`), while that is
   *   in view; when it is not (the view was panned away, or this is another,
   *   larger page) near the middle of the view, so a paste never lands out of
   *   sight.
   * A block placed at a point moves by whole grid steps while snapping is
   * on, so what was on the grid stays on it. While an element already sits
   * exactly where the copy would go (an earlier paste at the same spot) the
   * copy steps on, down and to the right, so repeated pastes there fan out
   * instead of stacking on one spot where they look like a single node.
   *
   * Links without a block have no place of their own: they go between the two
   * things they joined, wherever those are now.
   *
   * Returns how many links that were cut or copied had to be left out because
   * something they joined is not on this page: the shell says so.
   */
  paste(
    opts: { at?: { x: number; y: number }; inPlace?: boolean } = {},
  ): number {
    const clip = this.clipboard;
    if (!clip) return 0;
    const lead = clip.nodes[0] ?? clip.anchors[0];
    if (!lead) return this.placeLoose(clip);
    if (opts.inPlace) {
      return this.placeClones(clip, 0, 0, clip);
    }
    const taken = (x: number, y: number): boolean =>
      this.page.nodes.some((n) => n.x === x && n.y === y) ||
      this.page.anchors.some((a) => a.x === x && a.y === y);
    /** (dx, dy) stepped on until the lead copy's spot is free. */
    const free = (dx: number, dy: number): [number, number] => {
      for (
        let steps = 0;
        steps < 200 && taken(Math.round(lead.x + dx), Math.round(lead.y + dy));
        steps++
      ) {
        dx += CLONE_STEP;
        dy += CLONE_STEP;
      }
      return [dx, dy];
    };
    const v = this.view;
    const inView = (x: number, y: number): boolean =>
      x >= v.x && x <= v.x + v.w && y >= v.y && y <= v.y + v.h;
    let target = opts.at;
    if (!target) {
      const near = this.cloneShift(clip.nodes);
      const [dx, dy] = free(near.dx, near.dy);
      if (inView(lead.x + dx, lead.y + dy))
        return this.placeClones(clip, dx, dy, clip);
      target = { x: v.x + v.w / 2, y: v.y + v.h / 2 };
      // The block's nodes as offsets from its centre, which goes there.
      const all = [...clip.nodes, ...clip.anchors];
      const mid = (ks: number[]): number =>
        (Math.min(...ks) + Math.max(...ks)) / 2;
      const cx = mid(all.map((p) => p.x));
      const cy = mid(all.map((p) => p.y));
      if (clip.nodes.length > 0) {
        const clear = this.clearSpot(
          target.x,
          target.y,
          clip.nodes.map((n) => ({ ...n, x: n.x - cx, y: n.y - cy })),
        );
        // Zoomed in, there may be no clear place in view: seeing the copy
        // matters more.
        if (inView(clear.x, clear.y)) target = clear;
      }
    }
    const points = [...clip.nodes, ...clip.anchors];
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const [dx, dy] = free(
      this.snapVal(target.x - (Math.min(...xs) + Math.max(...xs)) / 2),
      this.snapVal(target.y - (Math.min(...ys) + Math.max(...ys)) / 2),
    );
    return this.placeClones(clip, dx, dy, clip);
  }

  /**
   * The clipboard's loose links as they would be pasted on this page now. An
   * end that was copied too (`points`: original → copy) moves to the copy; the
   * other must be on the page, or the link is left out. A link that was cut
   * comes back as itself, which keeps what refers to it (a flow's hop) right.
   * While the original is still there this is a second link beside it, as
   * Duplicate makes one.
   */
  private looseCopies(
    clip: Clip,
    points: ReadonlyMap<string, string> = new Map(),
  ): LinkConfig[] {
    if (clip.home === null) return [];
    const here = new Set(
      [...this.page.nodes, ...this.page.anchors].map((el) => el.id),
    );
    const used = new Set([...here, ...this.page.links.map((l) => l.id)]);
    const at = (id: string): string | undefined =>
      points.get(id) ?? (here.has(id) ? id : undefined);
    const copies = clip.loose.flatMap((l) => {
      const from = at(l.from);
      const to = at(l.to);
      if (from === undefined || to === undefined) return [];
      const copy: LinkConfig = { ...structuredClone(l), from, to };
      if (!used.has(l.id)) return [copy];
      copy.id = this.newLinkId();
      delete copy.source;
      delete copy.locked;
      if (from === l.from && to === l.to)
        Object.assign(
          copy,
          courseBeside(l, this.page.links, from, to, (end) =>
            resolvePos(this.page, end),
          ),
        );
      return [copy];
    });
    // Another page can show the same tunnel under another id.
    dropTakenSource(copies, this.page.links);
    return copies;
  }

  /** Paste links that were taken without any block, and select them. Returns
   * how many had to be left out. */
  private placeLoose(clip: Clip): number {
    const links = this.looseCopies(clip);
    const left = clip.loose.length - links.length;
    if (links.length === 0) return left;
    this.snapshot();
    this.page.links.push(...links);
    this.emitAdds('links', links);
    this.restoreEmphasis(clip, new Map(links.map((l) => [l.id, l.id])));
    this.renderArt();
    this.onChange();
    this.setSelection({ links: links.map((l) => l.id) });
    this.renderOverlay();
    return left;
  }

  /**
   * Put pasted nodes (`points`: original → copy) into the zones their
   * originals were in. Something cut goes back into its zones, the way a drag
   * leaves it in them; a copy on the page it was copied from does not join. On
   * another page the same zone (ids carry over from page to page) takes them,
   * and one that is not there comes along if the block holds all of it.
   */
  private pasteZones(clip: Clip, points: ReadonlyMap<string, string>): void {
    const atHome = clip.home === this.page.id;
    if (atHome && !clip.cut) return;
    const made = new Map<string, ZoneConfig>();
    const joined: { zone: ZoneConfig; parent: string }[] = [];
    for (const { zone, whole } of clip.zones) {
      const nodes = zone.nodes.flatMap((id) => points.get(id) ?? []);
      const same =
        clip.home === null
          ? undefined
          : this.page.zones.find((z) => z.id === zone.id);
      if (same) {
        if (zone.parentZone !== undefined)
          joined.push({ zone: same, parent: zone.parentZone });
        if (nodes.length === 0) continue;
        same.nodes = [...(same.nodes ?? []), ...nodes];
        this.emitPatch('zones', same.id, { set: { nodes: [...same.nodes] } });
      } else if (whole && !atHome) {
        made.set(zone.id, {
          ...structuredClone(zone),
          id: this.newZoneId(),
          nodes,
        });
      }
    }
    if (made.size === 0) return;
    const here = new Set(this.page.zones.map((z) => z.id));
    for (const zone of made.values()) {
      if (zone.parentZone === undefined) continue;
      const parent = made.get(zone.parentZone);
      if (parent) zone.parentZone = parent.id;
      else if (clip.home === null || !here.has(zone.parentZone))
        delete zone.parentZone;
    }
    // A zone that was here already goes into the outer zone that came along,
    // unless it is inside another one on this page. Each of these is checked
    // against the new zones and the ones before it: two zones inside each
    // other cannot be drawn.
    const parents = new Map(
      [...this.page.zones, ...made.values()].map((z) => [z.id, z.parentZone]),
    );
    const inner: { zone: ZoneConfig; outer: ZoneConfig }[] = [];
    for (const { zone, parent } of joined) {
      const outer = made.get(parent);
      const free = zone.parentZone === undefined || !here.has(zone.parentZone);
      if (!outer || !free || isWithin(outer.id, zone.id, parents)) continue;
      parents.set(zone.id, outer.id);
      inner.push({ zone, outer });
    }
    // An outer zone left with nothing in it would be there but never drawn.
    const add = new Set(made.values());
    const holds = (zone: ZoneConfig): boolean =>
      zone.nodes.length > 0 ||
      inner.some((i) => i.outer === zone) ||
      [...add].some((z) => z.parentZone === zone.id);
    for (let empty; (empty = [...add].find((z) => !holds(z))); )
      add.delete(empty);
    if (add.size === 0) return;
    this.page.zones.push(...add);
    this.emitAdds('zones', [...add]);
    for (const { zone, outer } of inner) {
      zone.parentZone = outer.id;
      this.emitPatch('zones', zone.id, { set: { parentZone: outer.id } });
    }
  }

  /** Spotlight what a cut took out of this frame's emphasis again. */
  private restoreEmphasis(clip: Clip, ids: ReadonlyMap<string, string>): void {
    if (!clip.cut || clip.home !== this.page.id) return;
    // The list is gone though the cut left something in it: it was cleared
    // since, and stays cleared.
    if (!this.page.emphasis && !clip.emphasis.all) return;
    const back = clip.emphasis.ids.flatMap((id) => ids.get(id) ?? []);
    if (back.length === 0) return;
    this.page.emphasis = [...new Set([...(this.page.emphasis ?? []), ...back])];
    this.emitPagePatch({ set: { emphasis: [...this.page.emphasis] } });
  }

  /* ── format painter ───────────────────────────────────────────────
   * Copy one element's visual style and brush it onto others. We copy
   * appearance only — never identity/topology (id, from/to, waypoints) or label
   * TEXT — so a paste restyles without rewiring. */

  /** Copy is available when exactly one node or one link is selected. */
  canCopyFormat(): boolean {
    return !!this.getSelectedNode() || !!this.getSelectedLink();
  }

  /** Capture the selected element's style into the format buffer. */
  copyFormat(): void {
    const node = this.getSelectedNode();
    const link = node ? null : this.getSelectedLink();
    const src = (node ?? link) as Record<string, unknown> | null;
    if (!src) return;
    const keys = node ? NODE_FORMAT_KEYS : LINK_FORMAT_KEYS;
    const style: Record<string, unknown> = {};
    for (const k of keys) if (src[k] !== undefined) style[k] = src[k];
    this.formatClip = { kind: node ? 'node' : 'link', style };
  }

  /** Paste is available when the buffer matches what's selected. */
  canPasteFormat(): boolean {
    if (!this.formatClip) return false;
    return this.formatClip.kind === 'node'
      ? this.sel.size > 0
      : this.selectedLinkIds().length > 0;
  }

  /**
   * Brush the copied style onto the selection: every selected node, or every
   * selected link (not only the primary one the inspector shows).
   */
  pasteFormat(): void {
    const clip = this.formatClip;
    if (!clip) return;
    if (clip.kind === 'node') {
      if (this.sel.size === 0) return;
      this.snapshot();
      for (const id of this.sel) {
        const n = this.page.nodes.find((m) => m.id === id);
        if (n)
          this.assignAndEmit('nodes', n as Record<string, unknown>, clip.style);
      }
    } else {
      const ids = new Set(this.selectedLinkIds());
      const links = this.page.links.filter((l) => ids.has(l.id));
      if (links.length === 0) return;
      this.snapshot();
      for (const link of links)
        this.assignAndEmit(
          'links',
          link as Record<string, unknown>,
          clip.style,
        );
    }
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }

  /**
   * Duplicate the current selection, selecting the copies: beside the
   * originals, where they crowd no node (see `cloneShift`). A selected link
   * runs between the same two ends, or from the copy of one it leads out of.
   */
  duplicateSelection(): void {
    const block = this.carried();
    if (!block) return this.duplicateLinks(this.selectedLinkIds());
    const { dx, dy } = this.cloneShift(block.nodes);
    const clip = this.clip(block, this.loosePicked(block), false);
    this.placeClones(block, dx, dy, clip ?? undefined);
  }

  /**
   * How far to put copies of `nodes` from them: the nearest place around the
   * originals with room for all of them, or right beside or below the block
   * when it is larger than that search reaches.
   */
  private cloneShift(nodes: readonly NodeConfig[]): { dx: number; dy: number } {
    const step = { dx: CLONE_STEP, dy: CLONE_STEP };
    const lead = nodes[0];
    if (!lead) return step;
    const block = nodes.map((n) => ({
      ...n,
      x: n.x - lead.x,
      y: n.y - lead.y,
    }));
    const from = { x: lead.x + CLONE_STEP, y: lead.y + CLONE_STEP };
    // Nothing near it, the originals included (they were cut).
    if (!this.crowded(block, from)) return step;
    const spot = this.clearSpot(from.x, from.y, block);
    if (!this.crowded(block, spot))
      return { dx: spot.x - lead.x, dy: spot.y - lead.y };
    const boxes = nodes.map(nodeFootprint);
    const across =
      Math.max(...boxes.map((b) => b.x + b.w)) -
      Math.min(...boxes.map((b) => b.x));
    const down =
      Math.max(...boxes.map((b) => b.y + b.h)) -
      Math.min(...boxes.map((b) => b.y));
    for (const [dx, dy] of [
      [across, 0],
      [0, down],
    ] as const) {
      const room = (d: number): number =>
        d &&
        (Math.floor((d + LAYOUT_RULES.minNodeGap) / CLONE_STEP) + 1) *
          CLONE_STEP;
      const shift = { dx: room(dx), dy: room(dy) };
      if (
        !this.crowded(block, {
          x: lead.x + shift.dx,
          y: lead.y + shift.dy,
        })
      )
        return shift;
    }
    return step;
  }

  /**
   * Add copies of the elements, moved by (dx, dy) from where the originals
   * are, and select them. `clip` is what was taken with the block: the links
   * selected with it come along, what a cut block was part of (zones, the
   * emphasis) is put back, and the return value is how many of those links had
   * to be left out.
   */
  private placeClones(src: Block, dx: number, dy: number, clip?: Clip): number {
    if (src.nodes.length === 0 && src.anchors.length === 0) return 0;
    this.snapshot();
    const { nodes, links, anchors, ids } = cloneElements(
      src.nodes,
      src.links,
      {
        nextNodeId: () => this.newNodeId(),
        nextLinkId: () => this.newLinkId(),
        nextAnchorId: () => this.newAnchorId(),
        dx,
        dy,
      },
      src.anchors,
    );
    // A copied callout may keep pointing at an element of this page (the
    // copy made alongside it, or the original it was copied from). Pasted
    // onto a page that has no such element, the pointer would dangle.
    const here = new Set(
      [...this.page.nodes, ...this.page.anchors, ...nodes, ...anchors].map(
        (el) => el.id,
      ),
    );
    dropStrayCalloutTargets(nodes, here);
    const { flowPaths, policyMarkers } = cloneAnnotations(
      src.flowPaths,
      src.policyMarkers,
      ids,
      {
        flowId: () => this.newFlowPathId(),
        markerId: () => this.newMarkerId(),
      },
    );
    // The same for a marker's flow that did not come along.
    const flows = new Set(
      [...(clip?.home === null ? [] : this.page.flowPaths), ...flowPaths].map(
        (f) => f.id,
      ),
    );
    for (const m of policyMarkers)
      if (m.flowPathId !== undefined && !flows.has(m.flowPathId))
        delete m.flowPathId;
    // An identity from a source system stays with the original while that is
    // on the page: the next import would merge two elements that share one.
    dropTakenSource(flowPaths, this.page.flowPaths);
    dropTakenSource(policyMarkers, this.page.policyMarkers);
    const loose = clip ? this.looseCopies(clip, ids.points) : [];
    links.push(...loose);
    this.page.nodes.push(...nodes);
    this.page.links.push(...links);
    this.page.anchors.push(...anchors);
    this.page.flowPaths.push(...flowPaths);
    this.page.policyMarkers.push(...policyMarkers);
    this.emitAdds('nodes', nodes);
    this.emitAdds('links', links);
    this.emitAdds('anchors', anchors);
    this.emitAdds('flowPaths', flowPaths);
    this.emitAdds('policyMarkers', policyMarkers);
    if (clip) {
      this.pasteZones(clip, ids.points);
      this.restoreEmphasis(
        clip,
        new Map([
          ...loose.map((l): [string, string] => [l.id, l.id]),
          ...ids.points,
          ...ids.links,
        ]),
      );
    }
    this.renderArt();
    this.onChange();
    this.setSelection({
      nodes: nodes.map((n) => n.id),
      anchors: anchors.map((a) => a.id),
      links: loose.map((l) => l.id),
    });
    this.renderOverlay();
    return (clip?.loose.length ?? 0) - loose.length;
  }

  /* ── stencils / reusable groups (C.3) ─────────────────────────── */

  /**
   * The selected nodes + the links internal to them, cloned — the raw material
   * for saving a stencil. Returns null when no node is selected.
   */
  selectionElements(): { nodes: NodeConfig[]; links: LinkConfig[] } | null {
    if (this.sel.size === 0) return null;
    const ids = this.sel;
    return {
      nodes: this.page.nodes
        .filter((n) => ids.has(n.id))
        .map((n) => structuredClone(n)),
      links: this.page.links
        .filter((l) => ids.has(l.from) && ids.has(l.to))
        .map((l) => structuredClone(l)),
    };
  }

  /**
   * Stamp a saved stencil's elements onto the current page, centred on the
   * viewport with fresh ids, selecting the placed copies. The stencil's nodes
   * are stored centred on (0,0), so the viewport centre becomes the group's
   * centre; a stamp that would land on nodes already there steps aside as a
   * block (see `clearSpot`). Undoable.
   */
  stampStencil(srcNodes: NodeConfig[], srcLinks: LinkConfig[]): void {
    if (srcNodes.length === 0) return;
    this.snapshot();
    // The stencil's nodes are stored around (0,0): they are the block's own
    // offsets from where its centre goes.
    const { x: cx, y: cy } = this.clearSpot(
      this.view.x + this.view.w / 2,
      this.view.y + this.view.h / 2,
      srcNodes,
    );
    const { nodes, links } = cloneElements(
      srcNodes,
      stampableLinks(srcNodes, srcLinks),
      {
        nextNodeId: () => this.newNodeId(),
        nextLinkId: () => this.newLinkId(),
        dx: cx,
        dy: cy,
      },
    );
    // A stencil is a block of its own: a callout in it may point at another
    // of its nodes, never at whatever on this page happens to carry the id
    // its target had where the stencil was captured.
    dropStrayCalloutTargets(nodes, new Set(nodes.map((n) => n.id)));
    this.page.nodes.push(...nodes);
    this.page.links.push(...links);
    this.emitAdds('nodes', nodes);
    this.emitAdds('links', links);
    this.renderArt();
    this.onChange();
    this.setSelection({ nodes: nodes.map((n) => n.id) });
    this.renderOverlay();
  }

  /* ── container zones (C.2) ────────────────────────────────────── */

  /** A zone's member node ids that still exist on the page. */
  private zoneMemberIds(id: string): string[] {
    const z = this.page.zones.find((zz) => zz.id === id);
    if (!z) return [];
    const present = new Set(this.page.nodes.map((n) => n.id));
    return (z.nodes ?? []).filter((nid) => present.has(nid));
  }

  /**
   * Select a zone's member nodes (so the existing group-drag / nudge moves the
   * whole zone — it auto-sizes around its members). Makes a zone behave as a
   * movable container.
   */
  selectZoneMembers(id: string): boolean {
    const visible = new Set(this.hitPage().nodes.map((n) => n.id));
    const ids = this.zoneMemberIds(id).filter((nid) => visible.has(nid));
    if (!ids.length) return false;
    this.setSelection({ nodes: ids });
    this.renderOverlay();
    return true;
  }

  /** Select a zone by id (e.g. from the annotations list) and show its editor. */
  selectZone(id: string): boolean {
    return this.selectElement('zone', id);
  }

  /** Select a zone and pan it into view (used by the problems panel). */
  focusZone(id: string): void {
    this.selectElement('zone', id, { center: true });
  }

  /**
   * Duplicate a zone together with its contained nodes + the links internal to
   * them, all with fresh ids and offset — so a zone is a reusable container.
   * Selects the new nodes.
   */
  duplicateZone(id: string): void {
    const z = this.page.zones.find((zz) => zz.id === id);
    if (!z) return;
    const memberIds = new Set(this.zoneMemberIds(id));
    const srcNodes = this.page.nodes.filter((n) => memberIds.has(n.id));
    if (!srcNodes.length) return;
    const srcLinks = this.page.links.filter(
      (l) => memberIds.has(l.from) && memberIds.has(l.to),
    );
    this.snapshot();
    const { nodes, links } = cloneElements(srcNodes, srcLinks, {
      nextNodeId: () => this.newNodeId(),
      nextLinkId: () => this.newLinkId(),
      ...this.cloneShift(srcNodes),
    });
    // cloneElements maps over srcNodes in order, so nodes[i] is srcNodes[i]'s clone.
    const idMap = new Map(srcNodes.map((n, i) => [n.id, nodes[i]!.id]));
    const newZone: ZoneConfig = {
      ...structuredClone(z),
      id: this.newZoneId(),
      nodes: srcNodes.map((n) => idMap.get(n.id)!),
      ...(z.label ? { label: `${z.label} copy` } : {}),
    };
    this.page.nodes.push(...nodes);
    this.page.links.push(...links);
    this.page.zones.push(newZone);
    this.emitAdds('nodes', nodes);
    this.emitAdds('links', links);
    this.emitAdds('zones', [{ id: newZone.id }]);
    this.renderArt();
    this.onChange();
    this.setSelection({ nodes: nodes.map((n) => n.id) });
    this.renderOverlay();
  }

  /* ── nudge (arrow keys) ───────────────────────────────────────── */

  /**
   * Move the (unlocked) selected nodes + anchors by (dx,dy); coalesces a burst
   * of arrow-key presses into one undo entry.
   */
  nudge(dx: number, dy: number): void {
    const nodes = [...this.sel]
      .map((id) => this.page.nodes.find((n) => n.id === id))
      .filter((n): n is NodeConfig => !!n && n.locked !== true);
    const anchors = [...this.selAnchors]
      .map((id) => this.page.anchors.find((a) => a.id === id))
      .filter((a): a is AnchorConfig => !!a);
    if (nodes.length === 0 && anchors.length === 0) return;
    if (!this.nudgeActive) this.snapshot();
    this.nudgeActive = true;
    for (const n of nodes) {
      n.x = Math.round(n.x + dx);
      n.y = Math.round(n.y + dy);
      this.emitPatch('nodes', n.id, { set: { x: n.x, y: n.y } });
    }
    for (const a of anchors) {
      a.x = Math.round(a.x + dx);
      a.y = Math.round(a.y + dy);
      this.emitPatch('anchors', a.id, { set: { x: a.x, y: a.y } });
    }
    const nudged = new Set([...nodes, ...anchors].map((el) => el.id));
    this.shiftCarriedBends((id) => (nudged.has(id) ? { dx, dy } : undefined));
    clearTimeout(this.nudgeTimer);
    this.nudgeTimer = setTimeout(() => (this.nudgeActive = false), 500);
    // Held arrow keys repeat faster than frames — coalesce the art render.
    this.scheduleArt();
    this.renderOverlay();
    this.onChange();
  }

  /* ── z-order ──────────────────────────────────────────────────── */

  bringToFront(): void {
    this.zorder('front');
  }
  sendToBack(): void {
    this.zorder('back');
  }
  bringForward(): void {
    this.zorder('forward');
  }
  sendBackward(): void {
    this.zorder('backward');
  }

  /** Reorder the sole selected node (or the selected link) within its array. */
  private zorder(mode: 'front' | 'back' | 'forward' | 'backward'): void {
    const arr: { id: string }[] | null = this.linkSel
      ? this.page.links
      : this.sel.size === 1
        ? this.page.nodes
        : null;
    const id = this.linkSel ?? (this.sel.size === 1 ? [...this.sel][0]! : null);
    if (!arr || id === null) return;
    const i = arr.findIndex((e) => e.id === id);
    if (i < 0) return;
    const j =
      mode === 'front'
        ? arr.length - 1
        : mode === 'back'
          ? 0
          : mode === 'forward'
            ? Math.min(arr.length - 1, i + 1)
            : Math.max(0, i - 1);
    if (j === i) return;
    this.snapshot();
    const [el] = arr.splice(i, 1);
    arr.splice(j, 0, el!);
    this.emitReorder(this.linkSel ? 'links' : 'nodes');
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }

  /* ── lock ─────────────────────────────────────────────────────── */

  /** Whether z-order/lock actions apply (exactly one node, or a link). */
  canArrange(): boolean {
    return this.linkSel !== null || this.sel.size === 1;
  }

  /** The selected nodes and links (all of them): what Lock applies to. */
  private lockTargets(): { nodes: NodeConfig[]; links: LinkConfig[] } {
    const links = new Set(this.selectedLinkIds());
    return {
      nodes: this.page.nodes.filter((n) => this.sel.has(n.id)),
      links: this.page.links.filter((l) => links.has(l.id)),
    };
  }

  /** Whether every selected node/link is locked (so the menu can label it). */
  selectionLocked(): boolean {
    const { nodes, links } = this.lockTargets();
    const targets: { locked?: boolean }[] = [...nodes, ...links];
    return targets.length > 0 && targets.every((t) => t.locked === true);
  }

  /**
   * Toggle lock on every selected node and link (locks all unless all are
   * locked already), as one undo step.
   */
  toggleLock(): void {
    const { nodes, links } = this.lockTargets();
    const targets: { locked?: boolean }[] = [...nodes, ...links];
    if (targets.length === 0) return;
    const next = !targets.every((t) => t.locked === true);
    this.snapshot();
    for (const n of nodes)
      this.assignAndEmit('nodes', n as unknown as Record<string, unknown>, {
        locked: next,
      });
    for (const link of links)
      this.assignAndEmit('links', link as unknown as Record<string, unknown>, {
        locked: next,
      });
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }

  /* ── inspector accessors / updaters ───────────────────────────── */

  /** The sole selected node (for the inspector), or null if 0 or >1 selected. */
  getSelectedNode(): NodeConfig | null {
    if (this.sel.size !== 1) return null;
    const id = [...this.sel][0]!;
    return this.page.nodes.find((n) => n.id === id) ?? null;
  }

  /** The selected link (for the inspector), or null. */
  getSelectedLink(): LinkConfig | null {
    if (!this.linkSel) return null;
    return this.page.links.find((l) => l.id === this.linkSel) ?? null;
  }

  /**
   * Patch the sole selected node. Re-renders the art but NOT the inspector
   * (so a focused text field keeps focus while typing). Pass `commit=false`
   * during continuous edits and `true` on the first to snapshot once.
   */
  updateNode(patch: Partial<NodeConfig>, commit = true): void {
    const node = this.getSelectedNode();
    if (!node) return;
    if (commit) this.snapshot();
    this.assignAndEmit(
      'nodes',
      node as unknown as Record<string, unknown>,
      patch,
    );
    // Discrete edits render now; continuous edits (typing) coalesce per frame.
    if (commit) this.renderArt();
    else this.scheduleArt();
    if ('layer' in patch) this.dropHidden();
    this.renderOverlay();
    this.onChange();
  }

  /**
   * Set the label of ONE element, named by id — not of whatever is selected.
   * The inline editor commits through this: by the time its input blurs, the
   * click that blurred it has already selected a different element (or none),
   * so a selection-based update would rename the wrong thing or nothing.
   * `kind` says which label: an element's own, a link's port label at one
   * end ('link-from' / 'link-to', `id` is the link), or a flow path's. One
   * undo step. Returns false when the element no longer exists.
   */
  renameElement(kind: InlineEditKind, id: string, label: string): boolean {
    const collection =
      kind === 'node'
        ? 'nodes'
        : kind === 'zone'
          ? 'zones'
          : kind === 'flow'
            ? 'flowPaths'
            : 'links';
    const el = (this.page[collection] as { id: string }[]).find(
      (e) => e.id === id,
    ) as Record<string, unknown> | undefined;
    if (!el) return false;
    this.snapshot();
    if (kind === 'link-from' || kind === 'link-to') {
      // A port label is optional text beside the wire: emptied, the field
      // goes away rather than staying behind as an empty string.
      const key = kind === 'link-from' ? 'fromLabel' : 'toLabel';
      if (label === '') {
        const had = el[key] !== undefined;
        delete el[key];
        if (had) this.emitPatch('links', id, { unset: [key] });
      } else this.assignAndEmit('links', el, { [key]: label });
    } else this.assignAndEmit(collection, el, { label });
    if (kind === 'zone' || kind === 'flow') this.afterAnnotationChange(true);
    else {
      this.renderArt();
      this.renderOverlay();
      this.onChange();
    }
    return true;
  }

  /**
   * Give every selected node, and every unlocked link selected with them, a
   * colour (the mini style bar's bulk action): one snapshot, one gesture batch
   * with a patch per element.
   */
  colorSelection(color: string | undefined, commit = true): void {
    const patch = { color };
    const nodes = this.page.nodes.filter((n) => this.sel.has(n.id));
    const picked = new Set(this.selectedLinkIds());
    const links = this.page.links.filter((l) => picked.has(l.id) && !l.locked);
    if (nodes.length + links.length === 0) return;
    if (commit) this.snapshot();
    for (const node of nodes)
      this.assignAndEmit(
        'nodes',
        node as unknown as Record<string, unknown>,
        patch,
      );
    for (const link of links)
      this.assignAndEmit(
        'links',
        link as unknown as Record<string, unknown>,
        patch,
      );
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }

  /** Patch the selected link (re-renders art, keeps the inspector DOM). */
  updateLink(patch: Partial<LinkConfig>, commit = true): void {
    const link = this.getSelectedLink();
    if (!link) return;
    if (commit) this.snapshot();
    this.assignAndEmit(
      'links',
      link as unknown as Record<string, unknown>,
      patch,
    );
    // With several links selected, appearance edits apply to all of them.
    // Per-link data (endpoints, bends, labels, interfaces) stays with the
    // primary.
    if (this.linkSelExtra.size) {
      const shared = Object.fromEntries(
        Object.entries(patch).filter(([key]) => SHARED_LINK_KEYS.has(key)),
      ) as Partial<LinkConfig>;
      if (Object.keys(shared).length)
        for (const other of this.page.links)
          if (this.linkSelExtra.has(other.id) && !other.locked)
            this.assignAndEmit(
              'links',
              other as unknown as Record<string, unknown>,
              shared,
            );
    }
    if (commit) this.renderArt();
    else this.scheduleArt();
    if ('layer' in patch) this.dropHidden();
    this.renderOverlay();
    this.onChange();
  }

  /**
   * Swap the selected link's endpoints. Everything recorded per end — port
   * and interface labels, optics, bundles, pinned sides and their offsets,
   * label offsets — moves with its device to the other end, and the bends
   * are reversed, so the link looks the same and only its direction changed.
   */
  swapLink(): void {
    const link = this.getSelectedLink();
    if (!link) return;
    this.snapshot();
    const rec = link as Record<string, unknown>;
    const before = { ...rec };
    // The pairs are read off the link's own keys (`from` / `to`, and every
    // `fromXxx` / `toXxx`), not from a list: a per-end field added to the
    // model later is swapped without anyone remembering to add it here.
    const suffixes = new Set<string>();
    for (const key of Object.keys(rec)) {
      const m = /^(?:from|to)([A-Z].*)?$/.exec(key);
      if (m) suffixes.add(m[1] ?? '');
    }
    const keys: string[] = ['waypoints'];
    for (const suffix of suffixes) {
      const a = `from${suffix}`;
      const b = `to${suffix}`;
      keys.push(a, b);
      const va = rec[a];
      const vb = rec[b];
      if (vb === undefined) delete rec[a];
      else rec[a] = vb;
      if (va === undefined) delete rec[b];
      else rec[b] = va;
    }
    if (link.waypoints) link.waypoints = [...link.waypoints].reverse();
    const fp = this.patchFromChange(before, rec, keys);
    if (fp) this.emitPatch('links', link.id, fp);
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }

  /**
   * Whether the selected link has manual bend points (waypoints) that can be
   * cleared. A locked link's bends cannot, so the shell does not offer it.
   */
  selectedLinkHasBends(): boolean {
    const link = this.getSelectedLink();
    return !!link && link.locked !== true && !!link.waypoints?.length;
  }

  /**
   * Straighten the selected link: drop its waypoints back to a direct route.
   * A locked link keeps its bends.
   */
  straightenLink(): void {
    const link = this.getSelectedLink();
    if (!link?.waypoints?.length || link.locked === true) return;
    this.snapshot();
    delete link.waypoints;
    this.emitPatch('links', link.id, { unset: ['waypoints'] });
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }

  /* ── annotations (zones / flow paths / policy markers) ────────── */

  /** Ids of the currently selected nodes — used to seed zones / flow paths. */
  selectedNodeIds(): string[] {
    return [...this.sel].filter((id) =>
      this.page.nodes.some((n) => n.id === id),
    );
  }

  /** Ids of the currently selected anchors. */
  selectedAnchorIds(): string[] {
    return [...this.selAnchors];
  }

  addZone(zone: ZoneConfig): void {
    this.snapshot();
    this.page.zones.push(zone);
    this.emitAdds('zones', [{ id: zone.id }]);
    this.afterAnnotationChange();
  }
  addFlowPath(flow: FlowPathConfig): void {
    this.snapshot();
    this.page.flowPaths.push(flow);
    this.emitAdds('flowPaths', [{ id: flow.id }]);
    this.afterAnnotationChange();
  }
  addPolicyMarker(marker: PolicyMarkerConfig): void {
    this.snapshot();
    this.page.policyMarkers.push(marker);
    this.emitAdds('policyMarkers', [{ id: marker.id }]);
    this.afterAnnotationChange();
  }

  /** Patch an annotation by id. `commit=false` for continuous edits (snapshot once). */
  updateAnnotation(
    collection: 'zones' | 'flowPaths' | 'policyMarkers',
    id: string,
    patch: Record<string, unknown>,
    commit = true,
  ): void {
    const el = (this.page[collection] as { id: string }[]).find(
      (e) => e.id === id,
    );
    if (!el) return;
    if (commit) this.snapshot();
    this.assignAndEmit(
      collection,
      el as unknown as Record<string, unknown>,
      patch,
    );
    // A hidden layer, or a zone that is now a card, leaves nothing of what
    // it hides to be selected.
    if ('layer' in patch || 'collapsed' in patch) this.dropHidden();
    this.afterAnnotationChange(commit);
  }

  removeAnnotation(
    collection: 'zones' | 'flowPaths' | 'policyMarkers',
    id: string,
  ): void {
    this.snapshot();
    if (collection === 'zones') {
      this.page.zones = this.page.zones.filter((e) => e.id !== id);
      if (this.zoneSel === id) this.setSelection(null);
    } else if (collection === 'flowPaths') {
      this.page.flowPaths = this.page.flowPaths.filter((e) => e.id !== id);
      // A marker that pointed at the flow keeps its place and loses the
      // pointer, as it does when the flow goes with a deleted node.
      for (const m of this.page.policyMarkers)
        if (m.flowPathId === id) {
          delete m.flowPathId;
          this.emitPatch('policyMarkers', m.id, { unset: ['flowPathId'] });
        }
    } else
      this.page.policyMarkers = this.page.policyMarkers.filter(
        (e) => e.id !== id,
      );
    this.emitRemoves(collection, [id]);
    this.afterAnnotationChange();
  }

  private afterAnnotationChange(immediate = true): void {
    if (immediate) this.renderArt();
    else this.scheduleArt();
    this.renderOverlay();
    this.onChange();
  }

  /**
   * Align selected nodes' centers. Needs 2+ selected. A locked node is not
   * moved, but it still counts toward the line the others are sent to, so
   * nodes can be aligned WITH a locked one. Nothing to move, nothing pushed
   * on the undo stack.
   */
  alignSelection(
    mode: 'left' | 'centerH' | 'right' | 'top' | 'middleV' | 'bottom',
  ): void {
    const nodes = this.page.nodes.filter((n) => this.sel.has(n.id));
    if (nodes.length < 2) return;
    const xs = nodes.map((n) => n.x);
    const ys = nodes.map((n) => n.y);
    const minX = Math.min(...xs),
      maxX = Math.max(...xs),
      minY = Math.min(...ys),
      maxY = Math.max(...ys);
    const target = (n: NodeConfig): { x: number; y: number } => ({
      x:
        mode === 'left'
          ? minX
          : mode === 'right'
            ? maxX
            : mode === 'centerH'
              ? Math.round((minX + maxX) / 2)
              : n.x,
      y:
        mode === 'top'
          ? minY
          : mode === 'bottom'
            ? maxY
            : mode === 'middleV'
              ? Math.round((minY + maxY) / 2)
              : n.y,
    });
    this.moveNodes(
      nodes.filter((n) => n.locked !== true).map((n) => ({ n, ...target(n) })),
    );
  }

  /**
   * Distribute selected nodes' centers evenly along an axis. Needs 3+
   * selected. The two outermost nodes stay where they are, and so does a
   * locked node between them: each is a fixed post, and the nodes between two
   * posts are spread evenly across that gap.
   */
  distributeSelection(axis: 'h' | 'v'): void {
    const nodes = this.page.nodes.filter((n) => this.sel.has(n.id));
    if (nodes.length < 3) return;
    const at = (n: NodeConfig): number => (axis === 'h' ? n.x : n.y);
    nodes.sort((a, b) => at(a) - at(b));
    const moves: { n: NodeConfig; x: number; y: number }[] = [];
    let post = 0;
    for (let i = 1; i < nodes.length; i++) {
      const fixed = i === nodes.length - 1 || nodes[i]!.locked === true;
      if (!fixed) continue;
      const from = at(nodes[post]!);
      const step = (at(nodes[i]!) - from) / (i - post);
      for (let k = post + 1; k < i; k++) {
        const n = nodes[k]!;
        const v = Math.round(from + step * (k - post));
        moves.push(axis === 'h' ? { n, x: v, y: n.y } : { n, x: n.x, y: v });
      }
      post = i;
    }
    this.moveNodes(moves);
  }

  /**
   * Move nodes to new positions as one undo step, emitting a patch for each
   * that actually moves. Does nothing at all when none would.
   */
  private moveNodes(moves: { n: NodeConfig; x: number; y: number }[]): void {
    const moving = moves.filter((m) => m.x !== m.n.x || m.y !== m.n.y);
    if (moving.length === 0) return;
    this.snapshot();
    const moved = new Map<string, { dx: number; dy: number }>();
    for (const { n, x, y } of moving) {
      const before = { x: n.x, y: n.y };
      n.x = x;
      n.y = y;
      const fp = this.patchFromChange(before, n, ['x', 'y']);
      if (fp) this.emitPatch('nodes', n.id, fp);
      moved.set(n.id, { dx: n.x - before.x, dy: n.y - before.y });
    }
    // A link whose two ends moved by the same amount keeps its shape.
    this.shiftCarriedBends((id) => moved.get(id));
    this.renderArt();
    this.renderOverlay();
    this.onChange();
  }

  private fireSelect(): void {
    this.onSelect(this.sel.size);
  }

  private fireLinkSelect(): void {
    this.onLinkSelect(this.linkSel);
  }

  private fireAnchorSelect(): void {
    this.onAnchorSelect(this.anchorSel);
  }

  private fireZoneSelect(): void {
    this.onZoneSelect(this.zoneSel);
  }

  /** The selected zone (clicked on canvas), or null. */
  getSelectedZone(): ZoneConfig | null {
    if (this.zoneSel === null) return null;
    return this.page.zones.find((z) => z.id === this.zoneSel) ?? null;
  }

  /* ── collapsed zones (proposal 0018) ───────────────────────────── */

  /** Whether a zone is drawn as a card: collapsed, and no zone around it is. */
  private isCard(zoneId: string): boolean {
    return this.collapseView().cards.some((c) => c.zoneId === zoneId);
  }

  /**
   * The collapsed zone whose card stands for an element of this page that is
   * not drawn itself, or null (see `cardZoneOf`).
   */
  collapsedZoneOf(
    kind: 'node' | 'anchor' | 'link' | 'zone',
    id: string,
  ): string | null {
    return cardZoneOf(this.collapseView(), kind, id);
  }

  /** Find's matches behind each card: collapsed zone id → how many. */
  private cardMatches: ReadonlyMap<string, number> = new Map();

  /**
   * Flag the cards that stand for something Find matched, each with how many
   * matches are behind it: a ring and a count, and the zone stays closed.
   * `null` (or an empty map) takes the flags off.
   */
  setCardMatches(counts: ReadonlyMap<string, number> | null): void {
    const next = new Map(
      [...(counts ?? [])].filter(([, n]) => Number.isFinite(n) && n > 0),
    );
    if (next.size === 0 && this.cardMatches.size === 0) return;
    this.cardMatches = next;
    this.renderOverlay();
  }

  /** The ring and the count on each card Find has matches behind. */
  private cardMatchesSvg(): string {
    if (this.cardMatches.size === 0) return '';
    let out = '';
    for (const card of this.collapseView().cards) {
      const n = this.cardMatches.get(card.zoneId);
      if (!n) continue;
      const { x, y, w, h } = card.rect;
      const text = `${n} ${n === 1 ? 'match' : 'matches'}`;
      // The tag sits on the card's top edge, clear of its label.
      const tw = text.length * 5 + 12;
      out +=
        `<g data-card-matches="${escXmlAttr(card.zoneId)}" pointer-events="none">` +
        `<rect x="${x - 4}" y="${y - 4}" width="${w + 8}" height="${h + 8}" rx="11" fill="none" stroke="${ACCENT}" stroke-width="2"/>` +
        `<rect x="${x + w / 2 - tw / 2}" y="${y - 11}" width="${tw}" height="14" rx="7" fill="${ACCENT}"/>` +
        `<text x="${x + w / 2}" y="${y - 0.8}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#0b0e14">${text}</text>` +
        `</g>`;
    }
    return out;
  }

  /**
   * Collapse or expand zones, as one undo step. Returns false, with nothing
   * pushed on the undo stack, when every one of them is that way already.
   */
  setZonesCollapsed(ids: Iterable<string>, collapsed: boolean): boolean {
    return this.applyCollapsed(ids, collapsed) !== null;
  }

  /**
   * Collapse an expanded zone, or expand a collapsed one. With `inside`
   * every zone inside it goes the same way, however many there are.
   */
  toggleZoneCollapsed(id: string, opts: { inside?: boolean } = {}): boolean {
    const zone = this.page.zones.find((z) => z.id === id);
    if (!zone) return false;
    return this.setZonesCollapsed(
      opts.inside ? [id, ...zonesInside(this.page.zones, id)] : [id],
      zone.collapsed !== true,
    );
  }

  /** Collapse every zone of the page. */
  collapseAllZones(): boolean {
    return this.setZonesCollapsed(
      this.page.zones.map((z) => z.id),
      true,
    );
  }

  /**
   * Expand every outer zone, and the zones inside one that holds three or
   * fewer (see `expandAllIds`).
   */
  expandAllZones(): boolean {
    return this.setZonesCollapsed(expandAllIds(this.page.zones), false);
  }

  /**
   * Expand every collapsed zone around an element, however deep it is, as
   * one undo step: what "show me this" does once the reader has asked for
   * it. The element's own state is left alone when it is a zone.
   */
  revealInZones(
    kind: 'node' | 'anchor' | 'link' | 'zone',
    id: string,
  ): boolean {
    const { zones, links } = this.page;
    const byId = new Map(zones.map((z) => [z.id, z]));
    const link = kind === 'link' ? links.find((l) => l.id === id) : undefined;
    const members = link ? [link.from, link.to] : kind === 'zone' ? [] : [id];
    const around = new Set<string>();
    const climb = (zoneId: string | undefined): void => {
      for (
        let z = zoneId ? byId.get(zoneId) : undefined;
        z && !around.has(z.id);
        z = z.parentZone ? byId.get(z.parentZone) : undefined
      )
        around.add(z.id);
    };
    if (kind === 'zone') climb(byId.get(id)?.parentZone);
    for (const z of zones)
      if (members.some((m) => z.nodes?.includes(m))) climb(z.id);
    return this.setZonesCollapsed(around, false);
  }

  /** The zones that changed and the undo step pushed for them, or null. */
  private applyCollapsed(
    ids: Iterable<string>,
    collapsed: boolean,
  ): { ids: string[]; step: PageEntry } | null {
    const want = new Set(ids);
    const zones = this.page.zones.filter(
      (z) => want.has(z.id) && (z.collapsed === true) !== collapsed,
    );
    if (!zones.length) return null;
    const step = this.snapshot();
    this.writeCollapsed(zones, collapsed);
    return { ids: zones.map((z) => z.id), step };
  }

  /** Set `collapsed` on zones (absent is expanded), publish it and redraw. */
  private writeCollapsed(zones: ZoneConfig[], collapsed: boolean): void {
    for (const zone of zones) {
      this.assignAndEmit('zones', zone as unknown as Record<string, unknown>, {
        collapsed: collapsed ? true : undefined,
      });
      if (!collapsed) delete zone.collapsed;
    }
    // What a card now stands for is not there to be selected or hovered.
    this.dropHidden();
    this.afterAnnotationChange();
  }

  /** A click on a card: expand its zone, with `inside` the zones in it too. */
  private openCard(zoneId: string, inside: boolean): void {
    const done = this.applyCollapsed(
      inside ? [zoneId, ...zonesInside(this.page.zones, zoneId)] : [zoneId],
      false,
    );
    this.cardOpened = done ? { zoneId, ...done, at: Date.now() } : null;
  }

  /**
   * The zone to rename when a double-click's first click opened its card: the
   * card is put back as it was, that click's undo step with it, and the
   * double-click is the rename it is everywhere else.
   */
  private takeCardOpened(): ZoneConfig | null {
    const opened = this.cardOpened;
    this.cardOpened = null;
    if (!opened || Date.now() - opened.at > 700) return null;
    const zone = this.page.zones.find((z) => z.id === opened.zoneId);
    if (!zone) return null;
    const ids = new Set(opened.ids);
    this.writeCollapsed(
      this.page.zones.filter((z) => ids.has(z.id) && z.collapsed !== true),
      true,
    );
    if (this.undoStack[this.undoStack.length - 1] === opened.step)
      this.undoStack.pop();
    return zone;
  }

  /**
   * Replace the whole selection. This is the only place the selection stores
   * are written: selecting one family (a block of nodes, anchors and the links
   * given with them; links alone; or a zone) always clears the other two, so
   * what Delete, the inspector and the overlay act on is exactly what was last
   * selected. `null` clears it.
   *
   * The shell is told about every store that changed (`quiet` skips that, for
   * a caller that notifies unconditionally itself). Callers re-render the
   * overlay.
   */
  private setSelection(next: Selection | null, quiet = false): void {
    const nodes = new Set<string>();
    const anchors = new Set<string>();
    let links: string[] = [];
    let zone: string | null = null;
    if (next) {
      if ('zone' in next) zone = next.zone;
      else {
        for (const id of next.nodes ?? []) nodes.add(id);
        for (const id of next.anchors ?? []) anchors.add(id);
        links = [...new Set(next.links ?? [])];
      }
    }
    const was = {
      nodes: this.sel,
      anchors: this.selAnchors,
      links: this.selectedLinkIds(),
      primary: this._linkSel,
      zone: this.zoneSel,
      anchor: this.anchorSel,
    };
    this.sel = nodes;
    this.selAnchors = anchors;
    // Links with nodes or anchors are part of that block; on their own, the
    // first is the primary.
    const block = nodes.size + anchors.size > 0;
    this._linkSel = block ? null : (links[0] ?? null);
    this.linkSelExtra = new Set(block ? [] : links.slice(1));
    this.selBlockLinks = new Set(block ? links : []);
    this.zoneSel = zone;
    // The inspector edits one anchor at a time: the lone selected anchor,
    // when nothing is selected with it.
    this.anchorSel =
      nodes.size === 0 && links.length === 0 && anchors.size === 1
        ? [...anchors][0]!
        : null;
    if (quiet) return;
    const linksChanged =
      was.links.length !== links.length ||
      was.links.some((id, i) => id !== links[i]);
    const changed =
      linksChanged ||
      was.zone !== zone ||
      !sameIds(was.nodes, nodes) ||
      !sameIds(was.anchors, anchors);
    if (changed) this.fireSelect();
    if (linksChanged || was.primary !== this._linkSel) this.fireLinkSelect();
    if (was.anchor !== this.anchorSel) this.fireAnchorSelect();
    if (was.zone !== zone) this.fireZoneSelect();
  }

  /**
   * Drop from the selection whatever is no longer on the page to see (deleted,
   * undone, removed behind the editor's back, or on a hidden layer). The rest
   * stays selected.
   */
  private pruneSelection(): void {
    const page = this.hitPage();
    const present = (all: readonly { id: string }[]): Set<string> =>
      new Set(all.map((e) => e.id));
    if (this.zoneSel !== null) {
      // A collapsed zone is drawn too, as its card.
      if (!this.shown(this.zoneSel)) this.setSelection(null);
    } else {
      const nodes = present(page.nodes);
      const anchors = present(page.anchors);
      const links = present(page.links);
      this.setSelection({
        nodes: [...this.sel].filter((id) => nodes.has(id)),
        anchors: [...this.selAnchors].filter((id) => anchors.has(id)),
        links: this.selectedLinkIds().filter((id) => links.has(id)),
      });
    }
  }

  /**
   * Start dragging the current selection (nodes + anchors) as a group, pivoting
   * on `primary`. Locked nodes are excluded; if the primary itself is excluded
   * (locked) no drag begins.
   */
  private beginGroupDrag(
    primary: string | null,
    p: { x: number; y: number },
    moving: { nodes: Iterable<string>; anchors: Iterable<string> } = {
      nodes: this.sel,
      anchors: this.selAnchors,
    },
  ): void {
    const base = new Map<string, { x: number; y: number }>();
    const anchors = new Set<string>();
    for (const id of moving.nodes) {
      const n = this.page.nodes.find((m) => m.id === id);
      if (n && n.locked !== true) base.set(id, { x: n.x, y: n.y });
    }
    for (const id of moving.anchors) {
      const a = this.page.anchors.find((m) => m.id === id);
      if (a) {
        base.set(id, { x: a.x, y: a.y });
        anchors.add(id);
      }
    }
    primary ??= base.keys().next().value ?? '';
    if (base.has(primary)) {
      this.drag = {
        startX: p.x,
        startY: p.y,
        base,
        anchors,
        moved: false,
        primary,
        dx: 0,
        dy: 0,
        bends: new Map(
          this.carriedLinks(base).map((l) => [
            l.id,
            l.waypoints!.map((w) => ({ x: w.x, y: w.y })),
          ]),
        ),
      };
    }
  }

  /**
   * The links that travel with a block of moving elements: both ends are in
   * `moving` and the link has bends (and is not locked). A link with only one
   * end in the block stays put — its other end is an anchor for the route.
   */
  private carriedLinks(moving: { has(id: string): boolean }): LinkConfig[] {
    return this.page.links.filter(
      (l) =>
        !!l.waypoints?.length &&
        l.locked !== true &&
        moving.has(l.from) &&
        moving.has(l.to),
    );
  }

  /**
   * After a set of elements moved, shift the bends of every link whose two
   * ends moved by the SAME amount (so the link keeps its shape), and emit the
   * change. `deltaOf` gives how far an element id moved, or undefined if it
   * did not. Ends that moved differently leave the bends alone: there is no
   * one right place for them.
   */
  private shiftCarriedBends(
    deltaOf: (id: string) => { dx: number; dy: number } | undefined,
  ): void {
    for (const l of this.page.links) {
      if (!l.waypoints?.length || l.locked === true) continue;
      const a = deltaOf(l.from);
      const b = deltaOf(l.to);
      if (!a || !b || a.dx !== b.dx || a.dy !== b.dy) continue;
      if (a.dx === 0 && a.dy === 0) continue;
      l.waypoints = l.waypoints.map((w) => ({
        ...w,
        x: Math.round(w.x + a.dx),
        y: Math.round(w.y + a.dy),
      }));
      this.emitPatch('links', l.id, {
        set: { waypoints: structuredClone(l.waypoints) },
      });
    }
  }

  /** Apply the live drag delta to every moving node/anchor (no rounding). */
  private applyDrag(round = false): void {
    if (!this.drag) return;
    const { dx, dy } = this.drag;
    const set = (
      el: { x: number; y: number },
      base: { x: number; y: number },
    ): void => {
      el.x = round ? Math.round(base.x + dx) : base.x + dx;
      el.y = round ? Math.round(base.y + dy) : base.y + dy;
    };
    for (const [id, base] of this.drag.base) {
      if (this.drag.anchors.has(id)) {
        const a = this.page.anchors.find((m) => m.id === id);
        if (a) set(a, base);
      } else {
        const n = this.page.nodes.find((m) => m.id === id);
        if (n) set(n, base);
      }
    }
    for (const [id, base] of this.drag.bends) {
      const l = this.page.links.find((m) => m.id === id);
      if (!l?.waypoints) continue;
      l.waypoints = base.map((w, i) => {
        const moved = { ...l.waypoints![i], x: w.x, y: w.y };
        set(moved, w);
        return moved;
      });
    }
  }

  /* ── anchors (free-floating link endpoints) ───────────────────── */

  /** The selected anchor (for the inspector), or null. */
  getSelectedAnchor(): AnchorConfig | null {
    if (!this.anchorSel) return null;
    return this.page.anchors.find((a) => a.id === this.anchorSel) ?? null;
  }

  /** How many links use the given anchor as an endpoint. */
  anchorLinkCount(id: string): number {
    return this.page.links.filter((l) => l.from === id || l.to === id).length;
  }

  /** Patch the selected anchor's position (re-renders art + overlay). */
  updateAnchor(patch: Partial<AnchorConfig>, commit = true): void {
    const a = this.getSelectedAnchor();
    if (!a) return;
    if (commit) this.snapshot();
    this.assignAndEmit(
      'anchors',
      a as unknown as Record<string, unknown>,
      patch,
    );
    if (commit) this.renderArt();
    else this.scheduleArt();
    this.renderOverlay();
    this.onChange();
  }

  /** Drop a new anchor at a page point, select it (used by the anchor tool). */
  private addAnchorAt(x: number, y: number): void {
    this.snapshot();
    const id = this.newAnchorId();
    this.page.anchors.push({ id, x: this.snapVal(x), y: this.snapVal(y) });
    this.emitAdds('anchors', [{ id }]);
    this.renderArt();
    this.onChange();
    this.setSelection({ anchors: [id] });
    this.renderOverlay();
  }

  /* ── links ────────────────────────────────────────────────────── */

  setTool(t: 'select' | 'link' | 'anchor'): void {
    this.tool = t;
    this.linkStart = null;
    this.linkPress = null;
    this.linkCursor = null;
    this.dragLink = null;
    this.hoverNode = null;
    this.renderOverlay();
  }

  /** Whether the Link tool has its first end and waits for the second. */
  linkPending(): boolean {
    return this.tool === 'link' && this.linkStart !== null;
  }

  /**
   * The Link tool's press on its first end was released at `at`. Dragged to
   * another node or anchor, it links the two. Released where it went down it
   * was a click, and released over nothing the drag missed: either way the
   * first end stays chosen and the next click picks the second.
   */
  private endLinkPress(
    press: { x: number; y: number },
    at: { x: number; y: number },
  ): void {
    const from = this.linkStart;
    if (from === null || Math.hypot(at.x - press.x, at.y - press.y) <= 4)
      return;
    const p = clientToUser(this.overlay, at.x, at.y);
    const to =
      this.nodeAt(p) ??
      hitTestAnchor(this.hitPage(), p.x, p.y, this.anchorHitPad());
    if (!to || to === from) return;
    this.linkStart = null;
    this.linkCursor = null;
    this.createLink(from, to);
  }

  private createLink(from: string, to: string): void {
    this.snapshot();
    const id = this.newLinkId();
    // Between nodes that are linked already it runs beside the link there.
    const model = this.page.links.find(
      (l) =>
        (l.from === from && l.to === to) || (l.from === to && l.to === from),
    );
    const course = model
      ? courseBeside(model, this.page.links, from, to, (end) =>
          resolvePos(this.page, end),
        )
      : {};
    this.page.links.push({ id, type: 'line', from, to, ...course });
    this.emitAdds('links', [{ id }]);
    this.renderArt();
    this.onChange();
    this.setSelection({ links: [id] });
    this.renderOverlay();
  }

  /**
   * A copy of each of the links between the same two ends, running beside the
   * original, and select the copies. An identity from a source system stays
   * with the original: two elements with the same one would be merged by the
   * next import.
   */
  private duplicateLinks(ids: readonly string[]): void {
    const originals = this.page.links.filter((l) => ids.includes(l.id));
    if (originals.length === 0) return;
    this.snapshot();
    const copies: LinkConfig[] = [];
    for (const l of originals) {
      const copy: LinkConfig = {
        ...structuredClone(l),
        ...courseBeside(l, this.page.links, l.from, l.to, (end) =>
          resolvePos(this.page, end),
        ),
        id: this.newLinkId(),
      };
      delete copy.source;
      delete copy.locked;
      this.page.links.push(copy);
      copies.push(copy);
    }
    this.emitAdds('links', copies);
    this.renderArt();
    this.onChange();
    this.setSelection({ links: copies.map((l) => l.id) });
    this.renderOverlay();
  }

  /** Current selected link's type + routing style (for the link toolbar). */
  selectedLinkInfo(): { type: string; style: string } | null {
    const l = this.page.links.find((m) => m.id === this.linkSel);
    if (!l) return null;
    return { type: l.type, style: (l.lineStyle as string) ?? 'straight' };
  }

  cycleLinkType(): void {
    const l = this.page.links.find((m) => m.id === this.linkSel);
    if (!l) return;
    this.snapshot();
    const i = LINK_TYPES.indexOf(l.type);
    l.type = LINK_TYPES[(i + 1) % LINK_TYPES.length]!;
    this.emitPatch('links', l.id, { set: { type: l.type } });
    this.renderArt();
    this.renderOverlay();
    this.onChange();
    this.fireLinkSelect();
  }

  cycleLinkStyle(): void {
    const l = this.page.links.find((m) => m.id === this.linkSel);
    if (!l) return;
    this.snapshot();
    const cur = (l.lineStyle as string) ?? 'straight';
    const next =
      LINK_STYLES[(LINK_STYLES.indexOf(cur) + 1) % LINK_STYLES.length]!;
    if (next === 'straight') {
      delete l.lineStyle;
      this.emitPatch('links', l.id, { unset: ['lineStyle'] });
    } else {
      l.lineStyle = next as 'orthogonal' | 'curved';
      this.emitPatch('links', l.id, { set: { lineStyle: l.lineStyle } });
    }
    this.renderArt();
    this.renderOverlay();
    this.onChange();
    this.fireLinkSelect();
  }

  /* ── interaction ──────────────────────────────────────────────── */

  private snapVal(v: number): number {
    return this.snap ? Math.round(v / this.grid) * this.grid : Math.round(v);
  }

  /**
   * Compute the effective (snapped) drag delta + the guides to draw. Alignment
   * to other nodes' centers wins over grid snap; spacing guides are advisory
   * (drawn when the dragged node sits in an equal-gap run, no snap).
   */
  private computeSnap(
    drag: DragState,
    rawX: number,
    rawY: number,
  ): { dx: number; dy: number; guides: Guide[] } {
    const pb = drag.base.get(drag.primary)!;
    const projX = pb.x + rawX;
    const projY = pb.y + rawY;
    const T = 6; // user-space snap threshold

    let snapX: number | null = null;
    let snapY: number | null = null;
    let bestX = T;
    let bestY = T;
    // Align/space against every static element — nodes AND anchors — so dragging
    // an anchor snaps to the same guides a node does (and vice-versa).
    for (const t of this.snapTargets(drag)) {
      const dxn = Math.abs(t.x - projX);
      if (dxn <= bestX) {
        bestX = dxn;
        snapX = t.x;
      }
      const dyn = Math.abs(t.y - projY);
      if (dyn <= bestY) {
        bestY = dyn;
        snapY = t.y;
      }
    }

    const finalX = snapX ?? this.snapVal(projX);
    const finalY = snapY ?? this.snapVal(projY);

    const [vx, vy, vw, vh] = parseVB(this.page.viewBox);
    const guides: Guide[] = [];
    if (snapX !== null)
      guides.push({
        kind: 'align',
        x1: finalX,
        y1: vy,
        x2: finalX,
        y2: vy + vh,
      });
    if (snapY !== null)
      guides.push({
        kind: 'align',
        x1: vx,
        y1: finalY,
        x2: vx + vw,
        y2: finalY,
      });
    guides.push(
      ...this.spacingGuides(drag, finalX, finalY, T, [vx, vy, vw, vh]),
    );

    return { dx: finalX - pb.x, dy: finalY - pb.y, guides };
  }

  /** Static elements (nodes + anchors) the drag can align/space against. */
  private snapTargets(drag: DragState): { x: number; y: number }[] {
    const out: { x: number; y: number }[] = [];
    const page = this.hitPage();
    for (const n of page.nodes)
      if (!drag.base.has(n.id)) out.push({ x: n.x, y: n.y });
    for (const a of page.anchors)
      if (!drag.base.has(a.id)) out.push({ x: a.x, y: a.y });
    return out;
  }

  /** Equal-spacing hints: the dragged point + two others evenly spaced on an axis. */
  private spacingGuides(
    drag: DragState,
    x: number,
    y: number,
    T: number,
    vb: [number, number, number, number],
  ): Guide[] {
    const out: Guide[] = [];
    const others = this.snapTargets(drag);
    const cand = { x, y };

    const run = (axis: 'h' | 'v', pts: { x: number; y: number }[]): void => {
      const ordered = [...pts].sort((a, b) =>
        axis === 'h' ? a.x - b.x : a.y - b.y,
      );
      const c = ordered.map((p) => (axis === 'h' ? p.x : p.y));
      const gapA = c[1]! - c[0]!;
      const gapB = c[2]! - c[1]!;
      if (gapA <= 0 || gapB <= 0 || Math.abs(gapA - gapB) > T) return;
      out.push(spacingGuide(axis, ordered, (gapA + gapB) / 2, vb));
    };

    const row = others.filter((p) => Math.abs(p.y - y) <= T);
    const left = row.filter((p) => p.x < x).sort((a, b) => b.x - a.x);
    const right = row.filter((p) => p.x > x).sort((a, b) => a.x - b.x);
    if (left[0] && right[0]) run('h', [left[0], cand, right[0]]);
    if (left[0] && left[1]) run('h', [left[1], left[0], cand]);
    if (right[0] && right[1]) run('h', [cand, right[0], right[1]]);

    const col = others.filter((p) => Math.abs(p.x - x) <= T);
    const above = col.filter((p) => p.y < y).sort((a, b) => b.y - a.y);
    const below = col.filter((p) => p.y > y).sort((a, b) => a.y - b.y);
    if (above[0] && below[0]) run('v', [above[0], cand, below[0]]);
    if (above[0] && above[1]) run('v', [above[1], above[0], cand]);
    if (below[0] && below[1]) run('v', [cand, below[0], below[1]]);

    return out;
  }

  private bind(): void {
    this.overlay.addEventListener('pointerdown', (e) => this.onDown(e));
    this.overlay.addEventListener('pointermove', (e) => this.onMove(e));
    this.overlay.addEventListener('pointerup', (e) => this.onUp(e));
    this.overlay.addEventListener('pointercancel', (e) => {
      if (e.pointerType === 'touch') {
        this.touches.delete(e.pointerId);
        if (this.touches.size < 2) this.pinch = null;
      }
      // The system took the pointer away (palm rejection, a system gesture):
      // whatever it was doing is void.
      if (this.gesturePointer === null || e.pointerId === this.gesturePointer)
        this.cancelGesture();
    });
    // A gesture normally ends with pointerup. When the button comes up where
    // the page cannot see it (over another window after Alt+Tab, a native
    // menu) no pointerup ever arrives, and the gesture would stay armed: the
    // node would follow the pointer with no button held. These two events,
    // and a pointermove with no button down (see onMove), are the signs of
    // that; each settles the gesture where it stands.
    this.overlay.addEventListener('lostpointercapture', (e) => {
      if (e.pointerId === this.gesturePointer) this.settleGesture();
    });
    if (
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    )
      window.addEventListener('blur', () => this.settleGesture());
    this.overlay.addEventListener('pointerleave', () => {
      if (this.hoverNode !== null) {
        this.hoverNode = null;
        this.renderOverlay();
      }
    });
    this.overlay.addEventListener('dblclick', (e) => this.onDblClick(e));
    this.overlay.addEventListener('wheel', (e) => this.onWheel(e), {
      passive: false,
    });
  }

  /**
   * If `p` lands on a bend handle of the selected link, arm a bend drag: on a
   * waypoint's square handle to move that waypoint, on a segment's "+" handle
   * to insert one there. Nothing changes until the press becomes a drag (see
   * onMove), so a click — or either press of a double-click — leaves the
   * link as it is. Returns true when a grab started.
   */
  private tryWaypointGrab(p: { x: number; y: number }): boolean {
    const link = this.page.links.find((l) => l.id === this.linkSel);
    // A locked link's bends are not editable (and have no handles).
    if (!link || link.locked) return false;
    const pts = linkPolyline(this.page, link);
    if (pts.length < 2) return false;
    const tol = this.handleSize() * 1.4;
    // Existing waypoint handles (polyline indices 1..n-2).
    for (let i = 1; i < pts.length - 1; i++) {
      if (dist(p, pts[i]!) <= tol) {
        this.wpDrag = { index: i - 1, moved: false, start: p };
        return true;
      }
    }
    // Segment "+" handles → a waypoint to insert at segment index k.
    const adds = this.bendAddPoints(link, pts);
    for (let k = 0; k < adds.length; k++) {
      if (dist(p, adds[k]!) <= tol) {
        this.wpDrag = { index: k, moved: false, start: p, insert: adds[k]! };
        return true;
      }
    }
    return false;
  }

  /**
   * A press on a link itself: dragged, it bends the link there, as its "+"
   * handles do; released in place, it only selected the link.
   */
  private grabLinkBody(id: string, p: { x: number; y: number }): void {
    const link = this.page.links.find((l) => l.id === id);
    if (!link || link.locked) return;
    const pts = linkPolyline(this.page, link);
    if (pts.length < 2) return;
    // The new bend belongs to the segment whose "+" handle is on the same
    // stretch: the one the press is nearest to.
    let index = 0;
    let best = Infinity;
    for (let k = 0; k < pts.length - 1; k++) {
      const d = distToSegment(
        p.x,
        p.y,
        pts[k]!.x,
        pts[k]!.y,
        pts[k + 1]!.x,
        pts[k + 1]!.y,
      );
      if (d < best) {
        best = d;
        index = k;
      }
    }
    this.wpDrag = { index, moved: false, start: p, insert: p };
  }

  /**
   * Where the "+" (add a bend) handle of each segment of a link sits. Segment
   * k runs between polyline points k and k+1 (the two ends and the bends
   * between them). An orthogonal or curved link is not drawn along those
   * straight segments, so the handle goes on the route AS DRAWN: halfway, by
   * length, between the spots on the route nearest the segment's two points.
   * When the route cannot be measured the segment midpoints are used.
   */
  private bendAddPoints(
    link: LinkConfig,
    pts: { x: number; y: number }[],
  ): { x: number; y: number }[] {
    const mids = pts.slice(0, -1).map((a, k) => midpoint(a, pts[k + 1]!));
    const shape = this.linkShape(link.id);
    if (!shape) return mids;
    // The longest drawn stroke is the wire itself (arrowheads, crossing hops
    // and decorations are short); orient it from → to.
    let route = longestStroke(shape);
    if (route.length < 2) return mids;
    const first = pts[0]!,
      last = pts[pts.length - 1]!;
    const r0 = route[0]!,
      r1 = route[route.length - 1]!;
    if (dist(r0, first) + dist(r1, last) > dist(r0, last) + dist(r1, first))
      route = [...route].reverse();
    // Distance along the route at each of its vertices.
    const cum: number[] = [0];
    for (let i = 1; i < route.length; i++)
      cum.push(cum[i - 1]! + dist(route[i - 1]!, route[i]!));
    const total = cum[cum.length - 1]!;
    if (!(total > 0)) return mids;
    // How far along the route the spot nearest `q` is.
    const along = (q: { x: number; y: number }): number => {
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < route.length - 1; i++) {
        const a = route[i]!,
          b = route[i + 1]!;
        const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
        const t = len2
          ? clamp(
              ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / len2,
              0,
              1,
            )
          : 0;
        const d = Math.hypot(
          q.x - (a.x + t * (b.x - a.x)),
          q.y - (a.y + t * (b.y - a.y)),
        );
        if (d < bestD) {
          bestD = d;
          best = cum[i]! + t * (cum[i + 1]! - cum[i]!);
        }
      }
      return best;
    };
    // The route's point at a distance along it.
    const at = (s: number): { x: number; y: number } => {
      let i = 1;
      while (i < route.length - 1 && cum[i]! < s) i++;
      const a = route[i - 1]!,
        b = route[i]!;
      const span = cum[i]! - cum[i - 1]!;
      const t = span ? clamp((s - cum[i - 1]!) / span, 0, 1) : 0;
      return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
    };
    // The ends are the route's own ends (it stops at the node edge, short of
    // the centre); each bend sits where the route passes nearest to it, never
    // before the one preceding it.
    const stops = pts.map((q, i) =>
      i === 0 ? 0 : i === pts.length - 1 ? total : along(q),
    );
    for (let i = 1; i < stops.length; i++)
      stops[i] = Math.max(stops[i]!, stops[i - 1]!);
    return mids.map((_, k) => at((stops[k]! + stops[k + 1]!) / 2));
  }

  /** Double-click a waypoint handle to remove that bend point. */
  private onDblClick(e: MouseEvent): void {
    // Already handled by the synthesized pointerup path? (see onUp)
    if (Date.now() - this.synthDblAt < 400) return;
    this.handleDoubleClick(e.clientX, e.clientY);
  }

  /** Shared double-click action: waypoint removal, else inline edit/quick-add. */
  private handleDoubleClick(clientX: number, clientY: number): void {
    if (this.tool !== 'select') return;
    // 1) Waypoint removal on the selected link keeps priority (existing gesture).
    if (this.linkSel) {
      const link = this.page.links.find((l) => l.id === this.linkSel);
      if (link?.waypoints?.length && !link.locked) {
        const p = clientToUser(this.overlay, clientX, clientY);
        const tol = this.handleSize() * 1.4;
        for (let i = 0; i < link.waypoints.length; i++) {
          if (dist(p, link.waypoints[i]!) <= tol) {
            this.snapshot();
            link.waypoints.splice(i, 1);
            if (link.waypoints.length === 0) {
              delete link.waypoints;
              this.emitPatch('links', link.id, { unset: ['waypoints'] });
            } else {
              this.emitPatch('links', link.id, {
                set: { waypoints: structuredClone(link.waypoints) },
              });
            }
            this.renderArt();
            this.renderOverlay();
            this.onChange();
            this.fireLinkSelect(); // one bend fewer: refresh what the shell shows
            return;
          }
        }
      }
    }
    // 2) Inline label editing / quick-add (double-click anywhere else).
    this.requestInlineEditAt(clientX, clientY);
  }

  /** Register the shell's inline label-edit / quick-add handler. */
  setInlineEditHandler(fn: ((req: InlineEditRequest) => void) | null): void {
    this.onInlineEdit = fn;
  }

  /**
   * Resolve a double-click into an inline-edit request: hit-test the point,
   * select what was hit (so the normal update paths apply to it), and hand the
   * shell an anchored request. Returns the request kind, or null when no
   * handler is registered. Public for tests and synthetic gestures.
   */
  requestInlineEditAt(clientX: number, clientY: number): string | null {
    if (!this.onInlineEdit) return null;
    const p = clientToUser(this.overlay, clientX, clientY);
    // A collapsed zone's card is its zone, and drawn over everything. The
    // first click of a double-click on one opened it: that is taken back, so
    // the double-click renames the zone and leaves it collapsed.
    const opened = this.takeCardOpened();
    const carded =
      opened ??
      this.page.zones.find((z) => z.id === this.cardAt(p)?.zoneId) ??
      null;
    if (carded) {
      this.setSelection({ zone: carded.id });
      this.renderOverlay();
      this.onInlineEdit(this.zoneEditRequest(carded, opened ? undefined : p));
      return 'zone';
    }
    // Labels first. They are drawn on top of everything, and a label usually
    // sits off its wire (nudged beside it, or dragged well away), where no
    // node / link / zone test would find its owner: the double-click would
    // fall through to "empty canvas" and open the add-node picker.
    const lab = this.hitLabel(p);
    if (lab) {
      const link = this.page.links.find((l) => l.id === lab.lid)!;
      this.selectLinkForEdit(lab.lid);
      const kind =
        lab.which === 'centre'
          ? 'link'
          : lab.which === 'from'
            ? 'link-from'
            : 'link-to';
      const text =
        lab.which === 'centre' ? link.label : endPortLabel(link, lab.which);
      const c = userToClient(this.overlay, lab.x, lab.y);
      this.onInlineEdit({
        kind,
        id: lab.lid,
        current: String(text ?? ''),
        clientX: c.x,
        clientY: c.y,
        pageX: p.x,
        pageY: p.y,
      });
      return kind;
    }
    const flow = this.flowLabelAt(p);
    if (flow) {
      const c = userToClient(this.overlay, flow.x, flow.y);
      this.onInlineEdit({
        kind: 'flow',
        id: flow.id,
        current: flow.label,
        clientX: c.x,
        clientY: c.y,
        pageX: p.x,
        pageY: p.y,
      });
      return 'flow';
    }
    const nodeId = this.nodeAt(p);
    if (nodeId) {
      const node = this.page.nodes.find((n) => n.id === nodeId)!;
      this.setSelection({ nodes: [nodeId] });
      this.renderOverlay();
      this.onInlineEdit(this.nodeEditRequest(node, p));
      return 'node';
    }
    const linkId = this.linkAt(p);
    if (linkId) {
      const link = this.page.links.find((l) => l.id === linkId)!;
      this.selectLinkForEdit(linkId);
      this.onInlineEdit(this.linkEditRequest(link, p));
      return 'link';
    }
    const zoneId = this.zoneAt(p);
    if (zoneId) {
      const zone = this.page.zones.find((z) => z.id === zoneId)!;
      this.selectZone(zoneId);
      this.onInlineEdit(this.zoneEditRequest(zone, p));
      return 'zone';
    }
    // Blank canvas — quick-add (the shell decides what to do with it).
    this.onInlineEdit({
      kind: 'empty',
      id: null,
      current: '',
      clientX,
      clientY,
      pageX: p.x,
      pageY: p.y,
    });
    return 'empty';
  }

  /** Make `linkId` the selected link, so the inspector shows what is edited. */
  private selectLinkForEdit(linkId: string): void {
    // Already the primary of a multi-selection: leave the others selected.
    if (this.linkSel !== linkId) this.setSelection({ links: [linkId] });
    this.renderOverlay();
  }

  /**
   * The inline-edit request for a node's label, anchored just under the node
   * art. `p` is the page point of the double-click that asked for it; a
   * request made without one (F2) reports the node's own position.
   */
  private nodeEditRequest(
    node: NodeConfig,
    p: { x: number; y: number } = node,
  ): InlineEditRequest {
    const h = drawnHalf(node);
    const c = userToClient(this.overlay, node.x, node.y + h.h + 12);
    return {
      kind: 'node',
      id: node.id,
      current: String(node.label ?? ''),
      clientX: c.x,
      clientY: c.y,
      pageX: p.x,
      pageY: p.y,
    };
  }

  /**
   * The inline-edit request for a link's centre label, anchored where that
   * label goes: the middle of the link's polyline plus the label's offset.
   */
  private linkEditRequest(
    link: LinkConfig,
    p?: { x: number; y: number },
  ): InlineEditRequest {
    const pts = linkPolyline(this.page, link);
    // A link whose ends cannot be placed has no middle: fall back to the
    // point that asked, or to the middle of the view.
    let ax = p?.x ?? this.view.x + this.view.w / 2;
    let ay = p?.y ?? this.view.y + this.view.h / 2;
    if (pts.length >= 2) {
      const mid = Math.floor((pts.length - 1) / 2);
      const a = pts[mid]!,
        b = pts[mid + 1]!;
      ax = (a.x + b.x) / 2;
      ay = (a.y + b.y) / 2;
    }
    const off = (link as { labelOffset?: { x?: number; y?: number } })
      .labelOffset;
    if (off) {
      ax += off.x ?? 0;
      ay += off.y ?? 0;
    }
    const c = userToClient(this.overlay, ax, ay);
    return {
      kind: 'link',
      id: link.id,
      current: String(link.label ?? ''),
      clientX: c.x,
      clientY: c.y,
      pageX: p?.x ?? ax,
      pageY: p?.y ?? ay,
    };
  }

  /** The inline-edit request for a zone's label, anchored on its top edge. */
  private zoneEditRequest(
    zone: ZoneConfig,
    p?: { x: number; y: number },
  ): InlineEditRequest {
    const b = this.zoneRect(zone);
    const at = b
      ? { x: b.x + b.w / 2, y: b.y + 6 }
      : (p ?? {
          x: this.view.x + this.view.w / 2,
          y: this.view.y + this.view.h / 2,
        });
    const c = userToClient(this.overlay, at.x, at.y);
    return {
      kind: 'zone',
      id: zone.id,
      current: String(zone.label ?? ''),
      clientX: c.x,
      clientY: c.y,
      pageX: p?.x ?? at.x,
      pageY: p?.y ?? at.y,
    };
  }

  /**
   * Open the inline label editor on what is selected, as a double-click on
   * it does (the keyboard's F2): the one selected node, the one selected
   * link (its centre label) or the selected zone. The request goes to the
   * shell's inline-edit handler. Returns false, doing nothing, when the
   * selection is anything else or no handler is registered.
   */
  beginRename(): boolean {
    if (!this.onInlineEdit) return false;
    const node = this.selectionCount() === 1 ? this.getSelectedNode() : null;
    if (node) {
      this.onInlineEdit(this.nodeEditRequest(node));
      return true;
    }
    const link = this.linkSelExtra.size === 0 ? this.getSelectedLink() : null;
    if (link) {
      this.onInlineEdit(this.linkEditRequest(link));
      return true;
    }
    const zone = this.getSelectedZone();
    if (zone) {
      this.onInlineEdit(this.zoneEditRequest(zone));
      return true;
    }
    return false;
  }

  /** Wheel = zoom toward the cursor (keeps the point under the cursor fixed). */
  /**
   * Start a two-finger pinch: capture start geometry + view. Whatever the
   * first finger was doing is taken back (a node it was dragging returns to
   * where it was, with no undo step): simply forgetting the drag left the
   * node where the finger had moved it, unsaved and with a stray undo step.
   */
  private beginPinch(): void {
    // The first finger stays down and is half of the pinch: keep its capture.
    this.abortGesture();
    const [a, b] = [...this.touches.values()] as [
      { x: number; y: number },
      { x: number; y: number },
    ];
    this.pinch = {
      startDist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      startMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      startView: { ...this.view },
    };
    this.renderOverlay();
  }

  /** Apply the current two-finger geometry: zoom about + pan with the pinch. */
  private applyPinch(): void {
    if (!this.pinch || this.touches.size < 2) return;
    const [a, b] = [...this.touches.values()] as [
      { x: number; y: number },
      { x: number; y: number },
    ];
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const sv = this.pinch.startView;
    const factor = clamp(this.pinch.startDist / dist, 0.05, 20); // spread = in
    const w = clamp(sv.w * factor, 80, 8000);
    const h = clamp(sv.h * factor, 53, 5333);
    // The page point that was under the pinch midpoint at gesture start stays
    // under the (possibly moved) midpoint — pinch-zoom and two-finger pan in
    // one formula, matching the wheel handler's fraction approach.
    const rect = this.overlay.getBoundingClientRect();
    const px = sv.x + ((this.pinch.startMid.x - rect.left) / rect.width) * sv.w;
    const py = sv.y + ((this.pinch.startMid.y - rect.top) / rect.height) * sv.h;
    const fx = (mid.x - rect.left) / rect.width;
    const fy = (mid.y - rect.top) / rect.height;
    this.view = { x: px - fx * w, y: py - fy * h, w, h };
    this.applyView();
  }

  /**
   * A wheel event: zoom at the cursor or scroll the view, as `wheelAction`
   * reads it (a pinch and Ctrl / Cmd + wheel zoom, Shift + wheel pans
   * sideways, a bare wheel follows the wheel mode). The mouse-or-trackpad
   * guess is made on the first event of a burst and kept while the burst
   * lasts, so one gesture never zooms and pans by turns.
   */
  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const facts = e as WheelEvent & { wheelDeltaY?: number };
    const now = e.timeStamp;
    const burst =
      this.wheelBurst && now - this.wheelBurst.at < WHEEL_BURST_MS
        ? this.wheelBurst
        : { trackpad: fromTrackpad(facts), at: now };
    burst.at = now;
    this.wheelBurst = burst;
    const action = wheelAction(facts, this.wheelMode, burst.trackpad);
    const rect = this.overlay.getBoundingClientRect();
    if (action.kind === 'pan') {
      // CSS pixels to page units at the current zoom.
      const unit = rect.width > 0 ? this.view.w / rect.width : 1;
      this.view = {
        ...this.view,
        x: this.view.x + action.dx * unit,
        y: this.view.y + action.dy * unit,
      };
      this.applyView();
      return;
    }
    const before = clientToUser(this.overlay, e.clientX, e.clientY);
    const w = clamp(this.view.w * action.factor, VIEW_W_MIN, VIEW_W_MAX);
    const h = clamp(this.view.h * action.factor, VIEW_H_MIN, VIEW_H_MAX);
    // Keep the cursor's page-point stationary on screen.
    const fx = (e.clientX - rect.left) / rect.width;
    const fy = (e.clientY - rect.top) / rect.height;
    this.view = { x: before.x - fx * w, y: before.y - fy * h, w, h };
    this.applyView();
  }

  /**
   * Every link label as the art drew it: each link's centre label and its
   * two port (end) labels, with the box of the rendered `<text>`. The engine
   * decides where a label sits (per link type, plus the drag offsets), so
   * the box is read off the art instead of being recomputed here.
   *
   * A label is looked for inside its own link's `<g data-tds-link>` group
   * only. Text that merely reads the same — a node's caption, another link's
   * identical label — is not it; matching by text alone made a double-click
   * on such a caption edit the link, and a drag move the wrong link's label.
   * Within the group, position tells apart labels with the same text: the
   * centre label is the one nearest the link's middle, a port label the one
   * nearest its end.
   */
  private linkLabelBoxes(): {
    lid: string;
    which: 'centre' | 'from' | 'to';
    box: { x: number; y: number; width: number; height: number };
  }[] {
    const drawn = new Map<
      string,
      { text: string; box: DOMRect; cx: number; cy: number }[]
    >();
    for (const t of Array.from(
      this.art.querySelectorAll('g[data-tds-link] text'),
    ) as SVGTextElement[]) {
      const id = t.closest('g[data-tds-link]')?.getAttribute('data-tds-link');
      if (id == null) continue;
      let box: DOMRect;
      try {
        box = t.getBBox();
      } catch {
        continue; // not rendered (hidden layer) — nothing to hit
      }
      const list = drawn.get(id) ?? [];
      list.push({
        text: labelTextOf(t),
        box,
        cx: box.x + box.width / 2,
        cy: box.y + box.height / 2,
      });
      drawn.set(id, list);
    }
    const out: ReturnType<Editor['linkLabelBoxes']> = [];
    for (const link of this.page.links) {
      const texts = drawn.get(link.id);
      if (!texts) continue;
      const pts = linkPolyline(this.page, link);
      if (pts.length < 2) continue;
      const a = pts[0]!;
      const b = pts[pts.length - 1]!;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      // An empty port label shows the end's interface name.
      const shown = withInterfaceLabels(link);
      const probes: [
        string | undefined,
        'centre' | 'from' | 'to',
        { x: number; y: number },
      ][] = [
        [link.label, 'centre', mid],
        [shown.fromLabel, 'from', a],
        [shown.toLabel, 'to', b],
      ];
      for (const [txt, which, region] of probes) {
        if (!txt) continue;
        let best: (typeof texts)[number] | null = null;
        let bestD = Infinity;
        for (const t of texts) {
          if (t.text !== String(txt)) continue;
          const d = Math.hypot(t.cx - region.x, t.cy - region.y);
          if (d < bestD) {
            bestD = d;
            best = t;
          }
        }
        if (best) out.push({ lid: link.id, which, box: best.box });
      }
    }
    return out;
  }

  /**
   * Rendered centre (doc coords) of every link label currently drawn. Used
   * to capture the dragged label's home + its neighbours for the drag guides.
   */
  private labelCenters(): {
    lid: string;
    which: 'centre' | 'from' | 'to';
    x: number;
    y: number;
  }[] {
    return this.linkLabelBoxes().map(({ lid, which, box }) => ({
      lid,
      which,
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
    }));
  }

  /** The link label (centre or port) drawn under `p`, or null. */
  private hitLabel(p: { x: number; y: number }): {
    lid: string;
    which: 'centre' | 'from' | 'to';
    /** Centre of the label as drawn (page coordinates). */
    x: number;
    y: number;
    /** A port pill: it sits where the link meets the node, and stays there. */
    pill?: true;
  } | null {
    const pill = this.pillAt(p); // drawn over the art, so over any label in it
    if (pill)
      return {
        lid: pill.linkId,
        which: pill.end,
        x: pill.rect.x + pill.rect.w / 2,
        y: pill.rect.y + pill.rect.h / 2,
        pill: true,
      };
    const PAD = 6;
    const boxes = this.linkLabelBoxes();
    // Last link drawn sits on top, so test in reverse paint order.
    for (let i = boxes.length - 1; i >= 0; i--) {
      const { lid, which, box } = boxes[i]!;
      if (
        p.x >= box.x - PAD &&
        p.x <= box.x + box.width + PAD &&
        p.y >= box.y - PAD &&
        p.y <= box.y + box.height + PAD
      )
        return {
          lid,
          which,
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
        };
    }
    return null;
  }

  /**
   * The flow path whose label is drawn under `p`, with the label's rendered
   * centre. The engine wraps each flow in a `<g data-tds-flowpath>`, so the
   * owner is read off the label's own group; the text is compared with the
   * flow's label so other text in the group is not mistaken for it.
   */
  private flowLabelAt(p: {
    x: number;
    y: number;
  }): { id: string; label: string; x: number; y: number } | null {
    const texts = Array.from(
      this.art.querySelectorAll('g[data-tds-flowpath] text'),
    ) as SVGTextElement[];
    const PAD = 6;
    // Last drawn sits on top, so test in reverse paint order.
    for (let i = texts.length - 1; i >= 0; i--) {
      const t = texts[i]!;
      const id = t
        .closest('g[data-tds-flowpath]')
        ?.getAttribute('data-tds-flowpath');
      const flow = this.page.flowPaths.find((f) => f.id === id);
      const label = typeof flow?.label === 'string' ? flow.label : '';
      if (!flow || !label || labelTextOf(t) !== label) continue;
      let b: DOMRect;
      try {
        b = t.getBBox();
      } catch {
        continue; // not rendered (hidden layer) — nothing to hit
      }
      if (
        p.x >= b.x - PAD &&
        p.x <= b.x + b.width + PAD &&
        p.y >= b.y - PAD &&
        p.y <= b.y + b.height + PAD
      )
        return {
          id: flow.id,
          label,
          x: b.x + b.width / 2,
          y: b.y + b.height / 2,
        };
    }
    return null;
  }

  private onDown(e: PointerEvent): void {
    // A gesture still in flight when a new press arrives lost its release
    // (see bind): settle it before starting the next one. A second finger is
    // different: it turns the gesture into a pinch (see press).
    if (e.pointerType !== 'touch' && this.gestureActive()) this.settleGesture();
    const before = this.gestureActive();
    this.press(e);
    if (!before && this.gestureActive()) this.gesturePointer = e.pointerId;
  }

  private press(e: PointerEvent): void {
    this.clearSpotlight();
    // Touch: track fingers; a second finger starts a pinch (zoom + pan) and
    // cancels whatever single-finger gesture was in flight, uncommitted.
    if (e.pointerType === 'touch') {
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size === 2) {
        this.beginPinch();
        this.overlay.setPointerCapture(e.pointerId);
        return;
      }
      if (this.pinch) return; // ignore extra fingers mid-pinch
    }
    // Only the primary button starts a gesture (the middle one pans, just
    // below). A right press belongs to the context menu: the shell opens it
    // from the `contextmenu` event and picks what is under the pointer itself
    // (pickAt). Treated as a press it would drag nodes, drop anchors, arm the
    // link tool and collapse the very selection the menu is about to act on.
    if (e.button !== 0 && e.button !== 1) return;
    // Pan: middle button, or left button while Space is held / Hand tool is on.
    if (
      e.button === 1 ||
      ((this.spaceHeld || this.handTool) && e.button === 0)
    ) {
      e.preventDefault();
      this.pan = { startClientX: e.clientX, startClientY: e.clientY };
      this.overlay.setPointerCapture(e.pointerId);
      this.overlay.style.cursor = 'grabbing';
      return;
    }
    const p = clientToUser(this.overlay, e.clientX, e.clientY);

    // Anchor tool: click drops a new anchor (a free-floating link endpoint).
    if (this.tool === 'anchor') {
      this.addAnchorAt(p.x, p.y);
      this.overlay.setPointerCapture(e.pointerId);
      return;
    }

    // A problem badge takes priority over every other Select-tool hit: it's a
    // small fixed target sitting on top of its element's corner, and a click
    // there means "show me the problem", never "start dragging/marqueeing".
    // No pointer capture / drag state is set, so the gesture ends here.
    if (this.tool === 'select') {
      const badge = this.hitTestBadge(p);
      if (badge) {
        this.onBadgeClick?.(badge.kind, badge.id);
        return;
      }
    }

    // A zone's chevron and a collapsed zone's card sit on top of whatever is
    // drawn there (proposal 0018). The chevron collapses its zone at once,
    // with Alt every zone inside it too. The card IS its zone: dragged it
    // moves everything inside, released in place it expands (see finishUp).
    if (this.tool === 'select') {
      const chevron = this.zoneChevronAt(p);
      if (chevron) {
        this.toggleZoneCollapsed(chevron, { inside: e.altKey });
        this.setSelection({ zone: chevron });
        this.renderOverlay();
        return;
      }
      const card = this.cardAt(p);
      if (card) {
        this.zonePress = card.zoneId;
        this.cardPress = { inside: e.altKey };
        this.setSelection(null);
        this.marquee = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
        this.overlay.setPointerCapture(e.pointerId);
        this.fireSelect();
        this.renderOverlay();
        return;
      }
    }

    // Ctrl/Cmd+click follows an element's hyperlink (`href`) — the editor's
    // equivalent of the clickable <a> the renderer emits in exports/viewer.
    if (
      this.tool === 'select' &&
      (e.ctrlKey || e.metaKey) &&
      !e.shiftKey &&
      e.button === 0 &&
      this.onOpenHref
    ) {
      const hitId = this.nodeAt(p);
      const linkId = hitId ? null : this.linkAt(p);
      const el = hitId
        ? this.page.nodes.find((n) => n.id === hitId)
        : this.page.links.find((l) => l.id === linkId);
      const href =
        el && typeof (el as { href?: unknown }).href === 'string'
          ? ((el as { href: string }).href ?? '').trim()
          : '';
      // http(s) opens a tab; `#page=<id>` switches to that page (the shell
      // decides — see setOpenHrefHandler).
      if (isFollowableHref(href)) {
        this.onOpenHref(href);
        return;
      }
    }

    // Shift, Ctrl and Cmd all extend / toggle the selection. (A Ctrl/Cmd
    // click on an element with a followable href was handled above.)
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;

    // Grabbing an end handle of the selected link starts re-attaching that
    // end: drop it on another node/anchor to move the link there.
    if (this.tool === 'select' && this.linkSel && !e.shiftKey) {
      const end = this.endpointHit(p);
      if (end) {
        this.endDrag = {
          lid: this.linkSel,
          end,
          start: p,
          cursor: p,
          moved: false,
        };
        this.overlay.setPointerCapture(e.pointerId);
        return;
      }
    }

    // Editing waypoints on the selected link takes priority over other hits.
    if (this.tool === 'select' && this.linkSel && this.tryWaypointGrab(p)) {
      this.overlay.setPointerCapture(e.pointerId);
      this.renderOverlay();
      return;
    }

    // An edge or corner of the selected zone resizes it.
    if (this.tool === 'select' && !additive) {
      const edge = this.zoneEdgeAt(p);
      if (edge) {
        const zone = this.getSelectedZone()!;
        this.zoneResize = {
          id: zone.id,
          edge,
          box: this.zoneRect(zone)!,
          padding: zonePadding(zone),
          start: p,
          moved: false,
        };
        this.overlay.setPointerCapture(e.pointerId);
        return;
      }
    }

    // A corner handle of the selected node resizes it. Shift, which keeps the
    // proportions, may be down already; over another node it adds that one.
    if (
      this.tool === 'select' &&
      (!additive || (e.shiftKey && !this.nodeAt(p)))
    ) {
      const handle = this.resizeHandleAt(p);
      if (handle) {
        const box = resizeBox(handle.node);
        const corner = cornerOf(box, handle.corner);
        this.resize = {
          id: handle.node.id,
          spec: handle.spec,
          corner: handle.corner,
          box,
          grab: { x: p.x - corner.x, y: p.y - corner.y },
          start: p,
          moved: false,
        };
        this.overlay.setPointerCapture(e.pointerId);
        return;
      }
    }

    // Grabbing a link label (centre or endpoint/port) repositions it. Checked
    // before nodes so a label resting over a node body is still draggable.
    if (this.tool === 'select' && !this.spaceHeld && !e.shiftKey) {
      const lab = this.hitLabel(p);
      if (lab?.pill && !additive) {
        this.setSelection({ links: [lab.lid] });
        this.overlay.setPointerCapture(e.pointerId);
        this.fireSelect();
        this.renderOverlay();
        return;
      }
      if (lab && !lab.pill) {
        const link = this.page.links.find((l) => l.id === lab.lid);
        if (link && !link.locked) {
          const off =
            (link[labelOffsetKey(lab.which)] as
              | { x?: number; y?: number }
              | undefined) ?? {};
          // Capture rendered label centres now (for the drag guides): the
          // grabbed label's "home" and its neighbours to align against.
          const centers = this.labelCenters();
          const self = centers.find(
            (c) => c.lid === lab.lid && c.which === lab.which,
          );
          this.labelDrag = {
            lid: lab.lid,
            which: lab.which,
            ox: off.x ?? 0,
            oy: off.y ?? 0,
            startX: p.x,
            startY: p.y,
            moved: false,
            basePos: self ? { x: self.x, y: self.y } : null,
            others: centers
              .filter((c) => c !== self)
              .map((c) => ({ x: c.x, y: c.y })),
          };
          // Select the link so the inspector + label tools reflect it.
          this.setSelection({ links: [lab.lid] });
          this.overlay.setPointerCapture(e.pointerId);
          this.fireSelect();
          this.renderOverlay();
          return;
        }
      }
    }

    const hit = this.nodeAt(p);

    // Select tool: pressing a connection dot (the handles shown when hovering a
    // node) drags out a link — no tool switch needed. Dot beats node-body so you
    // can link from the edge without moving the node. A quick-connect chevron
    // starts the same drag; released without moving it creates + connects a
    // node in that direction instead (see finishUp). A node caption beats
    // both (see connectAffordanceAt).
    if (this.tool === 'select' && !this.spaceHeld && !e.shiftKey) {
      const grab = this.connectAffordanceAt(p);
      if (grab) {
        // The link starts from this node: it becomes the selection, unless
        // it is already part of a node selection.
        if (!this.sel.has(grab.id)) this.setSelection({ nodes: [grab.id] });
        this.dragLink = {
          from: grab.id,
          start: p,
          cursor: p,
          moved: false,
          ...(grab.dir ? { dir: grab.dir } : {}),
        };
        this.overlay.setPointerCapture(e.pointerId);
        this.renderOverlay();
        return;
      }
    }

    // Link tool: click source, then target, or drag from one to the other
    // (see endGesture). Endpoints may be a node or an anchor (anchors exist
    // precisely to be link endpoints).
    if (this.tool === 'link') {
      const endpoint =
        hit ?? hitTestAnchor(this.hitPage(), p.x, p.y, this.anchorHitPad());
      if (endpoint) {
        if (this.linkStart === null) {
          this.linkStart = endpoint;
          this.linkCursor = p;
          this.linkPress = { x: e.clientX, y: e.clientY };
        } else if (endpoint !== this.linkStart) {
          this.createLink(this.linkStart, endpoint);
          this.linkStart = null;
          this.linkCursor = null;
        } else this.linkPress = { x: e.clientX, y: e.clientY };
      } else {
        this.linkStart = null; // click on empty cancels
      }
      this.overlay.setPointerCapture(e.pointerId);
      this.renderOverlay();
      return;
    }

    if (hit) {
      if (additive) {
        // Toggle the node in the selection; links in it stay.
        const nodes = new Set(this.sel);
        if (!nodes.delete(hit)) nodes.add(hit);
        this.setSelection({
          nodes,
          anchors: this.selAnchors,
          links: this.selectedLinkIds(),
        });
      } else if (!this.sel.has(hit)) {
        // Plain click on a fresh node replaces the whole selection.
        this.setSelection({ nodes: [hit] });
      }
      // Begin drag of the current selection (locked nodes don't move).
      if (this.sel.has(hit)) this.beginGroupDrag(hit, p);
    } else {
      // No node — try an anchor, then a link, else start a marquee.
      const anchorHit = hitTestAnchor(
        this.hitPage(),
        p.x,
        p.y,
        this.anchorHitPad(),
      );
      if (anchorHit) {
        if (additive) {
          const anchors = new Set(this.selAnchors);
          if (!anchors.delete(anchorHit)) anchors.add(anchorHit);
          this.setSelection({
            nodes: this.sel,
            anchors,
            links: this.selectedLinkIds(),
          });
        } else if (!this.selAnchors.has(anchorHit)) {
          // Plain click on a fresh anchor replaces the whole selection.
          this.setSelection({ anchors: [anchorHit] });
        }
        if (this.selAnchors.has(anchorHit)) this.beginGroupDrag(anchorHit, p);
        this.fireSelect();
        this.overlay.setPointerCapture(e.pointerId);
        this.renderOverlay();
        return;
      }
      const link = this.linkAt(p);
      if (link) {
        const links = this.selectedLinkIds();
        if (
          additive &&
          links.length + this.sel.size + this.selAnchors.size > 0
        ) {
          // Toggle the link in the selection; the nodes, anchors and other
          // links in it stay. Dropping the primary link of a selection of
          // links promotes the next one.
          this.setSelection({
            nodes: this.sel,
            anchors: this.selAnchors,
            links: links.includes(link)
              ? links.filter((id) => id !== link)
              : [...links, link],
          });
        } else {
          this.setSelection({ links: [link] });
          this.grabLinkBody(link, p);
        }
        this.fireSelect();
        this.overlay.setPointerCapture(e.pointerId);
        this.renderOverlay();
        return;
      }
      // A merged line stands for links that are behind a collapsed zone: a
      // click on it opens the zone it comes from, both when it joins two.
      // It is not a link of the page, so there is nothing to select.
      const line = additive ? null : this.mergedLineAt(p);
      if (line) {
        this.setSelection(null);
        this.setZonesCollapsed(line.zoneIds, false);
        this.fireSelect();
        this.renderOverlay();
        return;
      }
      // No node/anchor/link. Zones are always the bottom layer: a press on a
      // zone's empty space selects the zone when it is released in place (see
      // finishUp) and moves it when it is dragged (see dragZone). With Shift
      // it starts a marquee like bare canvas does, so nodes inside a zone can
      // be rubber-banded.
      this.zonePress = additive ? null : this.zoneAt(p);
      // An additive marquee extends the node + anchor selection (and keeps the
      // links in it); a plain one starts from nothing. Either way a selection
      // of links alone, or of a zone, ends here.
      this.setSelection(
        additive
          ? {
              nodes: this.sel,
              anchors: this.selAnchors,
              links: this.selBlockLinks,
            }
          : null,
      );
      this.marquee = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    }
    this.overlay.setPointerCapture(e.pointerId);
    this.fireSelect();
    this.renderOverlay();
  }

  /**
   * Every selected link id, whether on their own (the primary first, then the
   * rest) or together with nodes and anchors.
   */
  selectedLinkIds(): string[] {
    return this._linkSel === null
      ? [...this.selBlockLinks]
      : [this._linkSel, ...this.linkSelExtra];
  }

  private onMove(e: PointerEvent): void {
    if (e.pointerType === 'touch' && this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch) {
        this.applyPinch();
        return;
      }
    }
    // A held-button gesture with no button down: the release happened where
    // the page could not see it. Settle the gesture where it stands and
    // treat this move as the hover it is.
    if (e.buttons === 0 && this.gestureActive()) this.settleGesture();
    if (this.pan) {
      const rect = this.overlay.getBoundingClientRect();
      const dx =
        ((e.clientX - this.pan.startClientX) / rect.width) * this.view.w;
      const dy =
        ((e.clientY - this.pan.startClientY) / rect.height) * this.view.h;
      this.view.x -= dx;
      this.view.y -= dy;
      this.pan.startClientX = e.clientX;
      this.pan.startClientY = e.clientY;
      this.applyView();
      return;
    }
    if (this.tool === 'link' && this.linkStart) {
      this.linkCursor = clientToUser(this.overlay, e.clientX, e.clientY);
      this.renderOverlay();
      return;
    }
    if (this.labelDrag) {
      const pp = clientToUser(this.overlay, e.clientX, e.clientY);
      const ld = this.labelDrag;
      const link = this.page.links.find((l) => l.id === ld.lid);
      if (link) {
        if (!ld.moved) {
          this.snapshotForGesture();
          ld.moved = true;
        }
        let nx = Math.round(ld.ox + (pp.x - ld.startX));
        let ny = Math.round(ld.oy + (pp.y - ld.startY));
        const SNAP = 6;
        // Centering assist: snap each axis back to the default position (offset
        // 0) when close, so a label is easy to re-centre or square on the wire.
        if (Math.abs(nx) <= SNAP) nx = 0;
        if (Math.abs(ny) <= SNAP) ny = 0;
        this.labelGuides = [];
        if (ld.basePos) {
          // The label's home (offset 0) in doc coords.
          const defX = ld.basePos.x - ld.ox;
          const defY = ld.basePos.y - ld.oy;
          // Alignment snap: line the label's centre up with a neighbour's on
          // either axis (so port labels can sit at matching offsets).
          for (const o of ld.others) {
            if (nx !== 0 && Math.abs(defX + nx - o.x) <= SNAP) {
              nx = Math.round(o.x - defX);
              this.labelGuides.push({
                kind: 'align',
                x1: o.x,
                y1: Math.min(defY + ny, o.y) - 18,
                x2: o.x,
                y2: Math.max(defY + ny, o.y) + 18,
              });
            }
            if (ny !== 0 && Math.abs(defY + ny - o.y) <= SNAP) {
              ny = Math.round(o.y - defY);
              this.labelGuides.push({
                kind: 'align',
                x1: Math.min(defX + nx, o.x) - 18,
                y1: o.y,
                x2: Math.max(defX + nx, o.x) + 18,
                y2: o.y,
              });
            }
          }
          // Tether from the label's home to where it is now.
          if (nx !== 0 || ny !== 0)
            this.labelGuides.push({
              kind: 'tether',
              x1: defX,
              y1: defY,
              x2: defX + nx,
              y2: defY + ny,
            });
        }
        const key = labelOffsetKey(ld.which);
        if (nx === 0 && ny === 0) delete link[key];
        else link[key] = { x: nx, y: ny };
        this.scheduleArt();
        this.renderOverlay();
      }
      return;
    }
    if (this.resize) {
      this.applyResize(e);
      return;
    }
    if (this.zoneResize) {
      this.applyZoneResize(e);
      return;
    }
    if (this.endDrag) {
      const pp = clientToUser(this.overlay, e.clientX, e.clientY);
      this.endDrag.cursor = pp;
      if (dist(pp, this.endDrag.start) > this.nodeEdgeBand())
        this.endDrag.moved = true;
      if (this.endDrag.moved)
        this.overlay.style.cursor = this.endDropTarget(pp)
          ? 'crosshair'
          : 'grabbing';
      this.renderOverlay();
      return;
    }
    if (this.dragLink) {
      const pp = clientToUser(this.overlay, e.clientX, e.clientY);
      this.dragLink.cursor = pp;
      if (dist(pp, this.dragLink.start) > this.nodeEdgeBand())
        this.dragLink.moved = true;
      this.renderOverlay();
      return;
    }
    if (this.wpDrag) {
      const pp = clientToUser(this.overlay, e.clientX, e.clientY);
      const wd = this.wpDrag;
      const link = this.page.links.find((l) => l.id === this.linkSel);
      if (!link) return;
      if (!wd.moved) {
        // Still a click until the pointer has travelled: a press on a handle
        // (or the presses of a double-click) must not bend or snap anything.
        if (wd.start && dist(pp, wd.start) <= this.dragSlop()) return;
        if (!wd.insert && !link.waypoints?.[wd.index]) return;
        this.snapshotForGesture();
        wd.moved = true;
        if (wd.insert) {
          const wps = link.waypoints ? [...link.waypoints] : [];
          wps.splice(wd.index, 0, {
            x: Math.round(wd.insert.x),
            y: Math.round(wd.insert.y),
          });
          link.waypoints = wps;
        }
      }
      const wp = link.waypoints?.[wd.index];
      if (wp) {
        wp.x = this.snapVal(pp.x);
        wp.y = this.snapVal(pp.y);
        // Re-route the wire under the cursor (coalesced per frame).
        this.scheduleArt();
        this.renderOverlay();
      }
      return;
    }
    // Idle hover: show connection dots on the node under the cursor, and a
    // crosshair when poised over a dot (drag it out to draw a link).
    if (!this.drag && !this.marquee) {
      if (
        this.tool === 'select' &&
        !this.spaceHeld &&
        !this.handTool &&
        e.buttons === 0
      ) {
        const hp = clientToUser(this.overlay, e.clientX, e.clientY);
        const over = this.hoverNodeAt(hp);
        const badge = this.hitTestBadge(hp);
        if (over !== this.hoverNode) {
          this.hoverNode = over;
          this.hoverBadge = badge;
          this.renderOverlay();
        } else if (badge !== this.hoverBadge) {
          this.hoverBadge = badge;
          this.syncHoverTitle();
        }
        const edge = this.zoneEdgeAt(hp);
        if (edge) {
          this.overlay.style.cursor = zoneEdgeCursor(edge);
          return;
        }
        // What a click opens or closes: a chevron, a card, a merged line.
        if (
          this.zoneChevronAt(hp) ||
          this.cardAt(hp) ||
          (!over && !this.linkAt(hp) && this.mergedLineAt(hp))
        ) {
          this.overlay.style.cursor = 'pointer';
          return;
        }
        const handle = this.resizeHandleAt(hp);
        const grab = handle ? null : this.connectAffordanceAt(hp);
        this.overlay.style.cursor = handle
          ? handle.corner === 'nw' || handle.corner === 'se'
            ? 'nwse-resize'
            : 'nesw-resize'
          : !grab
            ? ''
            : grab.dir
              ? 'copy'
              : 'crosshair';
      }
      return;
    }
    const p = clientToUser(this.overlay, e.clientX, e.clientY);
    if (this.marquee) {
      this.marquee.x1 = p.x;
      this.marquee.y1 = p.y;
      // The move that makes it a drag of the zone also moves the zone (below).
      if (this.zonePress) this.dragZone(this.zonePress);
    }
    if (this.drag) {
      const rawX = p.x - this.drag.startX;
      const rawY = p.y - this.drag.startY;
      const wasMoved = this.drag.moved;
      if (Math.abs(rawX) > 1 || Math.abs(rawY) > 1) this.drag.moved = true;
      // Snapshot once, when the drag first commits to moving.
      if (!wasMoved && this.drag.moved) this.snapshotForGesture();
      const snap = this.computeSnap(this.drag, rawX, rawY);
      this.drag.dx = snap.dx;
      this.drag.dy = snap.dy;
      this.guides = this.drag.moved ? snap.guides : [];
      if (this.drag.moved) {
        // Move live so connected links re-route under the cursor (coalesced
        // per frame); selection rings + guides ride along on the overlay.
        this.applyDrag();
        this.scheduleArt();
      }
    }
    this.renderOverlay();
  }

  /**
   * A press inside a zone that has become a drag moves the zone with all it
   * holds, zones inside it included. (With Shift the press never was the
   * zone's: it draws a marquee.) A zone with nothing to move, because its
   * nodes are locked, leaves the marquee.
   */
  private dragZone(id: string): void {
    const m = this.marquee!;
    const from = { x: m.x0, y: m.y0 };
    if (dist(from, { x: m.x1, y: m.y1 }) <= this.dragSlop()) return;
    this.zonePress = null;
    this.cardPress = null;
    const members = zoneMemberIds(this.page, id);
    this.beginGroupDrag(null, from, { nodes: members, anchors: members });
    if (!this.drag) return;
    this.marquee = null;
    this.setSelection({ zone: id });
  }

  private onUp(e: PointerEvent): void {
    // Touch: a finger lifted. While pinching, never fall through to click /
    // gesture handling — the pinch either continues (a finger remains) or ends.
    if (e.pointerType === 'touch') {
      this.touches.delete(e.pointerId);
      if (this.pinch) {
        if (this.touches.size < 2) this.pinch = null;
        return;
      }
    }
    // The release of a button that started nothing (a right-click) ends
    // nothing either, and is no part of a double-click.
    if (e.button !== 0 && !this.gestureActive()) {
      this.lastClick.t = 0;
      return;
    }
    // Detect a double-click from two stationary pointerups. Chrome suppresses
    // the native click/dblclick pair whenever the pointerdown target left the
    // DOM mid-gesture — which happens constantly here because renderOverlay()
    // rebuilds the overlay's children on selection changes. So the editor
    // synthesizes its own double-click; the native dblclick handler stays as
    // a fallback and is de-duplicated via `synthDblAt`.
    const synthDbl = this.detectSynthDblClick(e);
    this.finishUp(e);
    if (synthDbl) {
      this.synthDblAt = Date.now();
      this.handleDoubleClick(e.clientX, e.clientY);
    }
  }

  /** Last stationary pointerup (for synthesized double-click detection). */
  private lastClick = { t: 0, x: 0, y: 0 };
  /** When a synthesized double-click last ran (guards the native handler). */
  private synthDblAt = 0;

  /** True when this pointerup is the second stationary click of a double. */
  private detectSynthDblClick(e: PointerEvent): boolean {
    const m = this.marquee;
    // A dot/chevron press is a link gesture, never a click — it must not seed
    // or complete a double-click (a chevron click already creates a node).
    const gestureMoved =
      this.pan !== null ||
      this.dragLink !== null ||
      !!this.endDrag?.moved ||
      !!this.labelDrag?.moved ||
      !!this.wpDrag?.moved ||
      !!this.drag?.moved ||
      (m !== null && (Math.abs(m.x1 - m.x0) > 2 || Math.abs(m.y1 - m.y0) > 2));
    if (gestureMoved || this.tool !== 'select' || e.button !== 0) {
      this.lastClick.t = 0;
      return false;
    }
    const now = Date.now();
    const isDouble =
      now - this.lastClick.t < 450 &&
      Math.hypot(e.clientX - this.lastClick.x, e.clientY - this.lastClick.y) <=
        6;
    if (isDouble) {
      this.lastClick.t = 0; // a triple-click doesn't chain another double
      return true;
    }
    this.lastClick = { t: now, x: e.clientX, y: e.clientY };
    return false;
  }

  private finishUp(e: PointerEvent): void {
    // Forget the gesture's pointer first: releasing the capture ourselves
    // must not be mistaken for losing it.
    this.gesturePointer = null;
    this.overlay.releasePointerCapture(e.pointerId);
    this.endGesture({ x: e.clientX, y: e.clientY });
  }

  /** True while a pointer gesture is in flight (a press not yet released). */
  private gestureActive(): boolean {
    return !!(
      this.pan ||
      this.drag ||
      this.resize ||
      this.zoneResize ||
      this.marquee ||
      this.wpDrag ||
      this.labelDrag ||
      this.dragLink ||
      this.endDrag
    );
  }

  /**
   * `snapshot()` for the first change a gesture makes, remembering how to
   * take it back (see `cancelGesture`).
   */
  private snapshotForGesture(): void {
    const redo = this.redoStack;
    this.gestureUndo = { entry: this.snapshot(), redo };
  }

  /** Let go of the pointer capture the gesture in flight holds, if any. */
  private releaseGesturePointer(): void {
    const id = this.gesturePointer;
    this.gesturePointer = null;
    if (id === null) return;
    try {
      this.overlay.releasePointerCapture(id);
    } catch {
      // The pointer is already gone (that is why we are here).
    }
  }

  /**
   * End a gesture whose release never reached the page: keep what it has
   * done so far (a moved node stays where it was dragged, a rubber band
   * selects what it held) and drop what needed a release point (a link
   * being drawn or re-attached connects to nothing).
   */
  private settleGesture(): void {
    if (!this.gestureActive()) return;
    this.releaseGesturePointer();
    this.endGesture(null);
  }

  /**
   * Abort the gesture in flight and put back whatever it changed: a dragged
   * node, bend or label returns to where it was and the undo step the drag
   * had pushed is taken off again, with the redo stack it had displaced. The
   * selection stays. Returns false when no gesture was in flight.
   */
  cancelGesture(): boolean {
    if (!this.gestureActive()) return false;
    this.releaseGesturePointer();
    this.abortGesture();
    return true;
  }

  /** The work of `cancelGesture`, leaving the pointer capture as it is. */
  private abortGesture(): void {
    this.gesturePointer = null;
    this.linkPress = null;
    const undo = this.gestureUndo;
    this.gestureUndo = null;
    this.pan = null;
    this.drag = null;
    this.resize = null;
    this.zoneResize = null;
    this.marquee = null;
    this.zonePress = null;
    this.cardPress = null;
    this.wpDrag = null;
    this.labelDrag = null;
    this.dragLink = null;
    this.endDrag = null;
    this.guides = [];
    this.labelGuides = [];
    this.overlay.style.cursor = this.handCursor();
    // Only if the gesture's own entry is still the newest: anything pushed
    // on top of it since is not ours to remove.
    if (undo && this.undoStack[this.undoStack.length - 1] === undo.entry) {
      this.undoStack.pop();
      this.redoStack = undo.redo;
      this.restore(undo.entry);
      this.renderArt();
    }
    this.renderOverlay();
    this.fireSelect();
  }

  /**
   * Finish the gesture in flight. `at` is where the pointer was released, in
   * client coordinates; null when there was no release to speak of (see
   * `settleGesture`), in which case nothing that depends on a release point
   * happens.
   */
  private endGesture(at: { x: number; y: number } | null): void {
    const press = this.linkPress;
    this.linkPress = null;
    if (press && at) this.endLinkPress(press, at);
    this.gestureUndo = null;
    if (this.pan) {
      this.pan = null;
      // Back to the hand cursor if Space is still held / Hand tool is on.
      this.overlay.style.cursor = this.handCursor();
      return;
    }
    if (this.labelDrag) {
      const moved = this.labelDrag.moved;
      const ld = this.labelDrag;
      this.labelDrag = null;
      this.labelGuides = [];
      if (moved) {
        const link = this.page.links.find((l) => l.id === ld.lid);
        const key = labelOffsetKey(ld.which);
        if (link)
          this.emitPatch(
            'links',
            link.id,
            link[key] === undefined
              ? { unset: [key] }
              : { set: { [key]: structuredClone(link[key]) } },
          );
        this.renderArt();
        this.onChange();
      }
      this.renderOverlay();
      return;
    }
    if (this.zoneResize) {
      const zr = this.zoneResize;
      this.zoneResize = null;
      this.overlay.style.cursor = '';
      const zone = this.page.zones.find((z) => z.id === zr.id);
      if (zr.moved && zone) {
        const rec = zone as unknown as Record<string, unknown>;
        this.emitPatch('zones', zone.id, {
          set: Object.fromEntries(
            zoneSides(zr.edge).map((side) => [side, rec[side]]),
          ),
        });
        this.renderArt();
        this.onChange();
        this.fireZoneSelect();
      }
      this.renderOverlay();
      return;
    }
    if (this.resize) {
      const rs = this.resize;
      this.resize = null;
      this.overlay.style.cursor = '';
      const node = this.page.nodes.find((n) => n.id === rs.id);
      if (rs.moved && node) {
        const rec = node as unknown as Record<string, unknown>;
        this.emitPatch('nodes', node.id, {
          set: Object.fromEntries(
            ['x', 'y', ...rs.spec.keys].map((key) => [key, rec[key]]),
          ),
        });
        this.renderArt();
        this.onChange();
        // The inspector shows the new position and size.
        this.fireSelect();
      }
      this.renderOverlay();
      return;
    }
    if (this.wpDrag) {
      if (this.wpDrag.moved) {
        const link = this.page.links.find((l) => l.id === this.linkSel);
        const wp = link?.waypoints?.[this.wpDrag.index];
        if (wp) {
          wp.x = Math.round(wp.x);
          wp.y = Math.round(wp.y);
        }
        if (link?.waypoints)
          this.emitPatch('links', link.id, {
            set: { waypoints: structuredClone(link.waypoints) },
          });
        this.renderArt();
        this.onChange();
        // The link gained or moved a bend: let the shell refresh what it
        // shows about it (bend count, "straighten").
        this.fireLinkSelect();
      }
      this.wpDrag = null;
      this.renderOverlay();
      return;
    }
    if (this.endDrag) {
      const ed = this.endDrag;
      this.endDrag = null;
      this.overlay.style.cursor = '';
      if (!at) {
        // No release point: the end goes back where it was.
      } else if (ed.moved) {
        const pp = clientToUser(this.overlay, at.x, at.y);
        const target = this.endDropTarget(pp, ed);
        if (target) this.reconnectLink(ed.lid, ed.end, target);
      } else {
        // A click (no drag) on a handle that overlaps a node — likely when
        // zoomed far out — means "select that node", as it would unselected.
        const pp = clientToUser(this.overlay, at.x, at.y);
        const node = this.nodeAt(pp);
        if (node) this.setSelection({ nodes: [node] });
      }
      // Released over nothing: the link stays as it was.
      this.renderOverlay();
      return;
    }
    if (this.dragLink) {
      const dl = this.dragLink;
      this.dragLink = null;
      if (!at) {
        // No release point: nothing to connect to, and no chevron "click".
      } else if (dl.moved) {
        // Released over a node or anchor → connect. Over empty space → offer
        // the create-and-connect picker (draw.io-style) when the shell
        // registered one; otherwise cancel as before.
        const pp = clientToUser(this.overlay, at.x, at.y);
        const target =
          this.nodeAt(pp) ??
          hitTestAnchor(this.hitPage(), pp.x, pp.y, this.anchorHitPad());
        if (target && target !== dl.from) this.createLink(dl.from, target);
        else if (!target && this.cardAt(pp)) {
          // A card takes no link: what is inside is connected from the
          // expanded view.
        } else if (!target && this.onConnectEmpty) {
          this.onConnectEmpty({
            from: dl.from,
            clientX: at.x,
            clientY: at.y,
            pageX: pp.x,
            pageY: pp.y,
          });
        }
      } else if (dl.dir) {
        // A chevron click (no drag): create + connect the next node that way.
        this.quickConnect(dl.from, dl.dir);
      }
      // A plain dot press that never moved leaves the node selected.
      this.renderOverlay();
      return;
    }
    if (this.drag) {
      if (this.drag.moved) {
        // Positions were applied live during the drag; snapshot was taken on
        // the first move. Settle to integer coordinates and commit.
        this.applyDrag(true);
        // Emit one move (element.patch x/y) per element the drag repositioned.
        for (const id of this.drag.base.keys()) {
          if (this.drag.anchors.has(id)) {
            const a = this.page.anchors.find((m) => m.id === id);
            if (a) this.emitPatch('anchors', a.id, { set: { x: a.x, y: a.y } });
          } else {
            const n = this.page.nodes.find((m) => m.id === id);
            if (n) this.emitPatch('nodes', n.id, { set: { x: n.x, y: n.y } });
          }
        }
        for (const id of this.drag.bends.keys()) {
          const l = this.page.links.find((m) => m.id === id);
          if (l?.waypoints)
            this.emitPatch('links', l.id, {
              set: { waypoints: structuredClone(l.waypoints) },
            });
        }
        this.guides = [];
        this.renderArt();
        this.onChange();
      }
      this.drag = null;
    } else if (this.marquee) {
      const { x0, y0, x1, y1 } = this.marquee;
      const zonePress = this.zonePress;
      const cardPress = this.cardPress;
      this.zonePress = null;
      this.cardPress = null;
      if (Math.abs(x1 - x0) <= 2 && Math.abs(y1 - y0) <= 2 && zonePress) {
        // A plain click on a zone's empty space selects the zone (a click
        // needs its release: a press that lost it selects nothing). On a
        // collapsed zone's card it also expands it.
        if (at) {
          this.setSelection({ zone: zonePress });
          if (cardPress) this.openCard(zonePress, cardPress.inside);
        }
      } else if (Math.abs(x1 - x0) > 2 || Math.abs(y1 - y0) > 2) {
        // The rubber band adds what it holds to the node + anchor selection
        // the press left in place (empty unless the press was additive).
        const nodes = new Set(this.sel);
        // Only what is drawn: a node on a hidden layer inside the rect is
        // not part of what the user rubber-banded.
        for (const id of nodesInRect(this.hitPage(), x0, y0, x1, y1))
          nodes.add(id);
        // Anchors whose point falls in the rect join the selection too.
        const anchors = new Set(this.selAnchors);
        const xa = Math.min(x0, x1),
          xb = Math.max(x0, x1),
          ya = Math.min(y0, y1),
          yb = Math.max(y0, y1);
        for (const a of this.hitPage().anchors)
          if (a.x >= xa && a.x <= xb && a.y >= ya && a.y <= yb)
            anchors.add(a.id);
        this.setSelection({ nodes, anchors, links: this.selBlockLinks });
      }
      this.marquee = null;
    }
    this.fireSelect();
    this.renderOverlay();
  }

  /* ── view toggles ─────────────────────────────────────────────── */

  toggleGrid(): void {
    this.gridVisible = !this.gridVisible;
    this.renderOverlay();
  }
  toggleSnap(): void {
    this.snap = !this.snap;
  }
  /** Everything selected: nodes, anchors and links (gates arrow-nudge). */
  selectionCount(): number {
    return this.sel.size + this.selAnchors.size + this.selectedLinkIds().length;
  }
}

function parseViewBox(vb: string): {
  x: number;
  y: number;
  w: number;
  h: number;
} {
  const [x, y, w, h] = vb.split(/\s+/).map(Number);
  return { x: x || 0, y: y || 0, w: w || 1050, h: h || 700 };
}

function parseVB(vb: string): [number, number, number, number] {
  const [x, y, w, h] = vb.split(/\s+/).map(Number);
  return [x || 0, y || 0, w || 1050, h || 700];
}

/** Build a spacing guide (line + ticks + gap label) for 3 evenly-spaced points. */
function spacingGuide(
  axis: 'h' | 'v',
  pts: { x: number; y: number }[],
  gap: number,
  vb: [number, number, number, number],
): Guide {
  const label = `${Math.round(gap)}px`;
  if (axis === 'h') {
    const xs = pts.map((p) => p.x);
    const avgY = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const gy = avgY - 42 < vb[1] + 12 ? avgY + 42 : avgY - 42;
    return {
      kind: 'spacing',
      x1: Math.min(...xs),
      y1: gy,
      x2: Math.max(...xs),
      y2: gy,
      ticks: pts.map((p) => ({ x: p.x, y: gy })),
      label,
      labelX: (Math.min(...xs) + Math.max(...xs)) / 2,
      labelY: gy - 7,
    };
  }
  const ys = pts.map((p) => p.y);
  const avgX = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const gx = avgX - 42 < vb[0] + 12 ? avgX + 42 : avgX - 42;
  return {
    kind: 'spacing',
    x1: gx,
    y1: Math.min(...ys),
    x2: gx,
    y2: Math.max(...ys),
    ticks: pts.map((p) => ({ x: gx, y: p.y })),
    label,
    labelX: gx,
    labelY: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
}

function dist(
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function midpoint(
  a: { x: number; y: number },
  b: { x: number; y: number },
): { x: number; y: number } {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Remove the leader-line pointer of every callout among `nodes` whose target
 * is not one of the `reachable` ids. A callout without a target is a plain
 * note; one with a dangling target is a validation error.
 */
function dropStrayCalloutTargets(
  nodes: NodeConfig[],
  reachable: ReadonlySet<string>,
): void {
  for (const n of nodes)
    if (
      n.type === 'callout' &&
      n.target !== undefined &&
      !(typeof n.target === 'string' && reachable.has(n.target))
    )
      delete n.target;
}

/** Drop the source identity of the `copies` whose original is on the page. */
function dropTakenSource(copies: Sourced[], onPage: readonly Sourced[]): void {
  for (const c of copies)
    if (
      onPage.some((e) => e.source && c.source && sameSource(e.source, c.source))
    )
      delete c.source;
}

/** True when two id sets hold the same ids. */
function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/** True when the point lies inside the rect (edges included). */
/** The stroke that runs furthest (by distance, not by how many points it has). */
function longestStroke(shape: LinkShape): LinkShape[number] {
  const lengthOf = (poly: LinkShape[number]): number =>
    poly.reduce((sum, q, i) => (i ? sum + dist(poly[i - 1]!, q) : 0), 0);
  return shape.reduce((a, b) => (lengthOf(b) > lengthOf(a) ? b : a));
}

function rectHolds(r: BoundsRect, p: { x: number; y: number }): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

/** A readable default label for a freshly-added node. */
function defaultLabel(type: string): string {
  // Stock types carry a friendly name ("Home Office", not "Homeoffice").
  const stock = STOCK_NODE_LABELS[type];
  if (stock) return stock;
  if (isBuiltinNodeType(type)) return builtinNodeLabel(type);
  const t = type;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * The label a rendered `<text>` stands for: a word-wrapped wire label (link /
 * flow / marker pill, see render/wire-labels) is split into `<tspan>`s and
 * carries the full text in `data-tds-label`; a one-line label is its content.
 */
function labelTextOf(t: SVGTextElement): string {
  return t.getAttribute('data-tds-label') ?? t.textContent ?? '';
}

/** The LinkConfig field holding a given label's drag offset. */
function labelOffsetKey(
  which: 'centre' | 'from' | 'to',
): 'labelOffset' | 'fromLabelOffset' | 'toLabelOffset' {
  return which === 'from'
    ? 'fromLabelOffset'
    : which === 'to'
      ? 'toLabelOffset'
      : 'labelOffset';
}

/** Everything mutable on a Page — the page-level history unit (id is identity). */
type PageSnapshot = Omit<Page, 'id'>;

/**
 * Plain serializable view of a page for history. The mapped type makes every
 * `PageSnapshot` key REQUIRED in the literal, so adding a field to `Page`
 * without serializing it here is a compile error — an omitted field would make
 * undo silently drop it (#205). Optional fields are kept even when undefined
 * so `Object.keys` of a serialization is always the full field list (restore
 * relies on this; JSON.stringify drops the undefined ones afterwards).
 */
function serialize(page: Page): PageSnapshot {
  const snap: { [K in keyof Required<PageSnapshot>]: PageSnapshot[K] } = {
    name: page.name,
    viewBox: page.viewBox,
    duration: page.duration,
    transition: page.transition,
    caption: page.caption,
    emphasis: page.emphasis,
    lineJumps: page.lineJumps,
    linkAttach: page.linkAttach,
    portLabels: page.portLabels,
    view: page.view,
    panelScale: page.panelScale,
    nodes: page.nodes,
    links: page.links,
    anchors: page.anchors,
    zones: page.zones,
    flowPaths: page.flowPaths,
    policyMarkers: page.policyMarkers,
  };
  return structuredClone(snap);
}
