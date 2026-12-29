/**
 * A press on a port pill is a press on that port, not on the quick-connect
 * chevron beside it (QA case C08): the shell draws the pills over the art, the
 * editor did not know of them, and each click of a double-click on a port name
 * added a connected router.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { portPills } from '../render/port-pills.js';
import type { Page } from '../pages/model.js';
import {
  blankPage,
  harness,
  installEditorGlobals,
  type Harness,
} from './test-harness.js';

beforeAll(installEditorGlobals);

/** b in the middle, with a labelled link on each of its four sides. */
function pillPage(): Page {
  const page = blankPage();
  const at: [string, number, number][] = [
    ['b', 500, 350],
    ['n', 500, 100],
    ['s', 500, 600],
    ['w', 200, 350],
    ['e', 800, 350],
  ];
  for (const [id, x, y] of at)
    page.nodes.push({ id, type: 'router', x, y, label: id.toUpperCase() });
  for (const id of ['n', 's', 'w', 'e'])
    page.links.push({
      id: `b${id}`,
      type: 'line',
      from: 'b',
      to: id,
      fromLabel: `Gi0/${id}`,
    });
  page.portLabels = 'pill';
  page.linkAttach = { distribute: true };
  return page;
}

const pillOf = (h: Harness, linkId: string) => {
  const { rect } = portPills(h.editor.page).find((p) => p.linkId === linkId)!;
  return { rect, x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
};
/** Where the chevron towards `dir` is drawn. */
const chevron = (h: Harness, dir: string) => {
  const m = new RegExp(
    `data-qc="${dir}" transform="translate\\(([-\\d.]+),([-\\d.]+)\\)`,
  ).exec(h.overlay.innerHTML)!;
  return { x: Number(m[1]), y: Number(m[2]) };
};
const SIDES = ['n', 's', 'w', 'e'] as const;

describe('a port pill is a label, not empty canvas', () => {
  it('a double-click edits the port, on every side of the node', () => {
    for (const side of SIDES) {
      const h = harness(pillPage());
      h.move(500, 350, { buttons: 0 }); // over the node, as a pointer comes
      const pill = pillOf(h, `b${side}`);
      h.move(pill.x, pill.y, { buttons: 0 });
      h.click(pill.x, pill.y);
      expect(h.editor.getSelectedLink()?.id).toBe(`b${side}`);
      h.click(pill.x, pill.y);
      expect(h.requests.map((r) => [r.kind, r.id, r.current])).toEqual([
        ['link-from', `b${side}`, `Gi0/${side}`],
      ]);
      expect(h.editor.page.nodes).toHaveLength(5);
      expect(h.editor.canUndo()).toBe(false);
    }
  });

  it('also with the node selected, and on a locked link', () => {
    const h = harness(pillPage());
    h.editor.page.links.forEach((l) => (l.locked = true));
    h.editor.focusNode('b');
    const pill = pillOf(h, 'bs');
    h.click(pill.x, pill.y);
    expect(h.editor.getSelectedLink()?.id).toBe('bs');
    expect(h.editor.page.nodes).toHaveLength(5);
  });

  it('dragging it onto another node changes nothing, selected or not', () => {
    for (const side of SIDES) {
      const h = harness(pillPage());
      const before = structuredClone(h.editor.page);
      const pill = pillOf(h, `b${side}`);
      const other = side === 'n' ? { x: 200, y: 350 } : { x: 500, y: 100 };
      h.drag({ x: pill.x, y: pill.y }, other);
      expect(h.editor.getSelectedLink()?.id).toBe(`b${side}`);
      h.drag({ x: pill.x, y: pill.y }, other); // its end handles show now
      expect(h.editor.page).toEqual(before);
      expect(h.editor.canUndo()).toBe(false);
    }
  });

  it('the end handle beside it still moves the link to another node', () => {
    const h = harness(pillPage());
    h.editor.selectElement('link', 'bn');
    const m = /data-link-end="from" cx="([\d.]+)" cy="([\d.]+)"/.exec(
      h.overlay.innerHTML,
    )!;
    h.drag({ x: Number(m[1]), y: Number(m[2]) }, { x: 200, y: 350 });
    expect(h.editor.page.links[0]).toMatchObject({ from: 'w', to: 'n' });
  });

  it('the chevron moves out past the pill and still adds a node', () => {
    for (const side of SIDES) {
      const h = harness(pillPage());
      h.editor.focusNode('b');
      const { rect } = pillOf(h, `b${side}`);
      const c = chevron(h, side);
      const inside =
        c.x > rect.x &&
        c.x < rect.x + rect.w &&
        c.y > rect.y &&
        c.y < rect.y + rect.h;
      expect(inside).toBe(false);
      h.click(c.x, c.y);
      expect(h.editor.page.nodes).toHaveLength(6);
    }
  });

  it('a pill that shows an interface name opens with that name', () => {
    const page = pillPage();
    delete page.links[1]!.fromLabel;
    page.links[1]!.fromInterface = 'Ethernet1/1';
    const h = harness(page);
    const pill = pillOf(h, 'bs');
    h.click(pill.x, pill.y);
    h.click(pill.x, pill.y);
    expect(h.requests.map((r) => r.current)).toEqual(['Ethernet1/1']);
  });

  it('without pills the chevrons stay where they were', () => {
    const page = pillPage();
    delete page.portLabels;
    const h = harness(page);
    h.editor.focusNode('b');
    const plain = harness(blankPage());
    plain.editor.page.nodes.push({ ...page.nodes[0]! });
    plain.editor.focusNode('b');
    for (const side of SIDES)
      expect(chevron(h, side)).toEqual(chevron(plain, side));
  });
});
