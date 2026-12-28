import { describe, expect, it } from 'vitest';
import {
  linkFieldHtml,
  parentZoneOptions,
  refSelectHtml,
  resolveTypedLink,
} from './ref-fields.js';

const PAGES = [
  { id: 'pg-a', name: 'Overview' },
  { id: 'pg-b', name: 'Region <A>' },
];

describe('the Link field', () => {
  it('reads a page number or name as that page, and leaves the rest', () => {
    expect(resolveTypedLink('#page=2', PAGES)).toBe('#page=pg-b');
    expect(resolveTypedLink('#page=overview', PAGES)).toBe('#page=pg-a');
    expect(resolveTypedLink('#page=pg-b', PAGES)).toBe('#page=pg-b');
    expect(resolveTypedLink('#page=9', PAGES)).toBe('#page=9');
    expect(resolveTypedLink('https://example.com', PAGES)).toBe(
      'https://example.com',
    );
  });

  it('a page whose id is a number wins over the page at that place', () => {
    const pages = [
      { id: '2', name: 'First' },
      { id: 'x', name: 'Second' },
    ];
    expect(resolveTypedLink('#page=2', pages)).toBe('#page=2');
  });

  it('offers pages by name, escaped, and shows the text only for an address', () => {
    const page = linkFieldHtml('data-key', 'href', '#page=pg-b', PAGES, 'pg-a');
    expect(page).toContain('Page 1: Overview (this page)');
    expect(page).toContain(
      'value="#page=pg-b" selected>Page 2: Region &lt;A&gt;',
    );
    expect(page).toContain('data-link-text hidden');
    const gone = linkFieldHtml('data-key', 'href', '#page=x', PAGES, 'pg-a');
    expect(gone).not.toContain('data-link-text hidden');
  });
});

describe('reference pick lists', () => {
  it('keeps a value that names nothing in sight', () => {
    const html = refSelectHtml(
      'data-key',
      { key: 'layer', label: 'Layer' },
      'old"id',
      'None',
      [{ value: 'phy', label: 'Physical' }],
    );
    expect(html).toContain('selected>Missing (old&quot;id)');
  });

  it('never offers a zone itself or one inside it as its parent', () => {
    const zones = [
      { id: 'site', nodes: [], label: 'Site' },
      { id: 'room', nodes: [], parentZone: 'site' },
      { id: 'rack', nodes: [], parentZone: 'room' },
      { id: 'other', nodes: [] },
    ];
    expect(parentZoneOptions(zones, 'site').map((o) => o.value)).toEqual([
      'other',
    ]);
    expect(parentZoneOptions(zones, 'rack').map((o) => o.value)).toEqual([
      'site',
      'room',
      'other',
    ]);
  });
});
