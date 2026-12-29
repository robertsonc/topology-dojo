/**
 * Where a flow path lost its way. A flow rides the links between its stops
 * and goes straight between two that no link joins, which is a fine way to
 * draw a flow on purpose: a host nobody drew a cable for, a logical path. It
 * is not what anyone asked for when a delete does it: the link two stops were
 * joined by goes, or the node between them, and the flow silently runs across
 * the hole. So deletes write down which legs they broke
 * (`FlowPathConfig.gaps`): those are drawn as sparse dots with nothing moving
 * along them, and validation reports them.
 *
 * DOM-free, mutation in place (see cascade.ts, which calls this).
 */
import type { Page } from './model.js';
import type { FlowPathConfig, LinkConfig } from '../vendor/topology-ds.js';

type Leg = [from: string, to: string];

/** The same key for a leg and for a link between its ends, either way round. */
const key = (a: string, b: string): string =>
  a < b ? `${a}\n${b}` : `${b}\n${a}`;
const joined = (links: readonly LinkConfig[]): Set<string> =>
  new Set(links.map((l) => key(l.from, l.to)));

/** A flow's recorded gaps; anything malformed is none (documents are typed
 * by hand and by programs). */
const recorded = (f: FlowPathConfig): Leg[] =>
  (Array.isArray(f.gaps) ? f.gaps : []).filter(
    (g) =>
      Array.isArray(g) &&
      g.length === 2 &&
      g.every((id) => typeof id === 'string'),
  );

/** The gaps a page still has: between stops that follow each other, with no
 * link to join them, in a flow that follows links. */
export function flowGaps(page: Pick<Page, 'links'>, f: FlowPathConfig): Leg[] {
  const gaps = recorded(f);
  if (!gaps.length || f.followLinks === false) return [];
  const legs = new Set(
    (f.waypoints ?? []).slice(1).map((to, i) => key(f.waypoints[i]!, to)),
  );
  const links = joined(page.links);
  return gaps.filter(([a, b]) => legs.has(key(a, b)) && !links.has(key(a, b)));
}

/** A flow as the engine should draw it: with the gaps the page still has, so a
 * leg that is linked again, on a hidden layer or not, is not drawn as one. */
export function withOpenGaps(
  page: Pick<Page, 'links'>,
  f: FlowPathConfig,
): FlowPathConfig {
  return f.gaps ? { ...f, gaps: flowGaps(page, f) } : f;
}

/**
 * Write down the legs a removal broke. `was` is the flow's stops before it,
 * `links` the page's links before it; `f` and `page` are as it left them.
 */
export function recordFlowGaps(
  page: Page,
  f: FlowPathConfig,
  was: readonly string[],
  links: readonly LinkConfig[],
): void {
  if (f.followLinks === false) return;
  const before = joined(links);
  const now = joined(page.links);
  const open = new Set(recorded(f).map(([a, b]) => key(a, b)));
  const gaps = new Map(flowGaps(page, f).map((g) => [key(...g), g]));
  const left = new Set(f.waypoints);
  // Walk the old stops: `from` is the last one still there, `broken` whether
  // the way since then rode a link, or was a gap already.
  let from: string | null = null;
  let broken = false;
  was.forEach((stop, i) => {
    if (i > 0) {
      const leg = key(was[i - 1]!, stop);
      broken ||= before.has(leg) || open.has(leg);
    }
    if (!left.has(stop)) return;
    if (from !== null && from !== stop && broken) {
      const leg = key(from, stop);
      if (!now.has(leg)) gaps.set(leg, [from, stop]);
    }
    from = stop;
    broken = false;
  });
  if (gaps.size) f.gaps = [...gaps.values()];
  else delete f.gaps;
}

/** The same for links removed on their own, for every flow of the page. */
export function recordLinkRemoval(
  page: Page,
  removed: readonly LinkConfig[],
): void {
  if (!removed.length) return;
  const links = [...page.links, ...removed];
  for (const f of page.flowPaths)
    recordFlowGaps(page, f, f.waypoints ?? [], links);
}
