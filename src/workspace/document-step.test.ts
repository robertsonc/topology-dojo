import { describe, expect, it } from 'vitest';
import { blankPage, type TopologyDocument } from '../pages/model.js';
import * as documentSteps from './document-step.js';
import type { ChangesResult, WorkspaceOperation } from './model.js';
import { applyOperations, summarizeOperations } from './operations.js';

function diagram(): TopologyDocument {
  const page = (id: string, node: string) => ({
    ...blankPage(id),
    id,
    nodes: [{ id: node, type: 'switch', x: 100, y: 100, label: node }],
  });
  return {
    title: 'T',
    customNodes: [],
    pages: [page('p1', 'a'), page('p2', 'b')],
  } as TopologyDocument;
}

const label = (
  pageId: string,
  elementId: string,
  text: string,
): WorkspaceOperation => ({
  type: 'element.patch',
  pageId,
  kind: 'nodes',
  elementId,
  patch: { set: { label: text } },
});
const addNode = (pageId: string, id: string): WorkspaceOperation =>
  ({
    type: 'element.add',
    pageId,
    kind: 'nodes',
    element: { id, type: 'switch', x: 300, y: 300 },
  }) as WorkspaceOperation;

function change(
  revision: number,
  source: string,
  operations: WorkspaceOperation[],
): ChangesResult['changes'][number] {
  return {
    revision,
    baseRevision: revision - 1,
    operationId: `op_${revision}`,
    source,
    actor: { kind: 'agent', id: 'x' },
    createdAt: '',
    summary: summarizeOperations(operations),
    operations,
  } as ChangesResult['changes'][number];
}

const labels = (document: TopologyDocument) =>
  document.pages.flatMap((p) => p.nodes.map((n) => n.label ?? n.id));

const { takeDocumentStep } = documentSteps;
const assistantSteps = (
  ...args: Parameters<typeof documentSteps.assistantSteps>
) => documentSteps.assistantSteps(...args)!;

describe('assistant turns as undo steps', () => {
  it('goes back and forth over both pages of a turn', () => {
    const live = diagram();
    const [step] = assistantSteps(live, [
      change(1, 'in-ui-agent', [label('p1', 'a', 'A2'), addNode('p2', 'c')]),
    ]);
    expect(step).toMatchObject({ id: 'op_1', pageIds: ['p1', 'p2'] });
    expect(labels(step!.after)).toEqual(['A2', 'b', 'c']);
    const undone = takeDocumentStep(step!, step!.after, 'undo')!;
    expect(undone).toEqual(live);
    expect(takeDocumentStep(step!, undone, 'redo')).toEqual(step!.after);
  });

  it('keeps what was changed elsewhere since, and refuses an overlap', () => {
    const [step] = assistantSteps(diagram(), [
      change(1, 'in-ui-agent', [label('p1', 'a', 'A2'), addNode('p2', 'c')]),
    ]);
    const later = applyOperations(step!.after, [label('p2', 'b', 'Mine')]);
    expect(labels(takeDocumentStep(step!, later, 'undo')!)).toEqual([
      'a',
      'Mine',
    ]);
    const same = applyOperations(step!.after, [label('p1', 'a', 'Mine')]);
    expect(takeDocumentStep(step!, same, 'undo')).toBeNull();
    // The added node now carries a link: removing it would break that.
    const linked = applyOperations(step!.after, [
      {
        type: 'element.add',
        pageId: 'p2',
        kind: 'links',
        element: { id: 'l', type: 'line', from: 'b', to: 'c' },
      },
    ]);
    expect(takeDocumentStep(step!, linked, 'undo')).toBeNull();
  });

  it('takes back a page name whatever else is wrong on that page', () => {
    const rename: WorkspaceOperation = {
      type: 'page.patch',
      pageId: 'p1',
      patch: { set: { name: 'Campus' } },
    };
    const [step] = assistantSteps(diagram(), [
      change(1, 'in-ui-agent', [rename]),
    ]);
    const faulty = applyOperations(step!.after, [
      {
        type: 'element.add',
        pageId: 'p1',
        kind: 'links',
        element: { id: 'l', type: 'line', from: 'a', to: 'gone' },
      },
    ]);
    const undone = takeDocumentStep(step!, faulty, 'undo');
    expect(undone?.pages[0]).toMatchObject({
      name: 'p1',
      links: [{ id: 'l' }],
    });
  });

  it('undoes the rest when a page of the turn was deleted since', () => {
    const [step] = assistantSteps(diagram(), [
      change(1, 'in-ui-agent', [label('p1', 'a', 'A2'), addNode('p2', 'c')]),
    ]);
    const deleted = {
      ...step!.after,
      pages: step!.after.pages.filter((page) => page.id !== 'p2'),
    };
    const undone = takeDocumentStep(step!, deleted, 'undo')!;
    expect(undone.pages.map((page) => page.id)).toEqual(['p1']);
    expect(labels(undone)).toEqual(['a']);
    expect(takeDocumentStep(step!, undone, 'redo')).toEqual(deleted);
  });

  it('is one step per turn, and none for the changes of others', () => {
    const live = applyOperations(diagram(), [label('p1', 'a', 'Mine')]);
    const steps = assistantSteps(
      live,
      [
        change(1, 'ui', [label('p1', 'a', 'Mine')]),
        change(2, 'agent-lease', [label('p2', 'b', 'Remote')]),
        change(3, 'in-ui-agent', [addNode('p1', 'c')]),
        change(4, 'in-ui-agent', [addNode('p1', 'd')]),
      ],
      'op_1',
    );
    expect(steps.map((step) => step.id)).toEqual(['op_3', 'op_4']);
    const [first, second] = steps;
    const one = takeDocumentStep(second!, second!.after, 'undo')!;
    expect(labels(one)).toEqual(['Mine', 'c', 'Remote']);
    expect(labels(takeDocumentStep(first!, one, 'undo')!)).toEqual([
      'Mine',
      'Remote',
    ]);
  });

  it('says so when the revisions do not fit the canvas', () => {
    expect(
      assistantSteps(diagram(), [
        change(1, 'in-ui-agent', [label('p1', 'gone', 'x')]),
      ]),
    ).toBeNull();
    const { operations: _left, ...summary } = change(1, 'in-ui-agent', []);
    expect(assistantSteps(diagram(), [summary])).toBeNull();
  });
});
