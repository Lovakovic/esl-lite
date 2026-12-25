/* The options of the client and of a command, one short probe each.
 *   node check/options.mjs <esl-lite.mjs> <first port> */
import { createServer } from 'node:net'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, first] = process.argv.slice(2)
let port = Number(first)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const q = () => {}
const names = (p) =>
  p.then(
    (r) =>
      r instanceof Error ? r.name.replace(/FreeSwitch|Error/g, '') : 'ok',
    (e) => `rejected ${e.name}`
  )
const start = async (
  options,
  { onCommand = () => false, listen = true } = {}
) => {
  const lines = []
  const conns = []
  const server = createServer((s) => {
    conns.push(s)
    s.on('error', q)
    let text = ''
    s.write('Content-Type: auth/request\n\n')
    s.on('data', (d) => {
      text += d
      for (let i; (i = text.indexOf('\n\n')) >= 0;) {
        const line = text.slice(0, i).split('\n')[0]
        text = text.slice(i + 2)
        if (/^(sendmsg|bgapi)/.test(line)) lines.push(line)
        if (!onCommand(line, s, conns.length))
          s.write('Content-Type: command/reply\nReply-Text: +OK\n\n')
      }
    })
  })
  const here = ++port
  const open = () => new Promise((r) => server.listen(here, '127.0.0.1', r))
  if (listen) await open()
  const errors = []
  const logger = {
    trace: q,
    debug: q,
    info: q,
    warn: q,
    error: (o, m) => errors.push(m),
    child: () => logger,
  }
  const warnings = []
  const onWarning = (w) => warnings.push(w.name)
  process.on('warning', onWarning)
  const client = new FreeSwitchClient({ port: here, logger, ...options })
  return {
    client,
    lines,
    conns,
    errors,
    warnings,
    open,
    port: here,
    done: async () => {
      client.end()
      conns.forEach((c) => c.destroy())
      server.close()
      await sleep(20)
      process.off('warning', onWarning)
    },
  }
}
const out = (k, v) =>
  console.log(k.padEnd(46), typeof v === 'string' ? v : JSON.stringify(v))

/* replyTimeout: `lost` is never answered, on the first connection only */
const reply = async (value) => {
  const x = await start(
    { replyTimeout: value },
    { onCommand: (l, s, n) => l === 'sendmsg lost' && n === 1 }
  )
  await sleep(300)
  const t = Date.now()
  let after
  const a = names(x.client.hangup_uuid('lost', 'X', 6000)).then((r) => {
    after = Date.now() - t
    return r
  })
  const b = names(x.client.hangup_uuid('next', 'X', 6000))
  await sleep(3000)
  const connections = x.conns.length
  const sent = [...x.lines]
  x.conns[0].destroy()
  const told = [await a, await b]
  out(
    `replyTimeout ${value}`,
    `after 3 s: connections ${connections}, sent ${sent.join()}; told ${told} (first after ${after} ms); in the end ${x.lines.map((l) => l.slice(8)).join()}; ${[...new Set(x.warnings)]} ${[...new Set(x.errors)]}`
  )
  await x.done()
}
await Promise.all(
  [
    undefined,
    0,
    Infinity,
    -1,
    NaN,
    2 ** 31,
    2 ** 32 + 5,
    1e300,
    1000,
    100,
    1,
    0.5,
  ].map(reply)
)

/* A healthy server, a short replyTimeout: is it left alone? */
for (const value of [1, 5, 50]) {
  const x = await start({ replyTimeout: value })
  await sleep(500)
  const told = {}
  for (let i = 0; i < 200; i++) {
    const r = await names(x.client.hangup_uuid(`${i}`, 'X', 2000))
    told[r] = (told[r] ?? 0) + 1
  }
  out(`replyTimeout ${value}, healthy server`, {
    connections: x.conns.length,
    told,
  })
  await x.done()
}

