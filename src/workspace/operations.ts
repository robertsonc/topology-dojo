import { parseDoc } from '../pages/persist.js';
import { findOverlongDisplayText, formatDisplayTextPath } from '../api/text.js';
import type { Page, TopologyDocument } from '../pages/model.js';
import {
  ELEMENT_KINDS,
  type ConflictAttribution,
  type ElementKind,
  type FieldPatch,
  type OperationSummary,
  type WorkspaceActor,
  type WorkspaceOperation,
} from './model.js';

export const DOCUMENT_FIELDS = [
  'title',
  'customNodes',
  'layers',
  'legend',
  'stencils',
  'palette',
  'linkStyles',
  'sheet',
  'tiers',
  'bundles',
  'catalogVersion',
] as const;
export const PAGE_FIELDS = [
  'name',
  'viewBox',
  'duration',
  'transition',
  'caption',
  'emphasis',
  'lineJumps',
  'linkAttach',
  'portLabels',
  'view',
  'panelScale',
] as const;
const BLOCKED_PATCH_FIELDS = new Set([
  'id',
  '__proto__',
  'prototype',
  'constructor',
]);

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${what} must be an object`);
  return value as Record<string, unknown>;
}

function assertId(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value.trim())
    throw new Error(`${what} must be a non-empty string`);
  return value;
}

function assertPatch(
  patch: FieldPatch,
  allowed: readonly string[] | null,
): void {
  const keys = [...Object.keys(patch.set ?? {}), ...(patch.unset ?? [])];
  if (!keys.length)
    throw new Error('patch must set or unset at least one field');
  for (const key of keys) {
    if (BLOCKED_PATCH_FIELDS.has(key))
      throw new Error(`field "${key}" cannot be patched`);
    if (allowed && !allowed.includes(key))
      throw new Error(`field "${key}" is not patchable here`);
  }
}

function assertKind(value: unknown): asserts value is ElementKind {
  if (!ELEMENT_KINDS.includes(value as ElementKind))
    throw new Error(`unknown element kind "${String(value)}"`);
}

/** Runtime guard at the coordinator trust boundary (RPC types are not enough). */
export function validateOperations(operations: WorkspaceOperation[]): void {
  if (!Array.isArray(operations))
    throw new Error('operations must be an array');
  for (const raw of operations as unknown[]) {
    const operation = record(raw, 'workspace operation') as {
      type?: unknown;
      [key: string]: unknown;
    };
    switch (operation.type) {
      case 'document.patch':
        assertPatch(operation.patch as FieldPatch, DOCUMENT_FIELDS);
        break;
      case 'page.add':
        record(operation.page, 'page');
        assertId((operation.page as { id?: unknown }).id, 'page id');
        break;
      case 'page.patch':
        assertId(operation.pageId, 'pageId');
        assertPatch(operation.patch as FieldPatch, PAGE_FIELDS);
        break;
      case 'page.remove':
        assertId(operation.pageId, 'pageId');
        break;
      case 'page.reorder':
        if (!Array.isArray(operation.pageIds))
          throw new Error('pageIds must be an array');
        operation.pageIds.forEach((id) => assertId(id, 'page id'));
        break;
      case 'element.add':
        assertId(operation.pageId, 'pageId');
        assertKind(operation.kind);
        assertId(record(operation.element, 'element').id, 'element id');
        break;
      case 'element.patch':
        assertId(operation.pageId, 'pageId');
        assertKind(operation.kind);
        assertId(operation.elementId, 'elementId');
        assertPatch(operation.patch as FieldPatch, null);
        break;
      case 'element.remove':
        assertId(operation.pageId, 'pageId');
        assertKind(operation.kind);
        assertId(operation.elementId, 'elementId');
        break;
      case 'element.reorder':
        assertId(operation.pageId, 'pageId');
        assertKind(operation.kind);
        if (!Array.isArray(operation.elementIds))
          throw new Error('elementIds must be an array');
        operation.elementIds.forEach((id) => assertId(id, 'element id'));
        break;
      default:
        throw new Error(
          `unknown workspace operation "${String(operation.type)}"`,
        );
    }
  }
}

function assertDisplayText(value: unknown, at: string): void {
  const over = findOverlongDisplayText(value);
  if (over)
    throw new Error(
      `${at} ${formatDisplayTextPath(over.path)} exceeds ${over.max} characters`,
    );
}

/**
 * Submit-time twin of `parseDoc`'s display-text truncation (issue #277).
 * `sanitizeDisplayFields` silently cuts any display string over its catalog
 * cap when an accepted batch is parsed back, so a batch carrying overlong
 * text would preview something the stored document will never contain. The
 * coordinator runs this on every incoming batch — proposal, leased apply,
 * browser commit — before anything is stored, naming the operation index,
 * the element / page and the field with the wording the direct authoring
 * tools use (`<field> exceeds <max> characters`). Deliberately separate from
 * `validateOperations` so previews and replays of already-stored batches
 * keep the truncating last line of defence instead of throwing.
 */
export function assertDisplayTextLimits(
  operations: WorkspaceOperation[],
): void {
  operations.forEach((operation, index) => {
    const at = `operations[${index}]`;
    switch (operation.type) {
      case 'document.patch':
        assertDisplayText(operation.patch?.set, `${at} document`);
        return;
      case 'page.add':
        assertDisplayText(
          operation.page,
          `${at} page "${String(operation.page?.id)}"`,
        );
        return;
      case 'page.patch':
        assertDisplayText(
          operation.patch?.set,
          `${at} page "${operation.pageId}"`,
        );
        return;
      case 'element.add':
        assertDisplayText(
          operation.element,
          `${at} element "${String(operation.element?.id)}"`,
        );
        return;
      case 'element.patch':
        assertDisplayText(
          operation.patch?.set,
          `${at} element "${operation.elementId}"`,
        );
        return;
      default:
        return;
    }
  });
}

function applyPatch(target: Record<string, unknown>, patch: FieldPatch): void {
  for (const [key, value] of Object.entries(patch.set ?? {}))
    target[key] = value;
  for (const key of patch.unset ?? []) delete target[key];
}

function pageById(doc: TopologyDocument, pageId: string): Page {
  const page = doc.pages.find((candidate) => candidate.id === pageId);
  if (!page) throw new Error(`unknown page "${pageId}"`);
  return page;
}

function collection(
  page: Page,
  kind: ElementKind,
): Array<Record<string, unknown>> {
  return page[kind] as unknown as Array<Record<string, unknown>>;
}

function everyElementId(page: Page): Set<string> {
  const ids = new Set<string>();
  for (const kind of ELEMENT_KINDS)
    for (const el of collection(page, kind)) {
      const id = assertId(el.id, `${kind} element id`);
      if (ids.has(id)) throw new Error(`duplicate element id "${id}"`);
      ids.add(id);
    }
  return ids;
}

function insertAfter<T extends { id?: unknown }>(
  values: T[],
  value: T,
  afterId: string | null | undefined,
  what: string,
): void {
  if (afterId === null) {
    values.unshift(value);
    return;
  }
  if (afterId === undefined) {
    values.push(value);
    return;
  }
  const index = values.findIndex((candidate) => candidate.id === afterId);
  if (index < 0)
    throw new Error(`unknown ${what} insertion anchor "${afterId}"`);
  values.splice(index + 1, 0, value);
}

/** Apply one validated semantic operation to a mutable document clone. */
export function applyOperation(
  doc: TopologyDocument,
  operation: WorkspaceOperation,
): void {
  switch (operation.type) {
    case 'document.patch': {
      assertPatch(operation.patch, DOCUMENT_FIELDS);
      applyPatch(doc as unknown as Record<string, unknown>, operation.patch);
      return;
    }
    case 'page.add': {
      const page = structuredClone(operation.page);
      assertId(page.id, 'page id');
      if (doc.pages.some((candidate) => candidate.id === page.id))
        throw new Error(`page "${page.id}" already exists`);
      everyElementId(page);
      insertAfter(doc.pages, page, operation.afterPageId, 'page');
      return;
    }
    case 'page.patch': {
      assertPatch(operation.patch, PAGE_FIELDS);
      applyPatch(
        pageById(doc, operation.pageId) as unknown as Record<string, unknown>,
        operation.patch,
      );
      return;
    }
    case 'page.remove': {
      if (doc.pages.length === 1)
        throw new Error('a workspace must retain at least one page');
      const index = doc.pages.findIndex((page) => page.id === operation.pageId);
      if (index < 0) throw new Error(`unknown page "${operation.pageId}"`);
      doc.pages.splice(index, 1);
      return;
    }
    case 'page.reorder': {
      if (
        operation.pageIds.length !== doc.pages.length ||
        new Set(operation.pageIds).size !== operation.pageIds.length
      )
        throw new Error('page.reorder must contain every page id exactly once');
      const byId = new Map(doc.pages.map((page) => [page.id, page]));
      doc.pages = operation.pageIds.map((id) => {
        const page = byId.get(id);
        if (!page) throw new Error(`unknown page "${id}" in page.reorder`);
        return page;
      });
      return;
    }
    case 'element.add': {
      const page = pageById(doc, operation.pageId);
      const element = structuredClone(record(operation.element, 'element'));
      const id = assertId(element.id, 'element id');
      if (everyElementId(page).has(id))
        throw new Error(`element "${id}" already exists on page "${page.id}"`);
      insertAfter(
        collection(page, operation.kind),
        element,
        operation.afterElementId,
        'element',
      );
      return;
    }
    case 'element.patch': {
      assertPatch(operation.patch, null);
      const values = collection(
        pageById(doc, operation.pageId),
        operation.kind,
      );
      const element = values.find(
        (candidate) => candidate.id === operation.elementId,
      );
      if (!element)
        throw new Error(
          `unknown ${operation.kind} element "${operation.elementId}"`,
        );
      applyPatch(element, operation.patch);
      return;
    }
    case 'element.remove': {
      const values = collection(
        pageById(doc, operation.pageId),
        operation.kind,
      );
      const index = values.findIndex(
        (candidate) => candidate.id === operation.elementId,
      );
      if (index < 0)
        throw new Error(
          `unknown ${operation.kind} element "${operation.elementId}"`,
        );
      values.splice(index, 1);
      return;
    }
    case 'element.reorder': {
      const values = collection(
        pageById(doc, operation.pageId),
        operation.kind,
      );
      if (
        operation.elementIds.length !== values.length ||
        new Set(operation.elementIds).size !== operation.elementIds.length
      )
        throw new Error(
          'element.reorder must contain every collection id exactly once',
        );
      const byId = new Map(
        values.map((element) => [String(element.id), element]),
      );
      const reordered = operation.elementIds.map((id) => {
        const element = byId.get(id);
        if (!element)
          throw new Error(`unknown element "${id}" in element.reorder`);
        return element;
      });
      (pageById(doc, operation.pageId)[operation.kind] as unknown) = reordered;
      return;
    }
  }
}

/** Apply a batch atomically in memory and normalize it through the document parser. */
export function applyOperations(
  source: TopologyDocument,
  operations: WorkspaceOperation[],
): TopologyDocument {
  validateOperations(operations);
  const next = structuredClone(source);
  for (const operation of operations) applyOperation(next, operation);
  const parsed = parseDoc(next);
  if (!parsed)
    throw new Error('operations produced an invalid topology document');
  return parsed;
}

function patchFor(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: readonly string[],
): FieldPatch | null {
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  for (const field of fields) {
    if (equal(before[field], after[field])) continue;
    if (after[field] === undefined) unset.push(field);
    else set[field] = structuredClone(after[field]);
  }
  return Object.keys(set).length || unset.length
    ? {
        ...(Object.keys(set).length ? { set } : {}),
        ...(unset.length ? { unset } : {}),
      }
    : null;
}

function diffCollection(
  pageId: string,
  kind: ElementKind,
  before: Array<Record<string, unknown>>,
  after: Array<Record<string, unknown>>,
): WorkspaceOperation[] {
  const operations: WorkspaceOperation[] = [];
  const oldById = new Map(
    before.map((element) => [String(element.id), element]),
  );
  const newById = new Map(
    after.map((element) => [String(element.id), element]),
  );

  for (const element of before) {
    const id = String(element.id);
    if (!newById.has(id))
      operations.push({ type: 'element.remove', pageId, kind, elementId: id });
  }

  let previousId: string | null = null;
  for (const element of after) {
    const id = String(element.id);
    const previous = oldById.get(id);
    if (!previous) {
      operations.push({
        type: 'element.add',
        pageId,
        kind,
        element: structuredClone(element),
        afterElementId: previousId,
      });
    } else {
      const keys = new Set([...Object.keys(previous), ...Object.keys(element)]);
      keys.delete('id');
      const patch = patchFor(previous, element, [...keys]);
      if (patch)
        operations.push({
          type: 'element.patch',
          pageId,
          kind,
          elementId: id,
          patch,
        });
    }
    previousId = id;
  }

  const beforeIds = before.map((element) => String(element.id));
  const afterIds = after.map((element) => String(element.id));
  // Adds/removes already establish the desired order when the surviving items
  // retain relative order. Emit an explicit reorder only when that is not true.
  const survivingBefore = beforeIds.filter((id) => newById.has(id));
  const survivingAfter = afterIds.filter((id) => oldById.has(id));
  if (!equal(survivingBefore, survivingAfter))
    operations.push({
      type: 'element.reorder',
      pageId,
      kind,
      elementIds: afterIds,
    });
  return operations;
}

/**
 * Browser compatibility adapter: compute semantic operations from two snapshots
 * already resident in the browser. No document or diff is sent to an agent.
 */
export function diffDocuments(
  before: TopologyDocument,
  after: TopologyDocument,
): WorkspaceOperation[] {
  const operations: WorkspaceOperation[] = [];
  const docPatch = patchFor(
    before as unknown as Record<string, unknown>,
    after as unknown as Record<string, unknown>,
    DOCUMENT_FIELDS,
  );
  if (docPatch) operations.push({ type: 'document.patch', patch: docPatch });

  const oldPages = new Map(before.pages.map((page) => [page.id, page]));
  const newPages = new Map(after.pages.map((page) => [page.id, page]));
  let previousPageId: string | null = null;
  for (const page of after.pages) {
    const previous = oldPages.get(page.id);
    if (!previous) {
      operations.push({
        type: 'page.add',
        page: structuredClone(page),
        afterPageId: previousPageId,
      });
    } else {
      const pagePatch = patchFor(
        previous as unknown as Record<string, unknown>,
        page as unknown as Record<string, unknown>,
        PAGE_FIELDS,
      );
      if (pagePatch)
        operations.push({
          type: 'page.patch',
          pageId: page.id,
          patch: pagePatch,
        });
      for (const kind of ELEMENT_KINDS)
        operations.push(
          ...diffCollection(
            page.id,
            kind,
            collection(previous, kind),
            collection(page, kind),
          ),
        );
    }
    previousPageId = page.id;
  }

  // Add replacement pages before removing old ones so a whole-document switch
  // never transiently violates the invariant that a document retains one page.
  for (const page of before.pages)
    if (!newPages.has(page.id))
      operations.push({ type: 'page.remove', pageId: page.id });

  const beforeOrder = before.pages.map((page) => page.id);
  const afterOrder = after.pages.map((page) => page.id);
  const survivingBefore = beforeOrder.filter((id) => newPages.has(id));
  const survivingAfter = afterOrder.filter((id) => oldPages.has(id));
  if (!equal(survivingBefore, survivingAfter))
    operations.push({ type: 'page.reorder', pageIds: afterOrder });
  return operations;
}

function patchTargets(prefix: string, patch: FieldPatch): string[] {
  return [...Object.keys(patch.set ?? {}), ...(patch.unset ?? [])].map(
    (field) => `${prefix}/${targetSegment(field)}`,
  );
}

/**
 * Targets are paths. Escape each dynamic segment independently so an ID like
 * "core1/eth0" cannot match "core1/**" (#306). Only syntax added here may
 * introduce a wildcard. The stored operation retains its literal IDs.
 */
export function operationTargets(operation: WorkspaceOperation): string[] {
  switch (operation.type) {
    case 'document.patch':
      return patchTargets('document/field', operation.patch);
    case 'page.add':
      return [
        `page/${targetSegment(operation.page.id)}/**`,
        `document/pages/order/${targetSegment(operation.page.id)}`,
      ];
    case 'page.patch':
      return patchTargets(
        `page/${targetSegment(operation.pageId)}/field`,
        operation.patch,
      );
    case 'page.remove':
      return [
        `page/${targetSegment(operation.pageId)}/**`,
        `document/pages/order/${targetSegment(operation.pageId)}`,
      ];
    case 'page.reorder':
      return ['document/pages/order/**'];
    case 'element.add':
      return [
        `page/${targetSegment(operation.pageId)}/element/${targetSegment(operation.kind)}/${targetSegment(String(operation.element.id))}/**`,
        `page/${targetSegment(operation.pageId)}/collection/${targetSegment(operation.kind)}/order/${targetSegment(String(operation.element.id))}`,
        ...sourceTargets(
          operation.pageId,
          operation.kind,
          (operation.element as { source?: unknown }).source,
        ),
      ];
    case 'element.patch':
      return [
        ...patchTargets(
          `page/${targetSegment(operation.pageId)}/element/${targetSegment(operation.kind)}/${targetSegment(operation.elementId)}/field`,
          operation.patch,
        ),
        ...sourceTargets(
          operation.pageId,
          operation.kind,
          operation.patch.set?.source,
        ),
      ];
    case 'element.remove':
      return [
        `page/${targetSegment(operation.pageId)}/element/${targetSegment(operation.kind)}/${targetSegment(operation.elementId)}/**`,
        `page/${targetSegment(operation.pageId)}/collection/${targetSegment(operation.kind)}/order/${targetSegment(operation.elementId)}`,
      ];
    case 'element.reorder':
      return [
        `page/${targetSegment(operation.pageId)}/collection/${targetSegment(operation.kind)}/order/**`,
      ];
  }
}

/**
 * Source identity as a conflict target (proposal 0006 review). An `element.add`
 * or `element.patch` that binds a `source` {system, kind, id} claims that
 * identity on the page, so a delayed proposal normalized to `element.add`
 * conflicts — instead of creating a second element — when another revision
 * bound the same source under a different element id in the meantime. The
 * components go through `targetSegment`, which percent-encodes `/` (a path
 * separator) and, unlike bare `encodeURIComponent`, also `*` — otherwise an
 * external id of `**` would end the target in `/**` and `targetConflict`
 * would read it as a prefix wildcard over the whole source namespace.
 */
