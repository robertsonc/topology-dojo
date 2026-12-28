import { expect, it } from 'vitest';
import { copyName } from './model.js';

it('names a copy after its original, and counts on', () => {
  expect(copyName('Region A', ['Region A'])).toBe('Region A copy');
  expect(copyName('Region A', ['Region A', 'Region A copy'])).toBe(
    'Region A copy 2',
  );
  expect(copyName('Region A copy', ['Region A', 'Region A copy'])).toBe(
    'Region A copy 2',
  );
  expect(
    copyName('Region A copy 2', ['Region A copy', 'Region A copy 2']),
  ).toBe('Region A copy 3');
});
