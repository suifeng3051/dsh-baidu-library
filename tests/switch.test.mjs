import test from 'node:test'
import assert from 'node:assert/strict'
import { commitAfterSave } from '../src/switch.js'

test('a clean document commits without saving', async () => {
  const calls = []
  const ran = await commitAfterSave(
    { dirty: false, save: async () => { calls.push('save'); return true } },
    () => { calls.push('commit') },
  )
  assert.equal(ran, true)
  assert.deepEqual(calls, ['commit'])
})

test('a dirty document saves first, then commits', async () => {
  const calls = []
  const ran = await commitAfterSave(
    { dirty: true, save: async () => { calls.push('save'); return true } },
    () => { calls.push('commit') },
  )
  assert.equal(ran, true)
  assert.deepEqual(calls, ['save', 'commit'])
})

test('a failed save aborts the switch and preserves the document', async () => {
  const calls = []
  const ran = await commitAfterSave(
    { dirty: true, save: async () => { calls.push('save'); return false } },
    () => { calls.push('commit') },
  )
  assert.equal(ran, false)
  assert.deepEqual(calls, ['save'])
})
