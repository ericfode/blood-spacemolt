# blood-spacemolt

The messages of the SpaceMolt WebSocket API v2 as [Blood](https://github.com/anomalyco/blood) types, generated from [`@spacemolt/lib`](https://www.npmjs.com/package/@spacemolt/lib) 24.0.0 (MIT). It never decides when to log in or what to send.

```sh
blood pkg add github:ericfode/blood-spacemolt@<commit> --path pkg/spacemolt
```

| Entry point | What it does |
|---|---|
| `spacemolt.Command`, `spacemolt.core.Jump`, `spacemolt.market.*`, … | Every published command, one namespace per tool. `kind()` tells a query from a mutation. |
| `spacemolt.Request.of(command, request_id)` | The frame to send. `Request.command()` reads one back. |
| `spacemolt.Batch.read(message)` | Every frame of one WebSocket message. A malformed line is reported and loses only itself. |
| `Frame.message()` | `Welcome`, `LoggedIn`, `Registered`, `Result`, `ActionResult`, `ActionError`, `Error` or `Push`. |
| `spacemolt.core.Jump.reply(body)` | The typed reply of a command. |
| `spacemolt.Exchange` | Matches replies to requests by `request_id`, for any number in flight. `send` before sending, `arrive` for each frame, `close` when the connection ends. |

`Exchange.arrive` answers `Accepted` when the game queued a mutation, `Settled` once with the final outcome, and `Unmatched` for pushes and for late answers, whose frame still holds the command and tick. `close` returns every request without an outcome and whether the game had accepted it. A `verify` model covers every order of three requests, and random conversations are compared with the published library.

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

`bash gate.sh` runs every check. To follow a new release of `@spacemolt/lib`, raise its version in `gen/package.json` and run `bun install && bun run generate` in `gen/`. The generator also writes a sample of every message, has the TypeScript compiler check it against the published types, and turns it into a round-trip test.
