/**
 * Regression test: the client must not reconnect in a tight loop.
 *
 * Root cause (socket.ts): the client waits before it connects again only if
 * the socket reported an error. If the server accepts the connection and then
 * closes it (wrong password, access denied, a proxy whose backend is gone),
 * the next attempt is immediate, and so on: thousands of connections per
 * second for as long as it lasts, on both sides.
 *
 * Fix: also wait, longer each time, if this happens several times in a row. The
 * first new attempt still comes at once, so that a command with a short timeout
 * gets through if FreeSwitch only turned us away once or twice, for example
 * while it starts. After a connection which lasted, start over.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'

import { FreeSwitchClient } from '../esl-lite.js'
import { FakeFreeSwitch, startBoth, until } from './fake-freeswitch.js'
import { sleep } from '../sleep.js'

/** Collect the delays used by the client between its attempts */
const recorder = () => {
  const delays: number[] = []
  const logger = pino(
    { level: 'info' },
    {
      write: (line: string) => {
        const { msg, retry } = JSON.parse(line) as {
          msg: string
          retry: number
        }
        if (msg === 'Socket failed') delays.push(retry)
      },
    }
  )
  return { delays, logger }
}

void describe('61-reconnect-delay.spec', { timeout: 30_000 }, () => {
  void it('should wait longer each time, but not the first time', async (t) => {
    const times: number[] = []
    await startBoth(
      t,
      {
        password: 'secret',
        onConnection: () => {
          times.push(performance.now())
          return false
        },
      },
      { password: 'wrong', logger: pino({ level: 'silent' }) }
    )
    await until(() => times.length === 8, 'client retries')
    const delays = times.slice(1).map((time, i) => time - (times[i] ?? 0))
    for (const [i, expected] of [
      0, 100, 200, 400, 800, 1_000, 1_000,
    ].entries()) {
      const delay = delays[i] ?? NaN
      assert(
        delay >= expected - 5 && delay < expected + 80,
        `Delays: ${delays.map(Math.round).join(', ')}`
      )
    }
  })

  void it('should get through in time if FreeSwitch turns us away at first', async (t) => {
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
    /* Nothing listens for a while, then two logins are refused. */
    const pending = client.bgapi('status', 2_000)
    await sleep(1_000)
    const fake = await FakeFreeSwitch.start(
      {
        onConnection: ({ rank, socket }) => {
          if (rank > 2) return false
          socket.end()
          return true
        },
      },
      port
    )
    t.after(() => fake.stop())
    const res = await pending
    assert(!(res instanceof Error), 'Command should succeed')
    assert.strictEqual(fake.accepted, 3)
  })

  void it('should wait after a connection which was closed at once', async (t) => {
    const { fake } = await startBoth(t, {
      onConnection: ({ socket }) => {
        socket.end()
        return true
      },
    })
    await sleep(1_500)
    assert(
      fake.accepted >= 3 && fake.accepted <= 8,
      `${fake.accepted} connections in 1.5 s`
    )
  })

  void it('should wait after a refused login', async (t) => {
    const { fake } = await startBoth(
      t,
      { password: 'secret' },
      { password: 'wrong', logger: pino({ level: 'silent' }) }
    )
    await sleep(1_500)
    assert(
      fake.accepted >= 3 && fake.accepted <= 8,
      `${fake.accepted} connections in 1.5 s`
    )
  })

  void it('should wait longer each time the connection is reset', async (t) => {
    const { delays, logger } = recorder()
    await startBoth(
      t,
      {
        onConnection: ({ socket }) => {
          socket.resetAndDestroy()
          return true
        },
      },
      { logger }
    )
    await until(() => delays.length === 5, 'client retries')
    assert.deepEqual(delays, [200, 240, 288, 345, 414])
  })

  void it('should reconnect at once after a connection which lasted', async (t) => {
    const { fake } = await startBoth(t)
    await until(() => fake.accepted === 1, 'client connects')
    await sleep(1_200)
    const started = performance.now()
    fake.latest?.disconnect()
    await until(() => fake.accepted === 2, 'client reconnects')
    const delay = performance.now() - started
    assert(delay < 150, `reconnected after ${delay} ms`)
  })

  void it('should wait longer each time, and start over once connected', async (t) => {
    const reserved = await FakeFreeSwitch.start()
    const port = reserved.port
    await reserved.stop()

    const { delays, logger } = recorder()
    const client = new FreeSwitchClient({ port, logger })
    t.after(() => {
      client.end()
    })
    await until(() => delays.length === 4, 'client retries')
    assert.deepEqual(delays, [240, 288, 345, 414])

    const fake = await FakeFreeSwitch.start({}, port)
    await until(() => fake.accepted === 1, 'client connects')
    await sleep(1_200)
    delays.length = 0
    await fake.stop()
    await until(() => delays.length >= 2, 'client retries')
    assert.deepEqual(delays.slice(0, 2), [240, 288])
  })
})
