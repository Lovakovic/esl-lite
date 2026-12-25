/* Start, stop, and watch a real FreeSwitch. FREESWITCH is the binary. */
import { spawn } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const binary = process.env.FREESWITCH ?? 'freeswitch'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export class FreeSwitch {
  constructor(port) {
    this.port = port
    this.dir = mkdtempSync(
      join(process.env.CHECK_DIR ?? tmpdir(), `fs-${port}-`)
    )
    for (const d of ['conf', 'log', 'db', 'run', 'tmp'])
      mkdirSync(join(this.dir, d))
    writeFileSync(
      join(this.dir, 'conf/freeswitch.xml'),
      readFileSync(new URL('freeswitch.xml', import.meta.url), 'utf8')
        .replaceAll('@PORT@', String(port))
        .replaceAll('@DIR@', join(this.dir, 'db'))
    )
  }
  start() {
    const d = (n) => join(this.dir, n)
    this.child = spawn(
      binary,
      [
        '-nonat',
        '-nf',
        '-nc',
        '-conf',
        d('conf'),
        '-log',
        d('log'),
        '-db',
        d('db'),
        '-run',
        d('run'),
        '-temp',
        d('tmp'),
      ],
      { stdio: ['ignore', 'ignore', 'ignore'] }
    )
    const child = this.child
    this.exited = new Promise((r) => child.once('exit', r))
  }
  /* What FreeSwitch itself wrote for each `log err mark-…` it carried out,
   * without any connection in between: mark -> when (a list) */
  marks() {
    const all = new Map()
    const dir = join(this.dir, 'db')
    for (const name of readdirSync(dir).filter((n) => n.startsWith('marks')))
      for (const [, at, mark] of readFileSync(join(dir, name), 'utf8').matchAll(
        /^(\S+ [\d:.]+) .*(mark-\d+)/gm
      ))
        all.set(mark, [...(all.get(mark) ?? []), Date.parse(at)])
    return all
  }
  signal(s) {
    this.child.kill(s)
  }
}

/* A raw connection to the event socket, which never uses the library under
 * test. Reconnects every 20 ms; hands over each event as received. */
export class Observer {
  constructor(port, onEvent, host = '127.0.0.1') {
    Object.assign(this, { port, host, onEvent, ready: false, running: true })
    this.open()
  }
  open() {
    if (!this.running) return
    const s = connect({ port: this.port, host: this.host })
    this.socket = s
    let buf = Buffer.alloc(0)
    s.setNoDelay(true)
    s.on('error', () => {})
    s.on('close', () => {
      this.ready = false
      setTimeout(() => this.open(), 20)
    })
    s.on('data', (d) => {
      buf = buf.length ? Buffer.concat([buf, d]) : d
      for (;;) {
        const end = buf.indexOf('\n\n')
        if (end < 0) return
        const head = buf.subarray(0, end).toString()
        const length = Number(/Content-Length: (\d+)/.exec(head)?.[1] ?? 0)
        if (buf.length < end + 2 + length) return
        const body = buf.subarray(end + 2, end + 2 + length)
        buf = buf.subarray(end + 2 + length)
        if (head.includes('auth/request'))
          s.write('auth ClueCon\n\nevent json ALL\n\n')
        else if (head.includes('+OK event listener')) this.ready = true
        else if (head.includes('text/event-json')) {
          let event
          try {
            event = JSON.parse(body.toString())
          } catch {
            this.broken = `${head} | ${body}`
            continue
          }
          this.onEvent(event)
        }
      }
    })
  }
  send(text) {
    if (this.ready) this.socket.write(`${text}\n\n`)
    return this.ready
  }
  async up(ms = 60_000) {
    for (const end = Date.now() + ms; !this.ready; await sleep(10))
      if (Date.now() > end) throw new Error('FreeSwitch does not answer')
  }
  close() {
    this.running = false
    this.socket.destroy()
  }
}
