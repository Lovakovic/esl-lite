/** Options of `onceAsync` */
export type OnceAsyncOptions = {
  /**
   * Reject the Promise if the emitter ends before the event comes, or did so
   * already. For the emitters of a `FreeSwitchClient` this happens with `end()`,
   * and the reason is a `FreeSwitchApplicationEndedError`.
   *
   * Without this option the Promise is never settled once the client has ended.
   */
  rejectOnEnd?: boolean
}

/**
 * Inspired by https://danilafe.com/blog/typescript_typesafe_events/
 * but using Map, Set, adding `once` and an async version.
 * `typed-emitter` no longer works properly.
 */
export class FreeSwitchEventEmitter<
  E extends string,
  T extends Record<E, (arg: never) => void>,
> {
  private __on: { [eventName in keyof T]?: Set<T[eventName]> }
  private __once: { [eventName in keyof T]?: Set<T[eventName]> }

  /** How to end each `onceAsync` with `rejectOnEnd` if its event will never come */
  private readonly __pending = new Set<(reason: Error) => void>()
  /** Why there will be no more events */
  private __ended: Error | undefined

  /**
   * Constructs a new event emitter.
   * ```ts
   * const ev = new FreeSwitchEventEmitter<'ping',{ ping: () => console.log('ping\) }>()
   * ```
   */
  constructor(
    private readonly registerEvent?: (event: keyof T) => void,
    private readonly unregisterEvent?: (event: keyof T) => void
  ) {
    this.__on = {}
    this.__once = {}
  }

  /**
   * Send out an event: all registered callbacks are notified.
   *
   * If a callback throws the others are still notified, then `emit` throws the
   * error (or an `AggregateError` if there are several).
   */
  emit<K extends keyof T>(event: K, arg: Parameters<T[K]>[0]): boolean {
    const _on = this.__on[event]
    const _once = this.__once[event]
    this.__once[event] = undefined
    const count: number = (_on?.size ?? 0) + (_once?.size ?? 0)
    const errors: unknown[] = []
    const notify = (h: T[K]) => {
      try {
        h(arg)
      } catch (err) {
        errors.push(err)
      }
    }
    /* Use a copy: `forEach` also visits what is added in the meantime. */
    for (const h of [...(_on ?? [])]) {
      if (_on?.has(h) === true) notify(h)
    }
    _once?.forEach(notify)
    if (errors.length > 1) {
      throw new AggregateError(errors, 'Several listeners failed')
    }
    if (errors.length > 0) {
      throw errors[0]
    }
    return count > 0
  }

  /**
   * Register a new callback for the named event.
   * The callback is called every time the event is emitted.
   */
  on<K extends keyof T>(event: K, handler: T[K]): this {
    if (this.registerEvent != null && this.isEmpty(event)) {
      this.registerEvent(event)
    }

    this.__on[event] ??= new Set()
    this.__on[event]?.add(handler)
    return this
  }

  /**
   * Register a new callback for the named event.
   * The callback is only called the first time the event is emitted.
   */
  once<K extends keyof T>(event: K, handler: T[K]): this {
    if (this.registerEvent != null && this.isEmpty(event)) {
      this.registerEvent(event)
    }

    this.__once[event] ??= new Set()
    this.__once[event]?.add(handler)
    return this
  }

  /**
   * Returns a Promise that is resolved the next time the named event is emitted.
   *
   * If the emitter ends before that (`client.end()`) the Promise stays pending
   * forever, unless `rejectOnEnd` is used.
   */
  onceAsync<K extends keyof T>(
    event: K,
    options?: OnceAsyncOptions
  ): Promise<Parameters<T[K]>> {
    // FIXME `as T[K]` might not be needed but I do not know how to address the problem it works around.
    const resolver = (resolve: (_: Parameters<T[K]>) => void): T[K] =>
      ((...args: Parameters<T[K]>): void => {
        resolve(args)
      }) as T[K]
    if (options?.rejectOnEnd !== true) {
      return new Promise((resolve) => this.once(event, resolver(resolve)))
    }
    const promise = new Promise<Parameters<T[K]>>((resolve, reject) => {
      if (this.__ended != null) {
        reject(this.__ended)
        return
      }
      this.__pending.add(reject)
      this.once(
        event,
        resolver((args) => {
          this.__pending.delete(reject)
          resolve(args)
        })
      )
    })
    /* Whoever awaits the Promise gets the error. But if nobody does any more,
     * it must not end the process as an unhandled rejection. */
    promise.catch(() => true)
    return promise
  }

  /**
   * (internal) There will be no more events: tell those who asked for it.
   */
  __endPending(reason: Error): void {
    this.__ended = reason
    this.__pending.forEach((reject) => {
      reject(reason)
    })
    this.__pending.clear()
  }

  /**
   * Unregister the callback from the named event.
   */
  removeListener<K extends keyof T>(event: K, handler: T[K]): void {
    this.__on[event]?.delete(handler)
    this.__once[event]?.delete(handler)

    if (this.unregisterEvent != null && this.isEmpty(event)) {
      this.unregisterEvent(event)
    }
  }

  /**
   * Unregisters all callbacks from the named event.
   */
  removeAllListeners(): void {
    if (this.unregisterEvent != null) {
      for (const event in this.__on) {
        this.unregisterEvent(event)
      }
      for (const event in this.__once) {
        this.unregisterEvent(event)
      }
    }
    this.__on = {}
    this.__once = {}
  }

  private isEmpty(event: keyof T): boolean {
    const onSize = this.__on[event]?.size ?? 0
    const onceSize = this.__once[event]?.size ?? 0
    return onSize === 0 && onceSize === 0
  }
}

/**
 * Returns a Promise that is resolved the next time the named event is emitted on the emitter.
 * See `onceAsync`.
 */
export const once = <
  E extends string,
  T extends Record<string, (...args: any[]) => void>,
  K extends keyof T,
>(
  emitter: FreeSwitchEventEmitter<E, T>,
  event: K,
  options?: OnceAsyncOptions
): Promise<Parameters<T[K]>> => emitter.onceAsync(event, options)

/**
 * Type for event handlers for AbortSignalEventEmitter
 */
export type AbortSignalEvents = {
  abort: (a: undefined) => void
}

/**
 * An event-emitter whose only event is named `abort`.
 */
export type AbortSignalEventEmitter = FreeSwitchEventEmitter<
  keyof AbortSignalEvents,
  AbortSignalEvents
>
