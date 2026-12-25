/**
 * TCP does not preserve message boundaries: whatever the way the stream is cut
 * into chunks, the parser must provide the same messages.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { FreeSwitchParser } from '../parser.js'
import { bodyFrame, eventFrame, replyFrame } from './fake-freeswitch.js'
import { randomizer, randomSeed } from './random.js'
import { dummyLogger } from './utils.js'

type Parsed = {
  type: string | undefined
  reply: string | undefined
  body: string
}

const logger = dummyLogger()

const parse = async (chunks: Buffer[]): Promise<Parsed[]> => {
  const parsed: Parsed[] = []
  const source = async function* () {
    yield* chunks
  }
  for await (const message of FreeSwitchParser(source(), logger)) {
    parsed.push(
      message instanceof Error
        ? {
            type: message.name,
            reply: undefined,
            body: message.buffer.toString(),
          }
        : {
            type: message.headers.contentType,
            reply: message.headers.replyText,
            body: message.body.toString(),
          }
    )
  }
  return parsed
}

const cutAt = (stream: Buffer, positions: number[]): Buffer[] => {
  const bounds = [0, ...positions, stream.length]
  return bounds.slice(1).map((end, i) => stream.subarray(bounds[i], end))
}

const event = {
  'Unique-ID': '7f4de4bc-1b3a-4a5e-9f3d-2c1f5c9d0a11',
  'Caller-Caller-ID-Name': 'Zoë Żółć ☎ 電話 👩‍💻',
  _body: 'first: line\n\nthird line\n',
}

/** Each message along with what the parser is expected to provide for it */
const messages: [Buffer, Parsed][] = [
  [
    Buffer.from('Content-Type: auth/request\n\n'),
    { type: 'auth/request', reply: undefined, body: '' },
  ],
  [
    replyFrame('+OK accepted'),
    { type: 'command/reply', reply: '+OK accepted', body: '' },
  ],
  [
    eventFrame('CHANNEL_CREATE', event),
    {
      type: 'text/event-json',
      reply: undefined,
      body: JSON.stringify({ 'Event-Name': 'CHANNEL_CREATE', ...event }),
    },
  ],
  /* No body, but says so. */
  [
    Buffer.from(
      'Content-Type: command/reply\nReply-Text: +OK zéro\nContent-Length: 0\n\n'
    ),
    { type: 'command/reply', reply: '+OK zéro', body: '' },
  ],
  [
    bodyFrame('log/data', '\n\n'),
    { type: 'log/data', reply: undefined, body: '\n\n' },
  ],
  /* Header with no value */
  [
    Buffer.from('Content-Type: command/reply\nReply-Text: \nJob-UUID: \n\n'),
    { type: 'command/reply', reply: '', body: '' },
  ],
  /* Stray blank line ahead of the message */
  [
    Buffer.from('\nContent-Type: command/reply\nReply-Text: +OK\n\n'),
    { type: 'command/reply', reply: '+OK', body: '' },
  ],
  [
    bodyFrame('api/response', 'é'),
    { type: 'api/response', reply: undefined, body: 'é' },
  ],
]

const stream = Buffer.concat(messages.map(([frame]) => frame))
const expected = messages.map(([, parsed]) => parsed)

void describe('01-parser-cuts.spec', () => {
  void it('should parse many messages in one chunk', async () => {
    assert.deepEqual(await parse([stream]), expected)
  })

  void it('should parse a stream received one byte at a time', async () => {
    const chunks = Array.from(stream, (byte) => Buffer.from([byte]))
    assert.deepEqual(await parse(chunks), expected)
  })

  void it('should parse each message cut at every byte', async () => {
    for (const [frame, parsed] of messages) {
      for (let position = 1; position < frame.length; position++) {
        assert.deepEqual(
          await parse(cutAt(frame, [position])),
          [parsed],
          `${JSON.stringify(frame.toString())} cut at ${position}`
        )
      }
    }
  })

  void it('should parse a stream cut at every byte', async () => {
    for (let position = 1; position < stream.length; position++) {
      assert.deepEqual(
        await parse(cutAt(stream, [position])),
        expected,
        `stream cut at ${position}`
      )
    }
  })

  void it('should parse a stream cut at random', async (t) => {
    const seed = randomSeed()
    t.diagnostic(`SEED=${seed}`)
    const random = randomizer(seed)
    for (let round = 0; round < 1_000; round++) {
      const picked = Array.from({ length: 5 + random(5) }, () =>
        random(messages.length)
      )
      const data = Buffer.concat(
        picked.map((i) => messages[i]?.[0] ?? Buffer.alloc(0))
      )
      const positions = Array.from({ length: random(20) }, () =>
        random(data.length)
      ).sort((a, b) => a - b)
      assert.deepEqual(
        await parse(cutAt(data, positions)),
        picked.map((i) => messages[i]?.[1]),
        `SEED=${seed} round ${round}`
      )
    }
  })

  /* A body length which is wrong or missing cannot be repaired by the parser;
   * but the outcome must not depend on the way the stream was cut, and the
   * parser must not lose its way for good. */
  void it('should not depend on the cuts when a length is wrong', async () => {
    const event = eventFrame('HEARTBEAT', { Text: 'é\n\né' })
    const broken = (length: string) =>
      Buffer.concat([
        Buffer.from(event.toString().replace(/Content-Length: \d+\n/, length)),
        replyFrame('+OK one'),
        replyFrame('+OK two'),
      ])
    for (const length of [
      '',
      'Content-Length: \n',
      'Content-Length: abc\n',
      'Content-Length: -5\n',
      'Content-Length: 12\n',
      'Content-Length: 70\n',
    ]) {
      const data = broken(length)
      const whole = await parse([data])
      assert.deepEqual(
        whole.at(-1),
        { type: 'command/reply', reply: '+OK two', body: '' },
        `recovers after ${JSON.stringify(length)}`
      )
      for (let position = 1; position < data.length; position++) {
        assert.deepEqual(
          await parse(cutAt(data, [position])),
          whole,
          `${JSON.stringify(length)} cut at ${position}`
        )
      }
    }
  })
})
