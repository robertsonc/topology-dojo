import { readFileSync } from 'node:fs';
import { assert, describe, expect, it } from 'vitest';
import { reviewedDiagram } from '../../worker/landing-proposal.js';
import { validateDocument } from '../api/validate.js';
import { parseDoc } from '../pages/persist.js';

const original = readFileSync(
  new URL('../../public/landing/kansas-city.json', import.meta.url),
  'utf8',
);

describe('Kansas City proposal downloads', () => {
  it.each([
    { selection: 1, accepted: ['leaf2-app1'] },
    { selection: 2, accepted: ['leaf3-db2'] },
    { selection: 3, accepted: ['leaf2-app1', 'leaf3-db2'] },
  ] as const)(
    'preserves the diagram and adds only selection $selection',
    ({ selection, accepted }) => {
      const expected = parseDoc(original);
      assert(expected);
      const page = expected.pages[0]!;
      const uplink = page.links.find((link) => link.id === 'leaf1-app1');
      assert(uplink);
      for (const id of accepted) {
        const [from, to] = id.split('-');
        page.links.push({
          ...uplink,
          id,
          from: from!,
          to: to!,
          color: '#5ec2ae',
        });
      }
      const diagram = parseDoc(reviewedDiagram(selection));
      assert(diagram);
      expect(diagram).toEqual(expected);
      expect(validateDocument(diagram)).toEqual([]);
    },
  );
});