function targetSegment(value: string): string {
  return encodeURIComponent(value).replace(/\*/g, '%2A');
}

function sourceTargets(
  pageId: string,
  kind: string,
  source: unknown,
): string[] {
  if (!source || typeof source !== 'object') return [];
  const ref = source as { system?: unknown; kind?: unknown; id?: unknown };
  if (
    typeof ref.system !== 'string' ||
    typeof ref.kind !== 'string' ||
    typeof ref.id !== 'string'
  )
    return [];
  return [
    `page/${targetSegment(pageId)}/source/${targetSegment(kind)}/${targetSegment(ref.system)}/${targetSegment(ref.kind)}/${targetSegment(ref.id)}`,
  ];
}

function targetConflict(a: string, b: string): boolean {
  if (a === b) return true;
  const ap = a.endsWith('/**') ? a.slice(0, -3) : null;
  const bp = b.endsWith('/**') ? b.slice(0, -3) : null;
  return (
    (ap !== null && (b === ap || b.startsWith(`${ap}/`))) ||
    (bp !== null && (a === bp || a.startsWith(`${bp}/`)))
  );
}

export function conflictingTargets(
  incoming: WorkspaceOperation[],
  committed: WorkspaceOperation[],
): string[] {
  const a = incoming.flatMap(operationTargets);
  const b = committed.flatMap(operationTargets);
  const conflicts = new Set<string>();
  for (const left of a)
    for (const right of b) if (targetConflict(left, right)) conflicts.add(left);
  return [...conflicts].sort();
}

