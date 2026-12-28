import { describe, expect, it } from 'vitest';
import {
  barColours,
  hexToHsl,
  hslToHex,
  MAX_RECENT,
  normalHex,
  PALETTES,
  paletteById,
  withRecent,
} from './palettes.js';

describe('palettes', () => {
  it('TIA-598 lists the twelve positions in the order of the standard', () => {
    expect(paletteById('tia598').colours.map((c) => c.name)).toEqual([
      '1 Blue',
      '2 Orange',
      '3 Green',
      '4 Brown',
      '5 Slate',
      '6 White',
      '7 Red',
      '8 Black',
      '9 Yellow',
      '10 Violet',
      '11 Rose',
      '12 Aqua',
    ]);
  });

  it('every colour is a plain lower-case hex value, once per palette', () => {
    for (const p of PALETTES) {
      const hexes = p.colours.map((c) => c.hex);
      for (const h of hexes) expect(h).toMatch(/^#[0-9a-f]{6}$/);
      expect(new Set(hexes).size).toBe(hexes.length);
      expect(barColours(p).length).toBeLessThanOrEqual(12);
    }
    expect(paletteById('gone').id).toBe('dojo');
  });
});

describe('colour arithmetic', () => {
  it('goes to sliders and back without drifting', () => {
    for (const hex of ['#ff0000', '#00ff00', '#0000ff', '#ffffff', '#000000'])
      expect(hslToHex(hexToHsl(hex)!)).toBe(hex);
    for (const c of paletteById('tia598').colours) {
      const back = hslToHex(hexToHsl(c.hex)!);
      for (const i of [1, 3, 5])
        expect(
          Math.abs(
            parseInt(back.slice(i, i + 2), 16) -
              parseInt(c.hex.slice(i, i + 2), 16),
          ),
        ).toBeLessThanOrEqual(4);
    }
  });

  it('reads short and long hex, and refuses the rest', () => {
    expect(normalHex('#ABC')).toBe('#aabbcc');
    expect(normalHex('#11223344')).toBe('#112233');
    for (const bad of ['', 'red', '#12', '#12345', 'url(#x)'])
      expect(normalHex(bad)).toBeNull();
  });

  it('keeps recent colours newest first, once, and few', () => {
    let r: string[] = [];
    for (let i = 0; i < 20; i++)
      r = withRecent(r, hslToHex({ h: i * 9, s: 70, l: 40 }));
    expect(r).toHaveLength(MAX_RECENT);
    const again = withRecent(r, r[3]!.toUpperCase());
    expect(again[0]).toBe(r[3]);
    expect(again).toHaveLength(MAX_RECENT);
    expect(withRecent(r, 'nonsense')).toEqual(r);
  });
});
