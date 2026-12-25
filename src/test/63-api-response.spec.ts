/**
 * Regression test: an `api/response` is the reply to a command.
 *
 * Root cause (lite.ts, response.ts): the client never sends `api` commands,
 * and considers their response to be an error, on which it closes the
 * connection. However a subclass might use `send` to send one. Since the
 * command is still waiting for its reply it is sent again on the next
 * connection, which gets closed too, and so on: the command is executed again
 * and again, and any event which occurs in the meantime is lost.
 *
 * Fix: keep the connection, and give the command its answer. It is still a
 * FreeSwitchNoReplyError since there is no `Reply-Text`.
 */
import { it } from 'node:test'
import assert from 'node:assert/strict'

import { FreeSwitchClient, FreeSwitchNoReplyError } from '../esl-lite.js'
import { startBoth } from './fake-freeswitch.js'
import { sleep } from '../sleep.js'

/* `send` is only available to subclasses. */
const send = async (client: FreeSwitchClient, command: string) =>
  await (
    client as unknown as {
      send: (
        command: string,
        headers: object,
        body: undefined,
        timeout: number
      ) => Promise<unknown>
    }
  ).send(command, {}, undefined, 1_000)

void it('63-api-response: should execute an api command once', async (t) => {
  let executed = 0
  const { fake, client } = await startBoth(t, {
    onCommand: ({ line }) => {
      if (line === 'api reloadxml') executed++
      return false
    },
  })
  const [res, next] = await Promise.all([
    send(client, 'api reloadxml'),
    client.bgapi('status', 1_000),
  ])
  await sleep(500)
  assert.strictEqual(executed, 1, `api command executed ${executed} times`)
  assert(res instanceof FreeSwitchNoReplyError)
  assert(!(next instanceof Error), 'Next command should succeed')
  assert.strictEqual(fake.accepted, 1)
  assert.strictEqual(client.stats.apiResponses, 1n)
})
