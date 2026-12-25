/* `onceAsync(event, { rejectOnEnd: true })`: what the caller is told, and what
 * happens to a caller who forgets the `catch`.
 *   node check/reject.mjs <esl-lite.mjs> <port> */
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, port, on, when] = process.argv.slice(2)
if (on == null) {
  let p = Number(port)
  for (const o of ['client', 'custom', 'logs'])
    for (const w of [
      'end',
      'called after end',
      'event first',
      'event first, no catch',
      'end, no catch',
      'removed, then end',
      'two waiting, one event',
      'cut and back, event, end',
      'false',
    ]) {
      const r = spawnSync(
        process.execPath,
        [fileURLToPath(import.meta.url), build, String(++p), o, w],
        { encoding: 'utf8', timeout: 20_000 }
      )
      console.log(
        `${o} | ${w}`.padEnd(38),
        `exit ${r.status}`,
        r.stdout.trim().replaceAll('\n', '; ')
      )
    }
} else {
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
  let s
  const server = createServer((x) => {
    s = x
    x.on('error', q)
    x.write('Content-Type: auth/request\n\n')
    x.on('data', (d) => {
      for (const c of d.toString().split('\n\n'))
        if (c.trim())
          x.write('Content-Type: command/reply\nReply-Text: +OK\n\n')
    })
  })
  await new Promise((r) => server.listen(Number(port), '127.0.0.1', r))
  const client = new FreeSwitchClient({ port: Number(port), logger })
  await sleep(250)
  const wait = (o = { rejectOnEnd: when !== 'false' }) =>
    on === 'client'
      ? client.onceAsync('CHANNEL_CREATE', o)
      : on === 'custom'
        ? client.custom.onceAsync('check::one', o)
        : client.logs.onceAsync('log', o)
  const event = () => {
    const b =
      on === 'logs'
        ? 'text\n'
        : JSON.stringify(
            on === 'client'
              ? { 'Event-Name': 'CHANNEL_CREATE' }
              : { 'Event-Name': 'CUSTOM', 'Event-Subclass': 'check::one' }
          )
    s.write(
      on === 'logs'
        ? `Content-Type: log/data\nContent-Length: ${b.length}\nLog-Level: 7\nText-Channel: 0\n\n${b}`
        : `Content-Length: ${b.length}\nContent-Type: text/event-json\n\n${b}`
    )
  }
  let settled = 0
  const told = (p) =>
    p.then(
      (a) => console.log(`event (${a.length} argument)`, ++settled),
      (e) => console.log('rejected', e.name, ++settled)
    )
  if (when === 'called after end') {
    client.end()
    await sleep(100)
    told(wait())
  } else if (when.endsWith('no catch'))
    void wait().then(() => console.log('event'))
  else told(wait())
  if (when === 'two waiting, one event') {
    event()
    await sleep(150)
    told(wait())
  }
  if (when === 'removed, then end')
    (on === 'client' ? client : client[on]).removeAllListeners?.()
  await sleep(150)
  if (when.startsWith('event first')) {
    event()
    await sleep(200)
  }
  if (when.startsWith('cut')) {
    s.destroy()
    await sleep(1200)
    event()
    await sleep(200)
  }
  client.end()
  await sleep(400)
  if (!settled && !when.endsWith('no catch')) console.log('pending')
  console.log('process still there')
  process.exit(0)
}
