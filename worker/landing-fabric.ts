import { proposedLinks } from './landing-proposal.js';
import source from '../public/landing/kansas-city.json' with { type: 'json' };

// Only the controls are authored here. The visible diagram comes from the
// same document as the download, rendered at build time by Topology Dojo.
const page = source.pages[0]!;
const labels = new Map(page.nodes.map((node) => [node.id, node.label]));
export const reviewOptions = proposedLinks
  .map(
    ({ from, to }, i) =>
      `<label><input type="checkbox" value="${1 << i}" checked> ${labels.get(to)} ↔ ${labels.get(from)}</label>`,
  )
  .join('');

export const paths = page.flowPaths
  .map(
    ({ id, name, waypoints }, i) =>
      `<button type="button" data-path="${id}" data-src="/landing/fabric/${id}.svg" aria-pressed="${!i}" aria-label="${name}" data-steps="${waypoints.map((id) => labels.get(id)).join(' → ')}">${name}</button>`,
  )
  .join('');
export const firstPath = page.flowPaths[0]!.waypoints.map((id) =>
  labels.get(id),
).join(' → ');
