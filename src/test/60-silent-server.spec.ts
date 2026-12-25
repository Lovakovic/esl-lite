/**
 * Regression test: the client must not wait forever on a silent connection.
 *
 * Root cause (lite.ts): nothing happens on a connection until FreeSwitch sends
 * `auth/request`. If the connection is accepted but nothing comes (FreeSwitch
 * is stuck, or something else accepts connections on its behalf), the client
 * waits forever: it never tries again, and all commands time out. The same
 * goes for a disconnect notice, if the connection is not closed afterwards.
 *
 * Fix: drop the connection after 5 minutes. This must not be too short: a server
 * which needs more time than that each time would never see a login.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'

import {
  advance,
  disconnectNotice,
  startBoth,
  until,
} from './fake-freeswitch.js'

const silent = { logger: pino({ level: 'silent' }) }

void describe('60-silent-server.spec', { timeout: 30_000 }, () => {
  void it('should try again if the server does not ask for the password', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { fake, client } = await startBoth(
      t,
      { onConnection: ({ rank }) => rank === 1 },
      silent
    )
    let succeeded = false
    void client.bgapi('status', 1_200_000).then((res) => {
      succeeded = !(res instanceof Error)
    })
    assert(
      await advance(t, 600, () => succeeded),
      `10 minutes later: ${fake.accepted} connection(s), no command sent`
    )
    assert.strictEqual(fake.accepted, 2)
  })

  void it('should let the server take its time', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { fake, client } = await startBoth(
      t,
      {
        onConnection: () => true,
        onCommand: ({ line }) => line.startsWith('auth'),
      },
      silent
    )
    const pending = client.bgapi('status', 1_200_000)
    await until(() => fake.accepted === 1, 'client connects')
    await advance(t, 4 * 60)
    assert.strictEqual(fake.accepted, 1, 'Still the same connection')
    fake.latest?.askPassword()
    await until(() => fake.latest?.lines.length === 1, 'password is received')
    await advance(t, 4 * 60)
    assert.strictEqual(fake.accepted, 1, 'Still the same connection')
    fake.latest?.answer({
      line: fake.latest.lines[0] ?? '',
      headers: new Map(),
      body: Buffer.alloc(0),
    })
    assert(!((await pending) instanceof Error), 'Command should succeed')
  })

  void it('should try again if the server does not close after its notice', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { fake, client } = await startBoth(
      t,
      {
        onCommand: ({ line }, { rank }) =>
          rank === 1 && line.startsWith('bgapi'),
      },
      silent
    )
    const seen: unknown[] = []
    client.on('CHANNEL_CREATE', ({ body }) => seen.push(body.uniqueID))
    const ready = () => fake.latest?.events.has('CHANNEL_CREATE') === true
    await until(ready, 'login is over')
    /* This one is sent again, as when the connection is closed. */
    const pending = client.bgapi('status', 1_200_000)
    await until(
      () => fake.latest?.lines.at(-1) === 'bgapi status',
      'command is sent'
    )
    fake.latest?.write(disconnectNotice)
    assert(
      await advance(t, 600, () => fake.accepted === 2 && ready()),
      `10 minutes later: ${fake.accepted} connection(s)`
    )
    fake.latest?.event('CHANNEL_CREATE', { 'Unique-ID': 'a' })
    await until(() => seen.length === 1, 'event is received')
    assert(!((await pending) instanceof Error), 'Command should succeed')
  })
})
