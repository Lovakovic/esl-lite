/**
 * Regression test: a connection attempt which gets no answer must not last.
 *
 * Root cause (socket.ts): there is no limit on the time an attempt might take.
 * If the server is unreachable without any error (powered off, network failure,
 * firewall), the system sends its request again after 1, 2, 4, 8, 16, 32, then
 * 64 seconds. Once the server is back we might only notice up to a minute
 * later, and we lose all the events in between.
 *
 * Fix: give up after 10 seconds and start again.
 */
import { it } from 'node:test'
import assert from 'node:assert/strict'
import { Socket } from 'node:net'
import pino from 'pino'

import { advance, startBoth } from './fake-freeswitch.js'

void it(
  '60-connect-timeout: should not wait for a server which is unreachable',
  { timeout: 20_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })

    /* The first attempts get no answer at all */
    let attempts = 0
    const connect = t.mock.method(Socket.prototype, 'connect', function (
      this: Socket
    ) {
      attempts++
      return this
    } as Socket['connect'])

    const { fake, client } = await startBoth(
      t,
      {},
      { logger: pino({ level: 'silent' }) }
    )
    await advance(t, 60)
    assert.strictEqual(fake.accepted, 0)
    assert(attempts >= 4 && attempts <= 7, `${attempts} attempts in 1 minute`)

    /* The server is back */
    connect.mock.restore()
    let done = false
    const res = client.bgapi('status', 60_000).finally(() => {
      done = true
    })
    assert(await advance(t, 15, () => done), 'Command should end by now')
    assert(!((await res) instanceof Error), 'Command should succeed')

    /* The limit does not apply once we are connected */
    await advance(t, 60)
    assert.strictEqual(fake.accepted, 1)
  }
)
