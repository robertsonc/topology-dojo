import { describe, expect, it } from 'vitest';
import { blankPage } from '../pages/model.js';
import { captionBounds, captionSVG } from './caption.js';

describe('captionBounds', () => {
  it('is the panel that is drawn, for one line and for many', () => {
    for (const caption of [
      'Short',
      'a longer caption with words '.repeat(12),
    ]) {
      const page = { ...blankPage('P'), viewBox: '100 50 1000 600', caption };
      const b = captionBounds(page)!;
      expect(captionSVG(page)).toContain(
        `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}"`,
      );
      expect(b.x + b.w / 2).toBeCloseTo(600);
      expect(b.y + b.h).toBeLessThan(650);
    }
  });

  it('is nothing without a caption', () => {
    expect(captionBounds(blankPage('P'))).toBeNull();
    expect(captionBounds({ ...blankPage('P'), caption: '  ' })).toBeNull();
    expect(captionSVG(blankPage('P'))).toBe('');
  });
});