/**
 * One committed revision as conflict attribution sees it (issue #269): its
 * operations plus the identity of what wrote them. `author` is the content
 * author — an accepted proposal's creator, or the committing actor for a
 * direct commit — and is omitted when the coordinator cannot recover it.
 */
export interface CommittedChange {
  revision: number;
  operationId: string;
  proposalId?: string;
  author?: WorkspaceActor;
  operations: WorkspaceOperation[];
}

/** Attributed `value`s larger than this are omitted from the result. */
const MAX_ATTRIBUTED_VALUE_BYTES = 4096;

const FIELD_MARKER = '/field/';

/** The value a patch operation `set`s for a `.../field/<name>` target, if any. */
function patchSetValue(
  operation: WorkspaceOperation,
  target: string,
): { value: unknown } | null {
  if (
    operation.type !== 'document.patch' &&
    operation.type !== 'page.patch' &&
    operation.type !== 'element.patch'
  )
    return null;
  const at = target.lastIndexOf(FIELD_MARKER);
  if (at < 0) return null;
  const field = decodeURIComponent(target.slice(at + FIELD_MARKER.length));
  const set = operation.patch.set;
  if (!set || !Object.prototype.hasOwnProperty.call(set, field)) return null;
  return { value: set[field] };
}

function compactActor(
  actor: WorkspaceActor,
): Pick<WorkspaceActor, 'kind' | 'id' | 'label'> {
  return {
    kind: actor.kind,
    id: actor.id,
    ...(actor.label ? { label: actor.label } : {}),
  };
}

