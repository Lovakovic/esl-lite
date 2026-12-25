/**
 * A scripted stand-in for mod_event_socket, for the specs which do not need a
 * real FreeSwitch.
 *
 * It answers the way FreeSwitch 1.11 does on the wire, including the parts
 * that hurt:
 * - a command received before the login gets a reply of its own
 *   (`-ERR command not found`);
 * - a blank line ends a command, whatever follows is another command;
 * - a lone carriage return ends a line, too;
 * - a command with a `Content-Length` header is not answered until that many
 *   more bytes have been received;
 * - a refused login is followed by a disconnect notice and the end of the
 *   connection.
 *
 * Tests script it with `onConnection` and `onCommand`.
 */
import { createServer, type AddressInfo, type Server, Socket } from 'node:net'
import { type TestContext } from 'node:test'
import { ulid } from 'ulidx'
import { FreeSwitchClient } from '../esl-lite.js'
import { dummyLogger } from './utils.js'

export type FakeCommand = {
  /** First line, e.g. `bgapi status` */
  line: string
  /** Headers; the names are in lower case */
  headers: Map<string, string>
  /** Body, if a `Content-Length` was provided */
  body: Buffer
}

type Fields = Record<string, string>

export type FakeOptions = {
  password?: string
  /** Called for each new connection. Return `true` to prevent the `auth/request`. */
  onConnection?: (connection: FakeConnection) => boolean | undefined
  /** Called for each command. Return `true` to prevent the regular answer. */
  onCommand?: (
    command: FakeCommand,
    connection: FakeConnection
  ) => boolean | undefined
}

/** Encode a message the way `event json` does. */
export const eventFrame = (name: string, fields: Fields = {}): Buffer => {
  const body = Buffer.from(JSON.stringify({ 'Event-Name': name, ...fields }))
  return Buffer.concat([
    Buffer.from(
      `Content-Length: ${body.length}\nContent-Type: text/event-json\n\n`
    ),
    body,
  ])
}

export const replyFrame = (text: string, extra = ''): Buffer =>
  Buffer.from(`Content-Type: command/reply\nReply-Text: ${text}\n${extra}\n`)

export const bodyFrame = (contentType: string, text: string): Buffer => {
  const body = Buffer.from(text)
  return Buffer.concat([
    Buffer.from(
      `Content-Type: ${contentType}\nContent-Length: ${body.length}\n\n`
    ),
    body,
  ])
}

export const disconnectNotice = bodyFrame(
  'text/disconnect-notice',
  'Disconnected, goodbye.\nSee you at ClueCon! http://www.cluecon.com/\n'
)

export class FakeConnection {
  public authenticated = false
  /** Every command received on this connection */
  public readonly commands: FakeCommand[] = []
  /** Events and `CUSTOM` subclasses asked for with `event json` */
  public readonly events = new Set<string>()
  private received = Buffer.alloc(0)

  constructor(
    /** Rank of the connection, starting at 1 */
    public readonly rank: number,
    public readonly socket: Socket,
    private readonly fake: FakeFreeSwitch
  ) {
    socket.setNoDelay(true)
    socket.on('error', () => {
      /* The client is entitled to vanish */
    })
    socket.on('data', (data: Buffer) => {
      this.received = Buffer.concat([this.received, data])
      this.parse()
    })
    if (fake.options.onConnection?.(this) !== true) {
      this.askPassword()
    }
  }

  get lines(): string[] {
    return this.commands.map(({ line }) => line)
  }

  write(data: Buffer | string): void {
    if (this.socket.writable) {
      this.socket.write(data)
    }
  }

  askPassword(): void {
    this.write('Content-Type: auth/request\n\n')
  }

  reply(text: string, extra?: string): void {
    this.write(replyFrame(text, extra))
  }

  /** Send the event if the client asked for it */
  event(name: string, fields: Fields = {}): void {
    const wanted =
      this.events.has('ALL') ||
      this.events.has(name) ||
      (fields['Event-Subclass'] != null &&
        this.events.has(fields['Event-Subclass']))
    if (wanted) {
      this.write(eventFrame(name, fields))
    }
  }

  /** What FreeSwitch does when it closes a connection */
  disconnect(): void {
    this.write(disconnectNotice)
    this.socket.end()
  }

  private parse(): void {
    for (;;) {
      /* Blank lines ahead of a command are ignored */
      let start = 0
      while (this.received[start] === 0x0a) start++
      const text = this.received.toString('latin1', start)
      const end = /\n\r?\n/.exec(text)
      if (end == null) return

      const [line, ...rest] = this.received
        .toString('utf8', start, start + end.index)
        .split(/[\r\n]+/)
      const headers = new Map<string, string>()
      for (const header of rest) {
        const colon = header.indexOf(':')
        const name = header.slice(0, colon).toLowerCase()
        /* The first one wins */
        if (colon > 0 && !headers.has(name)) {
          headers.set(name, header.slice(colon + 1).trim())
        }
      }

      const bodyStart = start + end.index + end[0].length
      const bodyEnd = bodyStart + Number(headers.get('content-length') ?? 0)
      if (this.received.length < bodyEnd) return

      const body = this.received.subarray(bodyStart, bodyEnd)
      this.received = this.received.subarray(bodyEnd)
      const command = { line: line ?? '', headers, body }
      this.commands.push(command)
      if (this.fake.options.onCommand?.(command, this) !== true) {
        this.answer(command)
      }
    }
  }

