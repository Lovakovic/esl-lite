/* The application's listeners need more time than there is between events, so
 * that the reply to a command waits behind a backlog of more than 30 s.
 *   node check/slow-listener.mjs <esl-lite.mjs> <port> */
import { fork } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { createServer } from 'node:net'
if (process.argv[2] === 'server') {
  createServer((s) => {
    s.on('error', () => {})
    let sent = 0
    s.write('Content-Type: auth/request\n\n')
    s.on('data', (d) => {
      for (const c of d
        .toString()
        .split('\n\n')
        .filter((l) => l)) {
        s.write('Content-Type: command/reply\nReply-Text: +OK\n\n')
        if (c.includes('CHANNEL_CREATE')) {
          /* 90 s worth of events, all at once */
          for (; sent < 9000; sent++) {
            const b = JSON.stringify({
              'Event-Name': 'CHANNEL_CREATE',
              N: sent,
            })
            s.write(
              `Content-Length: ${b.length}\nContent-Type: text/event-json\n\n${b}`
            )
          }
        }
      }
    })
  }).listen(Number(process.argv[3]), () => process.send('up'))
} else {
  const [build, port] = process.argv.slice(2)
  const { FreeSwitchClient } = await import(pathToFileURL(resolve(build)).href)
  const server = fork(new URL(import.meta.url), ['server', port])
  await new Promise((r) => server.once('message', r))
  const errors = []
  const q = () => {}
  const logger = {
    trace: q,
    debug: q,
    info: q,
    warn: q,
    error: (o, m) => errors.push(m),
    child: () => logger,
  }
  const client = new FreeSwitchClient({ port: Number(port), logger })
  const got = new Set()
  client.on('CHANNEL_CREATE', (e) => {
    got.add(e.body.data['N'])
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
  })
  while (got.size < 5) await new Promise((r) => setTimeout(r, 5))
  const t = Date.now()
  const r = await client.hangup_uuid('x', 'NORMAL_CLEARING', 120_000)
  console.log(
    JSON.stringify({
      told: r instanceof Error ? r.name : 'ok',
      after: Math.round((Date.now() - t) / 1000),
      received: got.size,
      of: 9000,
      logins: Number(client.stats.authRequest),
      errors,
    })
  )
  server.kill('SIGKILL')
  process.exit(0)
}
