import { type Logger } from 'pino'
import { EslLite } from './lite.js'
import { FreeSwitchResponse } from './response.js'

export const defaults = {
  host: '127.0.0.1',
  port: 8021,
  password: 'ClueCon',
  /* 20 minutes. If the network fails while a command waits for its reply, the
   * system gives up on the connection after about 16 minutes (Linux). This is
   * longer, so that we never give up on a connection which might recover. */
  replyTimeout: 1_200_000,
}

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
     * Commands are sent one at a time: if a reply gets lost, all the others
     * have to wait until then, or until the connection ends.
     *
     * But the reply might only be late: FreeSwitch is stalled, the network is
     * down, or your application did not process yet all the events which came
     * before it. In that case the events which are on their way are lost. Only
     * use a shorter time if you would rather lose events than wait.
     *
     * This is not the `timeout` of a command, which only applies to its caller.
     *
     * The default is 20 minutes. Use 0 or `Infinity` to wait forever.
     */
    replyTimeout?: number
  }) {
    const host = options?.host ?? defaults.host
    const port = options?.port ?? defaults.port
    const password = options?.password ?? defaults.password
    const replyTimeout = options?.replyTimeout ?? defaults.replyTimeout
    const logger = options.logger
    super(new EslLite({ host, port, logger, replyTimeout }), password, logger)
    process.nextTick(() => {
      super.connect().catch((err: unknown) => {
        logger.error({ err }, 'connect failed')
      })
    })
  }
}
