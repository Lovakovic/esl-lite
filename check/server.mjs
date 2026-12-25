/* A scripted event socket server, in a process of its own so that a stall is a
 * real SIGSTOP. Counts what is carried out, whichever connection it came from.
 * Driven through IPC, see case.mjs. */
import { createServer } from 'node:net'

const port = Number(process.argv[2])
const jobDelay = Number(process.argv[3] ?? 1000)
const live = new Set()
let mute = false /* carry out, do not reply */
let refuse = 0 /* refuse that many logins */
let paused = false /* do not read */
let accepted = 0
let logins = 0

const tell = (m) => process.send?.({ at: Date.now(), ...m })
const jsonEvent = (body) => {
  const b = Buffer.from(JSON.stringify(body))
  return Buffer.concat([
    Buffer.from(
      `Content-Length: ${b.length}\nContent-Type: text/event-json\n\n`
    ),
    b,
  ])
}
const event = (name, body) => {
  let n = 0
  for (const c of live) {
    if (c.events.has(name) && c.socket.writable) {
      c.socket.write(jsonEvent({ 'Event-Name': name, ...body }))
      n++
    }
  }
  tell({ event: name, listeners: n, body })
}
const reply = (c, text, extra = '') => {
  if (c.socket.writable)
    c.socket.write(
      `Content-Type: command/reply\nReply-Text: ${text}\n${extra}\n`
    )
}
const notice = 'Disconnected, goodbye.\nSee you at ClueCon!\n'
const sendNotice = (c) =>
  c.socket.write(
    `Content-Type: text/disconnect-notice\nContent-Length: ${notice.length}\n\n${notice}`
  )

const run = (c, line, headers, body) => {
  const [verb, ...rest] = line.split(' ')
  if (!c.ok) {
    if (verb !== 'auth') return reply(c, '-ERR command not found')
    logins++
    if (refuse > 0) {
      refuse--
      tell({ refused: c.rank })
      reply(c, '-ERR invalid')
      sendNotice(c)
      c.socket.end()
      return
    }
    c.ok = true
    tell({ login: c.rank })
    return reply(c, '+OK accepted')
  }
  if (verb === 'event') {
    rest.slice(1).forEach((e) => c.events.add(e))
    return reply(c, '+OK event listener enabled json')
  }
  /* What counts: the name is the job's command or the channel */
  const name = rest.join(' ').slice(0, 40)
  tell({ run: name, verb, rank: c.rank })
  if (!mute) {
    if (verb === 'bgapi') {
      const id = headers['job-uuid']
      reply(c, `+OK Job-UUID: ${id}`, `Job-UUID: ${id}\n`)
    } else reply(c, '+OK')
  }
  if (verb === 'bgapi')
    setTimeout(() => {
      event('BACKGROUND_JOB', {
        'Job-UUID': headers['job-uuid'],
        'Job-Command': name,
        _body: `+OK ${name}`,
      })
    }, jobDelay)
  if (headers['call-command'] === 'execute')
    setTimeout(() => {
      event('CHANNEL_EXECUTE_COMPLETE', {
        'Unique-ID': name,
        'Application-UUID': headers['event-uuid'],
        'Application-Response': `+OK ${name}`,
      })
    }, jobDelay)
}

const server = createServer((socket) => {
  const c = { socket, rank: ++accepted, ok: false, events: new Set() }
  tell({ accepted: c.rank })
  live.add(c)
  socket.setNoDelay(true)
  socket.on('error', () => {})
  socket.on('close', () => {
    live.delete(c)
    tell({ closed: c.rank })
  })
  let chunks = []
  let size = 0
  let need = 0
  socket.on('data', (d) => {
    chunks.push(d)
    size += d.length
    if (size < need || !d.includes(10)) return
    let buf = Buffer.concat(chunks)
    for (;;) {
      while (buf[0] === 10) buf = buf.subarray(1)
      const end = buf.indexOf('\n\n')
      if (end < 0) break
      const [line, ...hs] = buf
        .subarray(0, end)
        .toString()
        .split(/[\r\n]+/)
      const headers = {}
      for (const h of hs) {
        const i = h.indexOf(':')
        if (i > 0)
          headers[h.slice(0, i).toLowerCase()] ??= h.slice(i + 1).trim()
      }
      const total = end + 2 + Number(headers['content-length'] ?? 0)
      if (buf.length < total) {
        need = total
        break
      }
      const body = buf.subarray(end + 2, total)
      buf = buf.subarray(total)
      need = 0
      run(c, line, headers, body)
    }
    chunks = [buf]
    size = buf.length
  })
  if (paused) socket.pause()
  socket.write('Content-Type: auth/request\n\n')
})
const listen = () =>
  server.listen(port, '127.0.0.1', () => tell({ listening: true }))
process.on('message', (m) => {
  if (m.listen) listen()
  if (m.unlisten) server.close()
  if ('mute' in m) mute = m.mute
  if ('refuse' in m) refuse = m.refuse
  if ('pause' in m) {
    paused = m.pause
    for (const c of live) paused ? c.socket.pause() : c.socket.resume()
  }
  if (m.cut)
    for (const c of live) {
      if (m.cut === 'notice') {
        sendNotice(c)
        c.socket.end()
      } else if (m.cut === 'fin') c.socket.end()
      else c.socket.resetAndDestroy()
    }
  if (m.ask) tell({ answer: m.ask, logins, accepted, live: live.size })
})
process.on('disconnect', () => process.exit())
tell({ ready: true })
