/**
 * Document overlays — everything drawn OVER the engine's art, in page
 * coordinates, that the per-page engine render does not know about: the
 * auto-legend, the sheet frame + title block (W6) and, as later packets
 * land, port pills, bundle outlines and port tables. One composer so the
 * editor canvas, every browser export and the headless MCP render path draw
 * the same overlay in the same order.
 */
import type { Page, TopologyDocument } from '../pages/model.js';
import { legendSVG } from '../editor/legend.js';
import { sheetSVG } from './sheet.js';
import { portPillsSVG } from './port-pills.js';
import { portTablesSVG } from './port-table.js';
import { sheetInset } from '../api/sheet.js';
import { drawnPage } from '../api/layers.js';
import { collapsedView, zoneCardsSVG } from './collapse.js';

/** The overlay `<g>`s for a page, bottom → top. '' when nothing is on. */
export function documentOverlaySVG(
  doc: TopologyDocument,
  page: Page,
  /** The layers this render shows, when it does not go by the document's. */
  visibleLayers?: readonly string[],
): string {
  // The key and the port tables are about what is drawn: not about elements on
  // a hidden layer.
  // Nor about what a collapsed zone holds (proposal 0018): its card and the
  // counters of the lines merged into it are drawn here, over the stand-ins.
  const view = collapsedView(drawnPage(page, doc.layers, visibleLayers));
  const drawn = view.page;
  return (
    sheetSVG(doc, page) +
    portTablesSVG(doc, drawn) +
    portPillsSVG(doc, view.cards.length ? drawn : page, visibleLayers) +
    zoneCardsSVG(view, {
      styles: doc.linkStyles,
      customNodes: doc.customNodes,
      emphasis: page.emphasis,
    }) +
    legendSVG(doc, drawn, { margin: sheetInset(doc.sheet) })
  );
}
