import { describe, expect, it } from 'vitest';
import type { TopologyDocument } from '../pages/model.js';
import { diagramThumbnail, parseThumbnail } from './thumbnail.js';

function fixture(): TopologyDocument {
  return {
    title: 'Internal site',
    customNodes: [],
    pages: [
      {
        id: 'p1',
        name: 'Secret',
        viewBox: '0 0 900 600',
        nodes: [
          { id: 'up', type: 'ec', x: -10, y: 50, label: '<script>' },
          { id: 'down', type: 'ec', x: 194, y: 50, label: 'Private' },
        ],
        links: [{ id: 'uplink', type: 'line', from: 'up', to: 'down' }],
        anchors: [],
        zones: [],
        flowPaths: [],
        policyMarkers: [],
      },
    ],
  };
}

describe('owner directory thumbnail', () => {
  it('keeps only fitted first-page coordinates, including one-dimensional layouts', () => {
    const doc = fixture();
    doc.pages.push({ ...doc.pages[0]!, id: 'second', nodes: [] });
    expect(diagramThumbnail(doc)).toBe('5,32 107,32|5,32,107,32');
    doc.pages[0]!.nodes.pop();
    expect(diagramThumbnail(doc)).toBe('56,32|');
    doc.pages[0]!.nodes[0]!.x = Number.NaN;
    expect(diagramThumbnail(doc)).toBeUndefined();
    doc.pages = [];
    expect(diagramThumbnail(doc)).toBeUndefined();
  });
  it('caps data and drawing complexity on a large topology', () => {
    const doc = fixture();
    const page = doc.pages[0]!;
    page.nodes = Array.from({ length: 1000 }, (_, i) => ({
      id: 'n' + i,
      type: 'ec',
      x: i,
      y: i,
    }));
    page.links = page.nodes.map((_, i) => ({
      id: 'l' + i,
      type: 'line',
      from: 'n0',
      to: 'n' + i,
    }));
    const preview = diagramThumbnail(doc)!;
    expect(preview.length).toBeLessThanOrEqual(1536);
    expect(preview).toMatch(/^[\d ,|]+$/);
    const parsed = parseThumbnail(preview);
    expect(parsed?.nodes).toHaveLength(64);
    expect(parsed?.lines).toHaveLength(64);
  });
  it('falls back on legacy, out-of-range, malformed or oversized records', () => {
    for (const raw of [
      undefined,
      '',
      '|',
      '0,1|0,0,0,65',
      '113,0|',
      '-1,2|',
      '1,1||',
      '1,1|1,1',
      '1,1|<script>',
      '1,2 '.repeat(64) + '1,2|',
      '0'.repeat(1537),
    ]) {
      expect(parseThumbnail(raw)).toBeNull();
    }
    expect(parseThumbnail('56,32|')).toEqual({ nodes: [[56, 32]], lines: [] });
  });
});
