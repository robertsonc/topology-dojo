/**
 * Where the selection bar goes.
 *
 * The bar floats over the canvas beside what is selected. It must never sit
 * on the selection itself: a link's route carries the handles that bend it,
 * and a node's box is what a drag picks up. So the bar goes above the
 * selection, clear of it by a gap; with no room there, below it; and only
 * when the selection leaves no room on either side (it is as tall as the
 * canvas) does the bar keep to the canvas's top edge, over the selection.
 *
 * `avoid` lists boxes the bar should not hide either: the nodes and links
 * around the selection (above a vertical link is the node it hangs from). The
 * bar then takes the first place that covers none of them: above, below,
 * right, left, then further up or down past what is in the way. With no such
 * place it takes the one that covers least.
 *
 * Pure: boxes in, a position out. All in the canvas host's coordinates.
 */

/** A box by its edges. */
export interface EdgeBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Room kept between the bar and the selection. */
export const SELECTION_BAR_GAP = 12;
/** Room kept between the bar and the canvas's edges. */
export const SELECTION_BAR_EDGE = 4;

export function placeSelectionBar(
  selection: EdgeBox,
  bar: { width: number; height: number },
  host: { width: number; height: number },
  avoid: readonly EdgeBox[] = [],
): { left: number; top: number } {
  const centred = (selection.left + selection.right) / 2 - bar.width / 2;
  // A bar wider than the canvas starts at its left edge.
  const left = Math.max(
    SELECTION_BAR_EDGE,
    Math.min(centred, host.width - bar.width - SELECTION_BAR_EDGE),
  );
  const above = selection.top - bar.height - SELECTION_BAR_GAP;
  const below = selection.bottom + SELECTION_BAR_GAP;
  const top =
    above >= SELECTION_BAR_EDGE
      ? above
      : below + bar.height <= host.height - SELECTION_BAR_EDGE
        ? below
        : SELECTION_BAR_EDGE;
  const usual = { left: Math.round(left), top: Math.round(top) };
  if (!avoid.length) return usual;

  const middle = Math.max(
    SELECTION_BAR_EDGE,
    Math.min(
      (selection.top + selection.bottom) / 2 - bar.height / 2,
      host.height - bar.height - SELECTION_BAR_EDGE,
    ),
  );
  /** From `top`, on past each box in the way, up (-1) or down (1). */
  const past = (top: number, dir: 1 | -1): number => {
    const nearestFirst = [...avoid].sort((a, b) =>
      dir < 0 ? b.bottom - a.bottom : a.top - b.top,
    );
    for (const b of nearestFirst)
      if (overlap({ left, top }, bar, b) > 0)
        top =
          dir < 0
            ? b.top - bar.height - SELECTION_BAR_GAP
            : b.bottom + SELECTION_BAR_GAP;
    return top;
  };
  const up = past(above, -1);
  const down = past(below, 1);
  const further = [
    { left, top: up },
    { left, top: down },
  ];
  if (down - below < above - up) further.reverse();
  const places = [
    usual,
    { left, top: above },
    { left, top: below },
    { left: selection.right + SELECTION_BAR_GAP, top: middle },
    { left: selection.left - bar.width - SELECTION_BAR_GAP, top: middle },
    ...further,
  ]
    .map((p) => ({ left: Math.round(p.left), top: Math.round(p.top) }))
    .filter(
      (p, i) =>
        i === 0 ||
        (p.left >= SELECTION_BAR_EDGE &&
          p.top >= SELECTION_BAR_EDGE &&
          p.left + bar.width <= host.width - SELECTION_BAR_EDGE &&
          p.top + bar.height <= host.height - SELECTION_BAR_EDGE),
    );
  let best = usual;
  let least = Infinity;
  for (const p of places) {
    const covered = avoid.reduce((sum, b) => sum + overlap(p, bar, b), 0);
    if (covered < least) {
      best = p;
      least = covered;
    }
  }
  return best;
}

/** The area of `box` the bar would hide at `at`. */
function overlap(
  at: { left: number; top: number },
  bar: { width: number; height: number },
  box: EdgeBox,
): number {
  const w =
    Math.min(at.left + bar.width, box.right) - Math.max(at.left, box.left);
  const h =
    Math.min(at.top + bar.height, box.bottom) - Math.max(at.top, box.top);
  return w > 0 && h > 0 ? w * h : 0;
}
