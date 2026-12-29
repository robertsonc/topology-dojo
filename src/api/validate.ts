/**
 * Semantic validation of a topology document — DOM-free, so it runs in the
 * browser, in Node, or behind an MCP tool. Catches the authoring errors a
 * programmatic caller must be told about: dangling link endpoints, duplicate
 * ids, unknown node types.
 *
 * `parseDoc` (persist) guarantees structural shape; this checks meaning.
 */
import { BACKDROP_NAMES, isBackdropName } from '../render/backdrops.js';
import { pageLinkHref, pageLinkTarget } from './page-link.js';
import { PANEL_SCALE_MAX, PANEL_SCALE_MIN } from '../render/wiresheet-scale.js';
import type { TopologyDocument } from '../pages/model.js';
import { flowGaps } from '../pages/flow-gaps.js';
import { isBuiltinNodeType, isLinkType } from './builtins.js';
import { isStockNodeType } from '../nodes/stock.js';
import { LAYER_KINDS } from './layers.js';
import { isValidViewBox } from './layout.js';
import {
  getAnnotationType,
  getLinkType,
  getNodeType,
  type FieldSpec,
  LINK_ATTACH_FIELD,
} from './catalog.js';
import { effectiveLinkAttach } from '../render/link-attach.js';
import { LINK_STYLE_DASHES, LINK_STYLE_WIDTH_RANGE } from './link-styles.js';
import {
  SHEET_MAX_FIELDS,
  SHEET_ORIENTATIONS,
  SHEET_SIZES,
  sheetViewBox,
} from './sheet.js';
import { nonAdjacentTierLinks, tierRank } from './tiers.js';
import { BUNDLE_KINDS } from './bundles.js';
import { hardwareShapeProblems } from './hardware.js';
import { PORT_LABEL_MODES } from '../render/port-pills.js';
import { withDocumentHitBoxes } from '../render/hit-boxes.js';

export interface Problem {
  level: 'error' | 'warning';
  message: string;
  /** Stable rule code (hardware catalog rules, e.g. "E_PORT_UNKNOWN"). */
  code?: string;
  /** Location hint, e.g. "page[1].link 'lan'". */
  where: string;
}

/**
 * The document's errors in words, each under a key that stays the same while
 * the error does. `where` gives a page's position and name, and both can
 * change without touching the error, so the key has its id instead. Errors
 * that are the same by that count up: a third layer of one id is a new one.
 */
export function documentErrors(doc: TopologyDocument): Map<string, string> {
  const errors = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const { level, where, message } of validateDocument(doc)) {
    if (level !== 'error') continue;
    const error = `${stableWhere(doc, where)} ${message}`;
    const nth = (seen.get(error) ?? 0) + 1;
    seen.set(error, nth);
    errors.set(
      `${nth} ${error}`,
      `${where.replace(/^page\[\d+\]\.?\s*/, 'page ')} ${message}`,
    );
  }
  return errors;
}

/** The errors in `doc` that are not among `known`, in words. */
export function errorsBeyond(
  known: ReadonlyMap<string, string>,
  doc: TopologyDocument,
): string[] {
  return [...documentErrors(doc)]
    .filter(([key]) => !known.has(key))
    .map(([, words]) => words);
}

/** `where` with the id of a page, layer, style … for its position and name. */
function stableWhere(doc: TopologyDocument, where: string): string {
  const at = /^(\w+)\[(\d+)\]/.exec(where);
  if (!at) return where;
  const list = at[1] === 'page' ? 'pages' : at[1]!;
  const item = (
    doc as unknown as Record<
      string,
      { id?: string; typeName?: string; name?: string }[] | undefined
    >
  )[list]?.[Number(at[2])];
  const rest = where.slice(at[0].length);
  const name = ` "${item?.name}"`;
  return `${list} ${JSON.stringify(item?.id ?? item?.typeName ?? '')}${
    rest.startsWith(name) ? rest.slice(name.length) : rest
  }`;
}

export function validateDocument(doc: TopologyDocument): Problem[] {
  return withDocumentHitBoxes(doc.customNodes, () =>
    validateDocumentUnscoped(doc),
  );
}

