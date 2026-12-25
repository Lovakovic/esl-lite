/* A real FreeSwitch: A, B, C are sent during an outage by a caller who has
 * time (150 s). Which are carried out, in which order? And two jobs accepted
 * before the outage: one ends during it, one after it.
 *   node check/order.mjs <esl-lite.mjs> <port> <stop|cut> <seconds> */
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { FreeSwitch, Observer, sleep } from './fs.mjs'
const [build, port, what, seconds] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const fs = new FreeSwitch(Number(port))
fs.start()
const runs = []
let over = 0
const o = new Observer(Number(port), (e) => {
  if (e['Event-Subclass'] === 'check::order') runs.push([e['Name'], Date.now()])
})
await o.up()
const q = () => {}
const logger = {
  trace: q,
  debug: q,
  info: q,
  warn: q,
  error: q,
  child: () => logger,
}
const client = new FreeSwitchClient({
  host: '127.0.0.2',
  port: Number(port),
  logger,
})
await client.bgapi('status', 5000)
await sleep(1500)
const told = {}
const note = (name, p) => {
  const t = Date.now()
  void p.then(
    (r) =>
      (told[name] =
        `${r instanceof Error ? r.name.replace(/FreeSwitch|Error/g, '') : 'ok'}@${Math.round((Date.now() - t) / 1000)}`)
  )
}
note('jobDuring', client.bgapi('msleep 10000', 150_000))
note(
  'jobAfter',
  client.bgapi(`msleep ${(Number(seconds) + 25) * 1000}`, 150_000)
)
await sleep(500)
const rule = (op) => {
  for (const r of [
    ['-d', '127.0.0.2', '-p', 'tcp', '--dport', port],
    ['-s', '127.0.0.2', '-p', 'tcp', '--sport', port],
  ])
    execFileSync('iptables', ['-w', op, 'INPUT', ...r, '-j', 'DROP'])
}
what === 'stop' ? fs.signal('SIGSTOP') : rule('-A')
await sleep(200)
for (const n of ['A', 'B', 'C'])
  note(
    n,
    client.sendevent(
      'CUSTOM',
      { 'Event-Subclass': 'check::order', Name: n },
      150_000
    )
  )
await sleep(Number(seconds) * 1000)
what === 'stop' ? fs.signal('SIGCONT') : rule('-D')
over = Date.now()
while (Object.keys(told).length < 5 && Date.now() < over + 160_000)
  await sleep(100)
await sleep(what === 'cut' ? 20_000 : 3000)
console.log(
  JSON.stringify({
    case: what + seconds,
    order: runs.map(([n]) => n).join(''),
    at: runs.map(([, t]) => ((t - over) / 1000).toFixed(1)).join(),
    told,
  })
)
client.end()
fs.signal('SIGKILL')
process.exit(0)
