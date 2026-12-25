/**
 * Commands and events, over a connection which is cut at random.
 *
 * Lasts 10 seconds, or the number of seconds in the environment variable
 * `LONG_RUN`. The seed is printed; use `SEED` to run it again.
 *
 * - each command ends within its timeout, and with its own reply unless that
 *   timeout is a few milliseconds, or its outcome was lost when the connection
 *   was cut (one at most each time, since commands are sent one at a time);
 * - on each connection the events are received in order, without a gap, and up
 *   to the last one if FreeSwitch closes the connection properly;
 * - memory, listeners, timers, sockets, and waiting entries do not pile up.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import pino from 'pino'

import { FreeSwitchClient, FreeSwitchTimeoutError } from '../esl-lite.js'
import {
  advance,
  type FakeConnection,
  startBoth,
  until,
} from './fake-freeswitch.js'
import { randomizer, randomSeed } from './random.js'
import { sleep } from '../sleep.js'

setFlagsFromString('--expose_gc')
const gc = runInNewContext('gc') as () => void

const heapUsed = async (): Promise<number> => {
  for (let i = 0; i < 3; i++) {
    gc()
    await new Promise((resolve) => setImmediate(resolve))
  }
  return process.memoryUsage().heapUsed / 1_000_000
}

const count = (resource: string): number =>
  process.getActiveResourcesInfo().filter((name) => name === resource).length

/** What the client keeps, by name */
const inventory = (client: FreeSwitchClient): Record<string, number> => {
  type Listeners = Record<string, Set<unknown> | undefined>
  type Emitter = { __on: Listeners; __once: Listeners }
  const { queue, loginQueue, backgroundJobMap, executeCompleteMap, lite } =
    client as unknown as {
      queue: { size: number }
      loginQueue?: { size: number }
      backgroundJobMap: Map<string, unknown>
      executeCompleteMap: Map<string, unknown>
      lite: { ee: Emitter; sockets: { ee: Emitter } }
    }
  const listeners = ({ __on, __once }: Emitter) =>
    [...Object.values(__on), ...Object.values(__once)].reduce(
      (sum, handlers) => sum + (handlers?.size ?? 0),
      0
    )
  return {
    queued: queue.size + (loginQueue?.size ?? 0),
    backgroundJobs: backgroundJobMap.size,
    executing: executeCompleteMap.size,
    listeners: listeners(client as unknown as Emitter),
    writers: listeners(lite.ee),
    enders: listeners(lite.sockets.ee),
  }
}

const seconds = Number(process.env['LONG_RUN'] ?? 10)

