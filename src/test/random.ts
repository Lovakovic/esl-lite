/**
 * Reproducible random numbers: the seed is printed, use the environment
 * variable `SEED` to run a test again with the same one.
 */
export const randomSeed = (): number =>
  Number(process.env['SEED'] ?? Math.floor(Math.random() * 0x7fffffff))

/** Returns a function which provides an integer in [0,limit) (mulberry32) */
export const randomizer = (seed: number): ((limit: number) => number) => {
  let state = seed
  return (limit) => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 0x100000000) * limit)
  }
}
