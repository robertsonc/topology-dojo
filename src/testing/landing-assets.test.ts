import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { assert, beforeAll, describe, expect, it } from 'vitest';
import { landingAssets } from '../../scripts/landing-assets.js';
import { SHOWCASE } from '../../worker/landing.js';
import {
  proposedLinks,
  reviewedDiagram,
} from '../../worker/landing-proposal.js';
import { analyzeLayout } from '../api/layout.js';
import { validateDocument } from '../api/validate.js';
import {
  markBaselineNodeTypes,
  useDocumentNodeTypes,
} from '../nodes/document-types.js';
import { registerCustomNodes } from '../nodes/render.js';
import { STOCK_NODE_SPECS } from '../nodes/stock.js';
import { parseDoc } from '../pages/persist.js';
import { registerBackdrops } from '../render/backdrops.js';
import { pruneUnusedDefs } from '../render/prune-defs.js';
import { renderPageSVG } from '../vendor/topology-ds.js';

let assets: ReturnType<typeof landingAssets>;
beforeAll(() => {
  assets = landingAssets();
  // Load the editor's browser facade independently of the build exporter.
  const require = createRequire(import.meta.url);
  window.TopologyDesigner = require('../../public/vendor/topology-ds.js');
  registerCustomNodes(STOCK_NODE_SPECS);
  registerBackdrops(window.TopologyDesigner);
  markBaselineNodeTypes(window.TopologyDesigner);
});

function checkCanvas(path: string, json: string, calm = true) {
  const doc = parseDoc(json);
  assert(doc);
  expect(validateDocument(doc)).toEqual([]);
  expect(analyzeLayout(doc)).toEqual([]);
  useDocumentNodeTypes(doc.customNodes);
  const page = doc.pages[0]!;
  for (const flow of page.flowPaths) {
    expect(flow.followLinks).toBe(true);
    for (let i = 1; i < flow.waypoints.length; i++) {
      const a = flow.waypoints[i - 1];
      const b = flow.waypoints[i];
      expect(
        page.links.some(
          ({ from, to }) =>
            (from === a && to === b) || (from === b && to === a),
        ),
        `${path} has a missing hop on ${flow.id} between ${a} and ${b}`,
      ).toBe(true);
    }
  }
  const canvas = renderPageSVG(page, {
    calm,
    theme: 'dark',
    layers: doc.layers,
    palette: doc.palette,
    linkStyles: doc.linkStyles,
    emphasis: page.emphasis,
  });
  const image = assets.get(path);
  assert(image, path);
  // Compare every icon, label, attachment, path and effect to the editor.
  // The outer SVG adds fonts, a background, and document overlays.
  expect(image.includes(pruneUnusedDefs(canvas)), path).toBe(true);
  expect(image).toContain(`viewBox="${page.viewBox}"`);
  expect(image).toContain('data:font/woff2;base64,');
  if (page.caption) expect(image).toContain('class="tds-caption"');
  expect(image.includes('<animate')).toBe(!calm);
  return image;
}

describe('landing diagrams', () => {
  it.each(SHOWCASE)(
    'renders both versions of %s from its exact download',
    (slug) => {
      const path = `/landing/atlas/${slug}`;
      const json = readFileSync(
        new URL(`../../reference/atlas/json/${slug}.json`, import.meta.url),
        'utf8',
      );
      expect(assets.get(`${path}.json`)).toBe(json);
      checkCanvas(`${path}.svg`, json);
      const playing = checkCanvas(`${path}-play.svg`, json, false);
      expect(playing).toContain('data-tds-flowpath=');
      expect(playing).toContain('<animateMotion');
    },
  );

  it('opens each spine download with only the chosen path visible', () => {
    const original = readFileSync(
      new URL('../../public/landing/kansas-city.json', import.meta.url),
      'utf8',
    );
    const alternate = assets.get('/landing/fabric/path2.json');
    assert(alternate);
    const route1 = checkCanvas('/landing/fabric/path1.svg', original);
    const route2 = checkCanvas('/landing/fabric/path2.svg', alternate);
    expect(route1.match(/data-tds-flowpath="[^"]+"/g)).toEqual([
      'data-tds-flowpath="path1"',
    ]);
    expect(route2.match(/data-tds-flowpath="[^"]+"/g)).toEqual([
      'data-tds-flowpath="path2"',
    ]);
    expect(assets.get('/landing/fabric/base.svg')).not.toContain(
      'data-tds-flowpath=',
    );
  });

  it.each([1, 2, 3] as const)(
    'previews and accepts uplink selection %i',
    (selection) => {
      const json = reviewedDiagram(selection);
      expect(assets.get(`/landing/review/kansas-city-${selection}.json`)).toBe(
        json,
      );
      const accepted = checkCanvas(
        `/landing/fabric/accept-${selection}.svg`,
        json,
      );
      const proposal = assets.get(`/landing/fabric/propose-${selection}.svg`);
      assert(proposal);
      expect(proposal).not.toContain('data-tds-flowpath=');
      for (const [i, { id }] of proposedLinks.entries()) {
        const selected = Boolean(selection & (1 << i));
        const tag = `data-tds-link="${id}"`;
        expect(proposal.includes(tag)).toBe(selected);
        expect(accepted.includes(tag)).toBe(selected);
        if (selected) {
          const link = proposal.split(tag)[1]!.split('</g>')[0]!;
          expect(link).toContain('stroke="#d9ad75"');
          expect(link).toContain('stroke-dasharray=');
        }
      }
      expect(accepted).not.toContain('stroke="#d9ad75"');
    },
  );
});