void describe('68-long-run.spec', () => {
  void it(
    'should run commands and receive events on a connection which is cut',
    { timeout: (seconds + 60) * 1_000 },
    async (t) => {
      const seed = randomSeed()
      t.diagnostic(`SEED=${seed}`)
      const random = randomizer(seed)

      /** Number of events sent on each connection, and if all must be received */
      const sent = new Map<number, { events: number; complete: boolean }>()
      const received = new Map<number, number>()
      const failures: string[] = []
      const outcome: Record<string, number> = {}
      const note = (what: string) => {
        outcome[what] = (outcome[what] ?? 0) + 1
      }

      const sendEvent = (connection: FakeConnection) => {
        /* Nothing is sent once the connection was cut */
        if (!connection.socket.writable) return
        if (!connection.events.has('CHANNEL_CREATE')) return
        const status = sent.get(connection.rank)
        if (status == null || status.complete) return
        connection.event('CHANNEL_CREATE', {
          'Unique-ID': `${connection.rank}`,
          Sequence: `${++status.events}`,
          Name: 'Zoë ☎ 電話\n\n'.repeat(random(20)),
        })
      }

      const { fake, client } = await startBoth(
        t,
        {
          onConnection: (connection) => {
            sent.set(connection.rank, { events: 0, complete: false })
            /* Cut whatever is sent into random chunks. */
            const { socket } = connection
            connection.write = (data) => {
              let rest = Buffer.from(data)
              while (rest.length > 0 && socket.writable) {
                const length =
                  random(3) === 0 ? 1 + random(rest.length) : rest.length
                socket.write(rest.subarray(0, length))
                rest = rest.subarray(length)
              }
            }
            /* FreeSwitch might take a while before it asks for the password. */
            setTimeout(() => {
              connection.askPassword()
            }, random(300))
            return true
          },
          onCommand: (command, connection) => {
            const { line } = command
            const answer = () => {
              if (line.startsWith('sendmsg hangup')) {
                connection.reply(`+OK ${line}`)
              } else {
                connection.answer(command)
              }
              if (random(2) === 0) sendEvent(connection)
            }
            if (random(20) === 0) {
              setTimeout(answer, random(100))
            } else {
              answer()
            }
            return true
          },
        },
        { logger: pino({ level: 'silent' }) }
      )
      client.on('CHANNEL_CREATE', ({ body }) => {
        const rank = Number(body.uniqueID)
        const expected = (received.get(rank) ?? 0) + 1
        const sequence = Number(body.data['Sequence'])
        /* The client would catch (and only log) an error thrown here. */
        if (sequence !== expected) {
          failures.push(
            `Connection ${rank}: event ${sequence} instead of ${expected}`
          )
        }
        received.set(rank, sequence)
      })
      client.on('CHANNEL_HANGUP', () => true)

      let id = 0
      const command = async (): Promise<void> => {
        const name = `${++id}`
        const timeout = random(50) === 0 ? 1 + random(5) : 10_000
        const started = performance.now()
        /* Do we also wait for an event? It is lost if it was sent, but not
         * received, when the connection is cut. */
        const kind = random(3)
        const [res, own] = await (async () => {
          switch (kind) {
            case 0: {
              const res = await client.bgapi(`echo ${name}`, timeout)
              return [
                res,
                !(res instanceof Error) &&
                  res.body.data['Job-Command'] === `echo ${name}`,
              ] as const
            }
            case 1: {
              const uuid = `hangup-${name}`
              const res = await client.hangup_uuid(uuid, undefined, timeout)
              return [
                res,
                !(res instanceof Error) &&
                  res.headers.replyText === `+OK sendmsg ${uuid}`,
              ] as const
            }
            default: {
              const res = await client.command_uuid('x', 'echo', name, timeout)
              return [
                res,
                !(res instanceof Error) &&
                  res.body.data['Application-Data'] === name,
              ] as const
            }
          }
        })()
        const duration = performance.now() - started
        if (res instanceof FreeSwitchTimeoutError && timeout < 1_000) {
          note('timeout')
        } else if (res instanceof FreeSwitchTimeoutError && kind !== 1) {
          note('lost')
        } else if (own) {
          note('success')
        } else {
          failures.push(
            `${name}: ${res instanceof Error ? res.name : 'not its reply'}`
          )
        }
        if (duration > timeout + 1_000) {
          failures.push(`${name}: ${duration} ms instead of ${timeout} ms`)
        }
      }

      const pending = new Set<Promise<void>>()
      const run = async (duration: number, cuts: boolean) => {
        const end = performance.now() + duration * 1_000
        let nextCut = performance.now() + 1_100
        while (performance.now() < end) {
          for (let i = random(5); i > 0 && pending.size < 100; i--) {
            const p = command().finally(() => pending.delete(p))
            pending.add(p)
          }
          const connection = fake.latest
          if (connection != null) {
            for (let i = random(5); i > 0; i--) sendEvent(connection)
            if (
              cuts &&
              connection.socket.writable &&
              performance.now() > nextCut
            ) {
              nextCut = performance.now() + 100 + random(2_500)
              const status = sent.get(connection.rank)
              switch (random(4)) {
                case 0:
                  note('disconnected')
                  if (status != null) status.complete = true
                  connection.disconnect()
                  break
                case 1:
                  note('ended')
                  if (status != null) status.complete = true
                  connection.socket.end()
                  break
                case 2:
                  note('destroyed')
                  connection.socket.destroy()
                  break
                default:
                  note('reset')
                  connection.socket.resetAndDestroy()
              }
            }
          }
          await sleep(random(10))
        }
        await Promise.all(pending)
        await until(
          () => fake.latest?.events.has('CHANNEL_HANGUP') === true,
          'client is connected'
        )
        await sleep(50)
      }

      /* Warm up, so that the code is loaded and compiled. */
      await run(Math.min(seconds / 5, 30), true)
      const before = {
        ...inventory(client),
        timers: count('Timeout'),
        sockets: count('TCPSocketWrap'),
      }
      const heapBefore = await heapUsed()

      await run(seconds, true)
      const after = {
        ...inventory(client),
        timers: count('Timeout'),
        sockets: count('TCPSocketWrap'),
      }
      sent.forEach(({ events, complete }, rank) => {
        const n = received.get(rank) ?? 0
        if (complete ? n !== events : n > events) {
          failures.push(
            `Connection ${rank}: received ${n} out of ${events} events`
          )
        }
      })
      const events = [...received.values()].reduce((a, b) => a + b, 0)
      const heapAfter = await heapUsed()

      t.diagnostic(
        JSON.stringify({
          connections: fake.accepted,
          commands: id,
          events,
          ...outcome,
        })
      )
      t.diagnostic(`before ${JSON.stringify(before)}`)
      t.diagnostic(`after  ${JSON.stringify(after)}`)
      t.diagnostic(
        `heap ${heapBefore.toFixed(1)} MB before, ${heapAfter.toFixed(1)} MB after`
      )
      assert.deepEqual(failures, [])
      const { success = 0, lost = 0 } = outcome
      assert(success > id * 0.9, `${success} out of ${id} commands succeeded`)
      assert(lost < fake.accepted, `Lost the outcome of ${lost} commands`)
      assert(events > 0, 'Events should be received')
      assert.deepEqual(after, before)
      assert.deepEqual(before, {
        queued: 0,
        backgroundJobs: 0,
        executing: 0,
        listeners: 2,
        writers: 1,
        enders: 1,
        timers: before.timers,
        /* Both ends */
        sockets: 2,
      })
      assert(heapAfter < heapBefore + 5, 'Memory should not grow')
    }
  )

  void it(
    'should not keep anything of a thousand connections',
    { timeout: 60_000 },
    async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] })
      /* Keep track of the timers, since those are mocked */
      const timers = new Set<unknown>()
      const { setTimeout, clearTimeout } = globalThis
      /* `t.mock.method` would keep a record of each call. */
      globalThis.setTimeout = ((f: () => void, ms: number) => {
        const timer = setTimeout(() => {
          timers.delete(timer)
          f()
        }, ms)
        timers.add(timer)
        return timer
      }) as typeof globalThis.setTimeout
      globalThis.clearTimeout = ((timer: NodeJS.Timeout) => {
        timers.delete(timer)
        clearTimeout(timer)
      }) as typeof globalThis.clearTimeout
      t.after(() => {
        Object.assign(globalThis, { setTimeout, clearTimeout })
      })

      const { fake, client } = await startBoth(
        t,
        {},
        { logger: pino({ level: 'silent' }) }
      )
      const ready = (rank: number) => () =>
        fake.latest?.rank === rank && fake.latest.events.has('BACKGROUND_JOB')
      const ways = [
        ({ socket }: FakeConnection) => socket.end(),
        ({ socket }: FakeConnection) => socket.destroy(),
        ({ socket }: FakeConnection) => socket.resetAndDestroy(),
        (connection: FakeConnection) => {
          connection.disconnect()
        },
      ]
      const cycle = async (from: number, to: number) => {
        for (let rank = from; rank <= to; rank++) {
          assert(await advance(t, 60, ready(rank)), `connection ${rank}`)
          if (fake.latest != null) ways[rank % ways.length]?.(fake.latest)
        }
        assert(await advance(t, 60, ready(to + 1)), 'client reconnects')
        await until(() => count('TCPSocketWrap') === 2, 'sockets are closed')
        return { ...inventory(client), timers: timers.size }
      }
      const before = await cycle(1, 100)
      const heapBefore = await heapUsed()
      const after = await cycle(101, 1_100)
      const heapAfter = await heapUsed()
      t.diagnostic(JSON.stringify({ before, after, heapBefore, heapAfter }))
      assert.deepEqual(after, before)
      assert(heapAfter < heapBefore + 5, 'Memory should not grow')
    }
  )
})
