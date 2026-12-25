/**
 * Regression test: a command sent while the connection is not ready yet must
 * not shift the replies.
 *
 * Root cause (lite.ts): commands are written as soon as the socket is
 * connected, but FreeSwitch might need up to a second to send `auth/request`.
 * It does reply to a command received in the meantime, with `-ERR command not
 * found`. The client, however, restarts its queue on `auth/request`: it takes
 * that reply for the one to `auth`, and from then on each command gets the
 * reply to the previous one, for as long as the queue does not become empty.
 *
 * Fix: do not write anything until `auth/request` is received; the command
 * stays in the queue and is sent after the login.
 */
import { it } from 'node:test'
import assert from 'node:assert/strict'

import { startBoth, until } from './fake-freeswitch.js'

void it('74-early-command: should give its own reply to each command', async (t) => {
  const { fake, client } = await startBoth(t, {
    /* Accept the second connection, but leave it waiting for `auth/request`. */
    onConnection: ({ rank }) => rank === 2,
    onCommand: ({ line }, connection) => {
      if (!connection.authenticated || !line.startsWith('sendmsg')) return false
      connection.reply(`+OK ${line}`)
      return true
    },
  })
  const hangup = async (uuid: string) => {
    const res = await client.hangup_uuid(uuid, undefined, 2_000)
    return res instanceof Error ? res : res.headers.replyText
  }

  assert.strictEqual(await hangup('zero'), '+OK sendmsg zero')
  fake.latest?.disconnect()
  await until(() => fake.accepted === 2, 'client reconnects')

  const results = Promise.all(['one', 'two', 'three'].map(hangup))
  /* Give the client a chance to send too early. */
  for (let i = 0; i < 100; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  fake.latest?.askPassword()

  const replies = await results
  assert.deepEqual(replies, [
    '+OK sendmsg one',
    '+OK sendmsg two',
    '+OK sendmsg three',
  ])
  assert.strictEqual(fake.latest?.lines[0], 'auth ClueCon')
})
