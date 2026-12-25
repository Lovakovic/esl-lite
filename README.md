# FreeSwitch Event Socket Client

`esl-lite` is a dedicated, optimized, simplified, client-only version of the `esl` package for Node.js.

This package is written in TypeScript, includes JsDoc inline documentation and extensive type definitions (including events), and exposes both CJS and ESM versions.

Like the venerable `esl` package (started in 2011), it is used in production worldwide.

## Which package should I use?

Use `esl` only if server mode is required.

Use `esl-lite` otherwise. Event Socket server-mode does not scale well.

## Installation

```
npm i esl-lite
```

```
yarn add esl-lite
```

## Getting Started

```typescript
import { FreeSwitchClient } from 'esl-lite'
import pino from 'pino'

const logger = pino.default()
const client = new FreeSwitchClient({ logger })

client.on('CHANNEL_CREATE', (msg) => {
  logger.info( msg.body.data, 'new call')

  const uuid = msg.body.uniqueID
  if (uuid) {
    // Send command to a specific channel!
    client.command_uuid(uuid, 'answer', '', 4000).catch( logger.error )
  }
})

// Send generic commands
const res = await client.bgapi('sofia status', 1_000)

// Start a call, but not later than that
await client.bgapi(
  'originate sofia/profile/sip:destination@host &park',
  10_000,
  { dropOnTimeout: true }
)

// For CUSTOM messages with Event-Subclass, use the `.custom` event-emitter.
client.custom.on('conference::maintenance', (msg) => { … })
```

## Exception reporting

`esl-lite` should never `throw` or `reject`. Instead, all methods report errors using custom classes.
These are clearly listed in the TypeScript return types.

There are two exceptions:

- The constructor throws a `RangeError` if `keepAliveDelay` is out of range.
- `onceAsync` waits forever once the client has ended (`client.end()`), unless you use `onceAsync(event, { rejectOnEnd: true })`: the Promise is then rejected with a `FreeSwitchApplicationEndedError`.

## When FreeSwitch cannot be reached

The client reconnects on its own, and subscribes to the events again. Events which occur while there is no connection are lost.

Commands wait in a queue until FreeSwitch is back, and are then sent in order:

- A command is sent **even if its caller already got a `FreeSwitchTimeoutError`**, however late. This is what you want in order to hang up a call.
- A command which was sent, but got no reply before the connection was cut, is sent again. FreeSwitch might execute it twice.
- The queue has no limit: it grows with each command for as long as FreeSwitch is away.

Use `dropOnTimeout` for a command which must not be executed late, such as one which starts a call. It is dropped once it timed out, and leaves the queue:

```typescript
await client.bgapi(
  'originate sofia/profile/sip:destination@host &park',
  10_000,
  { dropOnTimeout: true }
)
```

All the methods which send a command take this option as their last argument. It has its limits:

- It cannot call back a command which is already on its way to FreeSwitch.
- It does not prevent a second call: if the connection is cut before the reply, and is back before the timeout, the command is sent again like any other.

Once logged in, the client does not give up on a connection which is silent but was not closed, since it might recover: the events which are late are then received, while they are lost if the client gives up. Two options of the client, in milliseconds, change this:

| Option           | Default                                                       | What it is good for                                                                                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `replyTimeout`   | `0`: no limit                                                 | A reply got lost, but the connection still works. Commands are sent one at a time, so that all the others wait, and time out, until the connection ends. With this option the client reconnects if there is no reply within that time. |
| `keepAliveDelay` | the system's: on Linux 2 hours, and gives up 11 minutes later | FreeSwitch vanished, and you only listen for events. The client checks an idle connection after this delay, and gives up 10 seconds later. From 1,000 to 32,767,000.                                                                   |

Neither is free of charge:

- `replyTimeout`: use more than twice the longest interruption after which you still want the events. Once the network is back it can take as long again until the system sends the command once more.
- `keepAliveDelay`: whatever its value, the connection is dropped, and the events which are on their way are lost, if FreeSwitch cannot be reached during the 10 seconds of a check.

