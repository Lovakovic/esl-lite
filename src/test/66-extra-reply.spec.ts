/**
 * Regression test: a reply which nobody waits for is logged along with the name
 * of the event, as `ev.event`.
 *
 * Root cause (response.ts): the replies to `api` and to the other commands are
 * now processed in one place, which was only given the headers and the body.
 */
import { it } from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'

import { startBoth, until } from './fake-freeswitch.js'

void it('66-extra-reply: should log a reply which nobody waits for', async (t) => {
  const lines: { msg?: string; ev?: { event?: string } }[] = []
  const logger = pino(
    { level: 'warn' },
    { write: (line: string) => lines.push(JSON.parse(line) as object) }
  )
  const { fake, client } = await startBoth(t, {}, { logger })
  assert(!((await client.bgapi('status', 1_000)) instanceof Error))
  fake.latest?.reply('+OK nobody asked')
  await until(() => lines.length > 0, 'the reply is logged')
  assert.strictEqual(
    lines[0]?.msg,
    'Received command-reply while no command was pending'
  )
  assert.strictEqual(lines[0].ev?.event, 'freeswitch_command_reply')
  assert(!((await client.bgapi('status', 1_000)) instanceof Error))
})
