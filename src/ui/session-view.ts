/**
 * Where the person was looking, kept for a reload of the same tab: the page,
 * the zoom and the point in the middle of the canvas. It is how the editor is
 * being looked at, not part of the document, so it lives in `sessionStorage`
 * and never travels with a diagram.
 */

export interface SessionView {
  /** The autosave slot the document was in ("local" or "shared"). */
  slot: string;
  pageId: string;
  /** Screen pixels per page unit: 1 is 100%. */
  zoom: number;
  /** The page point in the middle of the canvas. */
  x: number;
  y: number;
  /** The canvas's size, in pixels, when this was noted. */
  width: number;
  height: number;
  /** The view was still the automatic fit: nobody had zoomed or panned. */
  fitted: boolean;
}

const KEY = 'topology-dojo:view';

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** Note the view. A full or blocked store loses only this. */
export function saveSessionView(store: Store, view: SessionView): void {
  try {
    store.setItem(KEY, JSON.stringify(view));
  } catch {
    // Storage is off or full: the next load fits the page instead.
  }
}

/** The noted view, or null when there is none that can be used. */
export function readSessionView(store: Store): SessionView | null {
  try {
    const v = JSON.parse(store.getItem(KEY) ?? 'null') as SessionView | null;
    if (!v || typeof v !== 'object') return null;
    const numbers = [v.zoom, v.x, v.y, v.width, v.height];
    if (!numbers.every((n) => Number.isFinite(n)) || v.zoom <= 0) return null;
    if (typeof v.slot !== 'string' || typeof v.pageId !== 'string') return null;
    return v;
  } catch {
    return null;
  }
}

/**
 * Whether to put the noted view back, on a canvas of this size. A view that
 * was only ever the automatic fit is fitted again when the canvas has another
 * size now; in the same one it is put back too, since a fit made anew would
 * jump if nodes were added since.
 */
export function restoresView(
  view: SessionView,
  canvas: { width: number; height: number },
): boolean {
  return (
    !view.fitted ||
    (Math.abs(view.width - canvas.width) < 2 &&
      Math.abs(view.height - canvas.height) < 2)
  );
}
