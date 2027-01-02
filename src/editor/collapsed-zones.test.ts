/**
 * Collapsed zones on the canvas (proposal 0018): the chevron and the card
 * open and close a zone, and nothing that a card stands for can be clicked,
 * selected, linked to or lost while it is hidden.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Page } from '../pages/model.js';
import {
  cardNodeId,
  collapsedView,
  zoneChevronRect,
} from '../render/collapse.js';
import { zoneBox } from '../render/zone-box.js';
import {
  blankPage,
  expectPublished,
  harness,
  installEditorGlobals,
  type Harness,
} from './test-harness.js';

beforeAll(installEditorGlobals);

/**
 * `out` stands alone. DC holds `a` and the zone EAST, which holds `b` and
 * `c`. Links lead from `out` to all three, and `b` to `c` inside EAST.
 */
function scene(collapsed: string[] = []): Page {
  const page = blankPage();
  page.viewBox = '0 0 1400 900';
  page.nodes.push(
    { id: 'out', type: 'router', x: 120, y: 420, label: 'OUT' },
    { id: 'a', type: 'server', x: 520, y: 240, label: 'A' },
    { id: 'b', type: 'server', x: 820, y: 420, label: 'B' },
    { id: 'c', type: 'server', x: 1020, y: 560, label: 'C' },
  );
  page.links.push(
    { id: 'out-a', type: 'line', from: 'out', to: 'a' },
    { id: 'out-b', type: 'line', from: 'out', to: 'b' },
    { id: 'out-c', type: 'fiber', from: 'out', to: 'c' },
    { id: 'b-c', type: 'line', from: 'b', to: 'c' },
  );
  page.zones.push(
    { id: 'dc', label: 'DC', nodes: ['a'] },
    { id: 'east', label: 'EAST', parentZone: 'dc', nodes: ['b', 'c'] },
  );
  for (const z of page.zones) if (collapsed.includes(z.id)) z.collapsed = true;
  return page;
}

const collapsedIds = (h: Harness): string[] =>
  h.editor.page.zones.filter((z) => z.collapsed === true).map((z) => z.id);

/** The middle of a zone's chevron, as the page is drawn now. */
function chevron(h: Harness, zoneId: string): { x: number; y: number } {
  const drawn = collapsedView(h.editor.page).page;
  const zone = drawn.zones.find((z) => z.id === zoneId)!;
  const r = zoneChevronRect(zoneBox(drawn, zone)!, zone);
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/** A point on a collapsed zone's card, clear of its chevron. */
function card(h: Harness, zoneId: string): { x: number; y: number } {
  const { rect } = collapsedView(h.editor.page).cards.find(
    (c) => c.zoneId === zoneId,
  )!;
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h - 10 };
}

describe('the chevron of an expanded zone', () => {
  it('collapses the zone as one undo step, and selects it', () => {
    const h = harness(scene());
    const at = chevron(h, 'east');
    h.click(at.x, at.y);
    expect(collapsedIds(h)).toEqual(['east']);
    expect(h.editor.getSelectedZone()?.id).toBe('east');
    expect(h.editor.historyDepth()).toBe(1);
    h.editor.undo();
    expect(collapsedIds(h)).toEqual([]);
    expect('collapsed' in h.editor.page.zones[1]!).toBe(false);
  });

  it('with Alt collapses every zone inside too', () => {
    const h = harness(scene());
    const at = chevron(h, 'dc');
    h.click(at.x, at.y, { altKey: true });
    expect(collapsedIds(h)).toEqual(['dc', 'east']);
    expect(h.editor.historyDepth()).toBe(1);
  });

  it('is drawn on every frame that shows, and on no card', () => {
    const h = harness(scene(['east']));
    h.editor.rerender();
    expect(h.overlay.innerHTML).toContain('data-zone-chevron="dc"');
    expect(h.overlay.innerHTML).not.toContain('data-zone-chevron="east"');
  });

  it('publishes the change it makes', () => {
    const h = harness(scene());
    const ops = expectPublished(h.editor, () =>
      h.editor.toggleZoneCollapsed('east'),
    );
    expect(JSON.stringify(ops)).toContain('"collapsed":true');
    expectPublished(h.editor, () => h.editor.toggleZoneCollapsed('east'));
    expect(h.editor.page.zones[1]).not.toHaveProperty('collapsed');
  });
});

