/**
 * A delete that takes the way between two stops of a flow is reported; two
 * stops nobody ever joined are drawn straight on purpose and are not.
 */
import { describe, expect, it } from 'vitest';
import { removeElement } from '../api/edit.js';
import { validateDocument } from '../api/validate.js';
import { blankPage, type Page } from './model.js';
import { parseDoc, serializeDoc } from './persist.js';

/** host   a —ab— b —bc— c —cd— d, the host joined to nothing. */
function page(): Page {
  const p = blankPage('P');
  p.nodes = ['host', 'a', 'b', 'c', 'd'].map((id, i) => ({
    id,
    type: 'router',
    x: 100 + i * 150,
    y: 100,
  }));
  p.links = [
    { id: 'ab', type: 'line', from: 'a', to: 'b' },
    { id: 'bc', type: 'line', from: 'c', to: 'b' },
    { id: 'cd', type: 'line', from: 'c', to: 'd' },
  ];
  p.flowPaths = [{ id: 'f', waypoints: ['host', 'a', 'b', 'c', 'd'] }];
  return p;
}
const reported = (p: Page): string[] =>
  validateDocument({ title: 'T', customNodes: [], pages: [p] })
    .filter((x) => / flow path "/.test(x.where))
    .map((x) => /the way from "(\w+)" to "(\w+)" was deleted/.exec(x.message))
    .map((m) => (m ? `${m[1]}-${m[2]}` : 'other'));

describe('gaps a delete leaves in a flow', () => {
  it('reports the leg across a deleted node, not the one that never had a link', () => {
    const p = page();
    expect(reported(p)).toEqual([]);
    removeElement(p, 'b');
    expect(p.flowPaths[0]!.waypoints).toEqual(['host', 'a', 'c', 'd']);
    expect(reported(p)).toEqual(['a-c']);
  });

  it('reports a deleted link, unless another one still joins the two', () => {
    const p = page();
    p.links.push({ id: 'bc2', type: 'tunnel', from: 'b', to: 'c' });
    removeElement(p, 'bc2');
    expect(p.flowPaths[0]).not.toHaveProperty('gaps');
    removeElement(p, 'bc');
    expect(reported(p)).toEqual(['b-c']);
  });

  it('follows the gap when the node next to it goes as well', () => {
    const p = page();
    removeElement(p, 'b');
    removeElement(p, 'c');
    expect(p.flowPaths[0]!.gaps).toEqual([['a', 'd']]);
    expect(reported(p)).toEqual(['a-d']);
  });

  it('says nothing when a link already joins the stops either side', () => {
    const p = page();
    p.links.push({ id: 'ac', type: 'line', from: 'c', to: 'a' });
    removeElement(p, 'b');
    expect(p.flowPaths[0]).not.toHaveProperty('gaps');
    expect(reported(p)).toEqual([]);
  });

  it('is settled by a link, by other waypoints, or by straight lines', () => {
    const broken = (): Page => {
      const p = page();
      removeElement(p, 'b');
      return p;
    };
    const linked = broken();
    linked.links.push({ id: 'n', type: 'line', from: 'c', to: 'a' });
    expect(reported(linked)).toEqual([]);
    const rerouted = broken();
    rerouted.flowPaths[0]!.waypoints = ['c', 'd'];
    expect(reported(rerouted)).toEqual([]);
    const straight = broken();
    straight.flowPaths[0]!.followLinks = false;
    expect(reported(straight)).toEqual([]);
  });

  it('is not recorded for a flow drawn in straight lines, or an end of one', () => {
    const p = page();
    p.flowPaths.push({
      id: 's',
      waypoints: ['a', 'b', 'c'],
      followLinks: false,
    });
    removeElement(p, 'b');
    expect(p.flowPaths[1]).toEqual({
      id: 's',
      waypoints: ['a', 'c'],
      followLinks: false,
    });
    const end = page();
    removeElement(end, 'd');
    expect(end.flowPaths[0]).not.toHaveProperty('gaps');
  });

  it('survives saving, and anything malformed is no gap', () => {
    const p = page();
    removeElement(p, 'b');
    const back = parseDoc(
      serializeDoc({ title: 'T', customNodes: [], pages: [p] }),
    )!.pages[0]!;
    expect(reported(back)).toEqual(['a-c']);
    for (const gaps of ['a-c', [['a']], [null], { a: 'c' }, [['a', 3]]]) {
      (back.flowPaths[0] as unknown as { gaps: unknown }).gaps = gaps;
      expect(reported(back)).toEqual([]);
    }
  });
});
