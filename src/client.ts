import { type Logger } from 'pino'
import { EslLite } from './lite.js'
import { FreeSwitchResponse } from './response.js'

export const defaults = {
  host: '127.0.0.1',
  port: 8021,
  password: 'ClueCon',
  /* Wait for as long as the connection lives */
  replyTimeout: 0,
}

/** What the system accepts, in milliseconds: from 1 to 32,767 seconds */
const KEEPALIVE_DELAY = { min: 1_000, max: 32_767_000 }

/**
 * FreeSwitchClient is the class you use to create a new client.
 * It will automatically reconnect.
 *
 * ```ts
 * const client = new FreeSwitchClient({ logger: pino.default() })
 * const res = await client.bgapi('sofia status', 1000)
 * console.log('sofia status is', res)
 * ```
 */
export class FreeSwitchClient extends FreeSwitchResponse {
  constructor(options: {
    host?: string
    port?: number
    password?: string
    logger: Logger
    /**
     * How long to wait for FreeSwitch's reply to a command, in milliseconds,
     * before the connection is replaced with a new one. The command then ends
     * with a `FreeSwitchTimeoutError`, and is not sent again.
     *
     * This is not the `timeout` of a command, which only applies to its caller.
     *
     * By default (0) there is no limit: we wait for as long as the connection
     * lives, and nothing is lost if FreeSwitch only needs time.
     *
     * This is good for a reply which got lost while the connection still works.
     * Commands are sent one at a time: without a limit all the others would
     * wait, and time out, until the connection ends for another reason.
     *
     * But the reply might only be late: FreeSwitch is stopped or stalled, the
     * network is down, or your application did not process yet all the events
     * which came before it. The events which are on their way are then lost. Use
     * more than twice the longest interruption after which you still want them:
     * once the network is back it can take as long again until the system sends
     * the command once more.
     */
    replyTimeout?: number
    /**
     * How long the connection might be idle, in milliseconds, before we check
     * that FreeSwitch is still there.
     *
     * If FreeSwitch vanishes without closing the connection (power loss, a
     * firewall which forgot about the connection), and no command is sent, this
     * is how we notice. A probe is sent after this delay, then one per second;
     * if there is no answer 10 seconds after the first one, the client
     * reconnects.
     *
     * The other side of it: if the network fails for 10 seconds just then, the
     * connection is dropped, and the events which were on their way are lost.
     * Without this option they would only be late.
     *
     * From 1,000 to 32,767,000 (about 9 hours), in whole seconds: the rest is
     * ignored. The constructor throws a `RangeError` for any other value.
     *
     * The default is the system's: on Linux, the first probe is sent after two
     * hours, and we give up eleven minutes later.
     */
    keepAliveDelay?: number
  }) {
    const host = options?.host ?? defaults.host
    const port = options?.port ?? defaults.port
    const password = options?.password ?? defaults.password
    const replyTimeout = options?.replyTimeout ?? defaults.replyTimeout
    const logger = options.logger
    const { keepAliveDelay } = options
    /* The system would use its own delay instead, and not tell. */
    if (
      keepAliveDelay !== undefined &&
      !(
        keepAliveDelay >= KEEPALIVE_DELAY.min &&
        keepAliveDelay <= KEEPALIVE_DELAY.max
      )
    ) {
      throw new RangeError(
        `keepAliveDelay must be between ${KEEPALIVE_DELAY.min} and ${KEEPALIVE_DELAY.max}, not ${keepAliveDelay}`
      )
    }
    super(
      new EslLite({ host, port, logger, replyTimeout, keepAliveDelay }),
      password,
      logger
    )
    process.nextTick(() => {
      super.connect().catch((err: unknown) => {
        logger.error({ err }, 'connect failed')
      })
    })
  }
}
