/**
 * Regression test: a blank line in a command must not shift the replies.
 *
 * Root cause (response.ts): a blank line is what ends a command. If there is
 * one inside, or if the command itself ends with a newline, FreeSwitch
 * receives two commands and replies twice. The second reply is taken for the
 * one to the next command, and so on until the queue is empty. The headers are
 * separated from their command, too: `bgapi` loses its `job-uuid`, and its
 * outcome is never received.
 *
 * Fix: remove the blank lines.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { FreeSwitchFailedCommandError } from '../esl-lite.js'
import { startBoth } from './fake-freeswitch.js'

void describe('78-blank-line.spec', { timeout: 20_000 }, () => {
  void it('should send a command which ends with a newline', async (t) => {
    const { client } = await startBoth(t)
    for (const command of ['status\n', 'status\r\n', 'status\n\r\n\n']) {
      const res = await client.bgapi(command, 1_000)
      assert(!(res instanceof Error), 'Command should succeed')
      assert.strictEqual(res.body.data['Job-Command'], 'status')
    }
  })

  void it('should give its own reply to each command', async (t) => {
    const { client } = await startBoth(t, {
      onCommand: ({ line }, connection) => {
        if (!line.startsWith('sendmsg')) return false
        connection.reply(line.includes('bad') ? '-ERR bad' : '+OK')
        return true
      },
    })
    const results = await Promise.all([
      client.sendevent(
        'CUSTOM',
        { 'Event-Subclass': 'a::b', Text: 'one\n\ntwo\n', Other: 'x' },
        1_000
      ),
      client.hangup_uuid('good-1', undefined, 1_000),
      client.hangup_uuid('bad', undefined, 1_000),
      client.hangup_uuid('good-2', undefined, 1_000),
    ])
    assert.deepEqual(
      results.map((res) => res instanceof FreeSwitchFailedCommandError),
      [false, false, true, false]
    )
  })
})
