/**
 * Regression test: the password must not appear in the logs.
 *
 * Root cause (response.ts): each command is logged once it was written, or if
 * that failed, along with the bytes that were sent. The first command on each
 * connection is `auth`, followed by the password. It is logged at the `debug`
 * level, or as a warning if the connection was cut before it was sent, as a
 * list of bytes.
 *
 * Fix: never log the content of the login.
 */
import { describe, it, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Socket } from 'node:net'
import pino from 'pino'

import {
  type FakeConnection,
  type FakeOptions,
  startBoth,
  until,
} from './fake-freeswitch.js'

const password = 'S3cret/p4ssword+x'

/** What the password looks like, depending on who writes the log */
const forms = (): Record<string, string> => {
  const bytes = Buffer.from(password)
  const base64 = [0, 1, 2].map((shift) => {
    /* It depends on what comes before; leave out what is shared with that. */
    const text = Buffer.concat([Buffer.alloc(shift), bytes]).toString('base64')
    return text.slice(4, -4)
  })
  return {
    text: password,
    bytes: [...bytes].join(','),
    hex: bytes.toString('hex'),
    'hex bytes': (bytes.toString('hex').match(/../g) ?? []).join(' '),
    'base64 #0': base64[0] ?? '',
    'base64 #1': base64[1] ?? '',
    'base64 #2': base64[2] ?? '',
  }
}

/** Any string or buffer within what is given to the logger */
const content = (value: unknown, seen = new Set<unknown>()): string[] => {
  if (typeof value === 'string') return [value]
  if (value == null || typeof value !== 'object' || seen.has(value)) return []
  seen.add(value)
  if (Buffer.isBuffer(value)) return [value.toString()]
  return Object.getOwnPropertyNames(value).flatMap((name) =>
    content((value as Record<string, unknown>)[name], seen)
  )
}

const recorder = () => {
  /** The logs, as text */
  const lines: string[] = []
  /** What was given to the logger, which might write it in another way */
  const given: string[] = []
  const logger = pino(
    {
      level: 'trace',
      hooks: {
        logMethod(args, method) {
          given.push(...content(args))
          method.apply(this, args)
        },
      },
    },
    { write: (line: string) => lines.push(line) }
  )
  const assertNoPassword = () => {
    const logs = lines.join('')
    for (const [name, form] of Object.entries(forms())) {
      const line = lines.find((line) => line.includes(form))
      assert(
        line == null,
        `Password found as ${name}: ${line?.slice(0, 200) ?? ''}`
      )
    }
    assert(
      !given.some((text) => text.includes(password)),
      'Password given to the logger'
    )
    return logs
  }
  return { logger, lines, assertNoPassword }
}

const start = async (
  t: TestContext,
  options: FakeOptions,
  clientOptions: { password?: string } = {}
) => {
  const { logger, lines, assertNoPassword } = recorder()
  const { fake, client } = await startBoth(
    t,
    { password, ...options },
    { password, logger, ...clientOptions }
  )
  client.on('CHANNEL_CREATE', () => true)
  const logged = async (message: string) => {
    await until(
      () => lines.some((line) => line.includes(message)),
      `"${message}" is logged`
    )
  }
  return { fake, client, logged, assertNoPassword }
}

/** Cut the connection when `auth` is received */
const cutLogin =
  (
    cut: (connection: FakeConnection) => void
  ): NonNullable<FakeOptions['onCommand']> =>
  ({ line }, connection) => {
    if (!line.startsWith('auth')) return false
    cut(connection)
    return true
  }

void describe('62-password-log.spec', { timeout: 20_000 }, () => {
  void it('should not log the password when the login succeeds', async (t) => {
    const { client, logged, assertNoPassword } = await start(t, {})
    assert(!((await client.bgapi('status', 1_000)) instanceof Error))
    await logged('lite.write completed')
    const logs = assertNoPassword()
    /* The other commands are still there. */
    assert(logs.includes([...Buffer.from('bgapi status')].join(',')))
  })

  void it('should not log the password when it is refused', async (t) => {
    const { logged, assertNoPassword } = await start(t, { password: 'another' })
    await logged('FreeSwitch refused our password')
    assertNoPassword()
  })

  void it('should not log the password when the login is cut', async (t) => {
    const cuts = [
      ({ socket }: FakeConnection) => socket.end(),
      ({ socket }: FakeConnection) => socket.destroy(),
      ({ socket }: FakeConnection) => socket.resetAndDestroy(),
      (connection: FakeConnection) => {
        connection.disconnect()
      },
    ]
    const { fake, assertNoPassword } = await start(t, {
      onCommand: cutLogin((connection) => {
        cuts[connection.rank % cuts.length]?.(connection)
      }),
    })
    await until(() => fake.accepted > cuts.length, 'client retries')
    assertNoPassword()
  })

  void it('should not log the password when it could not be sent', async (t) => {
    /* The network does not keep up: the login is held back. */
    type Write = (this: Socket, data: Buffer | string) => boolean
    const write: Write = Reflect.get(Socket.prototype, 'write')
    const writeButAuth: Write = function (data) {
      return data.toString().startsWith('auth') ? false : write.call(this, data)
    }
    t.mock.method(Socket.prototype, 'write', writeButAuth)
    const { fake, logged, assertNoPassword } = await start(t, {})
    await until(() => fake.latest != null, 'client connects')
    setTimeout(() => fake.latest?.socket.destroy(), 100)
    await logged('lite.write failed')
    assertNoPassword()
  })
})
