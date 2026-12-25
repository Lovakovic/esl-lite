/* A disconnect notice, and the server closes the connection only later.
 *   node check/notice.mjs <esl-lite.mjs> <port> <after|before|answered> [s until closed]
 * after: the command is given after the notice; before: on its way already;
 * answered: as before, and its reply still comes, then another is lost.
 * CLIENT: more options, as JSON */
import { createServer } from 'node:net'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, port, when, seconds = '45'] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sent = []
const conns = []
const started = Date.now()
const reply = (s) => s.write('Content-Type: command/reply\nReply-Text: +OK\n\n')
let silent = false
createServer((s) => {
  const rank = conns.push(s)
  s.on('error', () => {})
  s.write('Content-Type: auth/request\n\n')
  s.on('data', (d) => {
    for (const c of d.toString().split('\n\n')) {
      if (!c.trim()) continue
      const name = /^sendmsg (\w+)/.exec(c)?.[1]
      if (name) sent.push(`${name}#${rank}`)
      if (!(rank === 1 && silent)) reply(s)
    }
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
const client = new FreeSwitchClient({
  port: Number(port),
  logger,
  ...JSON.parse(process.env.CLIENT ?? '{}'),
})
await sleep(300)
silent = true
const told = {}
const give = (name) =>
  client.hangup_uuid(name, 'X', 100_000).then((r) => {
    told[name] =
      `${r instanceof Error ? r.name.replace(/FreeSwitch|Error/g, '') : 'ok'}@${Math.round((Date.now() - started) / 1000)}`
  })
const all = []
if (when !== 'after') all.push(give('A'))
await sleep(200)
const text = 'Disconnected, goodbye.\n'
conns[0].write(
  `Content-Type: text/disconnect-notice\nContent-Length: ${text.length}\n\n${text}`
)
await sleep(200)
if (when === 'answered') reply(conns[0])
if (when !== 'before') all.push(give('B'))
all.push(give('C'))
setTimeout(() => conns[0].destroy(), Number(seconds) * 1000)
await Promise.all(all)
console.log(
  JSON.stringify({
    when,
    told,
    sent: sent.join(' '),
    connections: conns.length,
  })
)
process.exit(0)
