/**
 * The regular exchanges, against the fake FreeSwitch: login, commands,
 * background jobs, events, disconnection.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  FreeSwitchApplicationEndedError,
  FreeSwitchFailedCommandError,
} from '../esl-lite.js'
import { startBoth, until } from './fake-freeswitch.js'

void describe('73-fake.spec', { timeout: 20_000 }, () => {
  void it('should login, register events and run commands', async (t) => {
    const password = 'secret'
    const { fake, client } = await startBoth(t, { password }, { password })
    const job = await client.bgapi('status', 2_000)
    assert(!(job instanceof Error), 'bgapi should succeed')
    assert.strictEqual(job.body.response, '+OK status\n')

    const app = await client.command_uuid('1234', 'playback', 'Zoë', 2_000)
    assert(!(app instanceof Error), 'command_uuid should succeed')
    assert.strictEqual(app.body.data['Application-Data'], 'Zoë')

    const lines = fake.latest?.lines ?? []
    assert.strictEqual(lines[0], 'auth secret')
    assert(lines.includes('event json BACKGROUND_JOB'))
    assert(lines.includes('event json CHANNEL_EXECUTE_COMPLETE'))
    assert(lines.includes('event json CUSTOM'))

    client.end()
    await until(() => fake.live.size === 0, 'client closes its connection')
  })

  void it('should report failed commands', async (t) => {
    const { client } = await startBoth(t, {
      onCommand: ({ line }, connection) => {
        if (!line.startsWith('sendmsg')) return false
        connection.reply('-ERR invalid session id [1234]')
        return true
      },
    })
    const res = await client.hangup_uuid('1234', undefined, 2_000)
    assert(res instanceof FreeSwitchFailedCommandError)
    assert.strictEqual(res.response, '-ERR invalid session id [1234]')
  })

  void it('should deliver events, before and after a reconnection', async (t) => {
    const { fake, client } = await startBoth(t)
    const seen: unknown[] = []
    client.on('CHANNEL_CREATE', ({ body }) => seen.push(body.uniqueID))
    client.custom.on('conference::maintenance', ({ body }) =>
      seen.push(body.data['Action'])
    )
    const ready = () =>
      fake.latest?.events.has('CHANNEL_CREATE') === true &&
      fake.latest.events.has('conference::maintenance')

    await until(ready, 'client registers its events')
    fake.latest?.event('CHANNEL_CREATE', { 'Unique-ID': 'a' })
    fake.latest?.event('CUSTOM', {
      'Event-Subclass': 'conference::maintenance',
      Action: 'b',
    })
    await until(() => seen.length === 2, 'events are received')

    fake.latest?.disconnect()
    await until(() => fake.accepted === 2 && ready(), 'client reconnects')
    fake.latest?.event('CHANNEL_CREATE', { 'Unique-ID': 'c' })
    await until(() => seen.length === 3, 'event is received')
    assert.deepEqual(seen, ['a', 'b', 'c'])
    assert.strictEqual(client.stats.disconnect, 1n)
  })

  void it('should answer the pending commands on end()', async (t) => {
    const { fake, client } = await startBoth(t, {
      onCommand: ({ line }) => line.startsWith('bgapi'),
    })
    const results = Promise.all([
      client.bgapi('sent, never answered', 4_000),
      client.bgapi('queued', 4_000),
      client.command_uuid('1234', 'queued', '', 4_000),
    ])
    await until(
      () => fake.latest?.lines.at(-1)?.startsWith('bgapi') === true,
      'command is sent'
    )
    const started = performance.now()
    client.end()
    for (const res of await results) {
      assert(res instanceof FreeSwitchApplicationEndedError)
    }
    assert(performance.now() - started < 3_000)
  })
})
