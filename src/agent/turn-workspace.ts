/**
 * The document one assistant turn works on.
 *
 * It starts as the workspace's current revision and stays apart from it: each
 * write is checked and applied to this copy only, so later reads in the same
 * turn see the staged result, and nothing reaches the canonical document until
 * the turn's owner commits `operations` as one batch (`worker/chat.ts`).
 */
import { CREATE_REQUIRED } from '../api/edit.js';
import { documentErrors, errorsBeyond } from '../api/validate.js';
import { blankPage, type Page, type TopologyDocument } from '../pages/model.js';
import { withDocumentHitBoxes } from '../render/hit-boxes.js';
import {
  MAX_COMMIT_BYTES,
  MAX_COMMIT_OPERATIONS,
  commitBytes,
} from '../workspace/batch.js';
import type { ElementKind, WorkspaceOperation } from '../workspace/model.js';
import { applyOperations, diffDocuments } from '../workspace/operations.js';
import { prepareOperations } from '../workspace/prepare.js';
import type { WorkspaceOperationInput } from '../workspace/upsert.js';
import { refuseLinkFields } from './linking.js';
import { misplaced, placeNodes, type Placing } from './placement.js';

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
    if (op.type === 'element.patch' && op.kind === 'nodes') {
      const { set } = op.patch as { set?: unknown };
      if (isRecord(set)) refuseLinkFields(set, String(op.elementId));
    }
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
      if (op.kind === 'nodes') refuseLinkFields(element, String(element.id));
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

/**
 * The operations that turn `base` into `working`. The diff ties everything new
 * to the element before it. What was added at the end goes without: someone
 * may delete that element before the commit, and "at the end" still holds.
 */
function turnOperations(
  base: TopologyDocument,
  working: TopologyDocument,
): WorkspaceOperation[] {
  const atEnd = (
    list: readonly { id: string }[],
    old: readonly { id: string }[] | undefined,
    id: string,
  ): boolean => {
    const known = new Set(old?.map((e) => e.id));
    return !list
      .slice(list.findIndex((e) => e.id === id))
      .some((e) => known.has(e.id));
  };
  return diffDocuments(base, working).map((op) => {
    if (
      op.type === 'page.add' &&
      atEnd(working.pages, base.pages, op.page.id)
    ) {
      const { afterPageId: _anchor, ...rest } = op;
      return rest;
    }
    if (op.type === 'element.add') {
      const of = (document: TopologyDocument) =>
        document.pages.find((p) => p.id === op.pageId)?.[op.kind] as
          | { id: string }[]
          | undefined;
      if (atEnd(of(working) ?? [], of(base), String(op.element.id))) {
        const { afterElementId: _anchor, ...rest } = op;
        return rest;
      }
    }
    return op;
  });
}

export class TurnWorkspace {
  private working: TopologyDocument;
  private staged: WorkspaceOperation[] = [];
  /** Per page, the devices added without a position (see `placement.ts`). */
  private auto = new Map<string, Map<string, Placing>>();
  private readonly errorsBefore: ReadonlyMap<string, string>;

  constructor(
    readonly id: string,
    readonly baseRevision: number,
    readonly base: TopologyDocument,
  ) {
    this.working = base;
    this.errorsBefore = documentErrors(base);
  }

  /** The document with every staged change applied. */
  get document(): TopologyDocument {
    return this.working;
  }

  /** The revision the turn started from, or the one its commit would make. */
  get revision(): number {
    return this.baseRevision + (this.staged.length ? 1 : 0);
  }

