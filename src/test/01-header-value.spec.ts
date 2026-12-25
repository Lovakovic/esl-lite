/**
 * Regression test: a header value might contain `: `.
 *
 * Root cause (parser.ts, raw-event.ts): `line.split(/: /, 2)` does not split
 * the line in two, it splits it everywhere and then keeps the first two parts.
 * The regular reply to `bgapi` is `Reply-Text: +OK Job-UUID: 7f4d…`; it was
 * provided as `+OK Job-UUID`. The reason for a failure is cut the same way.
 *
 * Fix: split on the first `: ` only.
 */
import { it } from 'node:test'
import assert from 'node:assert/strict'

import { parseHeaders } from '../parser.js'
import { processRawEvent } from '../raw-event.js'
import { FreeSwitchFailedCommandError } from '../esl-lite.js'
import { startBoth } from './fake-freeswitch.js'

void it('01-header-value: should keep the entire value of a header', () => {
  const headers = parseHeaders(
    Buffer.from(
      [
        'Content-Type: command/reply',
        'Reply-Text: +OK Job-UUID: 7f4de4bc: x',
        'Job-UUID: 7f4de4bc',
        'Empty: ',
        'Colons: ::: ',
        'no separator',
      ].join('\n')
    )
  )
  assert.strictEqual(headers.replyText, '+OK Job-UUID: 7f4de4bc: x')
  assert.strictEqual(headers.get('Job-UUID'), '7f4de4bc')
  assert.strictEqual(headers.get('Empty'), '')
  assert.strictEqual(headers.get('Colons'), '::: ')
  assert.strictEqual(headers.has('no separator'), false)
})

void it('01-header-value: should keep the entire value in a plain event', () => {
  const event = processRawEvent({
    headers: parseHeaders(Buffer.from('Content-Type: text/event-plain')),
    body: Buffer.from('Event-Name: API\nAPI-Command-Argument: a: b: c\n\n'),
  })
  assert(!(event instanceof Error) && event.event === 'API')
  assert('data' in event.body)
  assert.strictEqual(event.body.data['API-Command-Argument'], 'a: b: c')
})

void it('01-header-value: should report the entire reason of a failure', async (t) => {
  const reason = '-ERR cannot do this: channel is gone: sorry'
  const { client } = await startBoth(t, {
    onCommand: ({ line }, connection) => {
      if (!line.startsWith('sendmsg')) return false
      connection.reply(reason)
      return true
    },
  })
  const res = await client.hangup_uuid('1234', undefined, 2_000)
  assert(res instanceof FreeSwitchFailedCommandError)
  assert.strictEqual(res.response, reason)
})