/**
 * Per-target attribution of the conflicts between `incoming` and the
 * `committed` changes (in revision order): for every incoming target that
 * collides, the LAST committed write to touch it (issue #269).
 *
 * Identical writes commute: when the incoming operation is a patch that `set`s
 * a field to a value deep-equal to what the last colliding commit set it to,
 * the document already carries that value and the target is not a conflict.
 * Removals, adds and reorders are never dropped this way.
 */
export function conflictAttribution(
  incoming: WorkspaceOperation[],
  committed: CommittedChange[],
): ConflictAttribution[] {
  const writes: Array<{
    target: string;
    change: CommittedChange;
    operation: WorkspaceOperation;
  }> = [];
  for (const change of committed)
    for (const operation of change.operations)
      for (const target of operationTargets(operation))
        writes.push({ target, change, operation });
  const byTarget = new Map<string, ConflictAttribution>();
  for (const operation of incoming) {
    for (const target of operationTargets(operation)) {
      let last: (typeof writes)[number] | null = null;
      for (const write of writes)
        if (targetConflict(target, write.target)) last = write;
      if (!last) continue;
      const committedValue =
        last.target === target ? patchSetValue(last.operation, target) : null;
      const incomingValue = committedValue
        ? patchSetValue(operation, target)
        : null;
      if (
        committedValue &&
        incomingValue &&
        equal(committedValue.value, incomingValue.value)
      ) {
        // A later incoming op on the same field decides; an earlier differing
        // write is cancelled by this identical one.
        byTarget.delete(target);
        continue;
      }
      const { change } = last;
      byTarget.set(target, {
        target,
        revision: change.revision,
        operationId: change.operationId,
        ...(change.proposalId ? { proposalId: change.proposalId } : {}),
        ...(change.author ? { author: compactActor(change.author) } : {}),
        operationType: last.operation.type,
        ...(committedValue &&
        JSON.stringify(committedValue.value) !== undefined &&
        new TextEncoder().encode(JSON.stringify(committedValue.value))
          .byteLength <= MAX_ATTRIBUTED_VALUE_BYTES
          ? { value: structuredClone(committedValue.value) }
          : {}),
      });
    }
  }
  return [...byTarget.values()].sort((a, b) =>
    a.target < b.target ? -1 : a.target > b.target ? 1 : 0,
  );
}

