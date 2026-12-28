/**
 * The colour palettes the pickers offer, and the colour arithmetic behind the
 * fine adjustment. Pure data and functions, no DOM. A palette is only a set
 * of suggestions: what is stored on an element is always a plain hex value,
 * so a document never depends on a palette.
 */

export interface PaletteColour {
  hex: string;
  /** What the colour is called there ("1 Blue"); a tooltip and a spoken name. */
  name: string;
}
export interface Palette {
  id: string;
  label: string;
  colours: readonly PaletteColour[];
  /** What the names or the order stand for, when it needs saying. */
  note?: string;
}

const named = (...pairs: [string, string][]): PaletteColour[] =>
  pairs.map(([hex, name]) => ({ hex, name }));

/** The nine colours of the editor's own palette, in the order they are shown. */
export const DOJO = named(
  ['#01a982', 'Green'],
  ['#05cc93', 'Mint'],
  ['#65aef9', 'Blue'],
  ['#7764fc', 'Purple'],
  ['#deb146', 'Gold'],
  ['#fc6161', 'Red'],
  ['#00a4b3', 'Teal'],
  ['#d25f4b', 'Rust'],
  ['#b1b9be', 'Grey'],
);

/** Hues across, three depths down: a wide choice without leaving the panel. */
const SPECTRUM = ([72, 58, 40] as const).flatMap((l) =>
  (
    [
      [0, 'red'],
      [28, 'orange'],
      [48, 'yellow'],
      [90, 'lime'],
      [140, 'green'],
      [174, 'teal'],
      [200, 'sky'],
      [222, 'blue'],
      [255, 'indigo'],
      [280, 'violet'],
      [310, 'magenta'],
      [338, 'pink'],
    ] as const
  ).map(([h, name]) => ({
    hex: hslToHex({ h, s: 80, l }),
    name: `${l > 65 ? 'Light ' : l < 50 ? 'Dark ' : ''}${name}`.replace(
      /^./,
      (c) => c.toUpperCase(),
    ),
  })),
);

export const PALETTES: readonly Palette[] = [
  { id: 'dojo', label: 'Topology Dojo', colours: DOJO },
  {
    id: 'tia598',
    label: 'TIA-598 fiber colors',
    // The order is the standard's. It fixes the colours by Munsell notation,
    // not as screen values: these are close equivalents.
    colours: named(
      ['#0072ce', '1 Blue'],
      ['#ff8200', '2 Orange'],
      ['#00a651', '3 Green'],
      ['#8b5a2b', '4 Brown'],
      ['#8a949e', '5 Slate'],
      ['#ffffff', '6 White'],
      ['#e4002b', '7 Red'],
      ['#1a1a1a', '8 Black'],
      ['#ffd100', '9 Yellow'],
      ['#8246af', '10 Violet'],
      ['#f59bbb', '11 Rose'],
      ['#4ec9d9', '12 Aqua'],
    ),
    note: 'Fiber and buffer tube positions 1 to 12. Screen approximations.',
  },
  {
    id: 'jackets',
    label: 'Fiber jackets',
    colours: named(
      ['#ffd100', 'Yellow: single-mode (OS1, OS2)'],
      ['#ff8200', 'Orange: multimode (OM1, OM2)'],
      ['#4ec9d9', 'Aqua: multimode (OM3, OM4)'],
      ['#c2378f', 'Erika violet: OM4, by common practice'],
      ['#a4d65e', 'Lime green: multimode (OM5)'],
    ),
    note: 'Common jacket colors by fiber type. Screen approximations.',
  },
  {
    id: 'safe',
    label: 'Color-blind safe',
    // Okabe & Ito, "Color Universal Design"; its black is left out, since
    // the canvas is dark by default.
    colours: named(
      ['#e69f00', 'Orange'],
      ['#56b4e9', 'Sky blue'],
      ['#009e73', 'Bluish green'],
      ['#f0e442', 'Yellow'],
      ['#0072b2', 'Blue'],
      ['#d55e00', 'Vermillion'],
      ['#cc79a7', 'Reddish purple'],
      ['#b1b9be', 'Grey'],
    ),
  },
  { id: 'spectrum', label: 'Spectrum', colours: SPECTRUM },
  {
    id: 'greys',
    label: 'Greys',
    colours: [100, 88, 76, 64, 52, 40, 28, 16, 6].map((l) => ({
      hex: hslToHex({ h: 0, s: 0, l }),
      name: l === 100 ? 'White' : `Grey ${l}%`,
    })),
  },
];

/** The colours a palette puts on the selection bar, which has one row: all of
 * a small palette, the middle depth of the spectrum. */
export function barColours(palette: Palette): readonly PaletteColour[] {
  const c = palette.colours;
  return c.length > 12 ? c.slice(12, 24) : c;
}

export function paletteById(id: string | null | undefined): Palette {
  return PALETTES.find((p) => p.id === id) ?? PALETTES[0]!;
}

export interface Hsl {
  /** 0–360 */
  h: number;
  /** 0–100 */
  s: number;
  /** 0–100 */
  l: number;
}

/** `#rgb`, `#rrggbb` (an alpha is dropped) as `#rrggbb`, or null. */
export function normalHex(value: string): string | null {
  const m = /^#([0-9a-f]{3,8})$/i.exec(value.trim());
  if (!m) return null;
  const d = m[1]!.toLowerCase();
  if (d.length === 3 || d.length === 4)
    return `#${[...d.slice(0, 3)].map((c) => c + c).join('')}`;
  return d.length === 6 || d.length === 8 ? `#${d.slice(0, 6)}` : null;
}

export function hslToHex({ h, s, l }: Hsl): string {
  const sat = s / 100;
  const light = l / 100;
  const a = sat * Math.min(light, 1 - light);
  const channel = (n: number): string => {
    const k = (n + h / 30) % 12;
    const v = light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

export function hexToHsl(hex: string): Hsl | null {
  const full = normalHex(hex);
  if (!full) return null;
  const [r, g, b] = [1, 3, 5].map(
    (i) => parseInt(full.slice(i, i + 2), 16) / 255,
  ) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return { h: 0, s: 0, l: Math.round(l * 100) };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h =
    max === r
      ? ((g - b) / d + 6) % 6
      : max === g
        ? (b - r) / d + 2
        : (r - g) / d + 4;
  return {
    h: Math.round(h * 60) % 360,
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

/** How many colours of one's own are remembered. */
export const MAX_RECENT = 12;

/** `recent` with `hex` first, once, and no longer than the row that shows it. */
export function withRecent(recent: readonly string[], hex: string): string[] {
  const c = normalHex(hex);
  if (!c) return [...recent];
  return [c, ...recent.filter((r) => r !== c)].slice(0, MAX_RECENT);
}
