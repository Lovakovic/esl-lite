/* Is a healthy connection dropped when our own process is stalled?
 *   node check/blocked.mjs <esl-lite.mjs> <port> <seconds> [times] [gap ms] [events per second]
 * A real FreeSwitch sends events; a command is sent, then the event loop is
 * blocked. FREESWITCH is the binary. */
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { fork } from 'node:child_process'
import { FreeSwitch, Observer, sleep } from './fs.mjs'

if (process.argv[2] === 'traffic') {
  /* in a process of its own, which is not blocked */
  const [port, rate] = process.argv.slice(3).map(Number)
  let n = 0
  let sequences = 0
  const o = new Observer(port, (e) => {
    if (e['Event-Subclass'] === 'check::one') sequences++
  })
  await o.up()
  process.send('up')
  let on = true
  setInterval(() => {
    if (on)
      for (let i = 0; i < rate / 20; i++) {
        n++
        o.send(`sendevent CUSTOM\nEvent-Subclass: check::one\nNumber: ${n}`)
      }
  }, 50)
  process.on('message', async () => {
    on = false
    await sleep(1500)
    process.send({ sent: sequences })
    process.exit()
  })
} else {
  const [build, port, seconds, times = '1', gap = '50', rate = '100'] =
    process.argv.slice(2)
  const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
  const fs = new FreeSwitch(Number(port))
  fs.start()
  const errors = []
  const q = () => {}
  const logger = {
    trace: q,
    debug: q,
    info: q,
    warn: q,
    error: (o, m) => errors.push(m),
    child: () => logger,
  }
  const o = new Observer(Number(port), q)
  await o.up()
  o.close()
  const client = new FreeSwitchClient({ port: Number(port), logger })
  const got = new Set()
  client.custom.on('check::one', (e) => got.add(e.body.data['Number']))
  await client.bgapi('status', 5000)
  await sleep(300)
  const traffic = fork(new URL(import.meta.url), ['traffic', port, rate])
  const message = () => new Promise((r) => traffic.once('message', r))
  await message()
  await sleep(1000)
  const told = []
  for (let i = 0; i < Number(times); i++) {
    const p = client.bgapi(`echo ${i}`, 300_000)
    void p.then((r) => told.push(r instanceof Error ? r.name : 'ok'))
    Atomics.wait(
      new Int32Array(new SharedArrayBuffer(4)),
      0,
      0,
      Number(seconds) * 1000
    )
    await sleep(Number(gap))
  }
  const started = Date.now()
  while (told.length < Number(times) && Date.now() < started + 60_000)
    await sleep(50)
  const answer = message()
  traffic.send('stop')
  const { sent } = await answer
  await sleep(1500)
  console.log(
    JSON.stringify({
      blocked: `${times} * ${seconds}s, ${gap}ms between`,
      logins: Number(client.stats.authRequest),
      told: told.join(),
      sent,
      received: got.size,
      errors,
    })
  )
  client.end()
  fs.signal('SIGKILL')
  process.exit(0)
}
