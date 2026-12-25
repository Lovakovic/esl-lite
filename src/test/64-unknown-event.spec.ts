/**
 * Regression test: an event with an unknown name must not cost us others.
 *
 * Root cause (lite.ts): the client closes the connection on any message it
 * does not understand, in case it lost track of the message boundaries. But an
 * event with an unknown name (one that was added in a newer version of
 * FreeSwitch, for a client which listens for `ALL`) was properly delimited and
 * decoded. Closing the connection loses whatever was received after it, and
 * the events which occur until the client is connected again; and the pending
 * command, if any, is executed twice.
 *
 * Fix: count it, as before, and keep the connection.
 */
import { it } from 'node:test'
import assert from 'node:assert/strict'

import { eventFrame, startBoth, until } from './fake-freeswitch.js'

void it('64-unknown-event: should keep the connection', async (t) => {
  const { fake, client } = await startBoth(t, {
    onCommand: ({ line }) => line.startsWith('sendmsg'),
  })
  const seen: unknown[] = []
  client.on('ALL', ({ body }) => seen.push(body.uniqueID))
  await until(() => fake.latest?.events.has('ALL') === true, 'login is over')
  const hangup = client.hangup_uuid('1234', undefined, 2_000)
  await until(
    () => fake.latest?.lines.at(-1) === 'sendmsg 1234',
    'command is sent'
  )

  /* All in one chunk, followed by the reply to the command */
  fake.latest?.write(
    Buffer.concat([
      eventFrame('CHANNEL_CREATE', { 'Unique-ID': 'a' }),
      eventFrame('SOMETHING_NEW', { 'Unique-ID': 'b' }),
      eventFrame('CHANNEL_CREATE', { 'Unique-ID': 'c' }),
    ])
  )
  fake.latest?.reply('+OK')
  assert(!((await hangup) instanceof Error), 'Command should succeed')
  assert.deepEqual(seen, ['a', 'c'])
  assert.strictEqual(client.stats.missingEventName, 1n)
  assert.strictEqual(fake.accepted, 1)
})
