import { beforeAll, describe, expect, it } from 'vitest';
import type { Page } from '../pages/model.js';
import { zoneBox } from '../render/zone-box.js';
import { blankPage, harness, installEditorGlobals } from './test-harness.js';
import { zoneEdgeAt, zonePaddingFor } from './zone-resize.js';

beforeAll(installEditorGlobals);

const BOX = { x: 100, y: 100, w: 300, h: 200 };
const PAD = {
  paddingTop: 40,
  paddingRight: 40,
  paddingBottom: 40,
  paddingLeft: 40,
};
const same = (v: number): number => v;

function zoned(): Page {
  const page = blankPage();
  page.nodes = [
    { id: 'a', type: 'router', x: 300, y: 300, label: 'A' },
    { id: 'b', type: 'router', x: 500, y: 300, label: 'B' },
  ];
  page.zones = [{ id: 'z', label: 'DC', nodes: ['a', 'b'] }];
  return page;
}

describe('zone edges', () => {
  it('finds edges and corners, and nothing inside or well outside', () => {
    expect(zoneEdgeAt(BOX, { x: 100, y: 100 }, 6)).toBe('nw');
    expect(zoneEdgeAt(BOX, { x: 402, y: 200 }, 6)).toBe('e');
    expect(zoneEdgeAt(BOX, { x: 250, y: 297 }, 6)).toBe('s');
    expect(zoneEdgeAt(BOX, { x: 250, y: 200 }, 6)).toBeNull();
    expect(zoneEdgeAt(BOX, { x: 420, y: 200 }, 6)).toBeNull();
  });

  it('changes only the dragged sides and never cuts into the members', () => {
    expect(zonePaddingFor('se', BOX, PAD, { x: 25, y: 10 }, same)).toEqual({
      paddingBottom: 50,
      paddingRight: 65,
    });
    expect(zonePaddingFor('w', BOX, PAD, { x: 500, y: 0 }, same)).toEqual({
      paddingLeft: 0,
    });
  });
});

describe('resizing a zone on the canvas', () => {
  it('the dragged edge moves, the others stay, and undo puts it back', () => {
    const h = harness(zoned());
    const zone = (): Page['zones'][number] => h.editor.page.zones[0]!;
    const was = zoneBox(h.editor.page, zone())!;
    h.click(was.x + 60, was.y + was.h - 15);
    expect(h.editor.getSelectedZone()?.id).toBe('z');
    h.drag(
      { x: was.x + was.w, y: was.y + was.h },
      { x: was.x + was.w + 100, y: was.y + was.h + 60 },
    );
    const now = zoneBox(h.editor.page, zone())!;
    expect([now.x, now.y]).toEqual([was.x, was.y]);
    expect(now.w).toBeGreaterThan(was.w + 80);
    expect(now.h).toBeGreaterThan(was.h + 40);
    expect(h.editor.page.nodes.map((n) => n.x)).toEqual([300, 500]);
    h.editor.undo();
    expect(zoneBox(h.editor.page, zone())).toEqual(was);
  });

  it('a link or an anchor on the edge is picked before the edge', () => {
    const page = zoned();
    page.nodes.push({ id: 'out', type: 'router', x: 900, y: 300, label: 'O' });
    page.links = [{ id: 'l', type: 'line', from: 'b', to: 'out' }];
    const h = harness(page);
    const box = zoneBox(h.editor.page, h.editor.page.zones[0]!)!;
    page.anchors = [{ id: 'p', x: box.x, y: 300 }];
    h.editor.setPage(page);
    h.click(box.x + 60, box.y + box.h - 15);
    expect(h.editor.getSelectedZone()?.id).toBe('z');
    h.click(box.x + box.w, 300);
    expect(h.editor.getSelectedLink()?.id).toBe('l');
    h.click(box.x + 60, box.y + box.h - 15);
    h.click(box.x, 300);
    expect(h.editor.getSelectedZone()).toBeNull();
  });
});

describe('dragging inside a zone', () => {
  it('moves it as far as the pointer went, even in a single move', () => {
    const h = harness(zoned());
    h.editor.toggleSnap(); // off: exact
    h.down(400, 330);
    h.move(480, 370, { buttons: 1 });
    h.up(480, 370);
    expect(h.editor.page.nodes.map((n) => [n.x, n.y])).toEqual([
      [380, 340],
      [580, 340],
    ]);
    h.editor.undo();
    expect(h.editor.page.nodes.map((n) => n.x)).toEqual([300, 500]);
  });
});