/** Same author identity: kind and id (a session is not an identity). */
export function sameAuthor(
  a: Pick<WorkspaceActor, 'kind' | 'id'>,
  b: Pick<WorkspaceActor, 'kind' | 'id'>,
): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/**
 * Same-author supersede (issue #269): the conflicting targets that `author`
 * may overwrite because every one of them was last written by that same
 * author — through an accepted proposal of theirs or their own direct commit
 * — and none collides with a removal. Returns null when any conflict was last
 * written by someone else, by an unattributed change, or by a
 * `page.remove` / `element.remove`. `alsoTheirs` are revisions that count as
 * the author's whoever wrote them.
 */
export function supersededTargets(
  conflicts: ConflictAttribution[],
  author: Pick<WorkspaceActor, 'kind' | 'id'>,
  alsoTheirs?: ReadonlySet<number>,
): string[] | null {
  if (!conflicts.length) return null;
  for (const conflict of conflicts) {
    if (
      conflict.operationType === 'page.remove' ||
      conflict.operationType === 'element.remove'
    )
      return null;
    if (alsoTheirs?.has(conflict.revision)) continue;
    if (!conflict.author || !sameAuthor(conflict.author, author)) return null;
  }
  return conflicts.map((conflict) => conflict.target);
}

export function operationPageIds(operation: WorkspaceOperation): string[] {
  switch (operation.type) {
    case 'document.patch':
    case 'page.reorder':
      return [];
    case 'page.add':
      return [operation.page.id];
    default:
      return [operation.pageId];
  }
}

