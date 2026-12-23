import type { TopologyDocument } from '../pages/model.js';
import type { CommitRequest } from './model.js';
import {
  applyOperations,
  conflictingTargets,
  diffDocuments,
} from './operations.js';

/**
 * Reconstruct exactly the sent target after a reload. The autosave may include
 * later gestures or the tail of a split batch. Without the original baseline
 * the caller must verify its own saved target fingerprint or pause recovery.
 */
export function recoverSentTarget(
  baseline: TopologyDocument,
  revision: number,
  pending: CommitRequest,
): TopologyDocument | null {
  if (revision !== pending.baseRevision) return null;
  try {
    return applyOperations(baseline, pending.operations);
  } catch {
    return null;
  }
}

/**
 * The server merged edits into a different document than the browser sent.
 * Keep that canonical snapshot as the baseline. Carry only gestures made after
 * the request onto it, and stop on overlap or a broken dependency rather than
 * choosing a winner. Never mutate the live canvas while deciding.
 */
export function reconcileCanvas(
  sent: TopologyDocument,
  live: TopologyDocument,
  canonical: TopologyDocument,
): TopologyDocument | null {
  const later = diffDocuments(sent, live);
  if (!later.length) return canonical;
  if (conflictingTargets(later, diffDocuments(sent, canonical)).length)
    return null;
  try {
    return applyOperations(canonical, later);
  } catch {
    return null;
  }
}

/**
 * Capture the exact canvas a user agreed to replace. The caller also checks
 * workspace object identity, so reopening the same ID starts a new session.
 */
export function captureCanvas(
  workspace: { revision: number; pending: CommitRequest | null },
  isCurrent: () => boolean,
  read: () => TopologyDocument,
): () => boolean {
  const { revision, pending } = workspace;
  const before = JSON.stringify(read());
  return () =>
    isCurrent() &&
    workspace.revision === revision &&
    workspace.pending === pending &&
    JSON.stringify(read()) === before;
}

/** A lease always names the page at click time. Sync can replace the active
 * page or workspace, in which case the owner must repeat the action. */
export async function grantPageAfterSync(
  currentPage: () => string | null,
  sync: () => Promise<boolean>,
  grant: (pageId: string) => Promise<unknown>,
): Promise<boolean> {
  const pageId = currentPage();
  if (!pageId || !(await sync()) || currentPage() !== pageId) return false;
  await grant(pageId);
  return true;
}
