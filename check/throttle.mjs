/* Slow down the FreeSwitch which outage.mjs started: it only gets <on> ms out of
 * each 200, after <after> s and for <for> s. An overloaded machine, so to say.
 *   node check/throttle.mjs <port> <on ms> <after s> <for s> */
import { execSync } from 'node:child_process'
const [port, on, after, s] = process.argv.slice(2).map(Number)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
await sleep(after * 1000)
const pid = Number(
  execSync(`pgrep -f "freeswitch -nonat.*fs-${port}-"`)
    .toString()
    .trim()
    .split('\n')[0]
)
const end = Date.now() + s * 1000
try {
  while (Date.now() < end) {
    process.kill(pid, 'SIGCONT')
    await sleep(on)
    process.kill(pid, 'SIGSTOP')
    await sleep(200 - on)
  }
  process.kill(pid, 'SIGCONT')
} catch {
  console.log(port, 'gone')
}
