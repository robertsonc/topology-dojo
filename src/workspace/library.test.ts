import { describe, expect, it } from 'vitest';
import { blankPage, type TopologyDocument } from '../pages/model.js';
import {
  browserDrafts,
  draftKeys,
  keepDraft,
  readDraft,
  recentDiagrams,
} from './library.js';
import type { WorkspaceListItem } from './model.js';

function storage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value);
    },
    removeItem: (key) => {
      entries.delete(key);
    },
    clear: () => entries.clear(),
  };
}

function diagram(title: string): TopologyDocument {
  return { title, pages: [blankPage('Frame 1')], customNodes: [] };
}

describe('My diagrams', () => {
  it('searches the full directory by title and ID before presentation limits', () => {
    const all: WorkspaceListItem[] = Array.from({ length: 30 }, (_, i) => ({
      id: 'w_' + i,
      title: 'Site ' + i,
      pages: 1,
      migrated: true,
      revision: 0,
      updatedAt: new Date(1000 + i).toISOString(),
    }));
    all.push({
      id: 'legacy',
      title: 'Alpha',
      pages: 1,
      migrated: false,
      revision: null,
    });
    all.push({ ...all[0]!, id: 'old', archived: true });
    expect(recentDiagrams(all)[0]?.id).toBe('w_29');
    expect(recentDiagrams(all).at(-1)?.id).toBe('legacy');
    expect(recentDiagrams(all, ' ALPhA ').map((x) => x.id)).toEqual(['legacy']);
    expect(recentDiagrams(all, ' W_0 ').map((x) => x.id)).toEqual(['w_0']);
    expect(recentDiagrams(all, 'site', true).map((x) => x.id)).toEqual(['old']);
    expect(all[0]?.id).toBe('w_0');
  });
  it('isolates owners and slots and deduplicates only identical drafts', () => {
    const db = storage();
    db.setItem('topology-dojo:workspace-link', 'live');
    db.setItem('topology-dojo:shared', 'shared');
    const original = diagram('Office');
    keepDraft(db, 'alice', original);
    keepDraft(db, 'alice', structuredClone(original));
    keepDraft(db, 'alice:other', original);
    const [key] = draftKeys(db, 'alice');
    expect(draftKeys(db, 'alice')).toHaveLength(1);
    original.pages.push(blankPage('Failover'));
    keepDraft(db, 'alice', original);
    expect(readDraft(db, key!).pages).toHaveLength(1);
    const result = browserDrafts(db, 'alice');
    expect(result.items.map((item) => item.pages).sort()).toEqual([1, 2]);
    expect(result.unreadable).toBe(0);
    expect(db.getItem('topology-dojo:workspace-link')).toBe('live');
    expect(db.getItem('topology-dojo:shared')).toBe('shared');
  });
  it('recovers the remaining drafts even if a timestamp or a document is damaged', () => {
    const db = storage();
    keepDraft(db, 'alice', diagram('Known good'));
    const prefix = 'topology-dojo:recovery:alice:';
    db.setItem(prefix + 'not-a-date', JSON.stringify(diagram('No timestamp')));
    db.setItem(prefix + '99-bad', '{broken');
    db.setItem(prefix + '100-empty', '{}');
    const { items, unreadable } = browserDrafts(db, 'alice');
    expect(unreadable).toBe(2);
    expect(recentDiagrams(items).map((x) => x.title)).toEqual([
      'Known good',
      'No timestamp',
    ]);
    expect(db.getItem(prefix + '99-bad')).toBe('{broken');
    expect(() => readDraft(db, prefix + '100-empty')).toThrow(
      /could not be read/,
    );
  });
  it('reports a failed write without evicting older recovery copies', () => {
    const db = storage();
    keepDraft(db, 'alice', diagram('Existing'));
    db.setItem = () => {
      throw new Error('quota exceeded');
    };
    expect(() => keepDraft(db, 'alice', diagram('Next'))).toThrow(
      'quota exceeded',
    );
    expect(browserDrafts(db, 'alice').items.map((row) => row.title)).toEqual([
      'Existing',
    ]);
  });
});