/** A selected operation that references an element or page which only an
 * *unselected* operation in the same proposal would create. */
export interface SubsetDependencyError {
  /** Index (into the proposal's operations) of the selected op that can't stand alone. */
  index: number;
  /** Index of the unselected operation that would create the missing element/page. */
  dependsOnIndex: number;
  /** The element or page id that would be left dangling. */
  missingId: string;
  kind: 'page' | 'element';
}

/** The outbound id references an element carries, mirroring the cascade model in
 * `api/edit.ts` (link endpoints, marker node/flow, flow-path waypoints, zone
 * members + parent). `node`/`anchor` carry no outbound references. Works on both
 * a full element and a patch's `set` map, since both name the same fields. */
function elementRefIds(
  kind: ElementKind,
  fields: Record<string, unknown>,
): string[] {
  const ids: string[] = [];
  const push = (v: unknown): void => {
    if (typeof v === 'string') ids.push(v);
  };
  const pushAll = (v: unknown): void => {
    if (Array.isArray(v)) for (const x of v) push(x);
  };
  switch (kind) {
    case 'links':
      push(fields.from);
      push(fields.to);
      break;
    case 'policyMarkers':
      push(fields.nodeId);
      push(fields.flowPathId);
      break;
    case 'flowPaths':
      pushAll(fields.waypoints);
      break;
    case 'zones':
      pushAll(fields.nodes);
      push(fields.parentZone);
      break;
  }
  return ids;
}