  /** What a commit has to do: the difference the turn makes, so something
   * added and then moved or taken out again is not two operations. */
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
    return this.atomically(() => {
      const before = this.working;
      const staged = this.apply(checkShapes(input));
      for (const op of input)
        if (
          op.type === 'element.patch' &&
          (op.patch.set?.x !== undefined || op.patch.set?.y !== undefined)
        )
          this.auto.get(op.pageId)?.delete(op.elementId);
      for (const page of this.working.pages)
        if (this.unseat(this.working, page, before))
          this.edit(() => {}, page.id);
      return {
        added: staged.added,
        total: this.staged.length,
        problems: this.problems(),
      };
    });
  }

  /**
   * Change one page of the working copy through `change` and stage what is
   * different afterwards, with the devices `place` was told of positioned.
   * Throws without staging anything when `change` or a check does.
   */
  edit(
    change: (document: TopologyDocument) => void,
    pageId: string,
  ): StagedWrite {
    return this.atomically(() => {
      const next = structuredClone(this.working);
      change(next);
      const page = next.pages.find((p) => p.id === pageId);
      if (page) this.unseat(next, page, this.working);
      const added = this.auto.get(pageId);
      if (page && added)
        withDocumentHitBoxes(next.customNodes, () => placeNodes(page, added));
      const operations = diffDocuments(this.working, next);
      return operations.length
        ? this.apply(operations)
        : { added: 0, total: this.staged.length, problems: this.problems() };
    });
  }

  /** All of `run` or nothing of it. */
  private atomically(run: () => StagedWrite): StagedWrite {
    const { working, staged } = this;
    const auto = structuredClone(this.auto);
    try {
      return run();
    } catch (error) {
      this.working = working;
      this.staged = staged;
      this.auto = auto;
      throw error;
    }
  }

  /**
   * Leave the devices that are new since `before` to the app if one of them
   * was given a spot that is not free. All of them: what the model laid out
   * together stays together. Returns whether it did.
   */
  private unseat(
    document: TopologyDocument,
    page: Page,
    before: TopologyDocument,
  ): boolean {
    const auto = this.auto.get(page.id) ?? new Map<string, Placing>();
    const known = new Set(
      before.pages.find((p) => p.id === page.id)?.nodes.map((n) => n.id),
    );
    const added = page.nodes.filter((n) => !known.has(n.id) && !auto.has(n.id));
    const ids = new Set(added.map((node) => node.id));
    if (
      !ids.size ||
      !withDocumentHitBoxes(document.customNodes, () =>
        misplaced(page, ids, auto),
      )
    )
      return false;
    for (const { id, x, y } of added)
      this.place(page.id, id, { near: { x, y } });
    return true;
  }

  /** Leave a device's position to the app, given what is known about it.
   * Null: it has one of its own. */
  place(pageId: string, nodeId: string, how: Placing | null): void {
    const page = this.auto.get(pageId) ?? new Map<string, Placing>();
    this.auto.set(pageId, page);
    if (how) page.set(nodeId, { ...page.get(nodeId), ...how });
    else page.delete(nodeId);
  }

  private apply(input: readonly WorkspaceOperationInput[]): StagedWrite {
    const operations = prepareOperations(this.working, input);
    const working = applyOperations(this.working, operations);
    const staged = turnOperations(this.base, working);
    if (staged.length > MAX_COMMIT_OPERATIONS)
      throw new Error(
        `one message can make at most ${MAX_COMMIT_OPERATIONS} changes; ${this.staged.length} are already staged`,
      );
    if (commitBytes(staged) > MAX_COMMIT_BYTES)
      throw new Error('one message can stage at most 512 KiB of changes');
    this.working = working;
    this.staged = staged;
    return {
      added: operations.length,
      total: staged.length,
      problems: this.problems(),
    };
  }

  /** Errors the staged changes would leave in the diagram, such as a link to
   * a node they removed. With any, the turn is not to be committed. */
  problems(): string[] {
    return errorsBeyond(this.errorsBefore, this.working).slice(
      0,
      MAX_REPORTED_PROBLEMS,
    );
  }

  /** Whether committing would change anything (an edit may undo another). */
  changesDocument(): boolean {
    return this.staged.length > 0;
  }
}
