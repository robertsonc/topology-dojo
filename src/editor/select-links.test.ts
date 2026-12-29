/**
 * Links in the select-by commands: Select all takes them, and Same type, Same
 * color, Connected nodes and Invert work from a link selection. Links selected
 * together with nodes are part of the block: what acts on "everything
 * selected" covers them, what edits one link stays off.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Page } from '../pages/model.js';
import {
  blankPage,
  expectPublished,
  harness,
  installEditorGlobals,
  type Harness,
} from './test-harness.js';

beforeAll(installEditorGlobals);

/** a —ab— b —bc— c —cd— d, and c —c-an— an1. */
function scene(): Page {
  const page = blankPage();
  page.nodes.push(
    { id: 'a', type: 'router', x: 200, y: 200, label: 'A' },
    { id: 'b', type: 'router', x: 500, y: 200, label: 'B' },
    { id: 'c', type: 'server', x: 500, y: 450, label: 'C' },
    { id: 'd', type: 'server', x: 800, y: 450, label: 'D' },
  );
  page.links.push(
    { id: 'ab', type: 'line', from: 'a', to: 'b' },
    { id: 'bc', type: 'tunnel', from: 'b', to: 'c', color: '#ff0000' },
    { id: 'cd', type: 'line', from: 'c', to: 'd', color: '#ff0000' },
    { id: 'c-an', type: 'line', from: 'c', to: 'an1' },
  );
  page.anchors.push({ id: 'an1', x: 200, y: 620 });
  return page;
}

const ON_AB = { x: 350, y: 200 };
const ON_BC = { x: 500, y: 325 };
const ON_CD = { x: 650, y: 450 };

const nodes = (h: Harness): string[] => [...h.editor.selectedNodeIds()].sort();
const links = (h: Harness): string[] => h.editor.selectedLinkIds();
const anchorCount = (h: Harness): number =>
  h.editor.selectionCount() - nodes(h).length - links(h).length;

describe('Select all', () => {
  it('takes nodes, links and anchors', () => {
    const h = harness(scene());
    h.editor.selectAll();
    expect(nodes(h)).toEqual(['a', 'b', 'c', 'd']);
    expect(links(h)).toEqual(['ab', 'bc', 'cd', 'c-an']);
    expect(anchorCount(h)).toBe(1);
    // Every link is highlighted, and none shows single-link handles.
    expect(h.overlay.innerHTML.match(/data-link-sel/g)).toHaveLength(4);
    expect(h.overlay.innerHTML).not.toContain('data-link-end');
    expect(h.editor.getSelectedLink()).toBeNull();
  });

  it('Delete then clears the page in one undo step', () => {
    const h = harness(scene());
    h.editor.selectAll();
    expectPublished(h.editor, () => h.editor.deleteSelected());
    const { page } = h.editor;
    expect([page.nodes, page.links, page.anchors]).toEqual([[], [], []]);
    h.editor.undo();
    expect(h.editor.page.links).toHaveLength(4);
  });

  it('dragging the block moves everything, anchors included', () => {
    const h = harness(scene());
    h.editor.toggleSnap();
    h.editor.selectAll();
    h.drag({ x: 200, y: 200 }, { x: 230, y: 240 });
    expect(h.editor.page.nodes[3]).toMatchObject({ x: 830, y: 490 });
    expect(h.editor.page.anchors[0]).toMatchObject({ x: 230, y: 660 });
    expect(links(h)).toHaveLength(4);
  });

  it('leaves links on a hidden layer alone', () => {
    const page = scene();
    page.links[0]!.layer = 'u';
    const h = harness(page);
    h.editor.setRenderOpts(() => ({
      layers: [{ id: 'u', defaultVisible: false }],
    }));
    h.editor.selectAll();
    expect(links(h)).not.toContain('ab');
  });

  it('takes no link whose nodes are on a hidden layer: it is not drawn', () => {
    const page = scene();
    for (const n of page.nodes) if (n.id !== 'a' && n.id !== 'b') n.layer = 'u';
    const h = harness(page);
    h.editor.setRenderOpts(() => ({
      layers: [{ id: 'u', defaultVisible: false }],
    }));
    h.editor.selectAll();
    expect(nodes(h)).toEqual(['a', 'b']);
    expect(links(h)).toEqual(['ab']);
    // The anchor only that hidden link ends on goes with it.
    expect(anchorCount(h)).toBe(0);
  });
});

describe('Same type and Same color from a link', () => {
  it('Same type selects the links of that type, the picked one first', () => {
    const h = harness(scene());
    h.click(ON_CD.x, ON_CD.y);
    h.editor.selectSameType();
    expect(links(h)).toEqual(['cd', 'ab', 'c-an']);
    expect(nodes(h)).toEqual([]);
    expect(h.editor.getSelectedLink()?.id).toBe('cd');
  });

  it('Same color compares the colours the links are drawn in', () => {
    const page = scene();
    // Red through a link style, and the default green written out.
    page.links.push(
      { id: 'styled', type: 'line', from: 'a', to: 'd', style: 'red' },
      { id: 'green', type: 'line', from: 'b', to: 'd', color: '#01A982' },
    );
    const opts = () => ({ linkStyles: [{ id: 'red', color: '#FF0000' }] });
    const red = harness(page);
    red.editor.setRenderOpts(opts);
    red.click(500, 260); // on bc, clear of the a–d diagonal
    red.editor.selectSameColor();
    expect(links(red)).toEqual(['bc', 'cd', 'styled']);

    const green = harness(structuredClone(page));
    green.editor.setRenderOpts(opts);
    green.click(ON_AB.x, ON_AB.y);
    green.editor.selectSameColor();
    expect(links(green)).toEqual(['ab', 'c-an', 'green']);
  });

  it('from a node they still select nodes only', () => {
    const h = harness(scene());
    h.editor.focusNode('a');
    h.editor.selectSameType();
    expect(nodes(h)).toEqual(['a', 'b']);
    expect(links(h)).toEqual([]);
  });
});

