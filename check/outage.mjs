/* One outage of a real FreeSwitch, with one build of the client.
 *   node check/outage.mjs <esl-lite.mjs> <case> <mode> <port>
 * case: restart | kill | stop<s> (SIGSTOP) | cut<s> (packets dropped)
 *       dark<s>   killed and started again at once, but out of reach for a while
 *       vanish<s> the same, except that nothing tells the client: power loss
 * mode: busy  (a command each second, during the outage too)
 *       quiet (the client only listens during the outage)
 * Needs root (iptables), and FREESWITCH, the binary.
 * The client under test talks to 127.0.0.2, so that only its packets are
 * dropped; an observer on 127.0.0.1 records what FreeSwitch really sent out.
 * Events are matched by Core-UUID and Event-Sequence. */
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { FreeSwitch, Observer, sleep } from './fs.mjs'

const [build, what, mode, portText] = process.argv.slice(2)
const port = Number(portText)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const seconds = Number(/\d+$/.exec(what)?.[0] ?? 0)
const kindOf = what.replace(/\d+$/, '')

const types = [
  'CHANNEL_CREATE',
  'CHANNEL_ANSWER',
  'CHANNEL_EXECUTE',
  'CHANNEL_PARK',
  'CHANNEL_HANGUP',
  'CHANNEL_HANGUP_COMPLETE',
  'CHANNEL_DESTROY',
  'PLAYBACK_START',
  'PLAYBACK_STOP',
  'CHANNEL_EXECUTE_COMPLETE',
  'BACKGROUND_JOB',
  'HEARTBEAT',
]
const subclasses = ['check::one', 'check::two', 'check::three']
const wanted = new Set([...types, ...subclasses])
const nameOf = (e) => e['Event-Subclass'] ?? e['Event-Name']
const keyOf = (e) => `${e['Core-UUID']}/${e['Event-Sequence']}`

let end /* the last event, sent by us */
const truth = new Map() /* key -> name, at */
const jobs = [] /* marks carried out */
const gone = new Map() /* channel -> when it hung up */
const fs = new FreeSwitch(port)
fs.start()
const observer = new Observer(port, (e) => {
  const name = nameOf(e)
  if (wanted.has(name)) truth.set(keyOf(e), { name, at: Date.now() })
  const arg = e['Job-Command-Arg']
  if (name === 'BACKGROUND_JOB' && arg?.startsWith('err mark-'))
    jobs.push(arg.slice(4))
  if (e.End === 'yes') end = keyOf(e)
  if (name === 'CHANNEL_HANGUP_COMPLETE') gone.set(e['Unique-ID'], Date.now())
})
await observer.up()

const errors = {}
const writes = []
const q = () => {}
const logger = {
  trace: q,
  /* When the client wrote each command, also if it did so again */
  debug: (o, m) => {
    if (m !== 'lite.write completed' || o.request == null) return
    const name = /err (mark-\d+)|^sendmsg (\S+)/.exec(o.request.buf.toString())
    if (name) writes.push({ name: name[1] ?? name[2], at: Date.now() })
  },
  info: q,
  warn: q,
  error: (o, m) => (errors[m] = (errors[m] ?? 0) + 1),
  child: () => logger,
}
const client = new FreeSwitchClient({ host: '127.0.0.2', port, logger })
const received = new Map()
let twice = 0
const listen = (e) => {
  const d = e.body.data
  const key = keyOf(d)
  if (received.has(key)) twice++
  received.set(key, { name: nameOf(d), at: Date.now() })
}
for (const t of types) client.on(t, listen)
for (const s of subclasses) client.custom.on(s, listen)
await client.bgapi('status', 10_000)
/* All of it is subscribed once this comes back */
await sleep(500)

/* Traffic, placed by the observer's connection: a call each 500 ms which plays
 * a tone, parks and hangs up after two seconds; custom events. */
let calls = 0
const traffic = setInterval(() => {
  const uuid = `call-${++calls}`
  observer.send(
    `bgapi originate {origination_uuid=${uuid}}null/x 'playback:tone_stream://%(300\\,0\\,400),park' inline`
  )
  observer.send(`bgapi sched_api +2 none uuid_kill ${uuid}`)
  observer.send(`sendevent CUSTOM\nEvent-Subclass: ${subclasses[calls % 3]}`)
}, 500)

/* What the client asks for */
let n = 0
const commands = []
const ask = (kind, timeout) => {
  const name = `mark-${++n}`
  const c = { name, kind, timeout, at: Date.now() }
  commands.push(c)
  const p =
    kind === 'bgapi'
      ? client.bgapi(`log err ${name}`, timeout)
      : client.hangup_uuid(
          (c.uuid = parked.shift()),
          'NORMAL_CLEARING',
          timeout
        )
  void p.then((r) => {
    c.told = r instanceof Error ? r.name.replace(/FreeSwitch|Error/g, '') : 'ok'
    c.toldAt = Date.now()
  })
}
/* Calls which wait for the client to hang them up */
const parked = []
for (let i = 0; i < 40; i++) {
  parked.push(`parked-${i}`)
  observer.send(`bgapi originate {origination_uuid=parked-${i}}null/x &park`)
}
await sleep(6000)

const rule = (op) => {
  for (const r of [
    ['-d', '127.0.0.2', '-p', 'tcp', '--dport', portText],
    ['-s', '127.0.0.2', '-p', 'tcp', '--sport', portText],
  ])
    execFileSync('iptables', ['-w', op, 'INPUT', ...r, '-j', 'DROP'])
}
let i = 0
const asking =
  mode === 'busy'
    ? setInterval(() => {
        i++
        ask('bgapi', i % 2 ? 5_000 : 200_000)
        if (i % 5 === 0 && parked.length) ask('hangup', 2_000)
      }, 1000)
    : undefined
