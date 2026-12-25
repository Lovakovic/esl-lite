/* After how many seconds without traffic is the first probe sent?
 *   node check/keepalive.mjs <esl-lite.mjs> <port>   (reads /proc/net/tcp) */
import { createServer } from 'node:net'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, port] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const server = createServer((s) => {
  s.on('error', () => {})
  s.on('data', () => {})
  s.write('Content-Type: auth/request\n\n')
})
await new Promise((r) => server.listen(Number(port), '127.0.0.1', r))
const q = () => {}
const logger = {
  trace: q,
  debug: q,
  info: q,
  warn: q,
  error: q,
  child: () => logger,
}
new FreeSwitchClient({ port: Number(port), logger })
await new Promise((r) => setTimeout(r, 1000))
const hex = Number(port).toString(16).toUpperCase().padStart(4, '0')
const line = readFileSync('/proc/net/tcp', 'utf8')
  .split('\n')
  .find((l) => l.trim().split(/\s+/)[2]?.endsWith(`:${hex}`))
const [kind, when] = line.trim().split(/\s+/)[5].split(':')
console.log(
  JSON.stringify({
    timer: kind === '02' ? 'keepalive' : kind,
    seconds: Math.round(parseInt(when, 16) / 100),
  })
)
process.exit(0)