  /** The regular answer to a command */
  answer({ line, headers, body }: FakeCommand): void {
    const [verb, ...args] = line.split(' ')
    const text = args.join(' ')

    if (!this.authenticated) {
      if (verb !== 'auth') {
        this.reply('-ERR command not found')
      } else if (text === (this.fake.options.password ?? 'ClueCon')) {
        this.authenticated = true
        this.reply('+OK accepted')
      } else {
        this.reply('-ERR invalid')
        this.disconnect()
      }
      return
    }

    switch (verb) {
      case 'event':
        args
          .slice(1)
          .filter((name) => name !== '')
          .forEach((name) => this.events.add(name))
        this.reply('+OK event listener enabled json')
        return
      case 'bgapi': {
        const jobUUID = headers.get('job-uuid') ?? ulid()
        this.reply(`+OK Job-UUID: ${jobUUID}`, `Job-UUID: ${jobUUID}\n`)
        this.event('BACKGROUND_JOB', {
          'Job-UUID': jobUUID,
          'Job-Command': text,
          _body: `+OK ${text}\n`,
        })
        return
      }
      case 'sendmsg':
        this.reply('+OK')
        if (headers.get('call-command') === 'execute') {
          this.event('CHANNEL_EXECUTE_COMPLETE', {
            'Unique-ID': text,
            Application: headers.get('execute-app-name') ?? '',
            'Application-Data': body.toString(),
            'Application-UUID': headers.get('event-uuid') ?? '',
          })
        }
        return
      case 'sendevent': {
        this.reply(`+OK ${ulid()}`)
        const subclass = headers.get('event-subclass')
        this.event(text, {
          ...Object.fromEntries(headers),
          ...(subclass == null ? {} : { 'Event-Subclass': subclass }),
          _body: body.toString(),
        })
        return
      }
      case 'log':
        this.reply(`+OK log level ${text} [${text}]`)
        return
      case 'nolog':
        this.reply('+OK no longer logging')
        return
      case 'api':
        this.write(bodyFrame('api/response', `+OK ${text}\n`))
        return
      case 'exit':
        this.reply('+OK bye')
        this.disconnect()
        return
      default:
        this.reply('-ERR command not found')
    }
  }
}

export class FakeFreeSwitch {
  private readonly server: Server
  /** Number of connections accepted so far */
  public accepted = 0
  /** Connections currently open */
  public readonly live = new Set<FakeConnection>()
  /** Latest connection */
  public latest: FakeConnection | undefined

  private constructor(public readonly options: FakeOptions) {
    this.server = createServer((socket) => {
      const connection = new FakeConnection(++this.accepted, socket, this)
      this.latest = connection
      this.live.add(connection)
      socket.once('close', () => this.live.delete(connection))
    })
  }

  /** Start on the given port, or on any free port */
  static async start(options: FakeOptions = {}, port = 0) {
    const fake = new FakeFreeSwitch(options)
    await new Promise<void>((resolve, reject) => {
      fake.server.once('error', reject)
      fake.server.listen(port, '127.0.0.1', resolve)
    })
    return fake
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port
  }

  /** Stop listening and drop every connection */
  async stop(): Promise<void> {
    const closed = new Promise((resolve) => this.server.close(resolve))
    this.live.forEach(({ socket }) => socket.destroy())
    await closed
  }
}

/** Start a fake FreeSwitch and its client; both are gone at the end of the test. */
export const startBoth = async (
  t: TestContext,
  options: FakeOptions = {},
  clientOptions: Partial<ConstructorParameters<typeof FreeSwitchClient>[0]> = {}
) => {
  const fake = await FakeFreeSwitch.start(options)
  const client = new FreeSwitchClient({
    port: fake.port,
    logger: dummyLogger(),
    ...clientOptions,
  })
  t.after(async () => {
    client.end()
    await fake.stop()
    /* Let the client notice: with mocked timers, `clearTimeout` would remove a
     * timer of the next test. */
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  })
  return { fake, client }
}

/**
 * Wait until the condition holds.
 * It does not use `setTimeout`, so that it works with mocked timers too.
 */
export const until = async (
  condition: () => boolean,
  what: string,
  timeout = 5_000
): Promise<void> => {
  const deadline = performance.now() + timeout
  while (!condition()) {
    if (performance.now() > deadline) {
      throw new Error(`Still waiting after ${timeout}ms: ${what}`)
    }
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/**
 * Advance the mocked time (`t.mock.timers`) second by second until the
 * condition holds, giving the sockets the time to proceed in between.
 * Returns false if the condition still does not hold in the end.
 */
export const advance = async (
  t: TestContext,
  seconds: number,
  condition: () => boolean = () => false
): Promise<boolean> => {
  for (let second = 0; second < seconds; second++) {
    for (let i = 0; i < 50; i++) {
      if (condition()) return true
      await new Promise((resolve) => setImmediate(resolve))
    }
    t.mock.timers.tick(1_000)
  }
  return condition()
}
