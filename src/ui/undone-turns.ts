/**
 * Which assistant turns this browser has taken back. The editor's history
 * cannot say it for long: the next edit clears the redo stack, and a reload
 * clears everything. The drawer would then offer to undo a turn a second time,
 * through its checkpoint, and take the person's own later work with it.
 */
const KEY = 'tds-assistant-undone';
/** Far more than the turns whose checkpoint is still kept. */
const MAX_IDS = 50;

export interface UndoneTurns {
  has(turnId: string): boolean;
  set(turnId: string, undone: boolean): void;
}

export function undoneTurns(
  storage: () => Pick<Storage, 'getItem' | 'setItem'>,
): UndoneTurns {
  const ids = new Set<string>();
  try {
    const kept: unknown = JSON.parse(storage().getItem(KEY) ?? '[]');
    if (Array.isArray(kept))
      for (const id of kept) if (typeof id === 'string') ids.add(id);
  } catch {
    /* storage unavailable or not ours: it is remembered until a reload */
  }
  return {
    has: (turnId) => ids.has(turnId),
    set(turnId, undone) {
      ids.delete(turnId);
      if (undone) ids.add(turnId);
      try {
        storage().setItem(KEY, JSON.stringify([...ids].slice(-MAX_IDS)));
      } catch {
        /* see above */
      }
    },
  };
}
