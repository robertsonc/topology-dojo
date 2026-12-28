import { describe, expect, it } from 'vitest';
import type { TurnChange } from '../agent/model.js';
import {
  changeSummary,
  prepareProblem,
  selectionProblem,
  starterRequests,
  workSummary,
} from './agent-chat.js';

const change = (operations: number, ...names: string[]): TurnChange => ({
  revision: 5,
  operations,
  pages: names.map((name, i) => ({ id: `p${i}`, name })),
  checkpointId: 'cp',
});

describe('the drawer’s words', () => {
  it('say what was changed and where', () => {
    expect(changeSummary(change(1, 'Core'))).toBe(
      'Applied as revision 5: 1 change on “Core”.',
    );
    expect(changeSummary(change(12, 'Core', 'Edge', 'WAN'))).toBe(
      'Applied as revision 5: 12 changes on “Core”, “Edge” and “WAN”.',
    );
    expect(changeSummary(change(12, 'A', 'B', 'C', 'D'))).toBe(
      'Applied as revision 5: 12 changes on “A”, “B” and 2 more pages.',
    );
    expect(changeSummary(change(1))).toBe(
      'Applied as revision 5: 1 change on the document.',
    );
  });

  it('turn down a selection that would not be told in full', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `e${i}`);
    expect(selectionProblem({})).toBe('');
    expect(selectionProblem({ nodes: ids(150), links: ids(50) })).toBe('');
    expect(selectionProblem({ nodes: ids(150), links: ids(51) })).toContain(
      '201 elements are selected',
    );
  });

  it('count the steps, and the refused ones', () => {
    const step = (ok: boolean) => ({ label: 'x', ok });
    expect(workSummary([step(true)])).toBe('Worked in 1 step');
    expect(workSummary([step(true), step(false), step(true)])).toBe(
      'Worked in 3 steps, 1 refused',
    );
  });

  it('offer things to build on an empty diagram, and to edit on another', () => {
    expect(starterRequests(true)[0]).toBe('Build a 2-spine, 4-leaf fabric');
    expect(starterRequests(false)).toContain('Find problems in this diagram');
  });

  it('say why a turn cannot start', () => {
    for (const problem of [
      'local',
      'shared',
      'offline',
      'conflict',
      'slow',
    ] as const)
      expect(prepareProblem(problem)).toMatch(/\.$/);
  });
});