describe('Connected nodes from a link', () => {
  it('adds the nodes it joins, then a hop per press; the link stays', () => {
    const h = harness(scene());
    h.click(ON_AB.x, ON_AB.y);
    h.editor.growConnected();
    expect(nodes(h)).toEqual(['a', 'b']);
    expect(links(h)).toEqual(['ab']);
    h.editor.growConnected();
    expect(nodes(h)).toEqual(['a', 'b', 'c']);
    h.editor.growConnected();
    expect(nodes(h)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('takes an anchor the link ends on', () => {
    const h = harness(scene());
    h.editor.focusLink('c-an');
    h.editor.growConnected();
    expect(nodes(h)).toEqual(['c']);
    expect(anchorCount(h)).toBe(1);
  });
});

describe('Invert', () => {
  it('stays among links while only links are selected', () => {
    const h = harness(scene());
    h.click(ON_AB.x, ON_AB.y);
    h.editor.invertSelection();
    expect(links(h)).toEqual(['bc', 'cd', 'c-an']);
    expect(nodes(h)).toEqual([]);
  });

  it('of nothing is everything, and of everything nothing', () => {
    const h = harness(scene());
    h.editor.invertSelection();
    expect(h.editor.selectionCount()).toBe(9);
    h.editor.invertSelection();
    expect(h.editor.selectionCount()).toBe(0);
  });
});

describe('links selected together with nodes', () => {
  function mixed(): Harness {
    const h = harness(scene());
    h.click(ON_AB.x, ON_AB.y);
    h.editor.growConnected(); // a, b + ab
    return h;
  }

  it('Shift-click takes one link out, and the nodes stay', () => {
    const h = harness(scene());
    h.editor.selectAll();
    h.click(ON_BC.x, ON_BC.y, { shiftKey: true });
    expect(links(h)).toEqual(['ab', 'cd', 'c-an']);
    expect(nodes(h)).toHaveLength(4);
    h.click(ON_BC.x, ON_BC.y, { shiftKey: true });
    expect(links(h)).toContain('bc');
  });

  it('Shift-clicking the last node out leaves a plain link selection', () => {
    const h = mixed();
    h.click(200, 200, { shiftKey: true });
    expect(links(h)).toEqual(['ab']);
    expect(h.editor.getSelectedLink()).toBeNull();
    h.click(500, 200, { shiftKey: true });
    expect(h.editor.getSelectedLink()?.id).toBe('ab');
  });

  it('a right-click on any part keeps the whole selection', () => {
    const h = mixed();
    expect(h.editor.pickAt(ON_AB.x, ON_AB.y).kind).toBe('node');
    expect(h.editor.selectionCount()).toBe(3);
    expect(h.editor.pickAt(200, 200).kind).toBe('node');
    expect(h.editor.selectionCount()).toBe(3);
  });

  it('a colour and Lock apply to both, and spare a locked link', () => {
    const h = harness(scene());
    h.editor.page.links[1]!.locked = true;
    h.editor.selectAll();
    expectPublished(h.editor, () => h.editor.colorSelection('#123456'));
    expect(h.editor.page.nodes.map((n) => n.color)).toEqual(
      Array(4).fill('#123456'),
    );
    expect(h.editor.page.links.map((l) => l.color)).toEqual([
      '#123456',
      '#ff0000',
      '#123456',
      '#123456',
    ]);
    h.editor.toggleLock();
    expect(h.editor.selectionLocked()).toBe(true);
    expect(h.editor.page.links.every((l) => l.locked)).toBe(true);
  });

  it('Cut takes every selected link, and paste brings every one back', () => {
    const h = harness(scene());
    h.editor.selectAll();
    h.click(800, 450, { shiftKey: true }); // node d out: cd leads out
    h.click(500, 450, { shiftKey: true }); // node c out as well
    expect(links(h)).toEqual(['ab', 'bc', 'cd', 'c-an']);
    h.editor.cut(); // a, b, an1 and the four links
    expect(h.editor.page.links).toEqual([]);
    h.editor.paste();
    const page = h.editor.page;
    const [a, b] = page.nodes.slice(-2).map((n) => n.id);
    // What was cut is joined to its copy; c and d never left the page.
    expect(page.links.map((l) => [l.from, l.to])).toEqual([
      [a, b],
      [b, 'c'],
      ['c', 'd'],
      ['c', page.anchors[0]!.id],
    ]);
  });

  it('is not renamed, and undo drops only what is gone', () => {
    const h = mixed();
    expect(h.editor.beginRename()).toBe(false);
    h.editor.duplicateSelection();
    expect(h.editor.page.nodes).toHaveLength(6);
    h.editor.undo();
    expect(h.editor.selectionCount()).toBe(0);
  });
});
