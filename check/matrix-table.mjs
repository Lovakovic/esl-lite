/* What differs between the builds in the output of matrix.mjs.
 *   node check/matrix-table.mjs <out.jsonl>... [--all] */
import { readFileSync } from 'node:fs'
const all = process.argv.includes('--all')
const cells = new Map()
for (const f of process.argv.slice(2).filter((a) => a !== '--all'))
  for (const l of readFileSync(f, 'utf8').trim().split('\n')) {
    const r = JSON.parse(l)
    if (r.failed != null) {
      console.log('FAILED', JSON.stringify(r.cell), r.failed.slice(0, 200))
      continue
    }
    const key = [r.state, r.event, r.kind, `${r.timeout / 1000}s`].join(' ')
    const c = cells.get(key) ?? { before: new Map(), after: new Map() }
    cells.set(key, c)
    const text =
      Object.entries(r.result)
        .map(
          ([n, x]) =>
            `${n}:${x.runs}x${x.late ? `(${x.late} late${x.lingering ? `, ${x.lingering} only at next cut` : ''})` : ''} ${x.says}@${Math.round(x.after)}`
        )
        .join('  ') + `  [${r.order}]`
    c[r.build].set(text, (c[r.build].get(text) ?? 0) + 1)
  }
const show = (m) => [...m].map(([t, n]) => `${n}* ${t}`).join('\n            ')
let same = 0
for (const [key, c] of [...cells].sort()) {
  const [b, a] = [show(c.before), show(c.after)]
  if (
    !all &&
    [...c.before.keys()].sort().join() === [...c.after.keys()].sort().join()
  ) {
    same++
    continue
  }
  console.log(`${key}\n    before: ${b}\n    after:  ${a}`)
}
console.log(`${cells.size} cells, ${same} the same`)
