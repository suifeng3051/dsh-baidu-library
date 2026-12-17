/**
 * Lightweight localStorage persistence for the library panel.
 *
 * The panel keeps the cloud tree and the reader's current position across
 * reloads. Large per-file caches stay in memory (or IndexedDB), so snapshot
 * writes stay small and are deferred to an idle slot instead of blocking a
 * click or a keystroke.
 */

export const SNAPSHOT_KEY = 'baidu-library:cache:v1';

/** Read the saved snapshot, returning null when it is missing or unreadable. */
export function loadSnapshot(storage) {
  if (storage === null || storage === undefined) return null;
  try {
    const raw = storage.getItem(SNAPSHOT_KEY);
    if (raw === null) return null;
    const saved = JSON.parse(raw);
    return saved !== null && typeof saved === 'object' ? saved : null;
  } catch (error) {
    return null;
  }
}

/**
 * Create a debounced + idle snapshot writer.
 * @param {object} options
 * @param {{ setItem(key: string, value: string): void }} options.storage
 * @param {() => object | null} options.build - called when the write actually runs, so it reads the latest state.
 * @param {number} [options.delayMs] - debounce before asking for an idle slot.
 */
export function createSnapshotWriter(options) {
  const { storage, build, delayMs = 800 } = options;
  let timer = null;
  let idleHandle = null;
  let pending = false;

  const cancelPending = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (idleHandle !== null) {
      if (typeof cancelIdleCallback === 'function') cancelIdleCallback(idleHandle);
      else clearTimeout(idleHandle);
      idleHandle = null;
    }
  };

  const writeNow = () => {
    idleHandle = null;
    timer = null;
    let snapshot;
    try {
      snapshot = build();
    } catch (error) {
      return;
    }
    if (snapshot === null || snapshot === undefined) return;
    try {
      storage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot));
    } catch (error) {
      try {
        storage.setItem(SNAPSHOT_KEY, JSON.stringify({ ...snapshot, tree: null }));
      } catch (fallbackError) {
        // Storage full or blocked: the in-memory state still works.
      }
    }
  };

  const schedule = () => {
    pending = true;
    cancelPending();
    timer = setTimeout(() => {
      timer = null;
      const run = () => {
        idleHandle = null;
        if (!pending) return;
        pending = false;
        writeNow();
      };
      if (typeof requestIdleCallback === 'function') {
        idleHandle = requestIdleCallback(run, { timeout: 1500 });
      } else {
        idleHandle = setTimeout(run, 0);
      }
    }, delayMs);
  };

  const flush = () => {
    pending = false;
    cancelPending();
    writeNow();
  };

  return { schedule, flush, cancel: cancelPending };
}