const subsetElemKey = (pageId: string, id: string): string => `${pageId} ${id}`;

/**
 * Validate that a chosen subset of a proposal's operations can stand on its own.
 * A selected operation must not reference an element or page that only an
 * *unselected* operation in the same proposal creates — accepting it alone would
 * leave a dangling reference. Returns one entry per unmet dependency (empty ⇒ the
 * subset is self-contained). Ids that already exist in the base document are not
 * created here, so references to them never count as a dependency. Relies on the
 * proposal being internally well-ordered (a creation precedes its references),
 * which holds for any proposal that applies cleanly as a whole.
 */
export function subsetDependencyErrors(
  operations: WorkspaceOperation[],
  selectedIndices: Iterable<number>,
): SubsetDependencyError[] {
  const selected = new Set<number>(selectedIndices);
  // Ids created *within* this proposal → the op index that creates them.
  const pageCreator = new Map<string, number>();
  const elementCreator = new Map<string, number>();
  operations.forEach((op, i) => {
    if (op.type === 'page.add') pageCreator.set(op.page.id, i);
    else if (op.type === 'element.add')
      elementCreator.set(subsetElemKey(op.pageId, String(op.element.id)), i);
  });

  const errors: SubsetDependencyError[] = [];
  const seen = new Set<string>();
  const needPage = (index: number, pageId: string): void => {
    const creator = pageCreator.get(pageId);
    if (creator === undefined || selected.has(creator)) return;
    const key = `${index}:page:${pageId}`;
    if (seen.has(key)) return;
    seen.add(key);
    errors.push({
      index,
      dependsOnIndex: creator,
      missingId: pageId,
      kind: 'page',
    });
  };
  const needElement = (index: number, pageId: string, id: string): void => {
    const creator = elementCreator.get(subsetElemKey(pageId, id));
    if (creator === undefined || selected.has(creator)) return;
    const key = `${index}:element:${subsetElemKey(pageId, id)}`;
    if (seen.has(key)) return;
    seen.add(key);
    errors.push({
      index,
      dependsOnIndex: creator,
      missingId: id,
      kind: 'element',
    });
  };

  operations.forEach((op, index) => {
    if (!selected.has(index)) return;
    switch (op.type) {
      case 'document.patch':
      case 'page.reorder':
      case 'page.add':
        // page.add is self-contained: the whole page + its inner refs arrive together.
        break;
      case 'page.patch':
      case 'page.remove':
        needPage(index, op.pageId);
        break;
      case 'element.add':
        needPage(index, op.pageId);
        for (const ref of elementRefIds(op.kind, op.element))
          needElement(index, op.pageId, ref);
        break;
      case 'element.patch':
        needPage(index, op.pageId);
        needElement(index, op.pageId, op.elementId);
        if (op.patch.set)
          for (const ref of elementRefIds(op.kind, op.patch.set))
            needElement(index, op.pageId, ref);
        break;
      case 'element.remove':
        needPage(index, op.pageId);
        needElement(index, op.pageId, op.elementId);
        break;
      case 'element.reorder':
        needPage(index, op.pageId);
        for (const id of op.elementIds) needElement(index, op.pageId, id);
        break;
    }
  });
  return errors;
}