/* keepAliveDelay, as the system sees it */
for (const value of [
  undefined,
  0,
  500,
  1000,
  60_000,
  300_000,
  32_767_000,
  32_768_000,
  86_400_000,
  2 ** 31,
  2 ** 32 * 1000 + 60_000,
  1e300,
  Infinity,
  -1,
  -60_000,
  NaN,
]) {
  let text
  try {
    const x = await start({ keepAliveDelay: value })
    await sleep(400)
    const hex = x.port.toString(16).toUpperCase().padStart(4, '0')
    const line = readFileSync('/proc/net/tcp', 'utf8')
      .split('\n')
      .find(
        (l) =>
          l.trim().split(/\s+/)[2]?.endsWith(`:${hex}`) &&
          l.trim().split(/\s+/)[3] === '01'
      )
    const [kind, when] = line?.trim().split(/\s+/)[5].split(':') ?? []
    text = `${kind === '02' ? `first probe in ${Math.round(parseInt(when, 16) / 100)} s` : `no keepalive (${kind})`}, connections ${x.conns.length}, command ${await names(x.client.hangup_uuid('a', 'X', 1000))} ${x.errors}`
    await x.done()
  } catch (e) {
    text = `threw ${e.message}`
  }
  out(`keepAliveDelay ${value}`, text)
}

/* dropOnTimeout: does the queue get shorter? */
for (const drop of [false, true]) {
  const x = await start({}, { listen: false })
  const size = () => x.client.queue.size
  const told = []
  for (let i = 0; i < 5000; i++)
    void names(
      x.client.hangup_uuid(`d${i}`, 'X', 300, { dropOnTimeout: drop })
    ).then((r) => told.push(r))
  for (let i = 0; i < 5; i++)
    void names(x.client.hangup_uuid(`keep${i}`, 'X', 20_000)).then((r) =>
      told.push(r)
    )
  const full = size()
  const t = performance.now()
  await sleep(600)
  const later = size()
  await x.open()
  await sleep(1800)
  out(`5000 commands, dropOnTimeout ${drop}, 5 which wait`, {
    queued: full,
    afterTimeout: later,
    sent: x.lines.length,
    kept: x.lines.filter((l) => l.includes('keep')).join(),
    ok: told.filter((r) => r === 'ok').length,
    queueInTheEnd: size(),
  })
  await x.done()
}
/* dropped and kept ones in turns: the order of those which are left */
{
  const x = await start({}, { listen: false })
  for (let i = 0; i < 20; i++)
    void x.client.hangup_uuid(
      `${i}`,
      'X',
      300,
      i % 3 ? { dropOnTimeout: true } : undefined
    )
  await sleep(500)
  const size = x.client.queue.size
  await x.open()
  await sleep(1500)
  out('20 commands, two out of three to be dropped', {
    afterTimeout: size,
    sent: x.lines.map((l) => l.slice(8)).join(),
  })
  await x.done()
}
/* every method takes it */
{
  const x = await start({}, { listen: false })
  const c = x.client
  const o = { dropOnTimeout: true }
  const all = [
    c.bgapi('a', 200, o),
    c.log(7, 200, o),
    c.nolog(200, o),
    c.sendevent('CUSTOM', {}, 200, o),
    c.sendeventWithBody('CUSTOM', {}, 'text/plain', Buffer.from('x'), 200, o),
    c.execute_uuid('u', 'playback', 'x', {}, 200, o),
    c.command_uuid('u', 'playback', 'x', 200, o),
    c.hangup_uuid('u', 'X', 200, o),
    c.unicast_uuid(
      'u',
      {
        'local-ip': '1',
        'local-port': 1,
        'remote-ip': '1',
        'remote-port': 1,
        transport: 'udp',
      },
      200,
      o
    ),
  ].map(names)
  const told = await Promise.all(all)
  await sleep(50)
  const size = c.queue.size
  await x.open()
  await sleep(1500)
  out('all nine methods with dropOnTimeout', {
    told: [...new Set(told)].join(),
    left: size,
    sent: x.lines.length,
  })
  await x.done()
}
process.exit(0)
