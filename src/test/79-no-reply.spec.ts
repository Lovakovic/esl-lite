/**
 * Regression test: one missing reply must not stop the queue for good.
 *
 * Root cause (response.ts, lite.ts): commands are sent one at a time, the next
 * one when the reply to the previous one is received. If a reply never comes
 * the connection still looks fine, events might even keep coming, but no
 * command is ever sent again: all of them time out, until FreeSwitch is
 * restarted.
 * See also https://github.com/shimaore/esl-lite/issues/3 (Queue stuck after a
 * while).
 *
 * Fix: drop the connection if there is no reply within `replyTimeout`, and
 * start a new one. The command which got no reply fails; it is not sent again,
 * since it might have been executed.
 *
 * This loses the events which were on their way, though, if the reply was only
 * late: FreeSwitch is stalled, or the network is down. By default the limit is
 * longer than what the system itself allows for a network failure, so that we
 * never give up on a connection which might recover.
 *
 * These tests use mocked timers: 10 minutes last less than a second.
 */
import { describe, it, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'

import { FreeSwitchTimeoutError } from '../esl-lite.js'
import {
  advance,
  bodyFrame,
  type FakeOptions,
  replyFrame,
  startBoth,
  until,
} from './fake-freeswitch.js'

const MINUTE = 60_000
const logger = pino({ level: 'silent' })

/** Start with a command which is lost; the ones after that should succeed. */
const recover = async (
  t: TestContext,
  onCommand: NonNullable<FakeOptions['onCommand']>,
  lost = 'lost'
) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { fake, client } = await startBoth(
    t,
    { onCommand },
    { logger, replyTimeout: 30_000 }
  )
  const first = client.bgapi(lost, 5_000)
  await until(
    () => fake.latest?.events.has('BACKGROUND_JOB') === true,
    'login is over'
  )
  await advance(t, 6)
  assert((await first) instanceof FreeSwitchTimeoutError)

  let succeeded = 0
  const next = ['one', 'two', 'three'].map(async (command) => {
    const res = await client.bgapi(command, 20 * MINUTE)
    if (!(res instanceof Error)) succeeded++
    return res
  })
  const recovered = await advance(t, 600, () => succeeded === next.length)
  assert(
    recovered,
    `10 minutes later, ${succeeded} out of ${next.length} commands succeeded`
  )
  assert.strictEqual(fake.accepted, 2)
  assert.deepEqual(
    fake.latest?.lines.filter((line) => line.startsWith('bgapi')),
    ['bgapi one', 'bgapi two', 'bgapi three']
  )
}

/** By default: a command whose reply is held back, on a sound connection */
const holdReply = async (t: TestContext, options = {}) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { fake, client } = await startBoth(
    t,
    { onCommand: ({ line }) => line === 'sendmsg first' },
    { logger, ...options }
  )
  const seen: (string | undefined)[] = []
  client.on('CHANNEL_CREATE', ({ body }) => seen.push(body.uniqueID))
  const first = client.hangup_uuid('first', undefined, 200 * MINUTE)
  const second = client.hangup_uuid('second', undefined, 200 * MINUTE)
  await until(
    () => fake.latest?.lines.at(-1) === 'sendmsg first',
    'command is sent'
  )
  return { fake, client, seen, first, second }
}

void describe('79-no-reply.spec', { timeout: 30_000 }, () => {
  void it('should not lose anything if FreeSwitch is away for 19 minutes', async (t) => {
    const { fake, seen, first, second } = await holdReply(t)
    await advance(t, 19 * 60)
    assert.strictEqual(fake.accepted, 1)
    /* What was held back comes at once: first the events, then the reply */
    for (const uuid of ['a', 'b', 'c']) {
      fake.latest?.event('CHANNEL_CREATE', { 'Unique-ID': uuid })
    }
    fake.latest?.reply('+OK first')
    const res = await first
    assert(!(res instanceof Error), 'Command should succeed')
    assert.strictEqual(res.headers.replyText, '+OK first')
    assert(!((await second) instanceof Error), 'Command should succeed')
    assert.deepEqual(seen, ['a', 'b', 'c'])
    assert.strictEqual(fake.accepted, 1)
  })

  void it('should give up on a reply after 20 minutes', async (t) => {
    const { fake, first, second } = await holdReply(t)
    assert(await advance(t, 21 * 60, () => fake.accepted === 2))
    assert((await first) instanceof FreeSwitchTimeoutError)
    assert(!((await second) instanceof Error), 'Command should succeed')
  })

  for (const replyTimeout of [0, Infinity]) {
    void it(`should wait forever with replyTimeout: ${replyTimeout}`, async (t) => {
      const { fake, first } = await holdReply(t, { replyTimeout })
      await advance(t, 180 * 60)
      fake.latest?.reply('+OK first')
      assert(!((await first) instanceof Error), 'Command should succeed')
      assert.strictEqual(fake.accepted, 1)
    })
  }

  void it('should recover when a command gets no reply', async (t) => {
    await recover(t, ({ line }) => line === 'bgapi lost')
  })

  void it('should recover when a reply is swallowed by a broken message', async (t) => {
    /* The length of the message is wrong, so that the reply is part of it. */
    const reply = replyFrame('+OK Job-UUID: 1234').toString()
    await recover(t, ({ line }, connection) => {
      if (line !== 'bgapi lost') return false
      connection.write(bodyFrame('log/data', `Some log${reply}`))
      return true
    })
  })

  void it('should recover when FreeSwitch no longer reads its socket', async (t) => {
    await recover(
      t,
      ({ line }, connection) => {
        if (connection.rank > 1) return false
        if (line === 'event json BACKGROUND_JOB') {
          connection.events.add('BACKGROUND_JOB')
          connection.socket.pause()
          connection.reply('+OK')
          return true
        }
        return false
      },
      'x'.repeat(20_000_000)
    )
  })

  void it('should not send the command which got no reply again', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let sent = 0
    const { fake, client } = await startBoth(
      t,
      {
        onCommand: ({ line }) => {
          if (line !== 'bgapi originate') return false
          sent++
          return true
        },
      },
      { logger, replyTimeout: 30_000 }
    )
    const results: Record<string, unknown> = {}
    const run = async (command: string) => {
      results[command] = await client.bgapi(command, 20 * MINUTE)
    }
    const pending = Promise.all([run('originate'), run('status')])
    assert(
      await advance(t, 600, () => Object.keys(results).length === 2),
      `10 minutes later, got results for [${Object.keys(results).join()}]`
    )
    await pending
    assert(results['originate'] instanceof FreeSwitchTimeoutError)
    assert(!(results['status'] instanceof Error), 'Command should succeed')
    assert.strictEqual(sent, 1)
    assert.strictEqual(fake.accepted, 2)
  })

  void it('should not drop a connection which is only slow', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { fake, client } = await startBoth(
      t,
      {
        onCommand: ({ line }) => line.startsWith('sendmsg'),
      },
      { logger, replyTimeout: 30_000 }
    )
    for (let i = 0; i < 5; i++) {
      let replied = false
      const res = client.hangup_uuid('1234', undefined, MINUTE).finally(() => {
        replied = true
      })
      await until(
        () =>
          fake.latest?.lines.filter((l) => l.startsWith('sendmsg')).length ===
          i + 1,
        'command is sent'
      )
      await advance(t, 25)
      fake.latest?.reply('+OK')
      await until(() => replied, 'reply is received')
      assert(!((await res) instanceof Error))
    }
    /* Neither is one on which there is nothing to say. */
    await advance(t, 600)
    assert.strictEqual(fake.accepted, 1)
  })
})
