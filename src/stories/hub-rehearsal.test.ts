import { describe, expect, it } from 'vitest';
import { generateSdwan } from '../connect/generate.js';
import { eligibleHub, rehearseHubs } from './hub-rehearsal.js';

describe('synthetic EdgeConnect outage', () => {
  it.each([
    ['first', [false, true]],
    ['second', [true, false]],
    ['both', [false, false]],
  ] as const)('isolates failure and recovery for %s', (outage, available) => {
    const steps = rehearseHubs(outage);
    expect(steps.map((s) => s.name)).toEqual([
      'Baseline',
      'Outage',
      'Restored',
    ]);
    expect(steps.map((s) => s.hubs)).toEqual([
      [true, true],
      available,
      [true, true],
    ]);
    expect(steps.map((s) => s.eligible)).toEqual([
      2,
      outage === 'both' ? 0 : 1,
      2,
    ]);
    expect(steps.every((s) => s.forwarding === 'Unknown')).toBe(true);
    expect(steps[0]!.drawn).toEqual(steps[2]!.drawn);
    expect(rehearseHubs(outage)).toEqual(steps);
  });

  it('still finds both cloud routes in the drawing after both hubs fail', () => {
    expect(rehearseHubs('both')[1]!.drawn).toEqual([
      ['amer-br01-ec1', 'Internet', 'amer-br02-ec1'],
      [
        'amer-br01-ec1',
        'amer-br01-ec2',
        'MPLS',
        'amer-br02-ec2',
        'amer-br02-ec1',
      ],
    ]);
  });

  it('rejects unknown and blocked tunnels, different overlays, and down endpoints despite parallel underlays', () => {
    const page = generateSdwan({
      vendor: 'edgeconnect',
      branchHa: true,
      branchesPerRegion: 2,
      hubsPerRegion: 2,
    }).doc.pages[0]!;
    const hub = 'amer-hub01';
    const leg = page.links.find(
      (l) =>
        l.layer === 'overlay' &&
        l.from === 'ne_amer-br01-1' &&
        l.to === 'ne_amer-hub01',
    )!;
    expect(eligibleHub(page, hub)).toBe(true);
    const meta = leg.meta;
    leg.meta = undefined;
    expect(eligibleHub(page, hub)).toBe(false);
    leg.meta = { status: 'up', overlay: 'Other' };
    expect(eligibleHub(page, hub)).toBe(false);
    leg.meta = meta;
    leg.type = 'blocked';
    expect(eligibleHub(page, hub)).toBe(false);
    leg.type = 'tunnel';
    page.nodes.find((n) => n.id === leg.from)!.status = 'down';
    expect(eligibleHub(page, hub)).toBe(false);
  });
});
