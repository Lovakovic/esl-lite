/* One cell of the matrix, on one build. Prints one line of JSON.
 *   node check/case.mjs <esl-lite.mjs> <state> <event> <kind> <timeout ms>
 * state: disconnected | sent | unflushed | accepted (kind bgapi/command: the
 *        command was replied to, its outcome is awaited)
 *        `sent` issues three commands: A is sent, B and C are queued behind it.
 * event: limit | cut0 | cut3 | cut8 | notice0 | notice3 | refused | end | stall<seconds> | none
 * kind:  hangup | bgapi | command
 * Each command has a name; the server reports each time it carries one out. */
import { fork } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const [build, state, event, kind, timeoutText] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const timeout = Number(timeoutText)
const quiet = () => {}
const errors = []
const logger = {
  trace: quiet,
  debug: quiet,
  info: quiet,
  warn: quiet,
  error: (o, m) => errors.push(m),
  child: () => logger,
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const port = Number(process.env.PORT ?? 20000 + (process.pid % 40000))
const t0 = Date.now()
const log = []
const waiters = []
/* accepted: the outcome must still be pending when the event strikes */
const jobDelay = state === 'accepted' ? 1500 : 200
const server = fork(fileURLToPath(new URL('server.mjs', import.meta.url)), [
  port,
  jobDelay,
])
server.on('message', (m) => {
  log.push(m)
  for (const w of [...waiters])
    if (w.test(m)) {
      waiters.splice(waiters.indexOf(w), 1)
      w.done(m)
    }
})
const seen = (test, ms = 20_000) =>
  new Promise((done, fail) => {
    const old = log.find(test)
    if (old) return done(old)
    waiters.push({ test, done })
    setTimeout(() => fail(new Error(`not seen ${test}`)), ms).unref()
  })
await seen((m) => m.ready)
server.send({ listen: true })
await seen((m) => m.listening)

/* DROP=1: every command with `dropOnTimeout`; CLIENT: more options, as JSON */
const drop = process.env.DROP ? [{ dropOnTimeout: true }] : []
const client = new FreeSwitchClient({
  port,
  logger,
  ...JSON.parse(process.env.CLIENT ?? '{}'),
})
let events = 0
client.on('CHANNEL_CREATE', () => events++)
const told = {}
const issue = (name, big = false) => {
  const started = Date.now()
  const arg = big ? `${name} ${'x'.repeat(12_000_000)}` : name
  const p =
    kind === 'hangup'
      ? client.hangup_uuid(name, 'NORMAL_CLEARING', timeout, ...drop)
      : kind === 'bgapi'
        ? client.bgapi(arg, timeout, ...drop)
        : client.command_uuid(name, 'playback', big ? arg : 'x', timeout, ...drop)
  told[name] = null
  void p.then((r) => {
    let ok = r instanceof Error ? r.name.replace(/FreeSwitch|Error/g, '') : 'ok'
    if (ok === 'ok' && kind === 'bgapi' && !r.body.response.includes(name))
      ok = 'WRONG'
    if (ok === 'ok' && kind === 'command' && r.body.uniqueID !== name)
      ok = 'WRONG'
    told[name] = { says: ok, after: Date.now() - started, at: Date.now() }
  })
}

await seen((m) => m.login === 1)
await sleep(1500) /* a lasting connection */
const names =
  state === 'unflushed' || state === 'accepted' ? ['A'] : ['A', 'B', 'C']
const seconds = Number(/\d+$/.exec(event)?.[0] ?? 0)
const kindOf = event.replace(/\d+$/, '')
let over /* the event is over, the server is well again */

if (state === 'disconnected') {
  server.send({ unlisten: true })
  server.send({ cut: 'rst' })
  await sleep(600)
  names.forEach((n) => issue(n))
  const back = async () => {
    server.send({ listen: true })
    await sleep(0)
  }
  switch (kindOf) {
    case 'limit':
      server.send({ mute: true })
      await sleep(500)
      await back()
      await sleep(45_000)
      break
    case 'none':
      await sleep(500)
      await back()
      break
    case 'cut':
      await sleep(seconds * 1000)
      await back()
      break
    case 'notice': {
      /* back, but closes the first connection as soon as it is accepted */
      await sleep(500)
      await back()
      const n = log.filter((m) => m.accepted).length
      await seen((m) => m.accepted === n + 1)
      server.send({ cut: 'notice' })
      await sleep(seconds * 1000)
      break
    }
    case 'refused':
      server.send({ refuse: 2 })
      await sleep(500)
      await back()
      break
    case 'end':
      client.end()
      await sleep(500)
      await back()
      break
    case 'stall':
      await back()
      process.kill(server.pid, 'SIGSTOP')
      await sleep(seconds * 1000)
      process.kill(server.pid, 'SIGCONT')
  }
} else {
  if (kindOf === 'stall') {
    if (state === 'accepted') {
      issue('A')
      await seen((m) => m.run === 'A')
      await sleep(200)
    }
    process.kill(server.pid, 'SIGSTOP')
    await sleep(100)
    if (state !== 'accepted')
      names.forEach((n) => issue(n, state === 'unflushed'))
    await sleep(seconds * 1000)
    process.kill(server.pid, 'SIGCONT')
  } else {
    if (state === 'unflushed') server.send({ pause: true })
    else if (state !== 'accepted') server.send({ mute: true })
    await sleep(100)
    names.forEach((n) => issue(n, state === 'unflushed'))
    if (state !== 'unflushed') await seen((m) => m.run === 'A')
    await sleep(200)
    switch (kindOf) {
      case 'limit':
        await sleep(45_000)
        break
      case 'none':
        break
      case 'end':
        client.end()
        break
      case 'refused':
        server.send({ refuse: 2 })
      // falls through
      case 'cut':
      case 'notice':
        if (seconds > 0) server.send({ unlisten: true })
        server.send({ mute: false })
        server.send({ cut: kindOf === 'notice' ? 'notice' : 'rst' })
        if (state === 'unflushed') server.send({ pause: false })
        await sleep(seconds * 1000)
        if (seconds > 0) server.send({ listen: true })
    }
  }
}
server.send({ mute: false })
if (state === 'unflushed') server.send({ pause: false })
over = Date.now()
const limit = Date.now() + timeout + 5000
while (Object.values(told).includes(null) && Date.now() < limit)
  await sleep(100)
await sleep(6000)
/* Whatever still lingers somewhere is carried out on the next connection */
const beforeLast = log.length
server.send({ cut: 'fin' })
await sleep(3000)
const after = log.slice(beforeLast)
const result = {}
const base = Math.min(
  ...Object.values(told).map((t) => (t ? t.at - t.after : Infinity))
)
for (const n of names) {
  const runs = log.filter((m) => m.run === n || m.run?.startsWith(`${n} x`))
  result[n] = {
    runs: runs.length,
    late: runs.filter((m) => told[n] && m.at > told[n].at + 20).length,
    lingering: after.filter((m) => m.run === n).length,
    runAt: runs.map((m) => ((m.at - base) / 1000).toFixed(1)).join('+'),
    says: told[n]?.says ?? 'NOTHING',
    after: told[n] ? Number((told[n].after / 1000).toFixed(1)) : null,
  }
}
console.log(
  JSON.stringify({
    state,
    event,
    kind,
    timeout,
    result,
    order: log
      .filter((m) => m.run && m.at)
      .map((m) => m.run.slice(0, 1))
      .join(''),
    accepted: log.filter((m) => m.accepted).length,
    logins: log.filter((m) => m.login).length,
  })
)
client.end()
server.kill('SIGKILL')
process.exit(0)
