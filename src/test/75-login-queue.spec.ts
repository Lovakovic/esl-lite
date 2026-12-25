/**
 * Regression test: `auth` and `event json` must not pile up in the queue.
 *
 * Root cause (response.ts): on `auth/request` the client queues `auth` and one
 * `event json` per event, then puts back whatever was in the queue before. If
 * the previous connection was cut before these commands were all answered (for
 * example because the password is wrong, or FreeSwitch is restarting), the
 * previous `auth` and `event json` are put back too. The queue grows with each
 * attempt, forever, and the application's commands wait behind it.
 *
 * Fix: these commands belong to one connection. They are kept in their own
 * queue, which is sent first and starts empty on each connection.
 */
import { it } from 'node:test'
import assert from 'node:assert/strict'

import { startBoth } from './fake-freeswitch.js'

const CUTS = 4

void it(
  '75-login-queue: should login once per connection',
  { timeout: 20_000 },
  async (t) => {
    const { fake, client } = await startBoth(t, {
      /* Cut the first connections in the middle of the login. */
      onCommand: ({ line }, connection) => {
        if (connection.rank <= CUTS && line.startsWith('event')) {
          connection.disconnect()
          return true
        }
        return false
      },
    })
    client.on('CHANNEL_CREATE', () => true)

    const res = await client.bgapi('status', 10_000)
    assert(!(res instanceof Error), 'bgapi should succeed')

    assert.strictEqual(fake.accepted, CUTS + 1)
    const lines = fake.latest?.lines ?? []
    assert.strictEqual(lines[0], 'auth ClueCon')
    assert.deepEqual(lines.slice(1).sort(), [
      'bgapi status',
      'event json BACKGROUND_JOB',
      'event json CHANNEL_CREATE',
      'event json CHANNEL_EXECUTE_COMPLETE',
      'event json CUSTOM',
    ])
  }
)