await sleep(2500)

const began = Date.now()
if (kindOf === 'stop') {
  fs.signal('SIGSTOP')
  await sleep(seconds * 1000)
  fs.signal('SIGCONT')
} else if (kindOf === 'cut') {
  rule('-A')
  await sleep(seconds * 1000)
  rule('-D')
} else if (kindOf === 'dark' || kindOf === 'vanish') {
  if (kindOf === 'vanish') rule('-A')
  fs.signal('SIGKILL')
  await fs.exited
  await sleep(100)
  if (kindOf === 'dark') rule('-A')
  fs.start()
  await sleep(seconds * 1000)
  rule('-D')
} else {
  fs.signal(kindOf === 'kill' ? 'SIGKILL' : 'SIGTERM')
  await fs.exited
  fs.start()
  await observer.up()
}
const over = Date.now()
/* Until the client is well again */
let first
while (Date.now() < over + (kindOf === 'vanish' ? 400_000 : 150_000)) {
  for (const { at } of received.values())
    if (at > over + 5 && !(first < at)) first = at
  if (first) break
  await sleep(20)
}
clearInterval(asking)
await sleep(12_000)
const steady = Date.now()
ask('bgapi', 20_000)
await sleep(12_000)
clearInterval(traffic)
await sleep(3500)
/* The end: whatever is still owed */
for (
  const e = Date.now() + 60_000;
  commands.some((c) => !c.told) && Date.now() < e;
)
  await sleep(100)

/* How the first versions of this script counted: right after the last answer */
const ranFor = (c) =>
  c.kind === 'bgapi'
    ? jobs.filter((j) => j === c.name).length
    : gone.has(c.uuid)
      ? 1
      : 0
const early = commands.filter((c) => ranFor(c) === 0)
const earlyAt = Date.now()
const earlyQueue = client.queue.size
/* The queue is empty once a command given now has its result. Then wait for the
 * observer, and for the client, to get an event which comes after all others. */
const drained = await client.bgapi('status', 120_000)
await sleep(10_000)
observer.send(`sendevent CUSTOM\nEvent-Subclass: ${subclasses[0]}\nEnd: yes`)
for (const e = Date.now() + 120_000; Date.now() < e; await sleep(50))
  if (end && received.has(end)) break
await sleep(500)

const lost = {}
let lostCount = 0
let lostLate = 0
const tail = new Set()
let lastLost = 0
for (const [key, { name, at }] of truth) {
  if (at < began - 5000) continue
  if (at > steady) tail.add(name)
  if (!received.has(key)) {
    lost[name] = (lost[name] ?? 0) + 1
    lostCount++
    lastLost = Math.max(lastLost, at - over)
    if (at > steady) lostLate++
  }
}
const again = new Set(
  [...received.values()].filter((r) => r.at > steady).map((r) => r.name)
)
/* COMMANDS: a file, which gets one line for each command; seconds since the
 * outage began. `ran` is by the log of FreeSwitch, `seen` by the observer. */
const since = (at) => (at == null ? '-' : ((at - began) / 1000).toFixed(1))
if (process.env.COMMANDS)
  for (const c of commands) {
    const id = c.uuid ?? c.name
    const ran = c.uuid
      ? gone.has(c.uuid)
        ? [gone.get(c.uuid)]
        : []
      : (fs.marks().get(c.name) ?? [])
    appendFileSync(
      process.env.COMMANDS,
      `${portText} ${what} ${c.name} ${c.uuid ?? 'bgapi'} timeout ${c.timeout / 1000} given ${since(c.at)} told ${c.told ?? 'NOTHING'} ${since(c.toldAt)} written ${writes.filter((w) => w.name === id).map((w) => since(w.at)) || '-'} ran ${ran.length}x ${ran.map(since) || '-'} seen ${ranFor(c)}x${early.includes(c) ? ` NOT-COUNTED-AT ${since(earlyAt)}` : ''}\n`
    )
  }
const tally = {}
const marks = fs.marks()
/* Commands whose number of runs is not the same for the observer and in the
 * log of FreeSwitch, and those which did not run exactly once, by the log */
let disagree = 0
const notOnce = {}
for (const c of commands) {
  const runs =
    c.kind === 'bgapi'
      ? (marks.get(c.name)?.length ?? 0)
      : gone.has(c.uuid)
        ? 1
        : 0
  if (c.kind === 'bgapi') {
    if (jobs.filter((j) => j === c.name).length !== runs) disagree++
    if (runs !== 1) notOnce[c.name] = `${runs}x ${c.told ?? 'NOTHING'}`
  }
  const k = `${c.kind}/${c.timeout / 1000}s ${c.told ?? 'NOTHING'} run ${runs}`
  tally[k] = (tally[k] ?? 0) + 1
}
console.log(
  JSON.stringify({
    case: what,
    mode,
    sent: [...truth.values()].filter((t) => t.at >= began - 5000).length,
    lost: lostCount,
    lostTypes: lost,
    lastLostAfter: lastLost,
    twice,
    broken: observer.broken,
    flowAfter: first ? first - over : null,
    outage: over - began,
    notAgain: [...wanted].filter((w) => !again.has(w)),
    notSeen: [...wanted].filter((w) => !tail.has(w)),
    lostLate,
    logins: Number(client.stats.authRequest),
    errors,
    tally,
    given: commands.length,
    early: early.length,
    earlyQueue,
    disagree,
    notOnce,
    drained: !(drained instanceof Error),
    endSeen: end != null && received.has(end),
  })
)
client.end()
observer.close()
fs.signal('SIGKILL')
process.exit(0)
