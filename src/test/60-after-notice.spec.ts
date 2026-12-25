/**
 * Regression test: a command given after a disconnect notice must not get lost.
 *
 * Root cause (lite.ts): the connection is dropped if it is not closed for a
 * while after the notice. This is fine for the commands sent before the notice:
 * they are sent again on the next connection. But a command sent between the
 * notice and the end of the connection was handled as if its reply had been
 * lost: it failed, and was not sent again.
 *
 * Fix: after the notice only wait for the end of the connection, and send the
 * command again, as we do when FreeSwitch closes it.
 */
import { describe, it, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'

import {
  advance,
  disconnectNotice,
  startBoth,
  until,
} from './fake-freeswitch.js'

const MINUTE = 60_000
const logger = pino({ level: 'silent' })

/** Give a command after the notice; there is no reply on that connection. */
const start = async (t: TestContext, options = {}) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { fake, client } = await startBoth(
    t,
    {
      onCommand: ({ line }, { rank }) =>
        rank === 1 && line.startsWith('sendmsg'),
    },
    { logger, ...options }
  )
  const seen: (string | undefined)[] = []
  client.on('CHANNEL_CREATE', ({ body }) => seen.push(body.uniqueID))
  await until(
    () => fake.latest?.events.has('CHANNEL_CREATE') === true,
    'login is over'
  )
  const first = fake.latest
  assert(first != null)
  first.write(disconnectNotice)
  await until(() => client.stats.disconnect === 1n, 'notice is received')
  let told = 0
  const results = ['one', 'two'].map(async (uuid) => {
    const res = await client.hangup_uuid(uuid, undefined, 100 * MINUTE)
    told++
    return res
  })
  const succeeded = async (seconds: number) => {
    assert(
      await advance(t, seconds, () => told === 2),
      `Still waiting after ${seconds} s; connections: ${fake.accepted}`
    )
    for (const res of await Promise.all(results)) {
      assert(!(res instanceof Error), 'Command should succeed')
    }
    assert.strictEqual(fake.accepted, 2)
    assert.deepEqual(
      fake.latest?.lines.filter((line) => line.startsWith('sendmsg')),
      ['sendmsg one', 'sendmsg two']
    )
  }
  return { first, fake, seen, succeeded, told: () => told }
}

void describe('60-after-notice.spec', { timeout: 30_000 }, () => {
  void it('should send it on the next connection, once this one is closed', async (t) => {
    const { first, succeeded, told } = await start(t)
    await advance(t, 45)
    assert.strictEqual(told(), 0)
    first.socket.end()
    await succeeded(5)
  })

  void it('should send it on the next connection if this one is not closed', async (t) => {
    const { succeeded } = await start(t)
    await succeeded(10 * 60)
  })

  void it('should not wait for longer than `replyTimeout`', async (t) => {
    const { succeeded } = await start(t, { replyTimeout: 5_000 })
    await succeeded(10)
  })

  void it('should keep the connection if FreeSwitch goes on', async (t) => {
    const { first, fake, seen, told } = await start(t)
    /* An event every 20 seconds for 20 minutes, then the replies */
    for (let i = 0; i < 60; i++) {
      await advance(t, 20)
      first.event('CHANNEL_CREATE', { 'Unique-ID': `${i}` })
    }
    await until(() => seen.length === 60, 'events are received')
    first.reply('+OK')
    await until(() => told() === 1, 'reply is received')
    first.reply('+OK')
    await until(() => told() === 2, 'reply is received')
    assert.strictEqual(fake.accepted, 1)
  })
})
