import { describe, expect, it } from 'vitest';
import {
  addAnchor,
  addFlowPath,
  addLink,
  addNode,
  addPage,
  addPolicyMarker,
  addZone,
  emptyDocument,
} from '../api/index.js';
import type { Page } from '../pages/model.js';
import { elementNames } from './element-names.js';

function page(): Page {
  const p = addPage(emptyDocument());
  addNode(p, { id: 'n1', type: 'router', x: 0, y: 0, label: 'Router' });
  addNode(p, { id: 'n2', type: 'router', x: 9, y: 0, label: 'Router' });
  addNode(p, { id: 'n3', type: 'firewall', x: 99, y: 0 });
  addAnchor(p, 5, 5, 'amy6');
  return p;
}

describe('elementNames', () => {
  it('names by label, else by what it is, and numbers those that read alike', () => {
    const names = elementNames(page());
    expect([...names.nodes.values()]).toEqual([
      'Router #1',
      'Router #2',
      'Firewall',
    ]);
    expect(names.of('amy6')).toBe('Anchor 1');
    expect(names.of('nope')).toBeUndefined();
  });

  it('tells nodes apart by their second line when that does', () => {
    const p = page();
    p.nodes[0]!.sublabel = 'Chicago';
    p.nodes[1]!.sublabel = 'Dallas';
    expect(elementNames(p).of('n2')).toBe('Router (Dallas)');
  });

  it('names a link by its ends, and parallel ones by ports, type or number', () => {
    const p = page();
    addLink(p, { id: 'l1', from: 'n1', to: 'n3', type: 'line' });
    addLink(p, { id: 'l2', from: 'n3', to: 'amy6', type: 'line' });
    expect(elementNames(p).of('l1')).toBe('Router #1 → Firewall');
    expect(elementNames(p).of('l2')).toBe('Firewall → Anchor 1');

    addLink(p, { id: 'l3', from: 'n1', to: 'n3', type: 'line' });
    expect(elementNames(p).of('l3')).toBe('Router #1 → Firewall #2');
    p.links[2]!.type = 'tunnel';
    expect(elementNames(p).of('l3')).toMatch(/^Router #1 → Firewall \(.*unnel/);
    p.links[0]!.fromLabel = 'ge-0/0/1';
    p.links[2]!.fromInterface = 'st0.1';
    expect(elementNames(p).of('l3')).toBe('Router #1 → Firewall (st0.1)');
    p.links[2]!.label = 'IPsec';
    expect(elementNames(p).of('l3')).toBe('IPsec');
  });

  it('names zones, flows and markers', () => {
    const p = page();
    addZone(p, { id: 'z1', nodes: ['n1'], label: 'Zone' });
    addZone(p, { id: 'z2', nodes: ['n2'] });
    addFlowPath(p, { id: 'f1', waypoints: ['n1', 'n3'], label: 'Web' });
    addPolicyMarker(p, { id: 'm1', nodeId: 'n3', type: 'inspect' });
    const names = elementNames(p);
    expect(names.of('z2')).toBe('Zone #2');
    expect(names.of('f1')).toBe('Web');
    expect(names.of('m1')).toBe('inspect on Firewall');
  });

  it('keeps to one name for a repeated id', () => {
    const p = page();
    p.nodes.push({ id: 'n3', type: 'server', x: 1, y: 1, label: 'Twin' });
    expect(elementNames(p).of('n3')).toBe('Firewall');
  });
});
