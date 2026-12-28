/**
 * Undo steps that span pages. The editor's history is per page and holds page
 * snapshots; an assistant turn changes several pages at once and has to be
 * undone as one. Such a step is the document before and after the turn, and
 * taking it is a three-way merge, so it never throws away anything else that
 * happened in between: it either fits or is refused.
 */
import { documentErrors } from '../api/validate.js';
import type { TopologyDocument } from '../pages/model.js';
import type { ChangesResult } from './model.js';
import { applyOperations } from './operations.js';
import { reconcileCanvas } from './reconcile.js';

export interface DocumentStep {
  /** The operation id of the revision it came from. */
  id: string;
  before: TopologyDocument;
  after: TopologyDocument;
  /** Pages the step changed. */
  pageIds: readonly string[];
}

export type StepDirection = 'undo' | 'redo';

/**
 * The document with `step` taken back (or done again), keeping everything
 * else in `live`. Null when a later change overlaps it or would be left
 * broken, such as a link to a node the step had added. A page deleted since
 * has nothing left to take back, so it does not stand in the way of the rest.
 */
export function takeDocumentStep(
  step: DocumentStep,
  live: TopologyDocument,
  direction: StepDirection,
): TopologyDocument | null {
  const [source, target] =
    direction === 'undo'
      ? [step.after, step.before]
      : [step.before, step.after];
  const kept = new Set(live.pages.map((page) => page.id));
  const deleted = new Set(
    source.pages.map((page) => page.id).filter((id) => !kept.has(id)),
  );
  const from = withoutPages(source, deleted);
  const to = withoutPages(target, deleted);
  const next = reconcileCanvas(from, live, to);
  if (!next || next === to) return next;
  const known = new Set([...documentErrors(live), ...documentErrors(to)]);
  return [...documentErrors(next)].every((error) => known.has(error))
    ? next
    : null;
}

function withoutPages(
  document: TopologyDocument,
  ids: ReadonlySet<string>,
): TopologyDocument {
  return ids.size
    ? { ...document, pages: document.pages.filter((p) => !ids.has(p.id)) }
    : document;
}

/**
 * One undo step for each assistant turn among `changes`, the revisions about
 * to reach a canvas that shows `live`. Changes of others are not undo steps:
 * they go into the "before" of the turns after them. `ownOperationId` is this
 * browser's own commit, which the canvas already shows.
 *
 * Empty when the revisions do not apply to the canvas one by one; the turn can
 * then still be taken back from its checkpoint.
 */
export function assistantSteps(
  live: TopologyDocument,
  changes: ChangesResult['changes'],
  ownOperationId?: string,
): DocumentStep[] {
  const steps: DocumentStep[] = [];
  let document = live;
  try {
    for (const change of changes) {
      if (change.operationId === ownOperationId) continue;
      if (!change.operations) return [];
      const next = applyOperations(document, change.operations);
      if (change.source === 'in-ui-agent')
        steps.push({
          id: change.operationId,
          before: structuredClone(document),
          after: next,
          pageIds: change.summary.affectedPageIds,
        });
      document = next;
    }
  } catch {
    return [];
  }
  return steps;
}
