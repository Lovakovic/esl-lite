/**
 * Regression test: a command which timed out must leave the queue.
 *
 * Root cause (response.ts): `send` reports a timeout, but the command stays in
 * the queue. While FreeSwitch is not reachable the queue grows with each
 * command, and nothing ever shrinks it. Once FreeSwitch is back, all these
 * commands are executed, however old, although their callers were told they
 * failed; and the new commands wait (and time out) behind them.
 *
 * Fix: a command which timed out before it was sent is dropped, and a command
 * which was sent but timed out is not sent again on the next connection.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'

import { FreeSwitchClient, FreeSwitchTimeoutError } from '../esl-lite.js'
import { FakeFreeSwitch, startBoth, until } from './fake-freeswitch.js'
import { sleep } from '../sleep.js'

const queueSize = (client: FreeSwitchClient): number =>
  (client as unknown as { queue: { size: number } }).queue.size

void describe('76-timed-out-command.spec', { timeout: 20_000 }, () => {
  void it('should not queue up commands while FreeSwitch is down', async (t) => {
    /* A port on which nobody answers, for the time being */
    const reserved = await FakeFreeSwitch.start()
    const port = reserved.port
    await reserved.stop()

    const client = new FreeSwitchClient({
      port,
      logger: pino({ level: 'silent' }),
    })
    t.after(() => {
      client.end()
    })

    /* These still have time left when FreeSwitch comes back: they are kept. */
    const patient = ['patient 1', 'patient 2'].map((command) =>
      client.bgapi(command, 10_000)
    )
    for (let round = 0; round < 5; round++) {
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) => client.bgapi(`old ${i}`, 50))
      )
      results.forEach((res) => assert(res instanceof FreeSwitchTimeoutError))
    }
    assert(
      queueSize(client) <= patient.length,
      `${queueSize(client)} commands left in the queue after they timed out`
    )

    const fake = await FakeFreeSwitch.start({}, port)
    t.after(() => fake.stop())
    const fresh = await client.bgapi('fresh', 5_000)
    assert(!(fresh instanceof Error), 'New command should succeed')
    for (const res of await Promise.all(patient)) {
      assert(!(res instanceof Error), 'Command should succeed')
    }
    assert.deepEqual(
      fake.latest?.lines.filter((line) => line.startsWith('bgapi')),
      ['bgapi patient 1', 'bgapi patient 2', 'bgapi fresh']
    )
  })

  void it('should not send a command again once it timed out', async (t) => {
    const { fake, client } = await startBoth(t, {
      onCommand: ({ line }, { rank }) => rank === 1 && line.startsWith('bgapi'),
    })
    const lost = client.bgapi('lost', 100)
    const pending = client.bgapi('pending', 10_000)
    assert((await lost) instanceof FreeSwitchTimeoutError)
    fake.latest?.disconnect()
    assert(!((await pending) instanceof Error), 'Command should succeed')
    assert.strictEqual(fake.accepted, 2)
    assert.deepEqual(
      fake.latest?.lines.filter((line) => line.startsWith('bgapi')),
      ['bgapi pending']
    )
  })

  void it('should not take a late reply for the next one', async (t) => {
    const { fake, client } = await startBoth(t, {
      onCommand: ({ line }) => line.startsWith('sendmsg'),
    })
    const late = client.hangup_uuid('late', undefined, 100)
    const next = client.hangup_uuid('next', undefined, 5_000)
    assert((await late) instanceof FreeSwitchTimeoutError)
    await sleep(100)
    assert.strictEqual(fake.latest?.lines.at(-1), 'sendmsg late')
    fake.latest.reply('+OK late')
    await until(
      () => fake.latest?.lines.at(-1) === 'sendmsg next',
      'next command is sent'
    )
    fake.latest.reply('+OK next')
    const res = await next
    assert(!(res instanceof Error), 'Command should succeed')
    assert.strictEqual(res.headers.replyText, '+OK next')
  })
})