export function describeOperation(operation: WorkspaceOperation): string {
  switch (operation.type) {
    case 'document.patch':
      return `Document: ${operationTargets(operation)
        .map((t) => decodeURIComponent(t.split('/').at(-1)!))
        .join(', ')}`;
    case 'page.add':
      return `Add page "${operation.page.name}" (${operation.page.id})`;
    case 'page.patch':
      return `Update page ${operation.pageId}: ${operationTargets(operation)
        .map((t) => decodeURIComponent(t.split('/').at(-1)!))
        .join(', ')}`;
    case 'page.remove':
      return `Remove page ${operation.pageId}`;
    case 'page.reorder':
      return `Reorder ${operation.pageIds.length} pages`;
    case 'element.add':
      return `Add ${operation.kind} element ${String(operation.element.id)} on ${operation.pageId}`;
    case 'element.patch':
      return `Update ${operation.elementId} on ${operation.pageId}: ${operationTargets(
        operation,
      )
        .map((t) => decodeURIComponent(t.split('/').at(-1)!))
        .join(', ')}`;
    case 'element.remove':
      return `Remove ${operation.elementId} from ${operation.pageId}`;
    case 'element.reorder':
      return `Reorder ${operation.kind} on ${operation.pageId}`;
  }
}

export function summarizeOperations(
  operations: WorkspaceOperation[],
): OperationSummary {
  const byType: Record<string, number> = {};
  const pages = new Set<string>();
  const elements = new Set<string>();
  for (const operation of operations) {
    byType[operation.type] = (byType[operation.type] ?? 0) + 1;
    for (const pageId of operationPageIds(operation)) pages.add(pageId);
    if (operation.type === 'element.add')
      elements.add(String(operation.element.id));
    if (
      operation.type === 'element.patch' ||
      operation.type === 'element.remove'
    )
      elements.add(operation.elementId);
    if (operation.type === 'element.reorder')
      for (const id of operation.elementIds) elements.add(id);
  }
  return {
    count: operations.length,
    byType,
    affectedPageIds: [...pages].sort(),
    affectedElementIds: [...elements].sort().slice(0, 200),
    descriptions: operations.slice(0, 100).map(describeOperation),
  };
}
