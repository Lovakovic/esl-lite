/* stall.mjs against a real FreeSwitch.
 *   node check/stall-real.mjs <esl-lite.mjs> <port> <stall ms> <margin ms> */
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { FreeSwitch, Observer, sleep } from './fs.mjs'
const [build, port, stall, margin] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const fs = new FreeSwitch(Number(port))
fs.start()
const runs = []
const o = new Observer(Number(port), (e) => {
  if (
    e['Event-Name'] === 'BACKGROUND_JOB' &&
    /^mark/.test(e['Job-Command-Arg'] ?? '')
  )
    runs.push(e['Job-Command-Arg'])
})
await o.up()
const q = () => {}
let connected = 0
const logger = {
  trace: q,
  debug: q,
  info: (_, m) => {
    if (m === 'Connected') connected++
  },
  warn: q,
  error: q,
  child: () => logger,
}
const client = new FreeSwitchClient({ port: Number(port), logger })
await client.bgapi('status', 20_000)
await sleep(1200)
const t = Date.now()
fs.signal('SIGSTOP')
await sleep(Number(margin))
const told = []
for (const n of [1, 2, 3])
  void client
    .bgapi(`echo mark${n}`, 200_000)
    .then((r) => (told[n - 1] = r instanceof Error ? 'Timeout' : 'ok'))
await sleep(Math.max(0, t + Number(stall) - Date.now()))
fs.signal('SIGCONT')
for (
  const e = Date.now() + 60_000;
  told.filter(Boolean).length < 3 && Date.now() < e;
)
  await sleep(20)
await sleep(2000)
const last = await client.bgapi('echo last', 20_000)
console.log(
  JSON.stringify({
    stall: Number(stall),
    margin: Number(margin),
    connected,
    asked: Number(client.stats.authRequest),
    runs: runs.length,
    told: told.join(),
    last: last instanceof Error ? last.name : 'ok',
  })
)
client.end()
o.close()
fs.signal('SIGKILL')
process.exit(0)
