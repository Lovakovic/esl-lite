/* The other changes a caller can see, one short probe each; the same script on
 * both builds.   node check/changes.mjs <esl-lite.mjs> <port> */
import { createServer } from 'node:net'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const [build, portText] = process.argv.slice(2)
let port = Number(portText)
const lib = await import(pathToFileURL(resolve(build)).href)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const q = () => {}
const out = {}
const setup = async (onCommand = () => false, options = {}) => {
  const conns = []
  const server = createServer((s) => {
    const c = { s, lines: [], text: '' }
    conns.push(c)
    s.on('error', q)
    c.reply = (t, x = '') =>
      s.write(`Content-Type: command/reply\nReply-Text: ${t}\n${x}\n`)
    c.event = (o) => {
      const b = JSON.stringify(o)
      s.write(
        `Content-Length: ${Buffer.byteLength(b)}\nContent-Type: text/event-json\n\n${b}`
      )
    }
    s.on('data', (d) => {
      c.text += d
      for (let i; (i = c.text.indexOf('\n\n')) >= 0;) {
        let cmd = c.text.slice(0, i)
        c.text = c.text.slice(i + 2)
        cmd = cmd.replace(/^\n+/, '')
        if (cmd === '') continue
        c.lines.push(cmd)
        if (!onCommand(cmd, c, conns.length)) c.reply('+OK')
      }
    })
    if (options.greet !== false) s.write('Content-Type: auth/request\n\n')
  })
  port++
  await new Promise((r) => server.listen(port, '127.0.0.1', r))
  const logged = []
  const logger = {
    trace: q,
    debug: q,
    info: q,
    warn: q,
    error: (o, m) => logged.push(m),
    child: () => logger,
  }
  class Client extends lib.FreeSwitchClient {
    raw(...a) {
      return this.send(...a)
    }
  }
  const client = new Client({ port, logger })
  return {
    conns,
    client,
    logged,
    done: () => {
      client.end()
      conns.forEach((c) => c.s.destroy())
      server.close()
    },
  }
}
const say = (r) =>
  r instanceof Error ? r.name : (r.headers?.replyText ?? 'ok')

