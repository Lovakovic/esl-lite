/* What becomes of a pending `onceAsync` when the client ends, and of the
 * process around it.
 *   node check/once.mjs <esl-lite.mjs> <port>            all of them
 *   node check/once.mjs <esl-lite.mjs> <port> <on> <how> <end>   one of them */
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, port, on, how, end] = process.argv.slice(2)
const ons = ['client', 'custom', 'logs']
const hows = ['then', 'async function', 'nobody', 'then+catch', 'Promise.race']
const ends = ['end()', 'end() twice', 'before end(), called after']
if (on == null) {
  let p = Number(port)
  const run = (...a) => {
    const r = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), build, String(++p), ...a],
      { encoding: 'utf8', timeout: 20_000 }
    )
    const error = /\n(\w*Error[^\n]*)|^\s+name: '(\w+)'/m.exec(r.stderr)
    console.log(
      a.join(' | ').padEnd(60),
      `exit code ${r.status}`.padEnd(13),
      r.stdout.trim().replaceAll('\n', '; '),
      r.status
        ? `${(error?.[1] ?? error?.[2] ?? r.stderr.slice(0, 200)).trim()}`
        : ''
    )
  }
  for (const o of ons) for (const h of hows) run(o, h, 'end()')
  for (const e of ends.slice(1)) run('client', 'then', e)
  for (const e of ['refused', 'rude', 'gone', 'cut']) run('client', 'then', e)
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
  const conns = []
  const server = createServer((s) => {
    conns.push(s)
    s.on('error', q)
    if (end === 'rude')
      return s.end(
        'Content-Type: text/rude-rejection\nContent-Length: 24\n\nAccess Denied, go away.\n'
      )
    s.write('Content-Type: auth/request\n\n')
    s.on('data', (d) => {
      for (const c of d
        .toString()
        .split('\n\n')
        .filter((x) => x.trim())) {
        const no = end === 'refused' && c.startsWith('auth')
        s.write(
          `Content-Type: command/reply\nReply-Text: ${no ? '-ERR invalid' : '+OK'}\n\n`
        )
        if (no) s.end()
      }
    })
  })
  await new Promise((r) => server.listen(Number(port), '127.0.0.1', r))
  const client = new FreeSwitchClient({ port: Number(port), logger })
  await sleep(200)
  const wait = () =>
    on === 'client'
      ? client.onceAsync('CHANNEL_CREATE')
      : on === 'custom'
        ? client.custom.onceAsync('check::one')
        : client.logs.onceAsync('log')
  const use = () => {
    if (how === 'then') void wait().then(() => console.log('event'))
    if (how === 'async function')
      void (async () => {
        await wait()
        console.log('event')
      })()
    if (how === 'nobody') void wait()
    if (how === 'then+catch')
      void wait()
        .then(() => console.log('event'))
        .catch((e) => console.log('caught', e.name))
    if (how === 'Promise.race')
      void Promise.race([wait(), sleep(100)]).then(() =>
        console.log('race is over')
      )
  }
  if (end !== ends[2]) use()
  await sleep(300)
  if (end.startsWith('end()') || end === ends[2]) client.end()
  if (end === 'end() twice') client.end()
  if (end === ends[2]) use()
  if (end === 'gone') {
    conns.forEach((s) => s.destroy())
    server.close()
  }
  if (end === 'cut') conns.forEach((s) => s.resetAndDestroy())
  await sleep(2500)
  console.log('process still there')
  process.exit(0)
}
