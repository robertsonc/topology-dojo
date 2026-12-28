import { describe, expect, it } from 'vitest';
import { undoneTurns } from './undone-turns.js';

function storage(initial: Record<string, string> = {}) {
  const kept = new Map(Object.entries(initial));
  return {
    kept,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
}

describe('undoneTurns', () => {
  it('outlives a reload, and a redo takes it back', () => {
    const store = storage();
    const turns = undoneTurns(() => store);
    turns.set('a', true);
    turns.set('b', true);
    turns.set('a', false);
    const reloaded = undoneTurns(() => store);
    expect([reloaded.has('a'), reloaded.has('b')]).toEqual([false, true]);
  });

  it('keeps only the latest', () => {
    const store = storage();
    const turns = undoneTurns(() => store);
    for (let i = 0; i < 60; i++) turns.set(`t${i}`, true);
    const reloaded = undoneTurns(() => store);
    expect([reloaded.has('t9'), reloaded.has('t10')]).toEqual([false, true]);
  });

  it('works without storage, or with something else in its place', () => {
    const none = undoneTurns(() => {
      throw new Error('denied');
    });
    none.set('a', true);
    expect(none.has('a')).toBe(true);
    for (const text of ['{', '{"a":1}', '[1,"a"]'])
      expect(
        undoneTurns(() => storage({ 'tds-assistant-undone': text })).has('b'),
      ).toBe(false);
  });
});
