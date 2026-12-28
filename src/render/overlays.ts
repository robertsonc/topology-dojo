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

/** The overlay `<g>`s for a page, bottom → top. '' when nothing is on. */
export function documentOverlaySVG(
  doc: TopologyDocument,
  page: Page,
  /** The layers this render shows, when it does not go by the document's. */
  visibleLayers?: readonly string[],
): string {
  return (
    sheetSVG(doc, page) +
    portTablesSVG(doc, page) +
    portPillsSVG(doc, page, visibleLayers) +
    legendSVG(doc, page, { margin: sheetInset(doc.sheet) })
  );
}
