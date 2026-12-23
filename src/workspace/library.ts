import type { TopologyDocument } from '../pages/model.js';
import { parseDoc, serializeDoc } from '../pages/persist.js';
import type { WorkspaceListItem } from './model.js';
import { diagramThumbnail } from './thumbnail.js';

export function recentDiagrams(
  items: readonly WorkspaceListItem[],
  query = '',
  archived = false,
): WorkspaceListItem[] {
  const text = query.trim().toLowerCase();
  return items
    .filter(
      (item) =>
        !!item.archived === archived &&
        (item.title.toLowerCase().includes(text) ||
          item.id.toLowerCase().includes(text)),
    )
    .sort(
      (a, b) =>
        (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') ||
        a.title.localeCompare(b.title) ||
        a.id.localeCompare(b.id),
    );
}

// Each displaced browser draft has its own slot, independent of both the live
// autosave and the /v/ snapshot. Never evict one to make room for another.
const prefix = (owner: string) =>
  'topology-dojo:recovery:' + encodeURIComponent(owner) + ':';
export function draftKeys(storage: Storage, owner: string): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(prefix(owner))) keys.push(key);
  }
  return keys.sort().reverse();
}

export function keepDraft(
  storage: Storage,
  owner: string,
  doc: TopologyDocument,
): void {
  const json = serializeDoc(doc);
  if (draftKeys(storage, owner).some((key) => storage.getItem(key) === json))
    return;
  storage.setItem(prefix(owner) + Date.now() + '-' + crypto.randomUUID(), json);
}

export function readDraft(storage: Storage, key: string): TopologyDocument {
  const json = storage.getItem(key);
  const doc = json && parseDoc(json);
  if (!doc) throw new Error('The saved browser draft could not be read.');
  return doc;
}

/**
 * Scan each browser recovery record independently. A corrupt or removed
 * record must never make the remaining recoveries inaccessible. Leave
 * unreadable bytes in place and report their count to the owner.
 */
export function browserDrafts(storage: Storage, owner: string) {
  const items: WorkspaceListItem[] = [];
  let unreadable = 0;
  for (const id of draftKeys(storage, owner)) {
    try {
      const doc = readDraft(storage, id);
      const timestamp = id.slice(prefix(owner).length).split('-')[0]!;
      const date = new Date(Number(timestamp));
      items.push({
        id,
        title: doc.title,
        pages: doc.pages.length,
        revision: null,
        migrated: false,
        thumbnail: diagramThumbnail(doc),
        ...(timestamp && Number.isFinite(date.getTime())
          ? { updatedAt: date.toISOString() }
          : {}),
      });
    } catch {
      unreadable++;
    }
  }
  return { items, unreadable };
}