describe('the card of a collapsed zone', () => {
  it('expands on a click, and leaves the zones inside as they were', () => {
    const h = harness(scene(['dc', 'east']));
    const at = card(h, 'dc');
    h.click(at.x, at.y);
    expect(collapsedIds(h)).toEqual(['east']);
    expect(h.editor.getSelectedZone()?.id).toBe('dc');
    expect(h.editor.historyDepth()).toBe(1);
  });

  it('with Alt expands every zone inside too', () => {
    const h = harness(scene(['dc', 'east']));
    const at = card(h, 'dc');
    h.click(at.x, at.y, { altKey: true });
    expect(collapsedIds(h)).toEqual([]);
    expect(h.editor.historyDepth()).toBe(1);
  });

  it('moves everything inside when it is dragged, and stays collapsed', () => {
    const h = harness(scene(['dc', 'east']));
    const before = structuredClone(h.editor.page.nodes);
    const at = card(h, 'dc');
    h.drag(at, { x: at.x + 60, y: at.y - 40 });
    const moved = (id: string): { dx: number; dy: number } => {
      const was = before.find((n) => n.id === id)!;
      const now = h.editor.page.nodes.find((n) => n.id === id)!;
      return { dx: now.x - was.x, dy: now.y - was.y };
    };
    expect(moved('out')).toEqual({ dx: 0, dy: 0 });
    const by = moved('a');
    expect(by.dx).not.toBe(0);
    expect(moved('b')).toEqual(by);
    expect(moved('c')).toEqual(by);
    expect(collapsedIds(h)).toEqual(['dc', 'east']);
    expect(h.editor.getSelectedZone()?.id).toBe('dc');
    // One step: undo puts every node back.
    expect(h.editor.historyDepth()).toBe(1);
    h.editor.undo();
    expect(h.editor.page.nodes).toEqual(before);
  });

  it('keeps the state of the zones inside through a collapse and an expand', () => {
    const h = harness(scene(['east']));
    const at = chevron(h, 'dc');
    h.click(at.x, at.y);
    expect(collapsedIds(h)).toEqual(['dc', 'east']);
    const on = card(h, 'dc');
    h.click(on.x, on.y);
    // EAST is the card it was; DC is open round it.
    expect(collapsedIds(h)).toEqual(['east']);
    expect(collapsedView(h.editor.page).cards.map((c) => c.zoneId)).toEqual([
      'east',
    ]);
  });

  it('is renamed by a double-click, and stays collapsed', () => {
    const h = harness(scene(['east']));
    const at = card(h, 'east');
    h.click(at.x, at.y);
    h.click(at.x, at.y);
    h.overlay.fire('dblclick', { clientX: at.x, clientY: at.y });
    expect(h.requests.map((r) => [r.kind, r.id])).toEqual([['zone', 'east']]);
    expect(collapsedIds(h)).toEqual(['east']);
    expect(h.editor.getSelectedZone()?.id).toBe('east');
    // The click that opened it on the way left nothing to undo.
    expect(h.editor.canUndo()).toBe(false);
  });

  it('is its zone for the context menu', () => {
    const h = harness(scene(['east']));
    const at = card(h, 'east');
    expect(h.editor.pickAt(at.x, at.y)).toEqual({ kind: 'empty', id: null });
    expect(h.editor.getSelectedZone()?.id).toBe('east');
    expect(collapsedIds(h)).toEqual(['east']);
  });

  it('is outlined when selected, with no handles to drag', () => {
    const h = harness(scene(['east']));
    h.editor.selectZone('east');
    expect(h.overlay.innerHTML).toContain('data-zone-sel');
    expect(h.overlay.innerHTML).not.toContain('data-zone-handle');
    expect(h.overlay.innerHTML).not.toContain('data-zone-member');
  });

  it('goes with Delete, and what it held shows again', () => {
    const h = harness(scene(['east']));
    h.editor.selectZone('east');
    h.editor.deleteSelected();
    expect(h.editor.page.zones.map((z) => z.id)).toEqual(['dc']);
    expect(h.editor.page.nodes.map((n) => n.id)).toEqual([
      'out',
      'a',
      'b',
      'c',
    ]);
    expect(h.editor.page.links).toHaveLength(4);
    h.click(820, 420);
    expect(h.editor.selectedNodeIds()).toEqual(['b']);
  });
});

