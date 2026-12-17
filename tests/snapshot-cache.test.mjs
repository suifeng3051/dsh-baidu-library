import test from 'node:test'
import assert from 'node:assert/strict'
import { SNAPSHOT_KEY, createSnapshotWriter, loadSnapshot } from '../src/snapshot-cache.js'

test('loadSnapshot returns null for missing or malformed storage and parses valid snapshots', () => {
  assert.equal(loadSnapshot({ getItem: () => null }), null)
  assert.equal(loadSnapshot({ getItem: () => '{bad json' }), null)
  assert.deepEqual(loadSnapshot({ getItem: () => '{"content":"ok"}' }), { content: 'ok' })
})

test('snapshot writer flushes immediately and falls back when the tree is too large', () => {
  const writes = []
  let first = true
  const storage = {
    setItem(key, value) {
      if (first) {
        first = false
        throw new Error('quota')
      }
      writes.push([key, JSON.parse(value)])
    },
  }
  const writer = createSnapshotWriter({
    storage,
    build: () => ({ tree: { big: true }, content: 'hello' }),
  })
  writer.flush()
  assert.equal(writes.length, 1)
  assert.equal(writes[0][0], SNAPSHOT_KEY)
  assert.deepEqual(writes[0][1], { tree: null, content: 'hello' })
})

test('snapshot writer skips unavailable snapshots and build failures safely', () => {
  let calls = 0
  const storage = { setItem: () => { calls += 1 } }
  const writer = createSnapshotWriter({ storage, build: () => null })
  writer.flush()
  const broken = createSnapshotWriter({ storage, build: () => { throw new Error('boom') } })
  broken.flush()
  assert.equal(calls, 0)
})
