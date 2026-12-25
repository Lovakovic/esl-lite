/* Which log level is set again after a reconnection, and which one did the
 * server have before?   node check/log-again.mjs <esl-lite.mjs> <port> */
import { createServer } from 'node:net'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, port] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const q = () => {}
const logger = {
  trace: q,
  debug: q,
  info: q,
  warn: q,
  error: q,
  child: () => logger,
}
let p = Number(port)
const run = async (first, second, how) => {
  const here = ++p
  let has = 'none' /* the level which the server has on this connection */
  let got = []
  let s
  let mode = 'answer'
  const held = []
  const server = createServer((x) => {
    s = x
    has = 'none'
    got = []
    x.on('error', q)
    x.write('Content-Type: auth/request\n\n')
    const say = (t) =>
      x.write(`Content-Type: command/reply\nReply-Text: ${t}\n\n`)
    x.on('data', (d) => {
      for (const c of d.toString().split('\n\n')) {
        if (!c.trim()) continue
        const isLog = /^(no)?log/.test(c)
        const carryOut = () => {
          if (isLog) {
            has = c === 'nolog' ? 'none' : c
          }
          say('+OK')
        }
        if (isLog) got.push(c)
        if (isLog && mode === 'refuse') say('-ERR no')
        else if (isLog && mode === 'hold') held.push(carryOut)
        else if (isLog && mode === 'done, no reply')
          has = c === 'nolog' ? 'none' : c
        else carryOut()
      }
    })
  })
  const open = () => new Promise((r) => server.listen(here, '127.0.0.1', r))
  await open()
  const client = new FreeSwitchClient({
    port: here,
    logger,
    ...(how.includes('replyTimeout') ? { replyTimeout: 600 } : {}),
  })
  await sleep(250)
  const give = (c, ...a) =>
    c === 'nolog' ? client.nolog(...a) : client.log(Number(c.slice(4)), ...a)
  if (first) await give(first, 1000)
  const drop = how.includes('drop') ? [{ dropOnTimeout: true }] : []
  if (how.startsWith('no connection')) {
    server.close()
    s.destroy()
    await sleep(100)
  }
  if (how.startsWith('refused')) mode = 'refuse'
  if (how.startsWith('late') || how.startsWith('not carried out')) mode = 'hold'
  if (how.startsWith('carried out, no reply')) mode = 'done, no reply'
  const told = give(second, 300, ...drop)
  if (how.includes('cut before the timeout')) {
    await sleep(100)
    mode = 'answer'
    s.destroy()
  }
  const r = await told
  if (how.startsWith('late')) {
    mode = 'answer'
    await sleep(200)
    held.forEach((f) => f())
    await sleep(100)
  }
  if (how.includes('replyTimeout')) {
    mode = 'answer'
    await sleep(1200)
  }
  mode = 'answer'
  const before = has
  if (how.startsWith('no connection')) {
    await open()
    await sleep(1500)
  } else {
    s.destroy()
    await sleep(900)
  }
  const say = (x) =>
    x instanceof Error ? x.name.replace(/FreeSwitch|Error/g, '') : 'ok'
  console.log(
    `${first ?? '-'}, ${second}: ${how}`.padEnd(66),
    `told ${say(r)}`.padEnd(19),
    `had ${before}`.padEnd(11),
    `now ${has}`.padEnd(11),
    `sent again: ${got.join() || '-'}`
  )
  client.end()
  s.destroy()
  server.close(q)
}
const hows = [
  'accepted',
  'refused',
  'late',
  'late, drop',
  'no connection, then back',
  'no connection, then back, drop',
  'cut before the timeout',
  'cut before the timeout, drop',
  'not carried out, cut after the timeout',
  'not carried out, cut after the timeout, drop',
  'carried out, no reply, cut',
  'carried out, no reply, cut, drop',
  'not carried out, replyTimeout',
]
await Promise.all(
  [
    ['log 7', 'nolog'],
    ['log 7', 'log 1'],
    [undefined, 'log 7'],
  ].flatMap(([a, b]) => hows.map((h) => run(a, b, h)))
)
process.exit(0)
