/** Render the downloadable documents at build time, using the app's SVG exporter. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseDoc, serializeDoc } from '../src/pages/persist.js';
import type { TopologyDocument } from '../src/pages/model.js';
import { renderDocumentToSVG } from '../src/server/render.js';
import { SHOWCASE } from '../worker/landing.js';
import { proposedLinks, reviewedDiagram } from '../worker/landing-proposal.js';

function readDiagram(json: string, name: string): TopologyDocument {
  const lost: string[] = [];
  const doc = parseDoc(json, lost);
  if (!doc || lost.length)
    throw new Error(
      `Cannot open ${name} without data loss: ${lost.join(', ')}`,
    );
  return doc;
}

// An SVG in an <img> cannot use the page's styles or fetch external fonts.
// Embed the same JetBrains Mono faces as the canvas, including its override
// for all text (sheet titles and captions included).
function canvasFonts(): string {
  const require = createRequire(import.meta.url);
  const license = readFileSync(
    require.resolve('@fontsource/jetbrains-mono/LICENSE'),
    'utf8',
  );
  const faces = [400, 600, 700].map((weight) => {
    const file = require.resolve(
      `@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${weight}-normal.woff2`,
    );
    const data = readFileSync(file).toString('base64');
    return `@font-face{font-family:'JetBrains Mono';font-weight:${weight};src:url(data:font/woff2;base64,${data}) format('woff2')}`;
  });
  return `<metadata><![CDATA[${license}]]></metadata><style>${faces.join('')}text{font-family:'JetBrains Mono',monospace}</style>`;
}

export function landingAssets(): ReadonlyMap<string, string> {
  const assets = new Map<string, string>();
  const fonts = canvasFonts();
  function render(
    path: string,
    doc: TopologyDocument,
    options: { calm?: boolean; visibleLayers?: string[] } = {},
  ): void {
    const svg = renderDocumentToSVG(doc, 0, {
      calm: true,
      pruneDefs: true,
      ...options,
    });
    assets.set(
      `${path}.svg`,
      svg.replace(/<\/svg>\s*$/, () => fonts + '</svg>'),
    );
  }

  // Only the named examples are public. Keep each download byte-for-byte
  // identical to its source, and pass it through File → Open's parser.
  for (const [slug] of SHOWCASE) {
    const source = new URL(
      `../reference/atlas/json/${slug}.json`,
      import.meta.url,
    );
    const json = readFileSync(source, 'utf8');
    const doc = readDiagram(json, slug);
    const path = `/landing/atlas/${slug}`;
    assets.set(`${path}.json`, json);
    render(path, doc);
    render(`${path}-play`, doc, { calm: false });
  }

  const fabric = '/landing/fabric';
  const original = new URL(
    '../public/landing/kansas-city.json',
    import.meta.url,
  );
  const doc = readDiagram(readFileSync(original, 'utf8'), 'Kansas City');
  render(`${fabric}/base`, doc, { visibleLayers: [] });
  render(`${fabric}/path1`, doc);
  // The original lives in public/. Only the alternate download needs a
  // different initial layer so File → Open shows the selected route.
  const alternate = structuredClone(doc);
  for (const layer of alternate.layers ?? [])
    layer.defaultVisible = layer.id === 'via-spine2';
  assets.set(`${fabric}/path2.json`, serializeDoc(alternate) + '\n');
  render(`${fabric}/path2`, alternate);

  for (const selection of [1, 2, 3] as const) {
    const path = `/landing/review/kansas-city-${selection}.json`;
    const json = reviewedDiagram(selection);
    const accepted = readDiagram(json, path);
    assets.set(path, json);
    render(`${fabric}/accept-${selection}`, accepted);

    // Only the review state marks pending links. Let the engine calculate
    // port spacing and line crossings with the selected links present.
    const proposal = structuredClone(accepted);
    for (const link of proposal.pages[0]!.links) {
      if (!proposedLinks.some(({ id }) => id === link.id)) continue;
      link.color = '#d9ad75';
      link.dashed = true;
      link.strokeWidth = 4;
    }
    render(`${fabric}/propose-${selection}`, proposal, { visibleLayers: [] });
  }
  return assets;
}
