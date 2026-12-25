/**
 * Regression test: the log level must survive a reconnection.
 *
 * Root cause (response.ts): FreeSwitch keeps the log level per connection. The
 * client registers its events again on each new connection, but it does not
 * send `log` again. After a reconnection `client.logs` stays silent, and
 * nothing tells the application.
 *
 * Fix: remember the level, and send it along with the events.
 */
import { it } from 'node:test'
import assert from 'node:assert/strict'

import { bodyFrame, startBoth, until } from './fake-freeswitch.js'

void it(
  '69-log-level: should keep the log level upon reconnection',
  { timeout: 20_000 },
  async (t) => {
    const { fake, client } = await startBoth(t)
    const logs: string[] = []
    client.logs.on('log', ({ body }) => logs.push(body.toString()))

    /** Reconnect, and return the commands sent on the new connection */
    const reconnect = async () => {
      const next = fake.accepted + 1
      fake.latest?.disconnect()
      const res = await client.bgapi('status', 5_000)
      assert(!(res instanceof Error), 'Command should succeed')
      assert.strictEqual(fake.accepted, next)
      return (fake.latest?.lines ?? []).filter((line) => /^(no)?log/.test(line))
    }

    assert(!((await client.log(7, 1_000)) instanceof Error))
    assert(!((await client.log(5, 1_000)) instanceof Error))
    assert.deepEqual(await reconnect(), ['log 5'])
    assert.deepEqual(await reconnect(), ['log 5'])

    fake.latest?.write(bodyFrame('log/data', 'some log'))
    await until(() => logs.length === 1, 'log is received')
    assert.deepEqual(logs, ['some log'])

    assert(!((await client.nolog(1_000)) instanceof Error))
    assert.deepEqual(await reconnect(), [])
  }
)
