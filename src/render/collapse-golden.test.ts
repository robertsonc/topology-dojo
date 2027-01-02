/**
 * Collapsed zones (proposal 0018): the card, a merged line and its counter,
 * and the frame that shrinks round a card, as the real rasterizer draws them
 * in both themes. Goldens live in __goldens__/; regenerate deliberately with
 * UPDATE_GOLDENS=1 and look at every changed image before committing.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderDocumentToSVG } from '../server/render.js';
import { nodeRasterizer } from '../server/raster.js';
import { decodePng } from '../testing/png-decode.js';
import type { TopologyDocument } from '../pages/model.js';

const goldenDir = fileURLToPath(new URL('./__goldens__/', import.meta.url));

/**
 * DC holds a core and two sites. EAST is collapsed: two links of one kind
 * and one of another reach it from the core (a mixed line, ×3), and one from
 * outside every zone. WEST is open, so DC's frame goes round EAST's card and
 * WEST's frame. BRANCH, beside them, is collapsed with a sub-label.
 */
const doc: TopologyDocument = {
  title: 'Collapsed zones',
  customNodes: [],
  pages: [
    {
      id: 'p',
      name: 'Collapsed zones',
      viewBox: '0 0 900 520',
      nodes: [
        { id: 'core', type: 'router', x: 330, y: 90, label: 'core' },
        { id: 'e1', type: 'switch', x: 170, y: 260, label: 'east-sw1' },
        { id: 'e2', type: 'server', x: 170, y: 400, label: 'east-srv1' },
        { id: 'w1', type: 'switch', x: 490, y: 260, label: 'west-sw1' },
        { id: 'w2', type: 'server', x: 490, y: 400, label: 'west-srv1' },
        { id: 'b1', type: 'router', x: 760, y: 200, label: 'br-rtr' },
        { id: 'b2', type: 'host', x: 760, y: 340, label: 'br-pc' },
        { id: 'mgmt', type: 'server', x: 60, y: 90, label: 'mgmt' },
      ],
      links: [
        { id: 'c-e1', type: 'line', from: 'core', to: 'e1' },
        { id: 'c-e2', type: 'line', from: 'core', to: 'e2' },
        { id: 'c-e1t', type: 'tunnel', from: 'core', to: 'e1' },
        { id: 'c-w1', type: 'line', from: 'core', to: 'w1' },
        { id: 'w1-w2', type: 'line', from: 'w1', to: 'w2' },
        { id: 'e1-e2', type: 'line', from: 'e1', to: 'e2' },
        { id: 'm-e2', type: 'line', from: 'mgmt', to: 'e2', dashed: true },
        { id: 'w1-b1', type: 'line', from: 'w1', to: 'b1', color: '#deb146' },
        { id: 'w2-b1', type: 'line', from: 'w2', to: 'b1', color: '#deb146' },
        { id: 'b1-b2', type: 'line', from: 'b1', to: 'b2' },
      ],
      anchors: [],
      zones: [
        { id: 'dc', label: 'DATACENTER', nodes: ['core'] },
        {
          id: 'east',
          label: 'EAST-DC',
          sublabel: 'Ashburn',
          nodes: ['e1', 'e2'],
          parentZone: 'dc',
          collapsed: true,
        },
        { id: 'west', label: 'WEST-DC', nodes: ['w1', 'w2'], parentZone: 'dc' },
        {
          id: 'branch',
          label: 'BRANCH',
          sublabel: 'Store 114',
          nodes: ['b1', 'b2'],
          color: '#65aef9',
          collapsed: true,
        },
      ],
      flowPaths: [],
      policyMarkers: [],
    },
  ],
};

describe('collapsed zones golden images', () => {
  for (const theme of ['dark', 'light'] as const)
    it(
      theme,
      async () => {
        const svg = renderDocumentToSVG(doc, 0, { theme, calm: true });
        const png = (await nodeRasterizer()).rasterizePng(svg, 1).png;
        const file = `${goldenDir}collapsed-zones-${theme}.png`;
        if (process.env.UPDATE_GOLDENS === '1') writeFileSync(file, png);
        if (!existsSync(file))
          throw new Error(
            `missing golden ${file} — run with UPDATE_GOLDENS=1 and review it`,
          );
        const want = decodePng(readFileSync(file));
        const got = decodePng(png);
        expect([got.width, got.height]).toEqual([want.width, want.height]);
        let diff = 0;
        let off = 0;
        for (let i = 0; i < got.pixels.length; i += 4) {
          const d = Math.max(
            Math.abs(got.pixels[i]! - want.pixels[i]!),
            Math.abs(got.pixels[i + 1]! - want.pixels[i + 1]!),
            Math.abs(got.pixels[i + 2]! - want.pixels[i + 2]!),
          );
          diff += d;
          if (d > 24) off++;
        }
        const n = got.pixels.length / 4;
        // Anti-aliasing noise only: tiny mean difference, few changed pixels.
        expect(diff / n).toBeLessThan(0.5);
        expect(off / n).toBeLessThan(0.002);
      },
      30000,
    );
});
