import { describe, expect, it } from 'vitest';
import {
  readSessionView,
  restoresView,
  saveSessionView,
  type SessionView,
} from './session-view.js';

const VIEW: SessionView = {
  slot: 'local',
  pageId: 'p1',
  zoom: 1.19,
  x: 500,
  y: 350,
  width: 800,
  height: 600,
  fitted: false,
};

function store(initial: string | null = null) {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_: string, v: string) => void (value = v),
  };
}

describe('session view', () => {
  it('reads back what was saved', () => {
    const s = store();
    saveSessionView(s, VIEW);
    expect(readSessionView(s)).toEqual(VIEW);
  });

  it.each([
    null,
    'not json',
    '[]',
    '7',
    JSON.stringify({ ...VIEW, zoom: 0 }),
    JSON.stringify({ ...VIEW, x: null }),
    JSON.stringify({ ...VIEW, pageId: 3 }),
  ])('ignores what it cannot use: %s', (text) => {
    expect(readSessionView(store(text))).toBeNull();
  });

  it('a store that refuses to write is no error', () => {
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(() => saveSessionView(full, VIEW)).not.toThrow();
  });

  it('keeps a chosen zoom in any window, a mere fit only in the same one', () => {
    const same = { width: 800, height: 600 };
    const other = { width: 1200, height: 600 };
    expect(restoresView(VIEW, other)).toBe(true);
    expect(restoresView({ ...VIEW, fitted: true }, same)).toBe(true);
    expect(restoresView({ ...VIEW, fitted: true }, other)).toBe(false);
  });
});
