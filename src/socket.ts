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
 * How long a connection might be idle before we check that the remote end is
 * still there. The default is two hours on most systems. Node.js then sends
 * ten probes, one per second, before it gives up.
 *
 * Do not make this too short. If the network fails for a while the events are
 * only late, since the remote end keeps trying to send them; but they are lost
 * if we give up in the meantime, which is what happens if the ten probes fall
 * into that period.
 */
const KEEPALIVE_DELAY_MS = 300_000

/**
 * How long an attempt to connect might take. The system would try for about two
 * minutes, but waits longer and longer in between: we would notice too late
 * that the remote end is back.
 */
const CONNECT_TIMEOUT_MS = 10_000

/** How long to wait (at first) before connecting again */
const MIN_RETRY_TIMEOUT = 200

export class FreeSwitchSocket {
  private readonly options: {
    host: string
    port: number
    maxRetryTimeout: number
  }

  private running = true
  private readonly logger: Logger
  public readonly ref = ulid()

  /**
   * Create a new client that will attempt to connect to a FreeSWITCH Event Socket.
   * @param options.host default: `127.0.0.1`
   * @param options.port default: 8021
   * @param options.logger default: `console` Object
   */
  constructor(options: {
    host: string
    port: number
    maxRetryTimeout?: number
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
  }

  private readonly ee = new FreeSwitchEventEmitter<'end', { end: () => void }>()

  /**
   * Start connecting to FreeSwitch, reconnect if needed
   */
  connect(): AsyncIterable<Socket> {
    return async function* (this: FreeSwitchSocket) {
      const { maxRetryTimeout } = this.options
      /* Wait a little longer each time */
      const next = (retry: number) =>
        Math.min(Math.floor((retry * 1200) / 1000), maxRetryTimeout)
      let retry = MIN_RETRY_TIMEOUT
      let attempt = 0n
      while (this.running) {
        attempt++
        // Create a new socket connection
        const socket = new Socket()
        let connectedAt: number | undefined
        /* Did we stay connected for a while, or was it a failed attempt? */
        const lasted = () =>
          connectedAt != null &&
          performance.now() - connectedAt >= maxRetryTimeout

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
            socket.setKeepAlive(true, KEEPALIVE_DELAY_MS)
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
          if (lasted()) {
            /* Reconnect right away */
            retry = MIN_RETRY_TIMEOUT
          } else if (this.running) {
            /* Closed as soon as opened: do not insist */
            retry = next(retry)
            await sleep(retry)
          }
        } catch (error: unknown) {
          const code =
            typeof error === 'object' && error != null && 'code' in error
              ? error.code
              : undefined
          retry = lasted() ? MIN_RETRY_TIMEOUT : next(retry)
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