## Documentation

[FreeSwitchClient](https://shimaore.github.io/esl-lite/classes/client.FreeSwitchClient.html)
is the main class and provides most features.

## Tests

`yarn test` runs the tests which do not need FreeSwitch, `yarn test:live` runs all of them in a container.

## Source

The primary repository is https://g.rie.re/shimaore/esl-lite

Also available on [Github](https://github.com/shimaore/esl-lite) and [Gitlab](https://gitlab.com/shimaore/esl-lite).

## About

Written by [Stéphane Alnet](https://del.igh.tf/ul/stephane-alnet/)

## Changelog

### Unreleased

New options; nothing changes if you do not use them:

- `dropOnTimeout`, for each command: do not send it any more once it timed out.
- `replyTimeout`, for the client: reconnect if a command gets no reply for that long. The command ends with a `FreeSwitchTimeoutError` and is not sent again.
- `keepAliveDelay`, for the client: notice sooner that FreeSwitch vanished if you only listen for events.
- `rejectOnEnd`, for `onceAsync` and `once`: reject the Promise when the client ends.

What you might have to change:

- Replies are complete: `-ERR no such channel: 1234` used to be reported as `-ERR no such channel`, and `+OK Job-UUID: 7f4d…` as `+OK Job-UUID`. Review the places where you compare a reply with a fixed text. The same goes for the values in `text/event-plain` events, if a subclass asks for them.
- The log level set with `log` is set again upon reconnection, where `client.logs` used to go silent. Use `nolog` to stop.
- A refused password, a refused connection (ACL), and a connection dropped by the client are logged as errors. Review your alerts.
- Blank lines and `Content-Length` are removed from commands and their arguments, and a carriage return becomes a newline: they used to break the replies to the commands that followed. Use `sendeventWithBody` to send a text which contains blank lines.
- All the listeners of an event are called, even if one of them throws. If you call `emit` yourself, it throws once they were all called; this is an `AggregateError` if several did.
- A listener which is added while an event is being sent gets the next one, not that one.
- `api` commands, sent by a subclass, return a `FreeSwitchNoReplyError`. They used to close the connection, and to be sent again and again.

Connections:

- If FreeSwitch closes the connection within a second, and does so several times in a row, the client waits longer each time before it tries again, up to 1 second. With a wrong password the first new attempt still follows at once, and the next pause is 100 ms; the client used to try again at once every time, hundreds of times per second. With a refused connection (ACL) the first pause is 200 ms; it used to be 200 ms every time.
- After an error other than `ECONNREFUSED` the pause also grows, up to 1 second; it used to remain the same. After a connection which lasted for a second or more, it starts over from the shortest one.
- An attempt to connect ends after 10 seconds, and the next one follows.
- A connection is dropped if nothing comes from FreeSwitch for 5 minutes while the client waits for the password request, for the reply to the password, or for the end of the connection after a disconnect notice (there, `replyTimeout` applies if it is shorter).
- Commands are not sent before FreeSwitch asks for the password (`auth/request`); they used to get the wrong replies.
- `event json` commands are sent ahead of the commands which are waiting. Do not rely on their order.
- An event with an unknown name no longer closes the connection.
- The password is no longer written to the logs. It was, as a list of bytes, at the `debug` level, and as a warning if the connection was cut during the login: if you keep such logs, consider changing the password. The entries `lite.write completed` and `lite.write failed` contain `login: true` instead of `request` for the commands which the client sends on its own (`auth`, `event json`, and `log` upon reconnection).

As before, a command which was in progress when the connection was cut is sent again, and might be executed twice; and a command which timed out is still sent once FreeSwitch is back.

### v3.0

- simplified: reconnection handling is now hidden
  - commands which got no reply are automatically sent again upon reconnection, and might be executed twice
- expanded documentation
- added `.logs` event emitter

### v2.0

- added automatic `event json` when subscribing to events
- made `.event_json` method private since it is no longer needed
  — added `.custom` event-emitter to properly serve CUSTOM events
