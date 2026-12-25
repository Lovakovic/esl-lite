/**
 * Regression test: the client must notice when its connection is dead.
 *
 * Root cause (socket.ts): `setKeepAlive(true)` enables the TCP keepalive, but
 * with the system's delay, which is two hours by default. If FreeSwitch goes
 * away without closing the connection (power loss, network failure, firewall
 * or NAT which forgot about an idle connection), a client which only listens
 * for events hears nothing for more than two hours before it reconnects.
 *
 * Fix: send the first probe after five minutes without traffic.
 */
import { it } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { startBoth } from './fake-freeswitch.js'

void it(
  '67-keepalive: should probe an idle connection every five minutes',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const { fake, client } = await startBoth(t)
    assert(!((await client.bgapi('status', 1_000)) instanceof Error))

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
    const seconds = parseInt(when ?? '', 16) / 100
    assert(seconds <= 300, `First probe in ${seconds} s`)
  }
)
