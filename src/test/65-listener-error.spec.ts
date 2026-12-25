/**
 * Regression test: a listener which throws must not hide the event from others.
 *
 * Root cause (event-emitter.ts, response.ts): `emit` stops at the first
 * listener which throws. The listeners registered after it do not get the
 * event, nor do those for `ALL`. Those registered with `once` and `onceAsync`
 * are removed first, so they never get any event: whoever awaits `onceAsync`
 * waits forever.
 *
 * Fix: call all of them, then throw. The error is still logged by the client.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'

import { FreeSwitchEventEmitter } from '../esl-lite.js'
import { startBoth, until } from './fake-freeswitch.js'

void describe('65-listener-error.spec', { timeout: 10_000 }, () => {
  void it('should call every listener, then throw', () => {
    const ee = new FreeSwitchEventEmitter<'a', { a: (n: number) => void }>()
    const seen: string[] = []
    ee.on('a', () => seen.push('first'))
    ee.on('a', () => {
      throw new Error('oops')
    })
    ee.on('a', () => seen.push('last'))
    ee.once('a', () => seen.push('once'))
    assert.throws(() => ee.emit('a', 1), { message: 'oops' })
    assert.deepEqual(seen, ['first', 'last', 'once'])

    ee.on('a', () => {
      throw new Error('again')
    })
    assert.throws(
      () => ee.emit('a', 1),
      (err) =>
        err instanceof AggregateError &&
        err.errors.map(({ message }: Error) => message).join() === 'oops,again'
    )
  })

  void it('should deliver the event to the others', async (t) => {
    const errors: string[] = []
    const logger = pino(
      { level: 'error' },
      { write: (line: string) => errors.push(line) }
    )
    const { fake, client } = await startBoth(t, {}, { logger })
    const fail = () => {
      throw new Error('oops')
    }
    const seen: string[] = []
    client.on('CHANNEL_CREATE', fail)
    client.on('CHANNEL_CREATE', () => seen.push('on'))
    client.once('CHANNEL_CREATE', () => seen.push('once'))
    client.custom.on('a::b', fail)
    client.on('CUSTOM', () => seen.push('CUSTOM'))
    client.on('ALL', () => seen.push('ALL'))
    await until(() => fake.latest?.events.has('ALL') === true, 'login is over')

    fake.latest?.event('CHANNEL_CREATE')
    fake.latest?.event('CUSTOM', { 'Event-Subclass': 'a::b' })
    /* The reply comes after the events */
    await client.bgapi('status', 1_000)
    assert.deepEqual(seen, ['on', 'once', 'ALL', 'CUSTOM', 'ALL', 'ALL'])
    assert.strictEqual(errors.length, 2)
    errors.forEach((line) => assert.match(line, /event processing failed/))
  })
})
