/**
 * Resizing by the corner handles: which nodes have them, what a drag writes,
 * and that it is a gesture like the others (one undo step, Esc takes it back).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { NodeConfig } from '../vendor/topology-ds.js';
import { drawnBounds } from '../api/geometry.js';
import { validateDocument } from '../api/validate.js';
import { getNodeType, nodeCatalog } from '../api/catalog.js';
import { resizeSpec } from './resize.js';
import {
  blankPage,
  expectPublished,
  harness,
  installEditorGlobals,
  type Harness,
} from './test-harness.js';

beforeAll(installEditorGlobals);

function one(node: Partial<NodeConfig> & { type: string }): Harness {
  const page = blankPage();
  page.nodes.push({ id: 'n', x: 400, y: 300, label: 'N', ...node });
  const h = harness(page);
  h.editor.toggleSnap(); // off: sizes below are exact
  h.editor.focusNode('n');
  return h;
}
const node = (h: Harness): NodeConfig => h.editor.page.nodes[0]!;
/** The south-east handle, on the corner of the selection outline. */
function se(h: Harness): { x: number; y: number } {
  const b = drawnBounds(node(h));
  return { x: b.x + b.w + 6, y: b.y + b.h + 6 };
}
function dragSe(h: Harness, dx: number, dy: number, init = {}): void {
  const from = se(h);
  h.drag(from, { x: from.x + dx, y: from.y + dy }, init);
}

describe('a cloud', () => {
  for (const type of ['cloud', 'overlayCloud', 'saas'])
    it(`${type}: the dragged corner moves, the opposite one stays`, () => {
      const h = one({ type });
      const before = drawnBounds(node(h));
      expectPublished(h.editor, () => dragSe(h, 60, 40));
      const after = drawnBounds(node(h));
      expect(after).toEqual({
        x: before.x,
        y: before.y,
        w: before.w + 60,
        h: before.h + 40,
      });
      expect(node(h)).toMatchObject({
        shapeWidth: before.w + 60,
        shapeHeight: before.h + 40,
      });
      expect(h.editor.selectedNodeIds()).toEqual(['n']);
      h.editor.undo();
      expect(node(h).shapeWidth).toBeUndefined();
      expect(node(h)).toMatchObject({ x: 400, y: 300 });
    });

  it('Alt keeps the centre, Shift the proportions', () => {
    const alt = one({ type: 'cloud' });
    dragSe(alt, 30, 10, { altKey: true });
    expect(node(alt)).toMatchObject({
      x: 400,
      y: 300,
      shapeWidth: 184,
      shapeHeight: 88,
    });
    const shift = one({ type: 'cloud' });
    const from = se(shift);
    // Shift is held once the drag is under way (Shift + press selects).
    shift.down(from.x, from.y);
    shift.move(from.x + 124, from.y, { shiftKey: true });
    shift.up(from.x + 124, from.y);
    expect(node(shift)).toMatchObject({ shapeWidth: 248, shapeHeight: 136 });
  });

  it('stops at its smallest size instead of turning inside out', () => {
    const h = one({ type: 'cloud' });
    dragSe(h, -400, -400);
    expect(node(h)).toMatchObject({ shapeWidth: 24, shapeHeight: 24 });
    expect(drawnBounds(node(h))).toMatchObject({ x: 338, y: 266 });
  });

  it('the dragged corner lands on the grid while snapping is on', () => {
    const h = one({ type: 'cloud' });
    h.editor.toggleSnap();
    dragSe(h, 55, 37);
    const b = drawnBounds(node(h));
    expect((b.x + b.w) % 10).toBe(0);
    expect((b.y + b.h) % 10).toBe(0);
  });
});

describe('the gesture', () => {
  it('Esc takes it back, and leaves no undo step', () => {
    const h = one({ type: 'cloud' });
    const from = se(h);
    h.down(from.x, from.y);
    h.move(from.x + 50, from.y + 50);
    expect(node(h).shapeWidth).toBe(174);
    h.editor.clearSelection();
    expect(node(h).shapeWidth).toBeUndefined();
    expect(h.editor.canUndo()).toBe(false);
    expect(h.editor.selectedNodeIds()).toEqual(['n']);
  });

  it('a click on a handle changes nothing and keeps the selection', () => {
    const h = one({ type: 'cloud' });
    const at = se(h);
    h.click(at.x, at.y);
    expect(h.editor.canUndo()).toBe(false);
    expect(h.editor.selectedNodeIds()).toEqual(['n']);
  });

  it('zoomed far out, the middle of a node still drags it', () => {
    const page = blankPage();
    page.nodes.push({ id: 'n', type: 'shape:square', x: 4000, y: 3000 });
    const h = harness(page, 10000);
    h.editor.toggleSnap();
    h.editor.focusNode('n');
    h.drag({ x: 4000, y: 3000 }, { x: 4300, y: 3000 });
    expect(node(h)).toMatchObject({ x: 4300, y: 3000 });
    expect(node(h).shapeSize).toBeUndefined();
  });
});

describe('which nodes have handles', () => {
  const handles = (h: Harness): number =>
    h.overlay.innerHTML.match(/data-resize=/g)?.length ?? 0;

  it('one selected, unlocked node with a size of its own', () => {
    expect(handles(one({ type: 'cloud' }))).toBe(4);
    expect(handles(one({ type: 'router' }))).toBe(0);
    expect(handles(one({ type: 'cloud', locked: true }))).toBe(0);
    // An overlay drawn around other nodes is sized by them.
    expect(handles(one({ type: 'overlayCloud', spans: ['a', 'b'] }))).toBe(0);
    const two = one({ type: 'cloud' });
    two.editor.page.nodes.push({ id: 'm', type: 'cloud', x: 700, y: 300 });
    two.editor.selectAll();
    expect(handles(two)).toBe(0);
  });

  it('every type drags the fields the catalog gives it', () => {
    for (const { type } of nodeCatalog()) {
      const spec = resizeSpec({ id: 'n', type, x: 0, y: 0 });
      const sizes = (getNodeType(type)?.fields ?? [])
        .map((f) => f.key)
        .filter((k) =>
          /^(shapeWidth|shapeHeight|imageW|imageH|width)$/.test(k),
        );
      expect(spec?.keys.filter((k) => k !== 'shapeSize') ?? [], type).toEqual(
        sizes,
      );
    }
  });

  it('shapes, images and text boxes resize too', () => {
    const square = one({ type: 'shape:square', shapeSize: 40 });
    dragSe(square, 20, 5);
    expect(node(square).shapeSize).toBe(60);
    const image = one({ type: 'image' });
    dragSe(image, 24, 8);
    expect(node(image)).toMatchObject({ imageW: 120, imageH: 80 });
    const text = one({ type: 'callout', label: 'Some words to wrap' });
    dragSe(text, 40, 70);
    expect(node(text)).toMatchObject({ width: 200, y: 300 });
  });
});

it('a cloud size that is not a positive number is reported', () => {
  const page = blankPage();
  page.nodes.push({ id: 'n', type: 'cloud', x: 1, y: 1, shapeWidth: -5 });
  const problems = validateDocument({
    title: 'T',
    customNodes: [],
    pages: [page],
  });
  expect(JSON.stringify(problems)).toContain('shapeWidth');
});
