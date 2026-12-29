# blood-spacemolt

[![BloodPkg](https://bloodpkg.org/badge/ericfode/blood-spacemolt.svg)](https://bloodpkg.org/pkg/ericfode/blood-spacemolt/)

The messages of the SpaceMolt WebSocket API v2 as [Blood](https://github.com/anomalyco/blood) types, generated from [`@spacemolt/lib`](https://www.npmjs.com/package/@spacemolt/lib) 25.5.4 (MIT), with one poll loop for many connections and a fake game to test against. It never decides when to log in or what to send.

```sh
blood pkg add github:ericfode/blood-spacemolt@v0.4.0 --path pkg/spacemolt
```

| Entry point | What it does |
|---|---|
| `spacemolt.Command`, `spacemolt.core.Jump`, `spacemolt.market.*`, … | Every published command, one namespace per tool. `kind()` tells a query from a mutation. |
| `spacemolt.Request.of(command, request_id)` | The frame to send. `Request.command()` reads one back. |
| `spacemolt.Batch.read(message)` | Every frame of one WebSocket message. A malformed line is reported and loses only itself. |
| `Frame.message()` | `Welcome`, `LoggedIn`, `Registered`, `Result`, `ActionResult`, `ActionError`, `Error` or `Push`. |
| `spacemolt.core.Jump.reply(body)` | The typed reply of a command. |
| `spacemolt.Farewell.of(code, reason)` | Names the game's close codes and reads the seconds to wait. |
| `spacemolt.Exchange` | Matches replies to requests by `request_id`, for any number in flight. `send` before sending, `arrive` for each frame, `close` when the connection ends. |

`Exchange.arrive` answers `Accepted` when the game queued a mutation, `Settled` once with the final outcome, and `Unmatched` for pushes and for late answers, whose frame still holds the command and tick. `close` returns every request without an outcome and whether the game had accepted it. A `logged_in` frame is `Unmatched` too, as in the published library, so do not register a sign-in with the exchange. A `verify` model covers every order of three requests, and random conversations are compared with the published library.

Words, pushes and union members the library does not list arrive as `.Unlisted` with their text kept. Numbers are `Num`, whole or real. A missing key and a `null` both read as `.None`.

```blood
let jump = spacemolt.Command.Core(.Jump(spacemolt.core.Jump { id: "sol" }))
let text = std.json.encode(spacemolt.Request.of(jump, "1"))

for frame in spacemolt.Batch.read(received).frames {
    match frame.message()? {
        .ActionResult(done) => finish(frame.request_id, done),
        .Push(push) => observe(push),
        _ => {}
    }
}
```

## Connections

`pkg/link` (`spacemolt.link`) holds any number of connections, `ws` or `wss` (TLS 1.3 only), in one thread and one poll loop. It never reconnects. The caller resolves the address and decides when to dial.

| Entry point | What it does |
|---|---|
| `Links.open(terms, roots)`, `Links.close` | The set of connections, its time and size limits and the trusted certificates. |
| `Links.dial(Route.new(url, addr)?)` | Starts a connection and returns its `LinkId`. An old id never reaches a newer connection. |
| `Links.send(id, text)` | `Queued`, `NotOpen`, or `Full` when too much is still unsent. |
| `Links.poll(wait_ms, mut events)` | Moves every connection on. Adds `Opened`, `Heard(text)` and, exactly once for each dial, `Ended` with the reason. |
| `Links.hang_up(id, code, reason)` | Says goodbye. `Ended(.ByUs)` follows. |

```blood
links.poll(50, mut events)?
for event in std.mem.take(mut events) {
    match event.happened {
        .Opened => greet(event.link),
        .Heard(text) => read(event.link, spacemolt.Batch.read(text)),
        .Ended(why) => gone(event.link, why),
    }
}
```

## Fake game

`pkg/fake` (`spacemolt.fake`) is the game as a pure value: `join`, `hear` and `leave` go in with a time, `act` returns what to say. `Rules` set the tick, delays that reorder answers, and how often a frame is dropped, repeated, garbled or the connection cut, all repeatable from a seed. `answer` sets the reply of a command for every pilot and `answer_to` for one, and `heard`, `sign_ins` and `busiest_minute` tell a test what arrived. `pkg/fake_server` (`spacemolt.fake.server`) serves it on localhost, with TLS when given an identity. `Server.open`, `step`, `cut` and `close` are the whole of it, and its tests hold 2,000 signed-in pilots at once.

## Using the packages that open sockets

Both `pkg/link` and `pkg/fake_server` pass on capabilities from Blood's `http` package. To try `spacemolt.link` in a separate project, run `blood new app`, then replace `app/package.blood` with the following manifest. The starter program uses `.Stdio` for its greeting.

```blood
Package {
    name: "app"
    version: "0.1.0"
    entry: "app.main"
    caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
    deps: [
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "tls", source: .Blood, caps: [.Fs] }
        Dep {
            name: "spacemolt.link"
            source: .Git { url: "https://github.com/ericfode/blood-spacemolt.git", tag: "v0.4.0", path: "pkg/link" }
            caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]
        }
    ]
    grants: [
        Grant { via: ["http", "schedule"], caps: [.Clock] }
        Grant { via: ["http", "tls.io"], caps: [.Fs, .Net] }
        Grant { via: ["spacemolt.link", "spacemolt.pipe"], caps: [.Fs, .Net] }
    ]
}
```

From `app/`, run `blood pkg lock` and `blood check`. In a workspace the grants go in `workspace.blood`.

## Checks

Run `blood pkg fetch` in a fresh checkout, then `bash gate.sh` with Blood 0.0.20 and Bun 1.3.14. To follow a new release of `@spacemolt/lib`, raise its version in `gen/package.json` and run `bun install && bun run generate` in `gen/`. Where the game sends something else than the library publishes, `gen/corrections.ts` says so, and the generator stops when a correction no longer applies. The generator also writes a sample of every message, has the TypeScript compiler check it against the published types, and turns it into a round-trip test.

## Status

Early, like Blood itself. It is tested with Blood 0.0.20 and may need changes for later versions. The interface can change between tags, so pin one. The generated types come from `@spacemolt/lib` (MIT, `LICENSE-spacemolt-lib`). This is an unofficial client. You are responsible for following the game's rules and limits.

Bug reports are welcome as issues. Include the Blood version and a small example. For a security problem, use "Report a vulnerability" on the Security tab instead.

MIT license, see [LICENSE](LICENSE).

Other libraries in this set:

- [blood-mcp](https://github.com/ericfode/blood-mcp): Model Context Protocol servers and clients
- [blood-oauth](https://github.com/ericfode/blood-oauth): OAuth 2.1 authorization server
- [blood-passkey](https://github.com/ericfode/blood-passkey): passkey sign-in (WebAuthn)
- [blood-pgkit](https://github.com/ericfode/blood-pgkit): PostgreSQL sessions, transactions with a known outcome, and typed rows
- [blood-workers](https://github.com/ericfode/blood-workers): work in separate processes
- [blood-views](https://github.com/ericfode/blood-views): derived views that update only what changed
