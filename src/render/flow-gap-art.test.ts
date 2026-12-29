/**
 * How a flow looks where a delete took its way (D06): sparse dots with nothing
 * moving along them, not a line that says traffic goes straight across.
 */
import { describe, expect, it } from 'vitest';
import type { Page } from '../pages/model.js';
import { cascadeEndpointRemoval } from '../pages/cascade.js';
import { renderPageToSVG } from '../server/render.js';
import { inspectPage } from './inspect.js';

const page = (): Page => ({
  id: 'p',
  name: 'P',
  viewBox: '0 0 1000 600',
  nodes: ['a', 'b', 'c', 'd'].map((id, i) => ({
    id,
    type: 'router',
    x: 200 + i * 200,
    y: 300,
    label: id,
  })),
  links: [
    { id: 'ab', type: 'line', from: 'a', to: 'b' },
    { id: 'bc', type: 'line', from: 'b', to: 'c' },
    { id: 'cd', type: 'line', from: 'c', to: 'd' },
  ],
  anchors: [],
  zones: [],
  flowPaths: [{ id: 'f', waypoints: ['a', 'b', 'c', 'd'], label: 'Traffic' }],
  policyMarkers: [],
});
function deleteNode(p: Page, id: string): void {
  p.nodes = p.nodes.filter((n) => n.id !== id);
  cascadeEndpointRemoval(p, new Set([id]));
}
/** The flow's paths, and its gap, in a render. */
function flow(p: Page): { gap: string | null; ways: string[] } {
  const svg = renderPageToSVG(p);
  const art = svg.slice(svg.indexOf('data-tds-flowpath="f"'));
  const paths = [...art.matchAll(/<path[^>]*>/g)].map((m) => m[0]);
  const d = (t: string): string => / d="([^"]+)"/.exec(t)![1]!;
  const gap = paths.find((t) => t.includes('data-tds-flow-gap'));
  return {
    gap: gap ? d(gap) : null,
    ways: [
      ...paths.filter((t) => t !== gap).map(d),
      ...[...art.matchAll(/<animateMotion[^>]* path="([^"]+)"/g)].map(
        (m) => m[1]!,
      ),
    ],
  };
}

describe('a flow with a gap', () => {
  it('has none while every leg rides a link', () => {
    expect(flow(page()).gap).toBeNull();
  });

  it('is drawn as dots there, and as itself on the rest', () => {
    const p = page();
    deleteNode(p, 'b');
    const { gap, ways } = flow(p);
    expect(gap).toBe('M200,300 L600,300');
    // The lines and the particles, all on the way that is left: c to d.
    expect(ways.length).toBeGreaterThan(1);
    for (const way of ways) {
      expect(way).toMatch(/^M62\d/);
      expect(way).not.toContain('200,300');
    }
  });

  it('puts its name on a leg it still runs along', () => {
    const p = page();
    deleteNode(p, 'b');
    const svg = renderPageToSVG(p);
    const x = /<text x="([\d.]+)"[^>]*>Traffic</.exec(svg)?.[1];
    expect(Number(x)).toBeGreaterThan(600);
    expect(inspectPage(p).clean).toBe(true);
  });

  it('closes again when the ends are linked', () => {
    const p = page();
    deleteNode(p, 'b');
    p.links.push({ id: 'ac', type: 'line', from: 'a', to: 'c' });
    expect(flow(p).gap).toBeNull();
  });

  it('is only dots when nothing of it is left', () => {
    const p = page();
    p.nodes = p.nodes.filter((n) => n.id !== 'd');
    p.links = p.links.filter((l) => l.id !== 'cd');
    p.flowPaths[0]!.waypoints = ['a', 'b', 'c'];
    deleteNode(p, 'b');
    expect(flow(p)).toEqual({ gap: 'M200,300 L600,300', ways: [] });
  });

  it('stays a plain straight flow where nothing was deleted', () => {
    const p = page();
    p.links = [];
    const { gap, ways } = flow(p);
    expect(gap).toBeNull();
    for (const way of ways) expect(way).toMatch(/^M200,300 .*L800,300$/);
  });
});