describe('what a card stands for', () => {
  it('is not there to click', () => {
    const h = harness(scene(['east']));
    for (const [x, y] of [
      [820, 420],
      [1020, 560],
    ] as const) {
      h.editor.clearSelection();
      h.down(x, y);
      // Released elsewhere, so a press that landed on the card opens nothing.
      h.up(x, y + 300);
      expect(h.editor.selectedNodeIds()).toEqual([]);
    }
    expect(collapsedIds(h)).toEqual(['east']);
  });

  it('is left out of Select all and of the marquee', () => {
    const h = harness(scene(['east']));
    h.editor.selectAll();
    expect(h.editor.selectedNodeIds()).toEqual(['out', 'a']);
    expect(h.editor.selectedLinkIds()).toEqual(['out-a']);
    h.editor.clearSelection();
    h.drag({ x: 20, y: 20 }, { x: 1380, y: 880 }, { shiftKey: true });
    expect(h.editor.selectedNodeIds()).toEqual(['out', 'a']);
  });

  it('is let go of when its zone collapses', () => {
    const h = harness(scene());
    h.click(820, 420);
    expect(h.editor.selectedNodeIds()).toEqual(['b']);
    h.editor.toggleZoneCollapsed('east');
    expect(h.editor.selectionCount()).toBe(0);
  });

  it('survives Delete on everything that can be selected', () => {
    const h = harness(scene(['east']));
    h.editor.selectAll();
    h.editor.deleteSelected();
    expect(h.editor.page.nodes.map((n) => n.id)).toEqual(['b', 'c']);
    expect(h.editor.page.links.map((l) => l.id)).toEqual(['b-c']);
  });

  it('takes no link: not from the link tool, not from a dragged one', () => {
    const h = harness(scene(['east']));
    const at = card(h, 'east');
    h.editor.setTool('link');
    h.click(120, 420);
    h.click(at.x, at.y);
    expect(h.editor.page.links).toHaveLength(4);
    h.editor.setTool('select');
    const asked: unknown[] = [];
    h.editor.setConnectEmptyHandler((req) => asked.push(req));
    // Out of a's connection dot: empty canvas offers a new node there, the
    // card offers nothing.
    const dot = (
      h.editor as unknown as {
        connectionDots(id: string): { x: number; y: number }[];
      }
    ).connectionDots('a')[0]!;
    h.move(520, 240, { buttons: 0 });
    h.drag(dot, { x: 300, y: 800 });
    expect(asked).toHaveLength(1);
    h.move(520, 240, { buttons: 0 });
    h.drag(dot, at);
    expect(asked).toHaveLength(1);
    expect(h.editor.page.links).toHaveLength(4);
    expect(h.editor.page.nodes.some((n) => n.id === cardNodeId('east'))).toBe(
      false,
    );
  });

  it('is pointed at by its card when something asks for it', () => {
    const h = harness(scene(['east']));
    const told: [string, string][] = [];
    h.editor.onCollapsedTarget = (id, zone) => told.push([id, zone]);
    expect(h.editor.selectElement('node', 'b', { center: true })).toBe(true);
    expect(h.editor.selectionCount()).toBe(0);
    expect(told).toEqual([['b', 'east']]);
    expect(h.overlay.innerHTML).toContain('data-spotlight="zone"');
    expect(collapsedIds(h)).toEqual(['east']);
    // A link into the zone and a zone inside one are behind a card too.
    expect(h.editor.collapsedZoneOf('link', 'out-b')).toBe('east');
    expect(h.editor.collapsedZoneOf('link', 'out-a')).toBeNull();
    h.editor.toggleZoneCollapsed('dc');
    expect(h.editor.collapsedZoneOf('zone', 'east')).toBe('dc');
    expect(h.editor.collapsedZoneOf('node', 'b')).toBe('dc');
  });
});

describe('a merged line', () => {
  /** Mid-way from `out` to the card of a zone, on the line drawn there. */
  function onLine(h: Harness, zoneId: string): { x: number; y: number } {
    const { rect } = collapsedView(h.editor.page).cards.find(
      (c) => c.zoneId === zoneId,
    )!;
    return { x: (120 + rect.x) / 2, y: (420 + rect.y + rect.h / 2) / 2 };
  }

  it('expands the zone it comes from on a click', () => {
    const h = harness(scene(['east']));
    const at = onLine(h, 'east');
    h.click(at.x, at.y);
    expect(collapsedIds(h)).toEqual([]);
    expect(h.editor.selectionCount()).toBe(0);
    expect(h.editor.historyDepth()).toBe(1);
  });

  it('is not a link: nothing to select, nothing to delete', () => {
    const h = harness(scene(['east']));
    const at = onLine(h, 'east');
    expect(h.editor.pickAt(at.x, at.y)).toEqual({ kind: 'empty', id: null });
    expect(h.editor.selectedLinkIds()).toEqual([]);
    h.editor.deleteSelected();
    expect(h.editor.page.links).toHaveLength(4);
  });
});

describe('Collapse all and Expand all', () => {
  it('collapse every zone, and expand them as one step each', () => {
    const h = harness(scene());
    expect(h.editor.collapseAllZones()).toBe(true);
    expect(collapsedIds(h)).toEqual(['dc', 'east']);
    expect(h.editor.collapseAllZones()).toBe(false);
    expect(h.editor.historyDepth()).toBe(1);
    expect(h.editor.expandAllZones()).toBe(true);
    expect(collapsedIds(h)).toEqual([]);
    expect(h.editor.historyDepth()).toBe(2);
  });

  it('leaves the zones inside a zone of more than three as they were', () => {
    const page = scene(['dc', 'east']);
    for (const id of ['n', 's', 'w'])
      page.zones.push({ id, label: id, parentZone: 'dc', nodes: [] });
    const h = harness(page);
    h.editor.expandAllZones();
    expect(collapsedIds(h)).toEqual(['east']);
  });
});
