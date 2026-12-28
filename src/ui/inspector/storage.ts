/** The browser's local storage, or null where it cannot be reached. */
export function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** One stored value, or null where there is none or no storage. */
export function readStored(key: string): string | null {
  try {
    return browserStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Keep one value; a browser that refuses just does not remember it. */
export function writeStored(key: string, value: string): void {
  try {
    browserStorage()?.setItem(key, value);
  } catch {
    /* full or blocked */
  }
}
