/**
 * Regression test: a listener might register itself, or another one, again.
 *
 * Root cause (event-emitter.ts): `Set.forEach` also visits the values which
 * are added while it runs. A listener which is removed and registered again
 * from within the event is called again for the same event, and so on: the
 * application hangs, at 100% CPU.
 *
 * Fix: only call the listeners which were there when the event was sent.
 */
import { it } from 'node:test'
import assert from 'node:assert/strict'

import { FreeSwitchEventEmitter } from '../esl-lite.js'

type Events = { a: (n: number) => void }

void it('66-listener-again: should call it once per event', () => {
  const ee = new FreeSwitchEventEmitter<'a', Events>()
  let calls = 0
  const listener = () => {
    calls++
    ee.removeListener('a', listener)
    /* Do not hang the test */
    if (calls < 1_000) ee.on('a', listener)
  }
  ee.on('a', listener)
  ee.emit('a', 1)
  assert.strictEqual(calls, 1)
  ee.emit('a', 2)
  assert.strictEqual(calls, 2)
})

void it('66-listener-again: should call a new listener from the next event on', () => {
  const ee = new FreeSwitchEventEmitter<'a', Events>()
  const seen: number[] = []
  ee.once('a', () => {
    ee.on('a', (n) => seen.push(n))
  })
  ee.on('a', () => {
    if (seen.length === 0) ee.on('a', (n) => seen.push(n))
  })
  ee.emit('a', 1)
  assert.deepEqual(seen, [])
  ee.emit('a', 2)
  assert.deepEqual(seen, [2, 2])
})

void it('66-listener-again: should not call a listener which was removed', () => {
  const ee = new FreeSwitchEventEmitter<'a', Events>()
  let calls = 0
  const listener = () => calls++
  ee.on('a', () => {
    ee.removeListener('a', listener)
  })
  ee.on('a', listener)
  ee.emit('a', 1)
  assert.strictEqual(calls, 0)
})
