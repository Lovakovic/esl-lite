/* Every cell of the matrix, on both builds, many at a time.
 *   node check/matrix.mjs <before.mjs> <after.mjs> <out.jsonl> [parallel] [filter] */
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const [before, after, out, parallel = '50', filter = ''] = process.argv.slice(2)
const stalls = ['stall10', 'stall20', 'stall29', 'stall31', 'stall60']
const common = [
  'limit',
  'cut0',
  'cut3',
  'notice0',
  'notice3',
  'refused0',
  'end',
  ...stalls,
]
const cells = []
for (const timeout of [2_000, 100_000]) {
  for (const kind of ['hangup', 'bgapi', 'command']) {
    for (const e of ['none', ...common])
      cells.push(['disconnected', e, kind, timeout])
    for (const e of [...common, 'cut8']) cells.push(['sent', e, kind, timeout])
    if (kind !== 'hangup')
      for (const e of [...common, 'none'])
        cells.push(['accepted', e, kind, timeout])
  }
  for (const e of common) cells.push(['unflushed', e, 'bgapi', timeout])
}
const jobs = cells
  .filter((c) => c.join(' ').includes(filter))
  .flatMap((c) => [
    ['before', before, c],
    ['after', after, c],
  ])
/* the long ones first */
jobs.sort((a, b) => b[2][3] - a[2][3])
let port = 21000
const next = async () => {
  for (let job; (job = jobs.shift());) {
    const [name, build, cell] = job
    await new Promise((done) => {
      const p = spawn(
        process.execPath,
        [fileURLToPath(new URL('case.mjs', import.meta.url)), build, ...cell],
        {
          env: { ...process.env, PORT: String(port++) },
        }
      )
      let text = ''
      p.stdout.on('data', (d) => (text += d))
      p.stderr.on('data', (d) => (text += d))
      p.on('close', () => {
        let r
        try {
          r = JSON.parse(text)
        } catch {
          r = { failed: text, cell }
        }
        appendFileSync(out, JSON.stringify({ build: name, ...r }) + '\n')
        done()
      })
    })
  }
}
await Promise.all(Array.from({ length: Number(parallel) }, next))
