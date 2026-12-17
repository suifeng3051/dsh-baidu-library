/**
 * Autosave policy and idle scheduler for the 我的资料库 editor.
 *
 * The panel only reports "the text changed" and "the reader left"; everything
 * else — the idle gap, one write at a time, and the failure backoff — lives here
 * so it can be exercised without a DOM.
 */

/** Idle gap after the last edit before the document is written. */
export const AUTO_SAVE_IDLE_MS = 2000;

/** Consecutive failures on unchanged text before autosave backs off. */
export const AUTO_SAVE_MAX_FAILURES = 3;

/** How long a backed-off autosave waits before trying the same text again. */
export const AUTO_SAVE_BACKOFF_MS = 20000;

/** State of an idle autosave that has not failed yet. */
export const AUTO_SAVE_HEALTHY = { content: null, count: 0, until: 0 };

/**
 * Whether autosave may try the current text now.
 *
 * Retries stay allowed while the failure streak is short or the text changed
 * (new edits deserve a fresh attempt); once the same text failed too often the
 * attempt waits for the backoff window to pass.
 *
 * @param {{ content: string | null, count: number, until: number }} failure - previous failure state.
 * @param {string} snapshot - text about to be written.
 * @param {number} now - current timestamp in milliseconds.
 * @returns {boolean}
 */
export function shouldRetryAutoSave(failure, snapshot, now) {
  if (failure.count < AUTO_SAVE_MAX_FAILURES) return true;
  if (failure.content !== snapshot) return true;
  return now >= failure.until;
}

/**
 * Failure state after one unsuccessful write.
 *
 * @param {{ content: string | null, count: number, until: number }} previous - failure state before the attempt.
 * @param {string} snapshot - text that failed to write.
 * @param {number} now - current timestamp in milliseconds.
 * @returns {{ content: string, count: number, until: number }}
 */
export function recordAutoSaveFailure(previous, snapshot, now) {
  const same = previous.content === snapshot;
  return {
    content: snapshot,
    count: same ? previous.count + 1 : 1,
    until: now + AUTO_SAVE_BACKOFF_MS,
  };
}

/**
 * Idle scheduler around one save function.
 *
 * `schedule` re-arms the idle timer on every edit (so typing keeps postponing the
 * write), `flush` writes immediately — the panel calls it when focus leaves or
 * the window is hidden — and at most one write is in flight at a time.
 *
 * @param {object} options
 * @param {(snapshot: string) => Promise<boolean>} options.save - writes the text, resolves success.
 * @param {number} [options.idleMs] - idle gap, defaults to {@link AUTO_SAVE_IDLE_MS}.
 * @param {() => number} [options.now] - clock, injectable for tests.
 * @param {(handler: () => void, ms: number) => unknown} [options.setTimer] - timer, injectable for tests.
 * @param {(handle: unknown) => void} [options.clearTimer] - timer cancellation, injectable for tests.
 */
export function createAutoSaver(options) {
  const save = options.save;
  const idleMs = options.idleMs === undefined ? AUTO_SAVE_IDLE_MS : options.idleMs;
  const now = options.now === undefined ? Date.now : options.now;
  const setTimer = options.setTimer === undefined ? setTimeout : options.setTimer;
  const clearTimer = options.clearTimer === undefined ? clearTimeout : options.clearTimer;

  let handle = null;
  let failure = AUTO_SAVE_HEALTHY;
  let inFlight = false;

  const cancel = () => {
    if (handle === null) return;
    clearTimer(handle);
    handle = null;
  };

  const attempt = async snapshot => {
    if (inFlight) return false;
    if (!shouldRetryAutoSave(failure, snapshot, now())) return false;
    inFlight = true;
    try {
      const saved = await save(snapshot);
      failure = saved ? AUTO_SAVE_HEALTHY : recordAutoSaveFailure(failure, snapshot, now());
      return saved;
    } finally {
      inFlight = false;
    }
  };

  /** Arm the idle timer for this text; `null` means nothing worth saving. */
  const schedule = snapshot => {
    cancel();
    if (snapshot === null) return;
    handle = setTimer(() => {
      handle = null;
      void attempt(snapshot);
    }, idleMs);
  };

  /** Write now, cancelling any pending idle write. */
  const flush = async snapshot => {
    cancel();
    if (snapshot === null) return false;
    return attempt(snapshot);
  };

  return {
    schedule,
    flush,
    cancel,
    /** True while a write is running. */
    get busy() {
      return inFlight;
    },
    /** Current failure bookkeeping, for tests and diagnostics. */
    get failure() {
      return failure;
    },
  };
}
