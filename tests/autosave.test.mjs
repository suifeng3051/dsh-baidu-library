import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AUTO_SAVE_BACKOFF_MS,
  AUTO_SAVE_IDLE_MS,
  AUTO_SAVE_MAX_FAILURES,
  createAutoSaver,
  recordAutoSaveFailure,
  shouldRetryAutoSave,
} from '../src/autosave.js'

function createTimers() {
  let now = 0
  let nextId = 0
  const pending = new Map()
  return {
    now: () => now,
    setTimer: (fn, ms) => {
      const id = ++nextId
      pending.set(id, { fn, at: now + ms })
      return id
    },
    clearTimer: id => pending.delete(id),
    async advance(ms) {
      now += ms
      for (const [id, timer] of [...pending]) {
        if (timer.at > now) continue
        pending.delete(id)
        timer.fn()
        await Promise.resolve()
      }
    },
  }
}

test('autosave schedules after the idle gap and flushes immediately', async () => {
  const timers = createTimers()
  const calls = []
  const saver = createAutoSaver({
    save: async snapshot => { calls.push(snapshot); return true },
    idleMs: AUTO_SAVE_IDLE_MS,
    now: timers.now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  })
  saver.schedule('draft')
  await timers.advance(AUTO_SAVE_IDLE_MS - 1)
  assert.deepEqual(calls, [])
  await timers.advance(1)
  assert.deepEqual(calls, ['draft'])

  await saver.flush('now')
  assert.deepEqual(calls, ['draft', 'now'])
})

test('autosave re-arms when a new edit schedules before the idle gap', async () => {
  const timers = createTimers()
  const calls = []
  const saver = createAutoSaver({
    save: async snapshot => { calls.push(snapshot); return true },
    idleMs: 100,
    now: timers.now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  })
  saver.schedule('first')
  await timers.advance(50)
  saver.schedule('second')
  await timers.advance(99)
  assert.deepEqual(calls, [])
  await timers.advance(1)
  assert.deepEqual(calls, ['second'])
})

test('autosave backs off after repeated failures for the same text, but retries new text', async () => {
  let attempts = 0
  const saver = createAutoSaver({
    save: async () => { attempts += 1; return false },
    idleMs: 10,
    now: () => 0,
    setTimer: () => 1,
    clearTimer: () => {},
  })
  for (let index = 0; index < AUTO_SAVE_MAX_FAILURES; index += 1) {
    assert.equal(await saver.flush('same'), false)
  }
  assert.equal(attempts, AUTO_SAVE_MAX_FAILURES)
  assert.equal(saver.failure.count, AUTO_SAVE_MAX_FAILURES)

  assert.equal(await saver.flush('same'), false)
  assert.equal(attempts, AUTO_SAVE_MAX_FAILURES)

  assert.equal(await saver.flush('changed'), false)
  assert.equal(attempts, AUTO_SAVE_MAX_FAILURES + 1)
  assert.equal(saver.failure.content, 'changed')
})

test('failure helpers expose the backoff window', () => {
  const failure = { content: 'same', count: AUTO_SAVE_MAX_FAILURES, until: 1000 + AUTO_SAVE_BACKOFF_MS }
  assert.equal(shouldRetryAutoSave(failure, 'same', 999), false)
  assert.equal(shouldRetryAutoSave(failure, 'same', 1000 + AUTO_SAVE_BACKOFF_MS), true)
  assert.equal(shouldRetryAutoSave(failure, 'other', 999), true)
  assert.deepEqual(recordAutoSaveFailure({ content: 'same', count: 2, until: 0 }, 'same', 50), {
    content: 'same',
    count: 3,
    until: 50 + AUTO_SAVE_BACKOFF_MS,
  })
})
