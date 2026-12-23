/**
 * Owner directory preview of the first page. Two lists ("x,y ...|x,y,x,y ...")
 * carry only normalized node centres and link endpoints. At 64 each the worst
 * case is 1,343 ASCII bytes. This is a sketch, never a diagram for analysis.
 */
import type { TopologyDocument } from '../pages/model.js';

const LIMIT = 64;
const WIDTH = 112;
const HEIGHT = 64;
type Point = [number, number];

export function diagramThumbnail(doc: TopologyDocument): string | undefined {
  const page = doc.pages[0];
  if (!page) return undefined;
  const nodes = page.nodes
    .slice(0, LIMIT)
    .filter((n) => Number.isFinite(n.x) && Number.isFinite(n.y));
  if (!nodes.length) return undefined;

  const xs = nodes.map((n) => n.x);
  const ys = nodes.map((n) => n.y);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const dx = Math.max(...xs) - x0;
  const dy = Math.max(...ys) - y0;
  if (!Number.isFinite(dx + dy)) return undefined;
  const scale = Math.min(
    (WIDTH - 10) / Math.max(1, dx),
    (HEIGHT - 10) / Math.max(1, dy),
  );
  const points = new Map<string, Point>();
  for (const { id, x, y } of nodes) {
    points.set(id, [
      Math.round(WIDTH / 2 + (x - x0 - dx / 2) * scale),
      Math.round(HEIGHT / 2 + (y - y0 - dy / 2) * scale),
    ]);
  }
  const lines: string[] = [];
  for (const link of page.links.slice(0, LIMIT)) {
    const start = points.get(link.from);
    const end = points.get(link.to);
    if (start && end) lines.push([...start, ...end].join(','));
  }
  return [...points.values()].join(' ') + '|' + lines.join(' ');
}

/** Directory data is untrusted. Validate both lists before building any SVG. */
export function parseThumbnail(raw?: string) {
  if (typeof raw !== 'string' || raw.length > 1536) return null;
  const parts = raw.split('|');
  if (parts.length !== 2) return null;
  const parse = (list: string, size: number) => {
    const entries = list.split(' ');
    if (entries.length > LIMIT) return null;
    const coords = [];
    for (const entry of entries) {
      const fields = entry.split(',');
      if (
        fields.length !== size ||
        fields.some(
          (value, i) =>
            !/^\d{1,3}$/.test(value) ||
            Number(value) > (i % 2 ? HEIGHT : WIDTH),
        )
      )
        return null;
      coords.push(fields.map(Number));
    }
    return coords;
  };
  const nodes = parse(parts[0]!, 2);
  const lines = parts[1] ? parse(parts[1], 4) : [];
  return nodes && lines ? { nodes, lines } : null;
}

/** No document styles, names, IDs or stored markup enter the DOM. */
export function drawThumbnail(preview?: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 112 64');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const data = parseThumbnail(preview);
  const add = (d: string, opacity: string, width: string) => {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', width);
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('opacity', opacity);
    svg.appendChild(path);
  };
  if (!data) {
    add('M43 15h26v34H43z M49 24h14 M49 31h14 M49 38h8', '0.42', '2');
    return svg;
  }
  if (data.lines.length) {
    add(
      data.lines.map(([x, y, u, v]) => `M${x} ${y}L${u} ${v}`).join(''),
      '0.5',
      '1.2',
    );
  }
  // Round, zero-length strokes keep the DOM cost at two paths per diagram.
  add(
    data.nodes.map(([x, y]) => `M${x} ${y}h0`).join(''),
    '1',
    data.nodes.length > 24 ? '3.5' : '5',
  );
  return svg;
}
