import { beforeAll, describe, expect, it } from 'vitest';
import type { Page } from '../pages/model.js';
import {
  blankPage,
  expectPublished,
  harness,
  installEditorGlobals,
} from './test-harness.js';

beforeAll(installEditorGlobals);

function scene(): Page {
  const page = blankPage();
  page.nodes.push(
    { id: 'a', type: 'router', x: 200, y: 200, label: 'A' },
    { id: 'b', type: 'router', x: 500, y: 200, label: 'B' },
    { id: 'c', type: 'router', x: 800, y: 200, label: 'C' },
    { id: 'd', type: 'router', x: 800, y: 500, label: 'D' },
  );
  page.links.push(
    { id: 'ab', type: 'line', from: 'a', to: 'b' },
    { id: 'bc', type: 'line', from: 'b', to: 'c' },
    { id: 'cd', type: 'line', from: 'c', to: 'd' },
  );
  page.flowPaths.push({ id: 'f', waypoints: ['a', 'b', 'c', 'd'] });
  return page;
}

describe('deleting on the canvas what a flow runs along', () => {
  it('records the gap, publishes it, and undo takes it back', () => {
    const h = harness(scene());
    h.click(500, 200);
    expectPublished(h.editor, () => h.editor.deleteSelected());
    expect(h.editor.page.flowPaths[0]).toEqual({
      id: 'f',
      waypoints: ['a', 'c', 'd'],
      gaps: [['a', 'c']],
    });
    h.editor.undo();
    expect(h.editor.page.flowPaths[0]).toEqual(scene().flowPaths[0]);
  });

  it('a link and the node next to it, deleted together, leave one gap', () => {
    const h = harness(scene());
    h.editor.selectElement('link', 'cd');
    h.editor.deleteSelected();
    expect(h.editor.page.flowPaths[0]!.gaps).toEqual([['c', 'd']]);
    h.click(800, 200);
    expectPublished(h.editor, () => h.editor.deleteSelected());
    expect(h.editor.page.flowPaths[0]).toEqual({
      id: 'f',
      waypoints: ['a', 'b', 'd'],
      gaps: [['b', 'd']],
    });
  });
});
