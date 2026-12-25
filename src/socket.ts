/**
 * The main Socket class
 *
 * Event Socket client mode can be used to place new calls or take over existing calls.
 */

import { Socket } from 'node:net'
import { sleep } from './sleep.js'
import { type Logger } from 'pino'
import { FreeSwitchEventEmitter } from './event-emitter.js'
import { ulid } from 'ulidx'

/**
 * How long `end()` waits for the remote end to finish closing before the
 * socket is destroyed. `socket.end()` only sends our FIN; if the remote never
 * answers with its own, the socket stays half-open until TCP keepalive gives up.
 */
const END_FORCE_CLOSE_MS = 2_000

/**
 * How long an attempt to connect might take. The system would try for about two
 * minutes, but waits longer and longer in between: we would notice too late
 * that the remote end is back.
 */
const CONNECT_TIMEOUT_MS = 10_000

/** How long to wait (at first) before connecting again, after an error */
const MIN_RETRY_TIMEOUT = 200

/**
 * How long to wait before connecting again if the remote end closed the last
 * `count` connections as soon as they were opened: 0, 100, 200, 400… ms.
 */
const briefTimeout = (count: number): number =>
  count > 1 ? 50 * 2 ** (count - 1) : 0

export class FreeSwitchSocket {
  private readonly options: {
    host: string
    port: number
    maxRetryTimeout: number
  }
  private readonly keepAliveDelay: number | undefined

  private running = true
  private readonly logger: Logger
  public readonly ref = ulid()

  /**
   * Create a new client that will attempt to connect to a FreeSWITCH Event Socket.
   * @param options.host default: `127.0.0.1`
   * @param options.port default: 8021
   * @param options.keepAliveDelay default: the system's
   * @param options.logger default: `console` Object
   */
  constructor(options: {
    host: string
    port: number
    maxRetryTimeout?: number
    keepAliveDelay?: number | undefined
    logger: Logger
  }) {
    this.logger = options.logger.child({
      module: 'FreeSwitchSocket',
      ref: this.ref,
    })
    this.options = {
      host: options.host,
      port: options.port,
      maxRetryTimeout: options.maxRetryTimeout ?? 1_000,
    }
    this.keepAliveDelay = options.keepAliveDelay
  }

  private readonly ee = new FreeSwitchEventEmitter<'end', { end: () => void }>()

  /**
   * Start connecting to FreeSwitch, reconnect if needed
   */
  connect(): AsyncIterable<Socket> {
    return async function* (this: FreeSwitchSocket) {
      const { maxRetryTimeout } = this.options
      /* How long to wait after an error */
      let retry = MIN_RETRY_TIMEOUT
      /* Since the last connection which lasted: how many times we got an error,
       * and how many connections were closed as soon as they were opened */
      let errors = 0
      let brief = 0
      let attempt = 0n
      while (this.running) {
        attempt++
        // Create a new socket connection
        const socket = new Socket()
        let connectedAt: number | undefined
        /* If we stayed connected for a while, start over */
        const forgetFailures = () => {
          if (
            connectedAt != null &&
            performance.now() - connectedAt >= maxRetryTimeout
          ) {
            errors = 0
            brief = 0
            retry = MIN_RETRY_TIMEOUT
            return true
          }
          return false
        }

        const endHandler = (): void => {
          socket.end()
          const forceClose = setTimeout(() => {
            if (socket.destroyed) return
            this.logger.info({}, 'Remote end did not close, destroying socket')
            socket.destroy()
          }, END_FORCE_CLOSE_MS)
          forceClose.unref()
          socket.once('close', () => {
            clearTimeout(forceClose)
          })
        }
        try {
          this.logger.debug(
            {
              options: this.options,
              attempt: attempt,
              retry: retry,
            },
            'Attempt to connect'
          )

          const connected = new Promise<unknown>((resolve) => {
            socket.once('connect', resolve)
          }).then(() => true)

          const ended = new Promise<unknown>((resolve, reject) => {
            socket.once('error', reject)
            socket.once('end', resolve)
            socket.once('close', resolve)
          }).then(() => false)

          this.ee.once('end', endHandler)

          socket.connect(this.options)
          const connectTimer = setTimeout(() => {
            socket.destroy(new Error('Connection timeout'))
          }, CONNECT_TIMEOUT_MS)
          const success = await Promise.race([connected, ended]).finally(() => {
            clearTimeout(connectTimer)
          })
          if (success) {
            this.logger.info({ attempt, retry }, 'Connected')
            socket.setKeepAlive(true, this.keepAliveDelay)
            socket.setNoDelay(true)
            connectedAt = performance.now()
            yield socket
          }

          const reason = await ended
          this.logger.info(
            { attempt: attempt, retry: retry, reason },
            'Socket completed (remote end sent a FIN packet)'
          )
          socket.removeAllListeners()
          /* Reconnect right away, unless this happens again and again */
          if (!forgetFailures()) brief++
          const pause = Math.min(briefTimeout(brief), maxRetryTimeout)
          if (this.running && pause > 0) {
            await sleep(pause)
          }
        } catch (error: unknown) {
          const code =
            typeof error === 'object' && error != null && 'code' in error
              ? error.code
              : undefined
          if (!forgetFailures()) errors++
          if (errors > 1 || code === 'ECONNREFUSED') {
            retry = Math.min(Math.floor((retry * 1200) / 1000), maxRetryTimeout)
          }
          this.logger.error(
            {
              attempt,
              retry,
              error,
              code,
            },
            'Socket failed'
          )
          socket.removeAllListeners()
          if (this.running) {
            await sleep(retry)
          }
        } finally {
          this.ee.removeListener('end', endHandler)
        }
      }
      this.logger.info({ running: this.running }, 'Disconnected')
    }.bind(this)()
  }

  /**
   * Close the current connection to FreeSwitch and stop attempting to reconnect
   */
  end(): void {
    this.logger.info({}, 'end requested by application')
    this.running = false
    this.ee.emit('end', undefined)
  }
}
