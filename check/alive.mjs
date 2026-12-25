/* `keepAliveDelay`: an idle connection which stops working; when is it given up,
 * and does it survive a shorter interruption?   Needs root (iptables).
 *   node check/alive.mjs <esl-lite.mjs> <port> <delay ms> <lasts s> */
import { createServer } from 'node:net'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, port, delay, lasts] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const net = (how) => {
  for (const side of ['--dport', '--sport'])
    execFileSync('iptables', [
      '-w',
      how,
      'INPUT',
      '-d',
      '127.0.0.2',
      '-p',
      'tcp',
      side,
      port,
      '-j',
      'DROP',
    ])
}
const net2 = (how) =>
  execFileSync('iptables', [
    '-w',
    how,
    'INPUT',
    '-s',
    '127.0.0.2',
    '-p',
    'tcp',
    '--sport',
    port,
    '-j',
    'DROP',
  ])
const conns = []
createServer((s) => {
  conns.push(s)
  s.on('error', () => {})
  s.write('Content-Type: auth/request\n\n')
  s.on('data', (d) => {
    for (const c of d.toString().split('\n\n'))
      if (c.trim()) s.write('Content-Type: command/reply\nReply-Text: +OK\n\n')
  })
}).listen(Number(port), '127.0.0.2')
const q = () => {}
let cutAt,
  gaveUp = 'never'
const see = () => {
  if (cutAt != null && gaveUp === 'never')
    gaveUp = `${((Date.now() - cutAt) / 1000).toFixed(0)} s after the cut`
}
const logger = {
  trace: q,
  debug: q,
  info: q,
  warn: q,
  error: see,
  child: () => logger,
}
const client = new FreeSwitchClient({
  host: '127.0.0.2',
  port: Number(port),
  logger,
  keepAliveDelay: Number(delay),
})
await sleep(500)
net('-A')
net2('-A')
cutAt = Date.now()
await sleep(Number(lasts) * 1000)
net('-D')
net2('-D')
await sleep(3000)
console.log(JSON.stringify({ delay, lasts, gaveUp, connections: conns.length }))
client.end()
process.exit(0)
