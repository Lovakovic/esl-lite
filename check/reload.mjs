/* A real FreeSwitch which takes its event socket down and up again, with its
 * disconnect notice, while commands are waiting: is each carried out once?
 *   node check/reload.mjs <esl-lite.mjs> <port> [reloads] [commands waiting at any time] */
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { FreeSwitch, Observer, sleep } from './fs.mjs'
const [build, port, times = '20', waiting = '20'] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const q = () => {}
const seen = {}
const see = (o, m) => {
  if (/isconnect/.test(m)) seen[m] = (seen[m] ?? 0) + 1
}
const logger = {
  trace: q,
  debug: see,
  info: see,
  warn: see,
  error: see,
  child: () => logger,
}
const fs = new FreeSwitch(Number(port))
fs.start()
const o = new Observer(Number(port), q)
await o.up()
const client = new FreeSwitchClient({ port: Number(port), logger })
await client.bgapi('status', 5000)
let n = 0
let running = true
const told = {}
/* The reply, not the result, ends each of them: `sendevent`-like speed */
const flow = async () => {
  while (running) {
    const name = `mark-${++n}`
    const r = await client.send(`bgapi log err ${name}`, {}, undefined, 60_000)
    told[name] = r instanceof Error ? r.name : 'ok'
    if (Number(waiting) < 5) await sleep(20)
  }
}
const flows = Array.from({ length: Number(waiting) }, flow)
for (let i = 0; i < Number(times); i++) {
  await sleep(700 + Math.random() * 100)
  await o.up()
  o.send('bgapi reload mod_event_socket')
}
await sleep(1500)
running = false
await Promise.all(flows)
await sleep(2000)
const marks = fs.marks()
const count = {}
for (const name of Object.keys(told)) {
  const k = `${marks.get(name)?.length ?? 0}x ${told[name]}`
  count[k] = (count[k] ?? 0) + 1
}
console.log(
  JSON.stringify({
    reloads: Number(times),
    logins: Number(client.stats.authRequest),
    notices: Number(
      client.stats.disconnect ?? client.stats.disconnectNotice ?? -1
    ),
    given: n,
    count,
    seen,
  })
)
client.end()
fs.signal('SIGKILL')
process.exit(0)
