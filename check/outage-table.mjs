/* Sums up the output of outages.mjs.  node check/outage-table.mjs <out.jsonl>... */
import { readFileSync } from 'node:fs'
const groups = new Map()
for (const f of process.argv.slice(2))
  for (const l of readFileSync(f, 'utf8').trim().split('\n')) {
    const r = JSON.parse(l)
    const k = `${r.case} ${r.mode}`
    if (r.failed != null) {
      console.log('FAILED', k, r.build, r.failed.slice(0, 300))
      continue
    }
    const g = groups.get(k) ?? { before: [], after: [] }
    groups.set(k, g)
    g[r.build].push(r)
  }
for (const [k, g] of [...groups].sort())
  for (const b of ['before', 'after']) {
    const rs = g[b]
    const list = (f) =>
      rs
        .map(f)
        .sort((x, y) => x - y)
        .join(' ')
    const tally = {}
    for (const r of rs)
      for (const [t, n] of Object.entries(r.tally))
        tally[t] = (tally[t] ?? 0) + n
    console.log(
      `${k} ${b}: ${rs.length} runs; events sent ${Math.round(rs.reduce((a, r) => a + r.sent, 0) / rs.length)}; lost ${list((r) => r.lost)}; twice ${rs.reduce((a, r) => a + r.twice, 0)}; flow after ms ${list((r) => r.flowAfter)}; logins ${list((r) => r.logins)}; types not again ${rs.reduce((a, r) => a + r.notAgain.length, 0)}, not seen ${rs.reduce((a, r) => a + r.notSeen.length, 0)}, lost once steady ${rs.reduce((a, r) => a + r.lostLate, 0)}`
    )
    console.log(
      `    ${Object.entries(tally)
        .sort()
        .map(([t, n]) => `${t}: ${n}`)
        .join('; ')}`
    )
  }
