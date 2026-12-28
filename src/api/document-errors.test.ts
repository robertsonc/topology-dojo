import { describe, expect, it } from 'vitest';
import { blankPage, type TopologyDocument } from '../pages/model.js';
import { documentErrors, errorsBeyond } from './validate.js';

/** Two pages of the same name; the first has a link to nothing. */
function broken(): TopologyDocument {
  const page = (id: string) => ({
    ...blankPage('Core'),
    id,
    nodes: [{ id: 'a', type: 'switch', x: 1, y: 1 }],
  });
  const document: TopologyDocument = {
    title: 'T',
    customNodes: [],
    layers: [
      { id: 'x', name: 'X' },
      { id: 'y', name: 'Y' },
      { id: 'y', name: 'Y again' },
    ],
    pages: [page('p1'), page('p2')],
  };
  document.pages[0]!.links = [{ id: 'l', type: 'line', from: 'a', to: 'gone' }];
  return document;
}

describe('errors a change introduced', () => {
  const since = (change: (document: TopologyDocument) => void) => {
    const before = broken();
    const after = structuredClone(before);
    change(after);
    return errorsBeyond(documentErrors(before), after);
  };

  it('are none when a page is renamed or moves', () => {
    expect(documentErrors(broken()).size).toBe(2);
    expect(since((d) => (d.pages[0]!.name = 'Campus'))).toEqual([]);
    expect(since((d) => (d.pages[0]!.name = 'A "b" [0] $&'))).toEqual([]);
    expect(since((d) => d.pages.reverse())).toEqual([]);
  });

  it('are none when a layer before a faulty one goes', () => {
    expect(since((d) => d.layers!.shift())).toEqual([]);
  });

  it('are counted, so one more of the same is new and one fewer is not', () => {
    const third = { id: 'y', name: 'Y once more' };
    expect(since((d) => d.layers!.unshift(third))).toEqual([
      'layers[3] duplicate layer id "y"',
    ]);
    expect(since((d) => d.layers!.pop())).toEqual([]);
  });

  it('are told apart from the same error on a page of the same name', () => {
    expect(
      since((d) => (d.pages[1]!.links = structuredClone(d.pages[0]!.links))),
    ).toEqual([`page "Core" link "l" 'to' references missing "gone"`]);
  });
});