function validateDocumentUnscoped(doc: TopologyDocument): Problem[] {
  const problems: Problem[] = [];
  const err = (where: string, message: string): void => {
    problems.push({ level: 'error', message, where });
  };
  const warn = (where: string, message: string): void => {
    problems.push({ level: 'warning', message, where });
  };

  if (!doc.pages.length) err('document', 'document has no pages');
  // Page ids, for in-document page links (`href: "#page=<id>"`).
  const linkablePages = new Set(doc.pages.map((p) => p.id));

  // Custom node type names: unique, and the set of all valid node types.
  const customTypes = new Set<string>();
  doc.customNodes.forEach((spec, i) => {
    if (!spec.typeName) err(`customNodes[${i}]`, 'custom node has no typeName');
    else if (customTypes.has(spec.typeName))
      err(`customNodes[${i}]`, `duplicate custom type "${spec.typeName}"`);
    else if (isBuiltinNodeType(spec.typeName) || isStockNodeType(spec.typeName))
      err(
        `customNodes[${i}]`,
        `custom type "${spec.typeName}" reuses a built-in node type name`,
      );
    customTypes.add(spec.typeName);
  });
  const knownNodeType = (t: string): boolean =>
    isBuiltinNodeType(t) || isStockNodeType(t) || customTypes.has(t);

  // Document layers: unique non-empty ids; `kind` from the known vocabulary.
  const layerIds = new Set<string>();
  (doc.layers ?? []).forEach((l, i) => {
    const at = `layers[${i}]`;
    if (!l.id) err(at, 'layer has no id');
    else if (layerIds.has(l.id)) err(at, `duplicate layer id "${l.id}"`);
    layerIds.add(l.id);
    if (
      l.kind !== undefined &&
      !(LAYER_KINDS as readonly string[]).includes(l.kind)
    )
      warn(at, `kind "${String(l.kind)}" not in [${LAYER_KINDS.join(', ')}]`);
  });
  // Sheet frame (W6): a known size / orientation, bounded title-block
  // fields, an https logo; a sized sheet whose pages were resized by hand
  // is worth a note (the border and title block still draw to the viewBox).
  const sheet = doc.sheet;
  if (sheet) {
    if (
      sheet.size !== undefined &&
      sheet.size !== 'custom' &&
      !(sheet.size in SHEET_SIZES)
    )
      warn(
        'sheet',
        `size "${String(sheet.size)}" not in [${[...Object.keys(SHEET_SIZES), 'custom'].join(', ')}]`,
      );
    if (
      sheet.orientation !== undefined &&
      !(SHEET_ORIENTATIONS as readonly string[]).includes(sheet.orientation)
    )
      warn(
        'sheet',
        `orientation "${String(sheet.orientation)}" not in [${SHEET_ORIENTATIONS.join(', ')}]`,
      );
    const tb = sheet.titleBlock;
    if (tb) {
      if (tb.fields && tb.fields.length > SHEET_MAX_FIELDS)
        warn(
          'sheet.titleBlock',
          `${tb.fields.length} fields — only the first ${SHEET_MAX_FIELDS} are drawn`,
        );
      if (tb.logoHref !== undefined && !/^https:\/\//i.test(tb.logoHref))
        warn(
          'sheet.titleBlock',
          'logoHref must be an https:// URL — anything else is not drawn',
        );
    }
    const want = sheetViewBox(sheet.size, sheet.orientation);
    if (want)
      doc.pages.forEach((p, i) => {
        if (p.viewBox !== want)
          warn(
            `page[${i}] "${p.name}"`,
            `viewBox "${p.viewBox}" differs from the sheet size (${sheet.size} ${sheet.orientation ?? 'landscape'} = "${want}"); set_sheet resizes pages`,
          );
      });
  }
  // Bundles (W3): unique names, a known kind.
  const bundleIds = new Set<string>();
  (doc.bundles ?? []).forEach((b, i) => {
    const at = `bundles[${i}]`;
    if (!b.id) err(at, 'bundle has no id');
    else if (bundleIds.has(b.id)) err(at, `duplicate bundle id "${b.id}"`);
    bundleIds.add(b.id);
    if (
      b.kind !== undefined &&
      !(BUNDLE_KINDS as readonly string[]).includes(b.kind)
    )
      warn(at, `kind "${String(b.kind)}" not in [${BUNDLE_KINDS.join(', ')}]`);
  });
  // Tiers (W2): unique non-empty ids.
  const tierIds = new Set<string>();
  (doc.tiers ?? []).forEach((t, i) => {
    const at = `tiers[${i}]`;
    if (!t.id) err(at, 'tier has no id');
    else if (tierIds.has(t.id)) err(at, `duplicate tier id "${t.id}"`);
    tierIds.add(t.id);
  });
  const checkTier = (cfg: { tier?: unknown }, where: string): void => {
    const t = cfg.tier;
    if (t === undefined || t === '') return;
    if (tierRank(doc.tiers, t) < 0)
      warn(
        where,
        `tier "${String(t)}" is not declared in document tiers (declare it with define_tier)`,
      );
  };
  // Link styles (W1): unique ids, a colour, a sane width and dash.
  const styleIds = new Set<string>();
  (doc.linkStyles ?? []).forEach((s, i) => {
    const at = `linkStyles[${i}]`;
    if (!s.id) err(at, 'link style has no id');
    else if (styleIds.has(s.id)) err(at, `duplicate link style id "${s.id}"`);
    styleIds.add(s.id);
    if (typeof s.color !== 'string' || !s.color)
      err(at, 'link style needs a color');
    if (
      s.width !== undefined &&
      (typeof s.width !== 'number' ||
        !(
          s.width >= LINK_STYLE_WIDTH_RANGE[0] &&
          s.width <= LINK_STYLE_WIDTH_RANGE[1]
        ))
    )
      warn(
        at,
        `width ${String(s.width)} should be between ${LINK_STYLE_WIDTH_RANGE[0]} and ${LINK_STYLE_WIDTH_RANGE[1]}`,
      );
    if (
      s.dash !== undefined &&
      !(LINK_STYLE_DASHES as readonly string[]).includes(s.dash)
    )
      warn(
        at,
        `dash "${String(s.dash)}" not in [${LINK_STYLE_DASHES.join(', ')}]`,
      );
  });
  // A link's `style` must name a declared style (warning: it renders with
  // the type default colour otherwise).
  const checkStyle = (cfg: { style?: unknown }, where: string): void => {
    const st = cfg.style;
    if (st === undefined || st === '') return;
    if (typeof st !== 'string' || !styleIds.has(st))
      warn(
        where,
        `style "${String(st)}" is not declared in document linkStyles (declare it with define_link_style)`,
      );
  };
  // An element's `layer` must reference a declared layer (warning: it still
  // renders, on the base layer).
  const checkLayer = (cfg: { layer?: unknown }, where: string): void => {
    const ly = cfg.layer;
    if (ly === undefined) return;
    if (typeof ly !== 'string' || !layerIds.has(ly))
      warn(where, `layer "${String(ly)}" is not declared in document layers`);
  };
  // An element's `source` must be a well-formed external identity.
  const checkSource = (cfg: { source?: unknown }, where: string): void => {
    const s = cfg.source;
    if (s === undefined) return;
    if (typeof s !== 'object' || s === null || Array.isArray(s)) {
      err(where, 'source must be an object { system, kind, id }');
      return;
    }
    const r = s as Record<string, unknown>;
    for (const k of ['system', 'kind', 'id'])
      if (typeof r[k] !== 'string' || !r[k])
        err(where, `source.${k} must be a non-empty string`);
    if (r.fetchedAt !== undefined && typeof r.fetchedAt !== 'string')
      warn(where, 'source.fetchedAt should be an ISO 8601 string');
  };
  // Hyperlink + tooltip (nodes/links/zones). The renderer only ever emits
  // http(s) hrefs, so anything else is dead weight worth flagging — and a
  // `javascript:` URL is likely an injection attempt, worth an error.
  const checkHrefTip = (
    cfg: { href?: unknown; tooltip?: unknown },
    where: string,
  ): void => {
    const h = cfg.href;
    // A blank address is no link, and there is nothing in it to correct.
    if (h !== undefined && !(typeof h === 'string' && !h.trim())) {
      if (typeof h !== 'string') warn(where, 'href must be a string URL');
      else if (/^\s*javascript:/i.test(h))
        err(where, 'href must not use the javascript: scheme');
      else if (pageLinkTarget(h) !== null) {
        const target = pageLinkTarget(h)!;
        if (!linkablePages.has(target)) {
          // A page's number is the natural guess; say what would work.
          const meant = /^\d+$/.test(target)
            ? doc.pages[Number(target) - 1]
            : doc.pages.find((p) => p.name === target);
          warn(
            where,
            `page link "${h.slice(0, 60)}" points at no page in this document` +
              (meant
                ? ` (page "${meant.name}" is ${pageLinkHref(meant.id)})`
                : ''),
          );
        }
      } else if (!/^https?:\/\//i.test(h.trim()))
        warn(
          where,
          `href "${h.slice(0, 60)}" is not an http(s) URL — it will not render as a link`,
        );
    }
    const t = cfg.tooltip;
    if (t !== undefined) {
      if (typeof t !== 'string') warn(where, 'tooltip must be a string');
      else if (t.length > 500)
        warn(where, `tooltip is ${t.length} chars — keep it under 500`);
    }
  };

  const pageIds = new Set<string>();
  doc.pages.forEach((page, pi) => {
    const at = `page[${pi}] "${page.name}"`;
    if (pageIds.has(page.id)) err(at, `duplicate page id "${page.id}"`);
    pageIds.add(page.id);

    // A malformed viewBox (non-numeric or zero/negative extent) makes layout /
    // tidy compute NaN coordinates that silently corrupt the whole page.
    if (typeof page.viewBox !== 'string' || !isValidViewBox(page.viewBox))
      err(
        at,
        `viewBox "${String(page.viewBox)}" must be "minX minY width height" with a positive width and height`,
      );

    // Playback metadata: duration must be a positive ms count.
    if (
      page.duration !== undefined &&
      (typeof page.duration !== 'number' ||
        !Number.isFinite(page.duration) ||
        page.duration <= 0)
    )
      warn(
        at,
        `duration ${String(page.duration)} should be a positive ms count`,
      );
    if (
      page.transition !== undefined &&
      page.transition !== 'cut' &&
      page.transition !== 'fade'
    )
      warn(at, `transition "${String(page.transition)}" not in [cut, fade]`);
    if (
      page.lineJumps !== undefined &&
      page.lineJumps !== 'arc' &&
      page.lineJumps !== 'gap'
    )
      warn(at, `lineJumps "${String(page.lineJumps)}" not in [arc, gap]`);
    // Experimental link anchor box: the page-level object has the node
    // field's shape (pad ≥ 0, distribute boolean).
    checkEnums({ linkAttach: page.linkAttach }, [LINK_ATTACH_FIELD], at, warn);
    // Port pills (W4): the page mode is one of the known modes, and pills
    // without distribute stack on top of each other on a busy side.
    if (
      page.portLabels !== undefined &&
      !PORT_LABEL_MODES.includes(page.portLabels)
    )
      warn(
        at,
        `portLabels "${String(page.portLabels)}" not in [${PORT_LABEL_MODES.join(', ')}]`,
      );
    // Wire sheets (hw-catalog Phase 4).
    if (
      page.view !== undefined &&
      page.view !== 'logical' &&
      page.view !== 'wiresheet'
    )
      warn(at, `view "${String(page.view)}" not in [logical, wiresheet]`);
    if (
      page.panelScale !== undefined &&
      !(
        typeof page.panelScale === 'number' &&
        page.panelScale >= PANEL_SCALE_MIN &&
        page.panelScale <= PANEL_SCALE_MAX
      )
    )
      warn(
        at,
        `panelScale ${String(page.panelScale)} out of range [${PANEL_SCALE_MIN}, ${PANEL_SCALE_MAX}] (1:k)`,
      );
    if (page.view === 'wiresheet' && !page.nodes.some((n) => n.hw))
      warn(
        at,
        'view "wiresheet" but no node on the page is bound to hardware — it draws as a logical page (bind_hardware)',
      );
    if (page.portLabels === 'pill' && !page.linkAttach?.distribute)
      warn(
        at,
        'portLabels "pill" without linkAttach.distribute — pills on a node side land on top of each other; set linkAttach {distribute:true}',
      );

    // Element ids unique within the page; collect endpoints (nodes + anchors).
    const ids = new Set<string>();
    const endpoints = new Set<string>();
    const claim = (id: string, kind: string): void => {
      if (ids.has(id)) err(at, `duplicate ${kind} id "${id}"`);
      ids.add(id);
    };

    for (const n of page.nodes) {
      claim(n.id, 'node');
      endpoints.add(n.id);
      if (!Number.isFinite(n.x) || !Number.isFinite(n.y))
        err(
          `${at} node "${n.id}"`,
          'node x/y must be finite numbers (NaN/Infinity corrupt layout)',
        );
      if (!knownNodeType(n.type))
        err(`${at} node "${n.id}"`, `unknown node type "${n.type}"`);
      else
        checkEnums(
          n as Record<string, unknown>,
          getNodeType(n.type, doc.customNodes)?.fields,
          `${at} node "${n.id}"`,
          warn,
        );
      checkMeta(
        (n as Record<string, unknown>).meta,
        `${at} node "${n.id}"`,
        err,
        warn,
      );
      const op = (n as Record<string, unknown>).opacity;
      if (op !== undefined && (typeof op !== 'number' || op < 0 || op > 1))
        warn(
          `${at} node "${n.id}"`,
          `opacity ${String(op)} should be between 0 and 1`,
        );
      checkLayer(n, `${at} node "${n.id}"`);
      checkTier(n as { tier?: unknown }, `${at} node "${n.id}"`);
      checkSource(n, `${at} node "${n.id}"`);
      checkHrefTip(n as Record<string, unknown>, `${at} node "${n.id}"`);
      if (['cloud', 'overlayCloud', 'saas'].includes(n.type))
        for (const k of ['shapeWidth', 'shapeHeight'] as const) {
          const v = (n as Record<string, unknown>)[k];
          if (v !== undefined && (typeof v !== 'number' || !(v > 0)))
            warn(`${at} node "${n.id}"`, `${k} must be a positive number`);
        }
      // Image nodes: the source must be https or an inline data:image/*, and
      // an inline image must stay well under the workspace per-page cap.
      if (n.type === 'image') {
        const where = `${at} node "${n.id}"`;
        const src = (n as Record<string, unknown>).imageHref;
        if (src === undefined)
          warn(where, 'image node has no imageHref — it renders a placeholder');
        else if (typeof src !== 'string')
          warn(where, 'imageHref must be a string (https URL or data URI)');
        else if (
          !/^https:\/\//i.test(src.trim()) &&
          !/^data:image\/(png|jpe?g|gif|webp|svg\+xml)[;,]/i.test(src.trim())
        )
          warn(
            where,
            'imageHref must be an https:// URL or a data:image/* URI — anything else renders a placeholder',
          );
        else if (src.length > 256 * 1024)
          err(
            where,
            `inline image is ${Math.round(src.length / 1024)}KB — keep data URIs under 256KB (page size cap)`,
          );
        for (const k of ['imageW', 'imageH'] as const) {
          const v = (n as Record<string, unknown>)[k];
          if (v !== undefined && (typeof v !== 'number' || !(v > 0)))
            warn(where, `${k} must be a positive number`);
        }
      }
    }
    const anchorAt = new Map<string, string>();
    for (const a of page.anchors) {
      claim(a.id, 'anchor');
      endpoints.add(a.id);
      // Two anchors stacked at the exact same point are almost always an
      // accidental double-place — one is invariably the orphan (warned below).
      const key = `${a.x},${a.y}`;
      const prior = anchorAt.get(key);
      if (prior)
        warn(
          `${at} anchor "${a.id}"`,
          `stacked on anchor "${prior}" at the same point (${key})`,
        );
      else anchorAt.set(key, a.id);
    }
    const anchorRefs = new Set<string>();
    for (const l of page.links) {
      if (l.from) anchorRefs.add(l.from);
      if (l.to) anchorRefs.add(l.to);
    }
    for (const f of page.flowPaths ?? [])
      for (const w of f.waypoints ?? []) anchorRefs.add(w);
    for (const a of page.anchors)
      if (!anchorRefs.has(a.id))
        warn(
          `${at} anchor "${a.id}"`,
          'orphan anchor — nothing ends on it: draw a link to it (an anchor is a link end that is not on a device), or delete it',
        );
    // A callout's leader-line target must reference a present node/anchor.
    for (const n of page.nodes) {
      const cfg = n as { type?: string; target?: unknown };
      if (cfg.type !== 'callout' || cfg.target === undefined) continue;
      if (typeof cfg.target !== 'string' || !endpoints.has(cfg.target))
        warn(
          `${at} node "${n.id}"`,
          `callout target "${String(cfg.target)}" references no node/anchor on this page`,
        );
    }
    // Network-aware lint (C.1): a node that nothing touches. Only flag on a page
    // that *has* links (a pure inventory/legend frame is fine), and count zone
    // membership and policy markers as "used" to avoid noise.
    if (page.links.length > 0) {
      const usedNodes = new Set<string>(anchorRefs); // link endpoints + flow hops
      for (const z of page.zones ?? [])
        for (const nId of z.nodes ?? []) usedNodes.add(nId);
      for (const m of page.policyMarkers ?? []) usedNodes.add(m.nodeId);
      // Annotation-ish nodes (notes, pictures, free text) are legitimately
      // unwired — never flag them as unconnected.
      const annotationTypes = new Set(['text', 'image', 'callout']);
      for (const n of page.nodes)
        if (!usedNodes.has(n.id) && !annotationTypes.has(n.type))
          warn(
            `${at} node "${n.id}"`,
            'unconnected node — no link, flow, zone, or marker references it',
          );
    }
    // Link anchor box (experimental): under `distribute`, a SIDE port still
    // moves along its side into a slot, but a CORNER port is an exact pin and
    // is excluded from distribution. Say so, or the author sees one link stay
    // put and wonders why distribute did nothing for it.
    const nodeById = new Map(page.nodes.map((n) => [n.id, n]));
    const checkCornerPortUnderDistribute = (
      l: (typeof page.links)[number],
      where: string,
    ): void => {
      for (const end of ['from', 'to'] as const) {
        const port = l[`${end}Port`];
        if (!port || port.length !== 2) continue; // only ne/nw/se/sw
        const node = nodeById.get(l[end]);
        if (!node) continue;
        const opt = effectiveLinkAttach(page.linkAttach, node);
        if (!opt?.distribute) continue;
        warn(
          where,
          `${end}Port "${port}" is a corner pin, so node "${node.id}"'s distribute leaves this end exactly at the corner (side ports n/s/e/w take a slot; corners never do)`,
        );
      }
    };
    for (const l of page.links) {
      claim(l.id, 'link');
      if (!isLinkType(l.type))
        warn(`${at} link "${l.id}"`, `unknown link type "${l.type}"`);
      else
        checkEnums(
          l as Record<string, unknown>,
          getLinkType(l.type)?.fields,
          `${at} link "${l.id}"`,
          warn,
        );
      if (!endpoints.has(l.from))
        err(`${at} link "${l.id}"`, `'from' references missing "${l.from}"`);
      if (!endpoints.has(l.to))
        err(`${at} link "${l.id}"`, `'to' references missing "${l.to}"`);
      const scale = (l as Record<string, unknown>).labelScale;
      if (
        scale !== undefined &&
        (typeof scale !== 'number' || !(scale >= 0.25 && scale <= 4))
      )
        warn(
          `${at} link "${l.id}"`,
          `labelScale ${String(scale)} should be between 0.25 and 4`,
        );
      checkLayer(l, `${at} link "${l.id}"`);
      checkStyle(l, `${at} link "${l.id}"`);
      checkSource(l, `${at} link "${l.id}"`);
      checkHrefTip(l as Record<string, unknown>, `${at} link "${l.id}"`);
      checkCornerPortUnderDistribute(l, `${at} link "${l.id}"`);
    }

    // A wiring sheet links adjacent tiers only; a link that skips a tier is
    // almost always a mis-tagged node (and draws through the band between).
    for (const { link, fromTier, toTier } of nonAdjacentTierLinks(
      doc.tiers,
      page.nodes,
      page.links,
    ))
      warn(
        `${at} link "${link.id}"`,
        `joins non-adjacent tiers "${fromTier}" and "${toTier}" — a wiring sheet links adjacent tiers only`,
      );

    // ── Annotation layer: zones, flow paths, policy markers ──
    const nodeIds = new Set(page.nodes.map((n) => n.id));
    const zoneIds = new Set<string>();
    for (const z of page.zones ?? []) {
      claim(z.id, 'zone');
      zoneIds.add(z.id);
    }
    for (const z of page.zones ?? []) {
      const where = `${at} zone "${z.id}"`;
      for (const nId of z.nodes ?? [])
        if (!nodeIds.has(nId))
          warn(
            where,
            endpoints.has(nId)
              ? `member "${nId}" is an anchor: only nodes can be zone members, so remove it`
              : `member references missing node "${nId}"`,
          );
      if (z.backdrop !== undefined && !isBackdropName(z.backdrop))
        warn(
          where,
          `backdrop "${String(z.backdrop).slice(0, 40)}" is not a known map (${BACKDROP_NAMES.join(', ')}) — it will not draw`,
        );
      if (z.parentZone === z.id) err(where, 'zone is its own parent');
      else if (z.parentZone && !zoneIds.has(z.parentZone))
        warn(where, `parentZone references missing zone "${z.parentZone}"`);
      checkLayer(z, where);
      checkSource(z, where);
      checkHrefTip(z as unknown as Record<string, unknown>, where);
      checkEnums(
        z as unknown as Record<string, unknown>,
        getAnnotationType('zone')?.fields,
        where,
        warn,
      );
    }

    const flowIds = new Set<string>();
    for (const f of page.flowPaths ?? []) {
      claim(f.id, 'flow path');
      flowIds.add(f.id);
    }
    const linkIds = new Set(page.links.map((l) => l.id));
    for (const f of page.flowPaths ?? []) {
      const where = `${at} flow path "${f.id}"`;
      const wps = f.waypoints ?? [];
      if (wps.length < 2) warn(where, 'flow path needs at least 2 waypoints');
      for (const w of wps)
        if (!endpoints.has(w))
          warn(where, `waypoint references missing "${w}"`);
      wps.forEach((w, i) => {
        if (i > 0 && w === wps[i - 1])
          warn(where, `"${w}" is a waypoint twice in a row — remove one`);
      });
      for (const [a, b] of flowGaps(page, f))
        warn(
          where,
          `the way from "${a}" to "${b}" was deleted, so the flow goes straight across: draw a link between them, change the waypoints, or turn off Follow link geometry (followLinks) to keep it straight`,
        );
      // Per-hop annotations must point back into the path and the page.
      for (const h of f.hops ?? []) {
        if (!wps.includes(h.ref))
          warn(where, `hop ref "${h.ref}" is not one of the waypoints`);
        if (h.linkId && !linkIds.has(h.linkId))
          warn(where, `hop linkId references missing link "${h.linkId}"`);
      }
      checkLayer(f, where);
      checkSource(f, where);
      checkEnums(
        f as unknown as Record<string, unknown>,
        getAnnotationType('flowPath')?.fields,
        where,
        warn,
      );
    }

    for (const m of page.policyMarkers ?? []) {
      claim(m.id, 'policy marker');
      const where = `${at} policy marker "${m.id}"`;
      if (!nodeIds.has(m.nodeId))
        err(where, `'nodeId' references missing "${m.nodeId}"`);
      if (m.flowPathId && !flowIds.has(m.flowPathId))
        warn(
          where,
          `flowPathId references missing flow path "${m.flowPathId}"`,
        );
      checkLayer(m, where);
      checkSource(m, where);
      checkEnums(
        m as unknown as Record<string, unknown>,
        getAnnotationType('policyMarker')?.fields,
        where,
        warn,
      );
    }

    // Two elements of one kind claiming the same external identity defeats
    // upsert matching — the importer would update one and orphan the other.
    const sourceSeen = new Map<string, string>();
    const sourced: [string, { id: string; source?: unknown }[]][] = [
      ['node', page.nodes],
      ['link', page.links],
      ['zone', page.zones ?? []],
      ['flow path', page.flowPaths ?? []],
      ['policy marker', page.policyMarkers ?? []],
    ];
    for (const [kindName, elements] of sourced)
      for (const e of elements) {
        const s = e.source as Record<string, unknown> | undefined;
        if (
          !s ||
          typeof s !== 'object' ||
          typeof s.system !== 'string' ||
          typeof s.kind !== 'string' ||
          typeof s.id !== 'string'
        )
          continue;
        const key = `${kindName}|${s.system}|${s.kind}|${s.id}`;
        const prior = sourceSeen.get(key);
        if (prior)
          warn(
            `${at} ${kindName} "${e.id}"`,
            `duplicate source ${s.system}/${s.kind}/${s.id} (also on "${prior}")`,
          );
        else sourceSeen.set(key, e.id);
      }
  });

  // Hardware binding fields (hw-catalog): shape only. Wiring rules need the
  // catalog and run in validate_topology (src/catalog/validate.ts).
  for (const p of hardwareShapeProblems(doc)) err(p.where, p.message);
  return problems;
}

/**
 * Warn when a catalog-typed field carries a value the renderer won't honour:
 * an enum outside its options, a ranged number outside its [min, max], or a
 * nested `object` field that is not an object (its own fields are then
 * checked strictly — booleans must be booleans — since the shape is new and
 * carries no legacy documents).
 */
function checkEnums(
  cfg: Record<string, unknown>,
  fields: FieldSpec[] | undefined,
  where: string,
  warn: (where: string, message: string) => void,
  strict = false,
): void {
  if (!fields) return;
  for (const f of fields) {
    const v = cfg[f.key];
    if (v === undefined) continue;
    if (f.kind === 'enum' && f.options) {
      if (!f.options.includes(String(v)))
        warn(where, `${f.key} "${String(v)}" not in [${f.options.join(', ')}]`);
    } else if (f.kind === 'number' && f.range) {
      const [lo, hi] = f.range;
      if (typeof v !== 'number' || !(v >= lo && v <= hi))
        warn(
          where,
          `${f.key} ${String(v)} should be a number between ${lo} and ${hi}`,
        );
    } else if (f.kind === 'object' && f.fields) {
      if (typeof v !== 'object' || v === null || Array.isArray(v))
        warn(where, `${f.key} must be an object`);
      else
        checkEnums(
          v as Record<string, unknown>,
          f.fields,
          `${where} ${f.key}`,
          warn,
          true,
        );
    } else if (strict && f.kind === 'boolean' && typeof v !== 'boolean') {
      warn(where, `${f.key} ${String(v)} should be true or false`);
    }
  }
}

/** Node metadata must be a flat map of string/number/boolean values. */
function checkMeta(
  meta: unknown,
  where: string,
  err: (where: string, message: string) => void,
  warn: (where: string, message: string) => void,
): void {
  if (meta === undefined) return;
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) {
    err(where, 'meta must be a key/value object');
    return;
  }
  for (const [k, v] of Object.entries(meta)) {
    if (!k) warn(where, 'meta has an empty key');
    const t = typeof v;
    if (t !== 'string' && t !== 'number' && t !== 'boolean')
      warn(where, `meta."${k}" must be a string, number, or boolean`);
  }
}

/** True if the document has no errors (warnings are allowed). */
export function isValid(doc: TopologyDocument): boolean {
  return !validateDocument(doc).some((p) => p.level === 'error');
}
