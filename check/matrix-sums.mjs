/* Counts over the output of matrix.mjs: how often was a command carried out,
 * against what its caller was told; and the cells in which that is worse.
 *   node check/matrix-sums.mjs <out.jsonl>... */
import { readFileSync } from 'node:fs'
const sums = {}
const cells = new Map()
for (const f of process.argv.slice(2))
  for (const l of readFileSync(f, 'utf8').trim().split('\n')) {
    const r = JSON.parse(l)
    for (const [n, x] of Object.entries(r.result)) {
      const s = `${r.build}: ${x.says}, carried out ${x.runs}`
      sums[s] = (sums[s] ?? 0) + 1
      const k = `${r.state} ${r.event} ${r.kind} ${r.timeout / 1000}s ${n}`
      const c = cells.get(k) ?? { before: new Set(), after: new Set() }
      cells.set(k, c)
      c[r.build].add(`${x.runs} ${x.says}`)
    }
  }
console.log(
  Object.entries(sums)
    .sort()
    .map(([k, n]) => `${n} ${k}`)
    .join('\n')
)
const unstable = [...cells].filter(
  ([, c]) => c.before.size > 1 || c.after.size > 1
)
console.log(
  `${cells.size} commands; not the same in each run: ${unstable.length}`
)
for (const [k, c] of unstable)
  console.log(
    ' ',
    k,
    '| before',
    [...c.before].join(' / '),
    '| after',
    [...c.after].join(' / ')
  )
const most = (s) => Math.max(...[...s].map((t) => parseInt(t)))
const twice = [...cells].filter(
  ([, c]) => most(c.after) > most(c.before) && most(c.after) > 1
)
console.log(
  `carried out twice now but not before: ${twice.map(([k]) => k).join('; ') || 'none'}`
)
const okBefore = [...cells].filter(
  ([, c]) =>
    [...c.before].every((t) => t === '1 ok') &&
    ![...c.after].every((t) => t === '1 ok')
)
console.log(`once and "ok" before, otherwise now:`)
for (const [k, c] of okBefore)
  console.log(' ', k, '->', [...c.after].join(' / '))
