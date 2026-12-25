/* How often does the client log in over a stall of the server?
 *   node check/stall.mjs <esl-lite.mjs> <port> <stall ms> <margin ms>
 * With BUSY=1 a command is sent each 200 ms before, during and after the stall,
 * and only the numbers of connections and logins are printed.
 * The server is stopped (SIGSTOP), a command is sent `margin` later. The client
 * gives up 30 s after the command, and again 30 s after that. */
import { fork } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, port, stall, margin] = process.argv.slice(2)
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
const server = fork(fileURLToPath(new URL('server.mjs', import.meta.url)), [
  port,
  '100',
])
const log = []
server.on('message', (m) => log.push(m))
const seen = async (test) => {
  while (!log.some(test)) await sleep(5)
}
await seen((m) => m.ready)
server.send({ listen: true })
await seen((m) => m.listening)
const client = new FreeSwitchClient({ port: Number(port), logger })
await client.bgapi('before', 60_000)
await sleep(1200)
const busy = process.env.BUSY
  ? setInterval(() => void client.bgapi('busy', 5_000), 200)
  : undefined
if (busy) await sleep(Math.random() * 1000)
const t = Date.now()
process.kill(server.pid, 'SIGSTOP')
await sleep(Number(margin))
const told = {}
for (const n of ['A', 'B', 'C'])
  void client
    .bgapi(n, 200_000)
    .then((r) => (told[n] = r instanceof Error ? r.name : 'ok'))
await sleep(Math.max(0, t + Number(stall) - Date.now()))
process.kill(server.pid, 'SIGCONT')
while (Object.keys(told).length < 3) await sleep(20)
await sleep(2000)
clearInterval(busy)
/* is the connection the client is left with a sound one? */
const last = await client.bgapi('last', 20_000)
console.log(
  JSON.stringify(
    busy
      ? {
          accepted: log.filter((m) => m.accepted).length,
          logins: log.filter((m) => m.login).length,
          asked: Number(client.stats.authRequest),
          last: last instanceof Error ? last.name : 'ok',
        }
      : {
          stall: Number(stall),
          margin: Number(margin),
          accepted: log.filter((m) => m.accepted).length,
          logins: log.filter((m) => m.login).length,
          asked: Number(client.stats.authRequest),
          runs: log
            .filter((m) => m.run && /^[ABC]$/.test(m.run))
            .map((m) => m.run)
            .join(''),
          told: ['A', 'B', 'C']
            .map((n) => told[n].replace(/FreeSwitch|Error/g, ''))
            .join(),
          last: last instanceof Error ? last.name : 'ok',
        }
  )
)
client.end()
server.kill('SIGKILL')
process.exit(0)
