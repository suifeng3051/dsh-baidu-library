/**
 * Naming rules shared by the panel (browser half) and the Host (Node half), so a
 * folder or document name is judged the same way wherever it is typed.
 *
 * Pure module: no DOM, no Node APIs — the Host imports it directly and the panel
 * gets it through the esbuild bundle.
 */

/** Longest node name accepted, in characters (not bytes). */
export const MAX_NAME_CHARS = 120;

/** Why a name was rejected; callers map these to user-facing text. */
export const NAME_ERROR = {
  empty: 'empty',
  separator: 'separator',
  reserved: 'reserved',
  control: 'control',
  tooLong: 'tooLong',
};

/**
 * Validate a folder or document name.
 *
 * Trims surrounding whitespace, then rejects path separators (a name is not a
 * path), the `.`/`..` segments, control characters, and overly long names.
 *
 * @param {unknown} value - raw input from the reader.
 * @returns {{ ok: true, name: string } | { ok: false, reason: string }}
 */
export function normalizeNodeName(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw === '') return { ok: false, reason: NAME_ERROR.empty };
  if (/[\\/]/u.test(raw)) return { ok: false, reason: NAME_ERROR.separator };
  if (raw === '.' || raw === '..') return { ok: false, reason: NAME_ERROR.reserved };
  if (/[\u0000-\u001f\u007f]/u.test(raw)) return { ok: false, reason: NAME_ERROR.control };
  if ([...raw].length > MAX_NAME_CHARS) return { ok: false, reason: NAME_ERROR.tooLong };
  return { ok: true, name: raw };
}

/**
 * Give a document name the extension the tree lists.
 * @param {string} name - normalized name.
 * @returns {string} name ending in `.md` or `.markdown`.
 */
export function withMarkdownExtension(name) {
  return /\.(md|markdown)$/iu.test(name) ? name : `${name}.md`;
}
