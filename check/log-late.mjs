/* `log` and `nolog` which time out but are carried out later: what is the level
 * on the next connection?   node check/log-late.mjs <esl-lite.mjs> <port>
 * A real FreeSwitch, stopped while the command is on its way. */
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { FreeSwitch, Observer, sleep } from './fs.mjs'
const [build, port] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const q = () => {}
const logger = {
  trace: q,
  debug: q,
  info: q,
  warn: q,
  error: q,
  child: () => logger,
}
const fs = new FreeSwitch(Number(port))
fs.start()
const o = new Observer(Number(port), q)
await o.up()
const noise = setInterval(() => o.send('bgapi log err check'), 100)
const said = (r) =>
  r instanceof Error ? r.name.replace(/FreeSwitch|Error/g, '') : 'ok'
/* the lines which arrive in one second */
const flows = async (c) => {
  let n = 0
  const f = () => n++
  c.logs.on('log', f)
  await sleep(1000)
  c.logs.removeListener('log', f)
  return n > 0 ? 'logs' : 'silent'
}
const late = async (send) => {
  fs.signal('SIGSTOP')
  const p = send()
  await sleep(1500)
  fs.signal('SIGCONT')
  const r = said(await p)
  await sleep(300)
  return r
}
const cut = async (c) => {
  const n = c.stats.authRequest
  o.send('bgapi reload mod_event_socket')
  for (let i = 0; i < 200 && c.stats.authRequest === n; i++) await sleep(20)
  await o.up()
  await sleep(800)
  return c.stats.authRequest > n
}
for (const what of ['log', 'nolog', 'log 7, then log 1 late']) {
  const c = new FreeSwitchClient({ port: Number(port), logger })
  await c.bgapi('status', 5000)
  const out = [what]
  if (what !== 'log')
    out.push(`log 7: ${said(await c.log(7, 1000))}`, `then ${await flows(c)}`)
  out.push(
    `late command: ${await late(() => (what === 'log' ? c.log(7, 500) : what === 'nolog' ? c.nolog(500) : c.log(1, 500)))}`
  )
  out.push(
    `then ${await flows(c)}`,
    `reconnected ${await cut(c)}`,
    `then ${await flows(c)}`
  )
  console.log(out.join(' | '))
  c.end()
}
clearInterval(noise)
fs.signal('SIGKILL')
process.exit(0)
