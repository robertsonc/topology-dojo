import { describe, expect, it } from 'vitest';
import {
  addLink,
  addNode,
  addPage,
  addZone,
  emptyDocument,
} from '../api/index.js';
import { indexPageElements } from './page-elements.js';

function page() {
  const p = addPage(emptyDocument());
  addNode(p, { id: 'n1', type: 'router', x: 0, y: 0, label: ' Hub \n one ' });
  addNode(p, { id: 'n2', type: 'router', x: 200, y: 0, label: '  ' });
  addLink(p, { id: 'l1', from: 'n1', to: 'n2', type: 'ethernet' });
  addZone(p, { id: 'z1', nodes: ['n1'], label: 'DMZ' });
  return p;
}

describe('indexPageElements', () => {
  it('says what an id names', () => {
    const els = indexPageElements(page());
    expect(els.kindOf('n1')).toBe('node');
    expect(els.kindOf('l1')).toBe('link');
    expect(els.kindOf('z1')).toBe('zone');
    expect(els.kindOf('nope')).toBeUndefined();
    // Ids come from documents: an Object.prototype name is not an element.
    expect(els.kindOf('constructor')).toBeUndefined();
  });

  it('gives labels on one line, and none for a blank or unknown one', () => {
    const els = indexPageElements(page());
    expect(els.labelOf('n1')).toBe('Hub one');
    expect(els.labelOf('n2')).toBeUndefined();
    expect(els.labelOf('z1')).toBe('DMZ');
    expect(els.labelOf('nope')).toBeUndefined();
  });

  it('resolves an id shared across kinds and repeated within one', () => {
    const p = page();
    addNode(p, { id: 'n1', type: 'router', x: 9, y: 9, label: 'Second' });
    addZone(p, { id: 'l1', nodes: ['n1'], label: 'Zone named l1' });
    p.links[0]!.label = 'Link label';
    const els = indexPageElements(p);
    expect(els.labelOf('n1')).toBe('Hub one');
    expect(els.kindOf('l1')).toBe('link'); // a link before a zone
    expect(els.labelOf('l1')).toBe('Zone named l1'); // a zone before a link
  });
});

describe('nameOf', () => {
  it('names what has no label too, unlike labelOf', () => {
    const els = indexPageElements(page());
    expect(els.nameOf('n1')).toBe('Hub one');
    expect(els.nameOf('n2')).toBe('Router');
    expect(els.nameOf('l1')).toBe('Hub one → Router');
    expect(els.nameOf('nope')).toBeUndefined();
  });
});
