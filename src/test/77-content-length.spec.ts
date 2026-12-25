/**
 * Regression test: a `Content-Length` provided by the caller must not stop the
 * queue.
 *
 * Root cause (response.ts): `buildCommand` sends the caller's headers as they
 * are. FreeSwitch does not reply to a command with a `Content-Length` until it
 * has received that many bytes after it. If they never come, the reply never
 * comes either, and since commands are sent one at a time, no command is ever
 * sent again. If there is a body, the first `Content-Length` wins, with the
 * same effect.
 * The easiest way to get there is to send again the content of an event which
 * was received: `CUSTOM` and `BACKGROUND_JOB` events with a body do have a
 * `Content-Length` field.
 *
 * Fix: `Content-Length` is only ever computed from the body.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { FreeSwitchClient } from '../esl-lite.js'
import { startBoth } from './fake-freeswitch.js'

void describe('77-content-length.spec', { timeout: 20_000 }, () => {
  void it('should ignore a Content-Length when there is no body', async (t) => {
    const { fake, client } = await startBoth(t)
    for (const args of [
      { 'Content-Length': 6 },
      { 'content-length': '6' },
      { Text: 'INVITE\nContent-Length: 6\nfoo' },
      { Text: 'INVITE\rContent-Length: 6' },
    ]) {
      const sent = await client.sendevent(
        'CUSTOM',
        { 'Event-Subclass': 'a::b', ...args, Other: 'x' },
        1_000
      )
      assert(!(sent instanceof Error), 'sendevent should succeed')
      assert.strictEqual(
        fake.latest?.commands.at(-1)?.headers.get('other'),
        'x'
      )
      const next = await client.bgapi('status', 1_000)
      assert(!(next instanceof Error), 'Next command should succeed')
    }
  })

  void it('should use the length of the body', async (t) => {
    const { fake, client } = await startBoth(t)
    const sent = await client.sendeventWithBody(
      'CUSTOM',
      { 'Event-Subclass': 'a::b', 'Content-Length': 600 },
      'text/plain',
      Buffer.from('Zoë'),
      1_000
    )
    assert(!(sent instanceof Error), 'sendevent should succeed')
    assert.strictEqual(fake.latest?.commands.at(-1)?.body.toString(), 'Zoë')
    const next = await client.bgapi('status', 1_000)
    assert(!(next instanceof Error), 'Next command should succeed')
  })

  void it('should send an entire message as it is', async (t) => {
    const { fake, client } = await startBoth(t)
    class Subclass extends FreeSwitchClient {
      static async raw(client: Subclass, message: string) {
        return await client.send(message, {}, undefined, 1_000)
      }
    }
    const message =
      'sendmsg 1234\ncall-command: execute\nContent-Length: 5\n\nhello'
    const sent = await Subclass.raw(client, message)
    assert(!(sent instanceof Error), 'sendmsg should succeed')
    assert.strictEqual(fake.latest?.commands.at(-1)?.body.toString(), 'hello')
  })
})
