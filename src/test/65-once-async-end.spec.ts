/**
 * What happens to `onceAsync` once the client ended: there are no more events.
 *
 * By default the Promise stays pending, as it always did. An application might
 * use `.then()` without `.catch()`, since nothing used to be rejected: it must
 * be able to call `end()` without an unhandled rejection, which ends the process
 * with an error.
 *
 * With `rejectOnEnd` the Promise is rejected with the error which all the pending
 * commands get. It cannot be a result, as it is for a command, since the type of
 * `onceAsync` has no room for one.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'

import { FreeSwitchApplicationEndedError, once } from '../esl-lite.js'
import { FakeFreeSwitch, startBoth, until } from './fake-freeswitch.js'
import { sleep } from '../sleep.js'

const rejectOnEnd = { rejectOnEnd: true }

const isEnded = (err: unknown) => err instanceof FreeSwitchApplicationEndedError

/** Whatever the Promise does within a second */
const outcome = async (promise: Promise<unknown>) =>
  await Promise.race([
    promise.then(
      () => 'an event',
      (err: unknown) => (isEnded(err) ? 'ended' : err)
    ),
    sleep(1_000).then(() => 'nothing'),
  ])

/** An application which ends the client while it waits for some events */
const application = `
  import { FreeSwitchClient, once } from '${new URL('../esl-lite.js', import.meta.url).href}'
  const quiet = () => {}
  const logger = { trace: quiet, debug: quiet, info: quiet, warn: quiet, error: quiet, child: () => logger }
  const client = new FreeSwitchClient({ port: Number(process.argv[1]), logger })
  const wait = () => {
    client.onceAsync('CHANNEL_CREATE').then(quiet)
    once(client, 'CHANNEL_ANSWER').then(quiet)
    client.custom.onceAsync('conference::maintenance').then(quiet)
    client.logs.onceAsync('log').then(quiet)
    void (async () => { await client.onceAsync('CHANNEL_CREATE') })()
  }
  wait()
  await client.bgapi('status', 5_000)
  client.end()
  wait()
  setTimeout(() => console.log('still there'), 200)
`

void describe('65-once-async-end.spec', { timeout: 20_000 }, () => {
  void it('should not end the process by default', async (t) => {
    const fake = await FakeFreeSwitch.start()
    t.after(() => fake.stop())
    const args = ['--input-type=module', '-e', application, `${fake.port}`]
    const { code, output } = await new Promise<{
      code: unknown
      output: string
    }>((resolve) => {
      execFile(
        process.execPath,
        args,
        { timeout: 10_000 },
        (error, stdout, stderr) => {
          resolve({ code: error?.code ?? 0, output: stdout + stderr })
        }
      )
    })
    assert.strictEqual(output, 'still there\n')
    assert.strictEqual(code, 0)
  })

  void it('should stay pending by default', async (t) => {
    const { client } = await startBoth(t)
    assert(!((await client.bgapi('status', 1_000)) instanceof Error))
    const wait = () =>
      [
        client.onceAsync('CHANNEL_CREATE'),
        client.onceAsync('CHANNEL_CREATE', { rejectOnEnd: false }),
        once(client, 'CHANNEL_ANSWER'),
        client.custom.onceAsync('conference::maintenance'),
        client.logs.onceAsync('log'),
      ].map(outcome)
    const pending = wait()
    client.end()
    assert.deepEqual(
      await Promise.all([...pending, ...wait()]),
      Array.from({ length: 10 }, () => 'nothing')
    )
  })

  void it('should tell that the client ended with `rejectOnEnd`', async (t) => {
    const { client } = await startBoth(t)
    assert(!((await client.bgapi('status', 1_000)) instanceof Error))
    const wait = () =>
      [
        client.onceAsync('CHANNEL_CREATE', rejectOnEnd),
        client.onceAsync('CHANNEL_CREATE', rejectOnEnd),
        once(client, 'CHANNEL_ANSWER', rejectOnEnd),
        client.custom.onceAsync('conference::maintenance', rejectOnEnd),
        client.logs.onceAsync('log', rejectOnEnd),
      ].map(outcome)
    const pending = wait()
    client.end()
    assert.deepEqual(
      await Promise.all([...pending, ...wait()]),
      Array.from({ length: 10 }, () => 'ended')
    )
  })

  void it('should still provide the event', async (t) => {
    const { fake, client } = await startBoth(t)
    const promises = [
      client.onceAsync('CHANNEL_CREATE'),
      client.onceAsync('CHANNEL_CREATE', rejectOnEnd),
    ]
    await until(
      () => fake.latest?.events.has('CHANNEL_CREATE') === true,
      'login is over'
    )
    fake.latest?.event('CHANNEL_CREATE', { 'Unique-ID': '1234' })
    for (const [{ body }] of await Promise.all(promises)) {
      assert.strictEqual(body.uniqueID, '1234')
    }
    client.end()
    assert.deepEqual(await Promise.all(promises.map(outcome)), [
      'an event',
      'an event',
    ])
  })

  void it('should not end the process if nobody awaits it', async (t) => {
    /* The test would fail because of an unhandled rejection. */
    const { client } = await startBoth(t)
    void client.onceAsync('CHANNEL_CREATE', rejectOnEnd)
    client.end()
    void client.onceAsync('CHANNEL_CREATE', rejectOnEnd)
    await sleep(100)
  })
})