{
  /* a listener registered, or registered again, from within the event */
  const { conns, client, done } = await setup()
  await sleep(200)
  let added = 0,
    count = 0
  client.on('CHANNEL_CREATE', () => {
    if (added === 0) client.on('CHANNEL_CREATE', () => added++)
  })
  await sleep(100)
  conns[0].event({ 'Event-Name': 'CHANNEL_CREATE' })
  await sleep(100)
  out['listener added within the event is called for that event'] = added
  const again = () => {
    if (++count >= 1000) return
    client.removeListener('CHANNEL_ANSWER', again)
    client.on('CHANNEL_ANSWER', again)
  }
  client.on('CHANNEL_ANSWER', again)
  await sleep(100)
  conns[0].event({ 'Event-Name': 'CHANNEL_ANSWER' })
  await sleep(100)
  out[
    'listener which registers itself again, calls for one event (stopped at 1000)'
  ] = count
  done()
}
{
  /* a listener which throws */
  const { conns, client, logged, done } = await setup()
  await sleep(200)
  let second = 0,
    all = 0,
    sub = 0
  client.on('CHANNEL_CREATE', () => {
    throw new Error('mine')
  })
  client.on('CHANNEL_CREATE', () => second++)
  client.on('ALL', () => all++)
  await sleep(100)
  conns[0].event({ 'Event-Name': 'CHANNEL_CREATE' })
  await sleep(100)
  out['first listener throws: second / ALL called'] =
    `${second} / ${all}, logged ${logged.length}`
  void sub
  done()
}
{
  /* the reply text, the log level */
  const { conns, client, done } = await setup((cmd, c) => {
    if (cmd.startsWith('sendmsg')) {
      c.reply('-ERR no such channel: 1234')
      return true
    }
    if (cmd.startsWith('nolog x')) return true
  })
  await sleep(200)
  out['failed command, .response'] = (
    await client.hangup_uuid('1234', 'X', 1000)
  ).response
  await client.log(7, 1000)
  await sleep(1100)
  conns[0].s.destroy()
  await sleep(700)
  out['commands of the second login'] = conns
    .at(-1)
    .lines.slice(0)
    .map((l) => l.replace('auth ClueCon', 'auth'))
    .join(', ')
  await client.nolog(1000)
  done()
}
{
  /* blank lines and Content-Length in what the caller gives */
  const { conns, client, done } = await setup()
  await sleep(200)
  const n = conns[0].lines.length
  out['value with a blank line'] = say(
    await client.sendevent(
      'CUSTOM',
      { 'Event-Subclass': 'x', Text: 'a\n\nb', Other: 'c' },
      500
    )
  )
  await sleep(100)
  out['value with a blank line, on the wire'] = conns[0].lines.slice(n)
  const m = conns[0].lines.length
  await client.sendevent(
    'CUSTOM',
    { 'Event-Subclass': 'x', 'Content-Length': '5' },
    500
  )
  await sleep(100)
  out['own Content-Length, on the wire'] = conns[0].lines.slice(m)
  const k = conns[0].lines.length
  await client.sendevent('CUSTOM', { Text: 'a\r\nb\rc\nd' }, 500)
  out['carriage returns, on the wire'] = conns[0].lines.slice(k)
  done()
}
{
  /* an api command of a subclass; an event with an unknown name */
  let runs = 0
  const { conns, client, done } = await setup((cmd, c) => {
    if (cmd.startsWith('api')) {
      runs++
      c.s.write('Content-Type: api/response\nContent-Length: 3\n\n+OK')
      return true
    }
  })
  await sleep(1300)
  const r = await client.raw('api status', {}, undefined, 1500)
  await sleep(500)
  out['api by a subclass'] =
    `${say(r)}, carried out ${runs > 2 ? 'more than twice' : runs}, connections ${conns.length > 2 ? 'more than 2' : conns.length}`
  done()
  const u = await setup()
  await sleep(1300)
  u.conns[0].event({ 'Event-Name': 'NEW_EVENT' })
  await sleep(600)
  out['event with an unknown name: connections'] = u.conns.length
  u.done()
}
{
  /* `event json` against waiting commands */
  let hold = true
  const { conns, client, done } = await setup((cmd, c) => {
    if (cmd.startsWith('sendmsg 1') && hold) {
      hold = false
      setTimeout(() => c.reply('+OK'), 300)
      return true
    }
  })
  await sleep(200)
  const n = conns[0].lines.length
  void client.hangup_uuid('1', 'X', 3000)
  void client.hangup_uuid('2', 'X', 3000)
  client.on('DTMF', q)
  await sleep(600)
  out['order: hangup 1, hangup 2, on(DTMF)'] = conns[0].lines
    .slice(n)
    .map((l) => l.split('\n')[0])
    .join(', ')
  done()
}
{
  /* refused login: attempts in 3 s, log; and commands meanwhile */
  const { conns, client, logged, done } = await setup((cmd, c) => {
    c.reply('-ERR invalid')
    c.s.end()
    return true
  })
  await sleep(3000)
  const n = conns.length
  out['refused login: connections in 3 s'] = n > 50 ? 'over 50' : n
  out['refused login: logged'] = [...new Set(logged)]
  void client
  done()
}
{
  /* a command given between the connection and auth/request */
  const { conns, client, done } = await setup(
    (cmd, c) => {
      if (!c.ok) {
        if (cmd.startsWith('auth')) c.ok = true
        else {
          c.reply('-ERR command not found')
          return true
        }
      }
    },
    { greet: false }
  )
  await sleep(100)
  conns[0].s.write('Content-Type: auth/request\n\n')
  await sleep(1200)
  conns[0].s.destroy()
  await sleep(500)
  const p = client.hangup_uuid('early', 'X', 2000)
  await sleep(100)
  conns.at(-1).s.write('Content-Type: auth/request\n\n')
  out['command before auth/request'] = `${say(await p)}, on the wire: ${
    conns
      .at(-1)
      .lines.map((l) => l.split('\n')[0])
      .filter((l) => l.startsWith('sendmsg')).length
  }`
  done()
}
{
  /* after the server closes: how soon is the next connection */
  const { conns, client, done } = await setup()
  const t = []
  for (let i = 0; i < 6; i++) {
    while (conns.length <= i) await sleep(2)
    t.push(Date.now())
    await sleep(50)
    conns[i].s.end()
  }
  out['closed 50 ms after each connection, next one after ms'] = t
    .slice(1)
    .map((x, i) => x - t[i] - 50)
    .join()
  void client
  done()
}
console.log(JSON.stringify(out, null, 1))
process.exit(0)
