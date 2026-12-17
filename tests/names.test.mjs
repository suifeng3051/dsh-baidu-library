import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_NAME_CHARS, NAME_ERROR, normalizeNodeName, withMarkdownExtension } from '../src/names.js'

test('normalizeNodeName trims and accepts ordinary names', () => {
  assert.deepEqual(normalizeNodeName('  项目文档  '), { ok: true, name: '项目文档' })
  assert.deepEqual(normalizeNodeName('notes.md'), { ok: true, name: 'notes.md' })
})

test('normalizeNodeName rejects empty, separators, reserved names, control chars, and overlong names', () => {
  assert.deepEqual(normalizeNodeName('   '), { ok: false, reason: NAME_ERROR.empty })
  assert.deepEqual(normalizeNodeName('a/b'), { ok: false, reason: NAME_ERROR.separator })
  assert.deepEqual(normalizeNodeName('a\\b'), { ok: false, reason: NAME_ERROR.separator })
  assert.deepEqual(normalizeNodeName('.'), { ok: false, reason: NAME_ERROR.reserved })
  assert.deepEqual(normalizeNodeName('..'), { ok: false, reason: NAME_ERROR.reserved })
  assert.deepEqual(normalizeNodeName('bad\u0001name'), { ok: false, reason: NAME_ERROR.control })
  assert.deepEqual(normalizeNodeName('x'.repeat(MAX_NAME_CHARS + 1)), {
    ok: false,
    reason: NAME_ERROR.tooLong,
  })
  assert.deepEqual(normalizeNodeName('x'.repeat(MAX_NAME_CHARS)), {
    ok: true,
    name: 'x'.repeat(MAX_NAME_CHARS),
  })
})

test('withMarkdownExtension appends .md only when missing', () => {
  assert.equal(withMarkdownExtension('note'), 'note.md')
  assert.equal(withMarkdownExtension('note.md'), 'note.md')
  assert.equal(withMarkdownExtension('note.MARKDOWN'), 'note.MARKDOWN')
})
