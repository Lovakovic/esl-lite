/* When does the client try again? The time from one attempt to the next, in ms.
 *   node check/pauses.mjs <esl-lite.mjs> <port> */
import { createServer } from 'node:net'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, port] = process.argv.slice(2)
const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const q = () => {}
const ask = 'Content-Type: auth/request\n\n'
const rude =
  'Content-Type: text/rude-rejection\nContent-Length: 24\n\nAccess Denied, go away.\n'
const bad = 'Content-Type: command/reply\nReply-Text: -ERR invalid\n\n'
const good = 'Content-Type: command/reply\nReply-Text: +OK\n\n'
const serve = (s, no) => {
  s.write(ask)
  s.on('data', (d) => {
    for (const c of d.toString().split('\n\n'))
      if (c.trim()) s.write(no ? bad : good)
    if (no) s.end()
  })
}
const cases = {
  /* what the server does with connection n; how long we look */
  'wrong password': [(s) => serve(s, true), 5000],
  ACL: [(s) => s.end(rude), 5000],
  'closed at once (FIN)': [(s) => s.end(), 5000],
  'closed at once (RST)': [(s) => s.resetAndDestroy(), 5000],
  'refused once, then well': [(s, n) => serve(s, n === 1), 2500],
  'refused twice, then well': [(s, n) => serve(s, n <= 2), 2500],
  'lasts 1.5 s each time (FIN)': [
    (s) => {
      serve(s)
      setTimeout(() => s.end(), 1500)
    },
    7000,
  ],
  'lasts 1.5 s each time (RST)': [
    (s) => {
      serve(s)
      setTimeout(() => s.resetAndDestroy(), 1500)
    },
    7000,
  ],
  '8 refused, one lasts 1.5 s, refused': [
    (s, n) => {
      if (n !== 9) return serve(s, true)
      serve(s)
      setTimeout(() => s.end(), 1500)
    },
    9000,
  ],
  'port closed': [null, 6000],
  'port closed 6 s, then well, then closed': ['later', 11_000],
}
let p = Number(port)
await Promise.all(
  Object.entries(cases).map(async ([name, [react, ms]]) => {
    const here = ++p
    const tries = []
    const logger = {
      trace: q,
      debug: q,
      warn: q,
      child: () => logger,
      info: q,
      error: (o) => {
        if (o?.code) {
          if (o.code === 'ECONNREFUSED') tries.push(Date.now())
        }
      },
    }
    let n = 0
    const conns = []
    const server = createServer((s) => {
      tries.push(Date.now())
      conns.push(s)
      s.on('error', q)
      ;(typeof react === 'function' ? react : (x) => serve(x))(s, ++n)
    })
    if (typeof react === 'function')
      await new Promise((r) => server.listen(here, '127.0.0.1', r))
    const client = new FreeSwitchClient({ port: here, logger })
    let command
    if (name.startsWith('refused')) {
      const t = Date.now()
      void client
        .hangup_uuid('a', 'X', 2000)
        .then(
          (r) =>
            (command = `a command with 2 s: ${r instanceof Error ? r.name : 'ok'} after ${Date.now() - t} ms`)
        )
    }
    if (react === 'later') {
      setTimeout(() => server.listen(here, '127.0.0.1'), 6000)
      setTimeout(() => {
        server.close()
        conns.forEach((s) => s.end())
      }, 8500)
    }
    await sleep(ms)
    /* From one attempt to the next one */
    const gaps = tries.slice(1).map((t, i) => t - tries[i])
    console.log(
      name.padEnd(42),
      `${tries.length} attempts;`,
      gaps.length > 24 ? `${gaps.slice(0, 6)}…${gaps.slice(-3)}` : gaps.join(),
      command ?? ''
    )
    client.end()
    conns.forEach((s) => s.destroy())
    server.close(q)
  })
)
process.exit(0)
