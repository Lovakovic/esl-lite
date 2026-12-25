import {
  FreeSwitchParser,
  FreeSwitchParserNonEmptyBufferAtEndError,
} from './parser.js'
import { FreeSwitchSocket } from './socket.js'
import { FreeSwitchEventEmitter } from './event-emitter.js'
import {
  FreeSwitchDisconnectNotice,
  FreeSwitchMissingEventNameError,
  FreeSwitchUnexpectedApiResponse,
  ProcessedEvents,
  processRawEvent,
} from './raw-event.js'
import { type Logger } from 'pino'
import { ulid } from 'ulidx'

/**
 * How long to wait for `auth/request`, for the reply to `auth`, and for the end
 * of the connection after a disconnect notice. There are no events before the
 * login, nor after the notice: nothing gets lost if we start again. But if
 * FreeSwitch is only slow, starting again too soon means never to get there.
 */
const HANDSHAKE_TIMEOUT_MS = 300_000

/** `setTimeout` cannot wait longer than this. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1

export class EslLite {
  public readonly ref = ulid()

  /**
   * Create a new client that will attempt to connect to a FreeSWITCH Event Socket.
   */
  constructor(options: {
    host: string
    port: number
    logger: Logger
    replyTimeout?: number
    keepAliveDelay?: number | undefined
  }) {
    this.sockets = new FreeSwitchSocket(options)
    this.logger = options.logger.child({ module: 'EslLite', ref: this.ref })
    this.replyTimeout = options.replyTimeout ?? 0
  }

  private readonly sockets: FreeSwitchSocket
  private readonly logger: Logger
  /** 0: wait forever */
  private readonly replyTimeout: number

  private ee = new FreeSwitchEventEmitter<
    'write',
    {
      write: (request: WriteRequest) => void
    }
  >()

  write(request: WriteRequest) {
    this.ee.emit('write', request)
  }

  connect(): AsyncIterable<
    | FreeSwitchParserNonEmptyBufferAtEndError
    | FreeSwitchReplyOverdueError
    | ProcessedEvents
  > {
    return async function* (this: EslLite) {
      this.logger.debug({}, 'connect')
      for await (const socket of this.sockets.connect()) {
        const pendingWrites: WriteRequest[] = []
        let lastWrite: WriteRequest | undefined = undefined

        const drain = () => {
          if (lastWrite !== undefined) return
          while (pendingWrites.length > 0) {
            const req = pendingWrites.shift()
            if (req === undefined) return
            try {
              const flushed = socket.write(req.buf)
              if (!flushed) {
                lastWrite = req
                return
              }
              req.resolve(undefined)
            } catch (err) {
              req.resolve(new FreeSwitchWriteError(err))
              return
            }
          }
        }

        socket.on('drain', () => {
          lastWrite?.resolve(undefined)
          lastWrite = undefined
          drain()
        })

        /* Our caller waits for the reply to a command before it sends the next
         * one: should a reply never come, no command would ever be sent again
         * on this connection.
         * This is done in two steps, so that a reply which is already there
         * gets processed first if our own process was stalled. */
        let overdue: NodeJS.Timeout | undefined
        let delay = HANDSHAKE_TIMEOUT_MS
        let gaveUp = false
        /* FreeSwitch said that it is about to close the connection. */
        let closing = false
        /* Is it a command which is waiting? Otherwise FreeSwitch owes us its
         * `auth/request`. */
        let commandSent = false
        const awaitReply = (steps = 2) => {
          clearTimeout(overdue)
          if (!(delay > 0 && delay / 2 <= MAX_TIMEOUT_MS)) return
          overdue = setTimeout(() => {
            if (steps > 1) {
              awaitReply(steps - 1)
              return
            }
            this.logger.error(
              { delay },
              'No reply from FreeSwitch, dropping the connection'
            )
            gaveUp = true
            socket.destroy()
          }, delay / 2)
        }

        const writer = (request: WriteRequest) => {
          commandSent = true
          /* If FreeSwitch is closing the connection we wait for that, not for a
           * reply: the command is sent again on the next connection. */
          if (!closing) awaitReply()
          pendingWrites.push(request)
          drain()
        }

        this.logger.debug({}, 'connected')
        /* FreeSwitch speaks first, with `auth/request` */
        awaitReply()

        try {
          for await (const event of FreeSwitchParser(socket, this.logger)) {
            if (event instanceof Error) {
              yield event
            } else {
              const ev = processRawEvent(event)
              /* FreeSwitch is not ready before it asks for the password: it
               * replies with an error to a command received earlier. */
              if (
                !(ev instanceof Error) &&
                ev.event === 'freeswitch_auth_request'
              ) {
                clearTimeout(overdue)
                this.ee.on('write', writer)
              }
              if (
                ev instanceof FreeSwitchUnexpectedApiResponse ||
                (!(ev instanceof Error) &&
                  ev.event === 'freeswitch_command_reply')
              ) {
                clearTimeout(overdue)
                /* This was the reply to `auth`, or we are further along: from
                 * now on we might receive events, and might lose some. */
                delay = this.replyTimeout
              }
              if (ev instanceof FreeSwitchDisconnectNotice) {
                closing = true
              }
              if (closing) {
                /* The end of the connection comes next, unless FreeSwitch
                 * still has something to say. */
                delay =
                  this.replyTimeout > 0
                    ? Math.min(this.replyTimeout, HANDSHAKE_TIMEOUT_MS)
                    : HANDSHAKE_TIMEOUT_MS
                awaitReply()
              }
              yield ev
              /* Disconnect notice is a graceful close — let the socket drain naturally
               * so the parser can emit NonEmptyBufferAtEnd if junk data follows.
               * An API response is the reply to a command, albeit one that we do
               * not know about.
               * An event whose name is unknown was decoded properly.
               * In other cases we might have lost track of the messages. */
              if (
                ev instanceof Error &&
                !(ev instanceof FreeSwitchDisconnectNotice) &&
                !(ev instanceof FreeSwitchUnexpectedApiResponse) &&
                !(ev instanceof FreeSwitchMissingEventNameError)
              ) {
                break
              }
            }
          }
        } catch (err) {
          this.logger.error({ err }, 'connect')
        }
        this.ee.removeListener('write', writer)
        clearTimeout(overdue)
        try {
          const closeErr = new FreeSwitchWriteError('socket closed')
          const all =
            lastWrite !== undefined
              ? [lastWrite, ...pendingWrites.splice(0)]
              : pendingWrites.splice(0)
          lastWrite = undefined
          all.forEach((req) => req.resolve(closeErr))
        } catch (err) {
          this.logger.error({ err }, 'resolve')
        }
        socket.end()
        if (gaveUp && commandSent && !closing) {
          yield new FreeSwitchReplyOverdueError(delay)
        }
      }

      this.logger.info({}, 'Application ended')
    }.bind(this)()
  }

  end() {
    this.logger.debug({}, 'Calling sockets.end')
    this.sockets.end()
  }
}

export class FreeSwitchWriteError extends Error {
  override name = 'FreeSwitchWriteError' as const
  constructor(err: unknown) {
    super('Write error', { cause: err })
  }
}

/** (internal) The last command was sent, but there was no reply to it. */
export class FreeSwitchReplyOverdueError extends Error {
  override name = 'FreeSwitchReplyOverdueError' as const
  constructor(public readonly delay: number) {
    super('Reply overdue')
  }
}

export type WriteRequest = {
  buf: Buffer
  resolve: (outcome: undefined | FreeSwitchWriteError) => void
}
