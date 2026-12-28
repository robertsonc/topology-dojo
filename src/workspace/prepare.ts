/**
 * Turn a caller's operation list into the batch that is actually stored.
 *
 * `element.upsert` inputs become the add or patch they stand for against
 * `document`, the result is validated, display text over the catalog caps is
 * refused, and the size limit is checked again on what an upsert expanded
 * into. The coordinator (`worker/document.ts`) runs this on every commit and
 * proposal; the in-app assistant runs it when it stages a change, so a batch
 * the coordinator would refuse is refused while the model can still fix it.
 */
import type { TopologyDocument } from '../pages/model.js';
import { MAX_COMMIT_BYTES, commitBytes } from './batch.js';
import type { WorkspaceOperation } from './model.js';
import { assertDisplayTextLimits, validateOperations } from './operations.js';
import { normalizeOperations, type WorkspaceOperationInput } from './upsert.js';

export function prepareOperations(
  document: TopologyDocument,
  input: readonly WorkspaceOperationInput[],
): WorkspaceOperation[] {
  const { operations } = normalizeOperations(document, [...input]);
  validateOperations(operations);
  // Display text over the catalog caps is refused here, before anything is
  // stored, so a proposal never previews text `parseDoc` would truncate on
  // accept (#277). Runs on the normalized batch so an `element.upsert` is
  // checked as the add/patch it becomes, under its input index.
  assertDisplayTextLimits(operations);
  // An upsert expands into a larger add/patch (minted id, embedded source), so
  // the advertised 512 KiB limit is enforced again on what is actually stored.
  if (commitBytes(operations) > MAX_COMMIT_BYTES)
    throw new Error(
      'operation batch exceeds the 512 KiB limit after element.upsert normalization',
    );
  return operations;
}
