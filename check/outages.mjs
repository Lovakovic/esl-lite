/* outage.mjs, each case several times on both builds, several at a time.
 *   node check/outages.mjs <before.mjs> <after.mjs> <out.jsonl> [times] [parallel] [filter] [first port] */
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const [
  before,
  after,
  out,
  times = '5',
  parallel = '12',
  filter = '',
  first = '8300',
] = process.argv.slice(2)
const jobs = []
for (let i = 0; i < Number(times); i++)
  for (const c of [
    'stop90',
    'cut90',
    'stop40',
    'cut40',
    'cut15',
    'stop15',
    'restart',
    'kill',
    ...(process.env.CASES?.split(',') ?? []),
  ])
    for (const mode of ['busy', 'quiet'])
      for (const b of [
        ['before', before],
        ['after', after],
      ])
        if (`${c} ${mode}`.includes(filter)) jobs.push([...b, c, mode])
let port = Number(first)
const next = async () => {
  for (let job; (job = jobs.shift());) {
    const [name, build, c, mode] = job
    await new Promise((done) => {
      const p = spawn(process.execPath, [
        fileURLToPath(new URL('outage.mjs', import.meta.url)),
        build,
        c,
        mode,
        String(port++),
      ])
      let text = ''
      p.stdout.on('data', (d) => (text += d))
      p.stderr.on('data', (d) => (text += d))
      p.on('close', () => {
        let r
        try {
          r = JSON.parse(text)
        } catch {
          r = { failed: text, case: c, mode }
        }
        appendFileSync(out, JSON.stringify({ build: name, ...r }) + '\n')
        done()
      })
    })
  }
}
await Promise.all(Array.from({ length: Number(parallel) }, next))
