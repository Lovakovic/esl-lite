/* An idle connection (no HEARTBEAT), and a network failure of 25 s while the
 * keepalive probes are sent. Lasts six minutes. Needs root (iptables).
 *   node check/idle.mjs <esl-lite.mjs> <port> [cut starts at s] [cut lasts s] */
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, port, from = '295', lasts = '25'] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const conns = []
const server = createServer((s) => {
  conns.push(s)
  s.on('error', () => {})
  s.write('Content-Type: auth/request\n\n')
  s.on('data', (d) => {
    for (const c of d.toString().split('\n\n'))
      if (c.trim()) s.write('Content-Type: command/reply\nReply-Text: +OK\n\n')
  })
})
await new Promise((r) => server.listen(Number(port), '127.0.0.2', r))
const errors = []
const q = () => {}
const logger = {
  trace: q,
  debug: q,
  info: q,
  warn: q,
  error: (o, m) => errors.push(`${m} ${o.error?.code ?? o.err?.code ?? ''}`),
  child: () => logger,
}
const client = new FreeSwitchClient({
  host: '127.0.0.2',
  port: Number(port),
  logger,
})
const got = []
client.on('CHANNEL_CREATE', (e) => got.push(e.body.data['N']))
const event = (n) => {
  const b = JSON.stringify({ 'Event-Name': 'CHANNEL_CREATE', N: n })
  for (const s of conns)
    if (s.writable)
      s.write(
        `Content-Length: ${b.length}\nContent-Type: text/event-json\n\n${b}`
      )
}
await sleep(1000)
event('before')
await sleep(Number(from) * 1000)
const rule = (op) => {
  for (const r of [
    ['-d', '127.0.0.2', '-p', 'tcp', '--dport', port],
    ['-s', '127.0.0.2', '-p', 'tcp', '--sport', port],
  ])
    execFileSync('iptables', ['-w', op, 'INPUT', ...r, '-j', 'DROP'])
}
rule('-A')
await sleep((Number(lasts) - 5) * 1000)
event('during')
await sleep(5000)
rule('-D')
await sleep(30_000)
event('after')
await sleep(1000)
console.log(
  JSON.stringify({
    cut: `${from}s..+${lasts}s`,
    received: [...new Set(got)].join(),
    connections: conns.length,
    errors: [...new Set(errors)],
  })
)
process.exit(0)
