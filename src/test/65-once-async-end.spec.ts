/**
 * Regression test: `onceAsync` must not wait forever once the client ended.
 *
 * Root cause (event-emitter.ts): the Promise is only ever resolved by an event.
 * After `end()` there are none, so whoever awaits it waits forever, while all
 * the pending commands end with a `FreeSwitchApplicationEndedError`.
 *
 * Fix: reject the Promise with that error. It cannot be a result, as it is for
 * a command, since the type of `onceAsync` has no room for one.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { FreeSwitchApplicationEndedError, once } from '../esl-lite.js'
import { startBoth, until } from './fake-freeswitch.js'
import { sleep } from '../sleep.js'

const isEnded = (err: unknown) => err instanceof FreeSwitchApplicationEndedError

/** Whatever the Promise does within a second */
const outcome = async (promise: Promise<unknown>) =>
  await Promise.race([
    promise.then(
      () => 'an event',
      (err: unknown) => (isEnded(err) ? 'ended' : err)
    ),
    sleep(1_000).then(() => 'nothing'),
  ])

void describe('65-once-async-end.spec', { timeout: 20_000 }, () => {
  void it('should tell who awaits an event that the client ended', async (t) => {
    const { client } = await startBoth(t)
    assert(!((await client.bgapi('status', 1_000)) instanceof Error))
    const pending = [
      client.onceAsync('CHANNEL_CREATE'),
      client.onceAsync('CHANNEL_CREATE'),
      once(client, 'CHANNEL_ANSWER'),
      client.custom.onceAsync('conference::maintenance'),
      client.logs.onceAsync('log'),
    ].map(outcome)
    client.end()
    const later = [
      client.onceAsync('CHANNEL_CREATE'),
      client.custom.onceAsync('conference::maintenance'),
      client.logs.onceAsync('log'),
    ].map(outcome)
    assert.deepEqual(
      await Promise.all([...pending, ...later]),
      Array.from({ length: 8 }, () => 'ended')
    )
  })

  void it('should still provide the event', async (t) => {
    const { fake, client } = await startBoth(t)
    const promise = client.onceAsync('CHANNEL_CREATE')
    await until(
      () => fake.latest?.events.has('CHANNEL_CREATE') === true,
      'login is over'
    )
    fake.latest?.event('CHANNEL_CREATE', { 'Unique-ID': '1234' })
    const [{ body }] = await promise
    assert.strictEqual(body.uniqueID, '1234')
    client.end()
    assert.strictEqual(await outcome(promise), 'an event')
  })

  void it('should not end the process if nobody awaits it', async (t) => {
    /* The test would fail because of an unhandled rejection. */
    const { client } = await startBoth(t)
    void client.onceAsync('CHANNEL_CREATE')
    client.end()
    void client.onceAsync('CHANNEL_CREATE')
    await sleep(100)
  })
})
