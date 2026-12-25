/**
 * Regression test: a refused login must be reported.
 *
 * Root cause (response.ts): the reply to `auth` is only logged at the `debug`
 * level, as `Authenticated`, whatever it says; and an access denied by the ACL
 * is only counted. With the wrong password all commands time out, while the
 * logs only show that the client is `Connected`, again and again.
 *
 * Fix: log an error which says so.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'

import { FreeSwitchTimeoutError } from '../esl-lite.js'
import { bodyFrame, startBoth } from './fake-freeswitch.js'

/** Collect the errors */
const recorder = () => {
  const errors: string[] = []
  const logger = pino(
    { level: 'error' },
    { write: (line: string) => errors.push(line) }
  )
  return { errors, logger }
}

void describe('62-refused-login.spec', { timeout: 30_000 }, () => {
  void it('should report a wrong password', async (t) => {
    const { errors, logger } = recorder()
    const { client } = await startBoth(
      t,
      { password: 'secret' },
      { password: 'not-the-one', logger }
    )
    const res = await client.bgapi('status', 200)
    assert(res instanceof FreeSwitchTimeoutError)
    assert.match(
      errors.join(''),
      /refused our password.*-ERR invalid|-ERR invalid.*refused our password/
    )
    assert(!errors.join('').includes('not-the-one'), 'No password in the logs')
  })

  void it('should report a denied access', async (t) => {
    const { errors, logger } = recorder()
    const { client } = await startBoth(
      t,
      {
        onConnection: (connection) => {
          connection.write(
            bodyFrame('text/rude-rejection', 'Access Denied, go away.\n')
          )
          connection.disconnect()
          return true
        },
      },
      { logger }
    )
    const res = await client.bgapi('status', 200)
    assert(res instanceof FreeSwitchTimeoutError)
    assert.match(errors.join(''), /refused our connection/)
    assert(client.stats.rudeRejections > 0n)
  })

  void it('should not report anything otherwise', async (t) => {
    const { errors, logger } = recorder()
    const { client } = await startBoth(t, {}, { logger })
    assert(!((await client.bgapi('status', 1_000)) instanceof Error))
    assert.deepEqual(errors, [])
  })
})
