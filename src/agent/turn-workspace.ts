/**
 * The document one assistant turn works on.
 *
 * It starts as the workspace's current revision and stays apart from it: each
 * write is checked and applied to this copy only, so later reads in the same
 * turn see the staged result, and nothing reaches the canonical document until
 * the turn's owner commits `operations` as one batch (`worker/chat.ts`).
 */
import { CREATE_REQUIRED } from '../api/edit.js';
import { validateDocument } from '../api/validate.js';
import { blankPage, type Page, type TopologyDocument } from '../pages/model.js';
import {
  MAX_COMMIT_BYTES,
  MAX_COMMIT_OPERATIONS,
  commitBytes,
} from '../workspace/batch.js';
import type { ElementKind, WorkspaceOperation } from '../workspace/model.js';
import { applyOperations, diffDocuments } from '../workspace/operations.js';
import { prepareOperations } from '../workspace/prepare.js';
import type { WorkspaceOperationInput } from '../workspace/upsert.js';

/** Most new problems reported back to the model for one staged write. */
const MAX_REPORTED_PROBLEMS = 6;

export interface StagedWrite {
  /** Operations this call added. */
  added: number;
  /** Operations the turn holds now. */
  total: number;
  /** Errors in the staged document that the turn introduced. */
  problems: string[];
}

/** Fields a new element must arrive with. The document parser fills a missing
 * one in (a node without a position lands at 0,0), which hides the mistake. */
const REQUIRED: Record<ElementKind, readonly string[]> = {
  nodes: CREATE_REQUIRED.node,
  links: CREATE_REQUIRED.link,
  anchors: ['x', 'y'],
  zones: ['nodes'],
  flowPaths: CREATE_REQUIRED.flowPath,
  policyMarkers: CREATE_REQUIRED.policyMarker,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Refuse, in words a model can act on, the shapes that would otherwise be
 * accepted with something missing or fail with an internal error; and give a
 * new page the empty collections it may leave out.
 */
function checkShapes(
  input: readonly WorkspaceOperationInput[],
): WorkspaceOperationInput[] {
  return input.map((operation, index) => {
    const op: unknown = operation;
    const at = `operations[${index}]`;
    if (!isRecord(op) || typeof op.type !== 'string')
      throw new Error(`${at} must be an object with a "type"`);
    if (op.type.endsWith('.patch') && !isRecord(op.patch))
      throw new Error(
        `${at} (${op.type}) needs "patch": { "set": { … }, "unset": [ … ] }`,
      );
    if (op.type === 'element.add') {
      const required = REQUIRED[op.kind as ElementKind];
      if (!required)
        throw new Error(
          `${at}: kind must be one of ${Object.keys(REQUIRED).join(', ')}`,
        );
      const element = op.element;
      if (!isRecord(element))
        throw new Error(`${at} (element.add) needs an "element" object`);
      const missing = ['id', ...required].filter(
        (field) => element[field] === undefined || element[field] === null,
      );
      if (missing.length)
        throw new Error(
          `${at} (element.add ${String(op.kind)}) is missing ${missing.join(', ')}`,
        );
    }
    if (op.type === 'page.add') {
      const page = op.page;
      if (!isRecord(page) || !page.id || !page.name)
        throw new Error(`${at} (page.add) needs "page": { "id", "name" }`);
      return {
        ...operation,
        page: { ...blankPage(String(page.name)), ...page } as Page,
      } as WorkspaceOperationInput;
    }
    return operation;
  });
}

function errorsIn(document: TopologyDocument): Set<string> {
  return new Set(
    validateDocument(document)
      .filter((problem) => problem.level === 'error')
      .map((problem) => `${problem.where} ${problem.message}`),
  );
}

export class TurnWorkspace {
  private working: TopologyDocument;
  private staged: WorkspaceOperation[] = [];
  private readonly errorsBefore: Set<string>;

  constructor(
    readonly id: string,
    readonly baseRevision: number,
    readonly base: TopologyDocument,
  ) {
    this.working = base;
    this.errorsBefore = errorsIn(base);
  }

  /** The document with every staged change applied. */
  get document(): TopologyDocument {
    return this.working;
  }

  /** The revision the turn started from, or the one its commit would make. */
  get revision(): number {
    return this.baseRevision + (this.staged.length ? 1 : 0);
  }

  get operations(): readonly WorkspaceOperation[] {
    return this.staged;
  }

  /**
   * Check a write as the coordinator would and apply it to the working copy.
   * Throws without staging anything when any operation is refused.
   */
  stage(input: readonly WorkspaceOperationInput[]): StagedWrite {
    if (!input.length)
      throw new Error('at least one workspace operation is required');
    const operations = prepareOperations(this.working, checkShapes(input));
    const next = [...this.staged, ...operations];
    if (next.length > MAX_COMMIT_OPERATIONS)
      throw new Error(
        `one message can make at most ${MAX_COMMIT_OPERATIONS} changes; ${this.staged.length} are already staged`,
      );
    if (commitBytes(next) > MAX_COMMIT_BYTES)
      throw new Error('one message can stage at most 512 KiB of changes');
    this.working = applyOperations(this.working, operations);
    this.staged = next;
    const problems = [...errorsIn(this.working)].filter(
      (message) => !this.errorsBefore.has(message),
    );
    return {
      added: operations.length,
      total: next.length,
      problems: problems.slice(0, MAX_REPORTED_PROBLEMS),
    };
  }

  /** Whether committing would change anything (an edit may undo another). */
  changesDocument(): boolean {
    return (
      this.staged.length > 0 &&
      diffDocuments(this.base, this.working).length > 0
    );
  }
}
