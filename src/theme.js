/**
 * Editor appearance for the 我的资料库 Markdown editor.
 *
 * Kept in its own module so the whole look can be tuned (or reused by a test
 * harness) without touching the panel code. Everything here is CodeMirror 6
 * configuration — the editor library itself is never patched.
 */
import { EditorView } from '@codemirror/view'
import { HighlightStyle } from '@codemirror/language'
import { tags as highlightTags } from '@lezer/highlight'

/**
 * Editor theme: host tokens only, monospace, comfortable line height.
 *
 * Two traps in the rules that paint *over* the editor surface (selection,
 * active line, bracket match):
 *
 * 1. Colour source. The `--dsw-alias-bg-layer-*` surface tokens resolve to
 *    `rgb(255,255,255)` in the light theme — the same value as
 *    `--dsw-alias-bg-base` beneath the editor — so a selection painted with
 *    them is white on white. Tint the brand colour instead; `color-mix` keeps
 *    working for both themes because the token itself resolves per theme.
 * 2. Cascade. CodeMirror's base theme styles the selection from
 *    `&light.cm-focused > .cm-scroller > .cm-selectionLayer
 *    .cm-selectionBackground`, six class selectors, which outranks any plain
 *    rule a theme adds. Without `!important` the highlight falls back to the
 *    library default while the editor is focused, and to the (invisible) theme
 *    colour while it is not.
 */
export const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '13px',
    backgroundColor: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
  },
  '.cm-scroller': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    lineHeight: '1.75',
    overflow: 'auto',
  },
  '.cm-content': { padding: '14px 0', caretColor: 'var(--dsw-alias-brand-primary)' },
  '.cm-line': { padding: '0 16px' },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    border: 'none',
    color: 'var(--dsw-alias-label-secondary)',
    opacity: '0.7',
  },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 7%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--dsw-alias-label-primary)' },
  '.cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 24%, transparent) !important',
  },
  '::selection': { backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 24%, transparent)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--dsw-alias-brand-primary)' },
  '.cm-placeholder': { color: 'var(--dsw-alias-label-secondary)' },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
    backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent)',
    outline: '1px solid var(--dsw-alias-border-l2)',
  },
}, { dark: false })

/** Markdown token colors, mapped onto host theme tokens. */
export const markdownHighlight = HighlightStyle.define([
  { tag: highlightTags.heading1, color: 'var(--dsw-alias-label-primary)', fontWeight: '700', fontSize: '1.3em' },
  { tag: highlightTags.heading2, color: 'var(--dsw-alias-label-primary)', fontWeight: '700', fontSize: '1.18em' },
  { tag: highlightTags.heading3, color: 'var(--dsw-alias-label-primary)', fontWeight: '650' },
  { tag: [highlightTags.heading4, highlightTags.heading5, highlightTags.heading6], color: 'var(--dsw-alias-label-primary)', fontWeight: '600' },
  { tag: highlightTags.strong, color: 'var(--dsw-alias-label-primary)', fontWeight: '700' },
  { tag: highlightTags.emphasis, color: 'var(--dsw-alias-label-primary)', fontStyle: 'italic' },
  { tag: highlightTags.strikethrough, textDecoration: 'line-through' },
  { tag: [highlightTags.link, highlightTags.url], color: 'var(--dsw-alias-brand-primary)', textDecoration: 'underline' },
  { tag: [highlightTags.monospace, highlightTags.processingInstruction], color: 'var(--dsw-alias-state-warn-primary)' },
  { tag: highlightTags.quote, color: 'var(--dsw-alias-label-secondary)', fontStyle: 'italic' },
  { tag: highlightTags.list, color: 'var(--dsw-alias-brand-primary)' },
  { tag: [highlightTags.meta, highlightTags.punctuation], color: 'var(--dsw-alias-label-secondary)' },
  { tag: highlightTags.contentSeparator, color: 'var(--dsw-alias-border-l2)' },
])
