/**
 * Sequencing helper for leaving a document: save first, continue only when the
 * save went through. Kept separate from the panel so the order is testable
 * without a DOM — see the plugin README for the behaviour it implements.
 */

/**
 * Run `commit` after persisting unsaved edits.
 *
 * `save` resolves `true` when the cloud write succeeded; a `false` result aborts
 * the switch so the reader's text is never dropped and no confirmation dialog is
 * needed.
 *
 * @param {{ dirty: boolean, save: () => Promise<boolean> }} state - current edit state.
 * @param {() => void | Promise<void>} commit - the switch to perform afterwards.
 * @returns {Promise<boolean>} whether `commit` ran.
 */
export async function commitAfterSave(state, commit) {
  if (state.dirty) {
    const saved = await state.save();
    if (!saved) return false;
  }
  await commit();
  return true;
}
