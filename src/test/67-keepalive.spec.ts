/**
 * How a connection on which nothing happens is checked.
 *
 * TCP keepalive is how the client notices that FreeSwitch went away without
 * closing the connection (power loss, firewall or NAT which forgot about an
 * idle connection), if it only listens for events.
 *
 * By default the system decides when: after two hours, on Linux. The client
 * might notice much sooner with `keepAliveDelay`. This is not the default,
 * since it also drops an idle connection if the network fails for a few seconds
 * while the probes are sent, or for longer than that delay; the events are then
 * lost, while they would have been late otherwise.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import pino from 'pino'

import { FreeSwitchClient } from '../esl-lite.js'
import { type FakeFreeSwitch, startBoth } from './fake-freeswitch.js'

const logger = pino({ level: 'silent' })

/** Seconds until the first probe is sent by the client */
const firstProbe = async (fake: FakeFreeSwitch): Promise<number> => {
  /* Columns are: sl, local, remote, st, queues, `timer:when` in 1/100 s */
  const port = (fake.latest?.socket.remotePort ?? 0)
    .toString(16)
    .toUpperCase()
    .padStart(4, '0')
  const connections = (await readFile('/proc/net/tcp', 'utf8'))
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
  const own = connections.find(([, local]) => local === `0100007F:${port}`)
  const [timer, when] = own?.[5]?.split(':') ?? []
  assert.strictEqual(timer, '02', 'Expected the keepalive timer')
  return parseInt(when ?? '', 16) / 100
}

void describe(
  '67-keepalive.spec',
  { skip: process.platform !== 'linux' },
  () => {
    void it('should leave it to the system by default', async (t) => {
      const { fake, client } = await startBoth(t)
      assert(!((await client.bgapi('status', 1_000)) instanceof Error))
      const expected = Number(
        await readFile('/proc/sys/net/ipv4/tcp_keepalive_time', 'utf8')
      )
      const seconds = await firstProbe(fake)
      assert(
        seconds <= expected && seconds > expected - 10,
        `First probe in ${seconds} s instead of ${expected} s`
      )
    })

    void it('should use `keepAliveDelay`', async (t) => {
      /* 1 second is accepted as well, but there might not be time to look. */
      for (const keepAliveDelay of [20_000, 300_000, 32_767_000]) {
        const { fake, client } = await startBoth(t, {}, { keepAliveDelay })
        assert(!((await client.bgapi('status', 1_000)) instanceof Error))
        const expected = keepAliveDelay / 1_000
        const seconds = await firstProbe(fake)
        assert(
          seconds <= expected && seconds > expected - 10,
          `First probe in ${seconds} s instead of ${expected} s`
        )
      }
    })

    void it('should refuse a delay which the system would ignore', () => {
      for (const keepAliveDelay of [
        0,
        999,
        32_767_001,
        2 ** 31,
        Infinity,
        -1,
        -60_000,
        NaN,
      ]) {
        assert.throws(
          () => new FreeSwitchClient({ logger, keepAliveDelay }),
          RangeError,
          `Accepted ${keepAliveDelay}`
        )
      }
      new FreeSwitchClient({ logger, keepAliveDelay: 1_000 }).end()
    })
  }
)
