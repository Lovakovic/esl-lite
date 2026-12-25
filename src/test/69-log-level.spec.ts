/**
 * Regression test: the log level must survive a reconnection.
 *
 * Root cause (response.ts): FreeSwitch keeps the log level per connection. The
 * client registers its events again on each new connection, but it does not
 * send `log` again. After a reconnection `client.logs` stays silent, and
 * nothing tells the application.
 *
 * Fix: remember the level, and send it along with the events. What counts is
 * what FreeSwitch did, not what the caller was told: a `log` or `nolog` which
 * timed out might still be carried out later, and must not be undone by the
 * next reconnection.
 */
import { describe, it, type TestContext } from 'node:test'
import assert from 'node:assert/strict'

import { FreeSwitchTimeoutError } from '../esl-lite.js'
import {
  bodyFrame,
  type FakeConnection,
  startBoth,
  until,
} from './fake-freeswitch.js'

const drop = { dropOnTimeout: true }

const start = async (t: TestContext) => {
  /* The next command which is not answered, and what to do instead */
  let held: ((connection: FakeConnection) => void) | undefined
  const { fake, client } = await startBoth(t, {
    onCommand: ({ line }, connection) => {
      if (held == null || !/^(no)?log/.test(line)) return false
      const hold = held
      held = undefined
      hold(connection)
      return true
    },
  })
  assert(!((await client.bgapi('status', 5_000)) instanceof Error))

  /** Reconnect, and return the commands sent on the new connection */
  const reconnect = async () => {
    const next = fake.accepted + 1
    fake.latest?.disconnect()
    const res = await client.bgapi('status', 5_000)
    assert(!(res instanceof Error), 'Command should succeed')
    assert.strictEqual(fake.accepted, next)
    return (fake.latest?.lines ?? []).filter((line) => /^(no)?log/.test(line))
  }
  const ok = async (command: Promise<unknown>) => {
    assert(!((await command) instanceof Error), 'Command should succeed')
  }
  /** The command times out; then there is a reply, or none if it is null */
  const late = async (send: () => Promise<unknown>, reply: string | null) => {
    let connection: FakeConnection | undefined
    held = (c) => {
      connection = c
    }
    assert((await send()) instanceof FreeSwitchTimeoutError)
    assert(connection != null, 'Command is received')
    if (reply != null) {
      connection.reply(reply)
      await ok(client.bgapi('status', 5_000))
    }
  }
  return { fake, client, reconnect, ok, late }
}

void describe('69-log-level.spec', { timeout: 20_000 }, () => {
  void it('should keep the log level upon reconnection', async (t) => {
    const { fake, client, reconnect, ok } = await start(t)
    const logs: string[] = []
    client.logs.on('log', ({ body }) => logs.push(body.toString()))

    await ok(client.log(7, 1_000))
    await ok(client.log(5, 1_000))
    assert.deepEqual(await reconnect(), ['log 5'])
    assert.deepEqual(await reconnect(), ['log 5'])

    fake.latest?.write(bodyFrame('log/data', 'some log'))
    await until(() => logs.length === 1, 'log is received')
    assert.deepEqual(logs, ['some log'])

    await ok(client.nolog(1_000))
    assert.deepEqual(await reconnect(), [])
  })

  void it('should keep a level which was set late', async (t) => {
    const { client, reconnect, late } = await start(t)
    await late(() => client.log(7, 50), '+OK log level 7 [7]')
    assert.deepEqual(await reconnect(), ['log 7'])
    await late(() => client.log(1, 50), '+OK log level 1 [1]')
    assert.deepEqual(await reconnect(), ['log 1'])
  })

  void it('should not undo a late `nolog`', async (t) => {
    const { client, reconnect, ok, late } = await start(t)
    await ok(client.log(7, 1_000))
    await late(() => client.nolog(50), '+OK no longer logging')
    assert.deepEqual(await reconnect(), [])
  })

  void it('should not keep a level which was refused', async (t) => {
    const { client, reconnect, ok, late } = await start(t)
    await ok(client.log(7, 1_000))
    await late(() => client.log(1, 50), '-ERR refused')
    assert.deepEqual(await reconnect(), ['log 7'])
  })

  void it('should end with the command which was in progress', async (t) => {
    const { client, reconnect, ok, late } = await start(t)
    await ok(client.log(7, 1_000))
    await late(() => client.nolog(50), null)
    assert.deepEqual(await reconnect(), ['log 7', 'nolog'])
    assert.deepEqual(await reconnect(), [])
  })

  void it('should not go back to an earlier level if a command was dropped', async (t) => {
    const { client, reconnect, ok, late } = await start(t)
    /* It might have been carried out, but was not to be sent again. */
    await late(() => client.log(3, 50, drop), null)
    assert.deepEqual(await reconnect(), [])
    await ok(client.log(7, 1_000))
    await late(() => client.log(1, 50, drop), null)
    assert.deepEqual(await reconnect(), ['log 1'])
    await late(() => client.nolog(50, drop), null)
    assert.deepEqual(await reconnect(), [])
  })
})
