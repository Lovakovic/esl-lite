/**
 * What happens to a command once its caller was told that it timed out.
 *
 * By default it is still sent, or sent again, as soon as FreeSwitch is back. A
 * caller relies on it, for example, in order to hang up a call: the call must
 * not stay up because FreeSwitch could not be reached for a while. This is how
 * it always was; a previous version of this branch dropped all of them.
 *
 * With `dropOnTimeout` the command is dropped once it timed out. This is for a
 * command which must not be executed late, such as one which starts a call.
 */
import { describe, it, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import pino from 'pino'

import { FreeSwitchClient, FreeSwitchTimeoutError } from '../esl-lite.js'
import { FakeFreeSwitch, startBoth, until } from './fake-freeswitch.js'
import { sleep } from '../sleep.js'

const drop = { dropOnTimeout: true }

/** Start a client, but no FreeSwitch for the time being */
const startAlone = async (t: TestContext) => {
  const reserved = await FakeFreeSwitch.start()
  const { port } = reserved
  await reserved.stop()
  const client = new FreeSwitchClient({
    port,
    logger: pino({ level: 'silent' }),
  })
  t.after(() => {
    client.end()
  })
  return { client, port }
}

const queueSize = (client: FreeSwitchClient): number =>
  (client as unknown as { queue: { size: number } }).queue.size

void describe('76-timed-out-command.spec', { timeout: 20_000 }, () => {
  void it('should send the commands which timed out while FreeSwitch was down', async (t) => {
    const { client, port } = await startAlone(t)
    const hangups = Array.from({ length: 25 }, (_, i) => `call-${i}`)
    const results = await Promise.all(
      hangups.map((uuid) => client.hangup_uuid(uuid, undefined, 50))
    )
    results.forEach((res) => assert(res instanceof FreeSwitchTimeoutError))

    const fake = await FakeFreeSwitch.start({}, port)
    t.after(() => fake.stop())
    assert(!((await client.bgapi('last', 5_000)) instanceof Error))
    assert.deepEqual(
      fake.latest?.lines.filter((line) => line.startsWith('sendmsg')),
      hangups.map((uuid) => `sendmsg ${uuid}`)
    )
  })

  void it('should send a command again if there was no reply before the connection was cut', async (t) => {
    const { fake, client } = await startBoth(t, {
      onCommand: ({ line }, { rank }) => rank === 1 && line === 'bgapi lost',
    })
    const lost = client.bgapi('lost', 100)
    const queued = client.bgapi('queued', 100)
    assert((await lost) instanceof FreeSwitchTimeoutError)
    assert((await queued) instanceof FreeSwitchTimeoutError)
    fake.latest?.disconnect()
    assert(!((await client.bgapi('last', 5_000)) instanceof Error))
    assert.strictEqual(fake.accepted, 2)
    assert.deepEqual(
      fake.latest?.lines.filter((line) => line.startsWith('bgapi')),
      ['bgapi lost', 'bgapi queued', 'bgapi last']
    )
  })

  void it('should drop a command with `dropOnTimeout` while FreeSwitch is down', async (t) => {
    const { client, port } = await startAlone(t)
    /* These still have time left when FreeSwitch comes back: they are kept. */
    const patient = ['patient 1', 'patient 2'].map((command) =>
      client.bgapi(command, 10_000, drop)
    )
    const late = client.bgapi('late', 50)
    for (let round = 0; round < 5; round++) {
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) => client.bgapi(`old ${i}`, 50, drop))
      )
      results.forEach((res) => assert(res instanceof FreeSwitchTimeoutError))
    }
    assert((await late) instanceof FreeSwitchTimeoutError)
    /* They might remain for a while, but never outnumber the others. */
    assert(
      queueSize(client) <= 6,
      `${queueSize(client)} commands left in the queue after they timed out`
    )

    const fake = await FakeFreeSwitch.start({}, port)
    t.after(() => fake.stop())
    const fresh = await client.bgapi('fresh', 5_000)
    assert(!(fresh instanceof Error), 'New command should succeed')
    for (const res of await Promise.all(patient)) {
      assert(!(res instanceof Error), 'Command should succeed')
    }
    assert.deepEqual(
      fake.latest?.lines.filter((line) => line.startsWith('bgapi')),
      ['bgapi patient 1', 'bgapi patient 2', 'bgapi late', 'bgapi fresh']
    )
  })

  void it('should not send a command with `dropOnTimeout` again', async (t) => {
    const { fake, client } = await startBoth(t, {
      onCommand: ({ line }, { rank }) => rank === 1 && line.startsWith('bgapi'),
    })
    const lost = client.bgapi('lost', 100, drop)
    const pending = client.bgapi('pending', 10_000, drop)
    assert((await lost) instanceof FreeSwitchTimeoutError)
    fake.latest?.disconnect()
    assert(!((await pending) instanceof Error), 'Command should succeed')
    assert.strictEqual(fake.accepted, 2)
    assert.deepEqual(
      fake.latest?.lines.filter((line) => line.startsWith('bgapi')),
      ['bgapi pending']
    )
  })

  void it('should take `dropOnTimeout` with each command', async (t) => {
    const { client } = await startAlone(t)
    /* What comes first is considered to be sent already. */
    await client.nolog(10, drop)
    const args = { 'Event-Subclass': 'a::b' }
    const text = Buffer.from('some text')
    const unicast = {
      'local-ip': '127.0.0.1',
      'local-port': 8025,
      'remote-ip': '127.0.0.1',
      'remote-port': 8026,
      transport: 'tcp',
    } as const
    for (const [send, left] of [
      [drop, 0],
      [undefined, 9],
    ] as const) {
      const size = queueSize(client)
      await Promise.all([
        client.bgapi('status', 10, send),
        client.command_uuid('1234', 'answer', '', 10, send),
        client.execute_uuid('1234', 'answer', '', {}, 10, send),
        client.hangup_uuid('1234', undefined, 10, send),
        client.log(7, 10, send),
        client.nolog(10, send),
        client.sendevent('CUSTOM', args, 10, send),
        client.sendeventWithBody('CUSTOM', args, 'text/plain', text, 10, send),
        client.unicast_uuid('1234', unicast, 10, send),
      ])
      assert.strictEqual(queueSize(client) - size, left)
    }
  })

  void it('should not take a late reply for the next one', async (t) => {
    const { fake, client } = await startBoth(t, {
      onCommand: ({ line }) => line.startsWith('sendmsg'),
    })
    const late = client.hangup_uuid('late', undefined, 100)
    const next = client.hangup_uuid('next', undefined, 5_000)
    assert((await late) instanceof FreeSwitchTimeoutError)
    await sleep(100)
    assert.strictEqual(fake.latest?.lines.at(-1), 'sendmsg late')
    fake.latest.reply('+OK late')
    await until(
      () => fake.latest?.lines.at(-1) === 'sendmsg next',
      'next command is sent'
    )
    fake.latest.reply('+OK next')
    const res = await next
    assert(!(res instanceof Error), 'Command should succeed')
    assert.strictEqual(res.headers.replyText, '+OK next')
  })
})
