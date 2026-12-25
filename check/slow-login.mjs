/* A server which needs longer than 30 s for `auth/request`, each time.
 *   node check/slow-login.mjs <esl-lite.mjs> <port> [seconds] */
import { createServer } from 'node:net'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, port, seconds = '35'] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
let accepted = 0
createServer((s) => {
  accepted++
  s.on('error', () => {})
  setTimeout(
    () => s.writable && s.write('Content-Type: auth/request\n\n'),
    Number(seconds) * 1000
  )
  s.on('data', (d) => {
    for (const c of d.toString().split('\n\n'))
      if (c.trim()) s.write('Content-Type: command/reply\nReply-Text: +OK\n\n')
  })
}).listen(Number(port), '127.0.0.1')
const q = () => {}
const logger = {
  trace: q,
  debug: q,
  info: q,
  warn: q,
  error: q,
  child: () => logger,
}
const client = new FreeSwitchClient({ port: Number(port), logger })
const r = await client.hangup_uuid('a', 'X', 100_000)
console.log(
  JSON.stringify({
    told: r instanceof Error ? r.name : 'ok',
    connections: accepted,
  })
)
process.exit(0)
