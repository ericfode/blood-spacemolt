import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { ACTIONS } from "@spacemolt/lib"
import { corrected } from "./corrections.ts"
import { declText, quoted, typeText } from "./emit.ts"
import { type Exchange, exchanges } from "./exchanges.ts"
import { type Published, refusals } from "./published.ts"
import { Samples } from "./samples.ts"
import { type Decl, type Field, pascal, Schema, type Shape } from "./schema.ts"

const here = dirname(fileURLToPath(import.meta.url))
const lib = join(here, "node_modules/@spacemolt/lib")
const target = join(here, "../pkg/spacemolt/generated")
const read = (path: string): string => readFileSync(join(lib, "dist", path), "utf8")

const PROTOCOL = ["LoggedInPayload", "PendingActionResponse", "RegisteredPayload", "V2GameState", "WelcomePayload"]
const HAND_TYPED_PUSHES = new Map([["ok", "OkPush"], ["fleet", "FleetPush"]])
const REPLIES = new Set(["action_error", "action_result", "error"])
const TYPES_PER_FILE = 60
const SAMPLES_PER_TEST = 20

const main = async (): Promise<void> => {
  const { files: generated, published } = generate()
  const files = new Map([...generated, ["exchange_replay_tests.blood", exchangeFile(await exchanges(lib))]])
  const refused = refusals(lib, published)
  if (refused.length > 0) throw new Error(`the published types refuse ${refused.length} samples:\n${refused.join("\n")}`)
  if (process.argv.includes("--check")) return check(files)
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  for (const [name, text] of files) writeFileSync(join(target, name), text)
  console.log(`wrote ${files.size} files to pkg/spacemolt/generated`)
}

const check = (files: ReadonlyMap<string, string>): void => {
  const present = readdirSync(target)
  const stale = [...files].filter(([name, text]) => !present.includes(name) || readFileSync(join(target, name), "utf8") !== text).map(([name]) => name)
  const extra = present.filter(name => !files.has(name))
  if (stale.length + extra.length > 0) {
    console.error(`generated files differ from @spacemolt/lib: ${[...stale, ...extra].join(", ")}. Run bun run generate in gen/.`)
    process.exit(1)
  }
}

const generate = (): { readonly files: ReadonlyMap<string, string>; readonly published: readonly Published[] } => {
  const schema = new Schema()
  const wire = new Set(schema.addSource(corrected(read("generated/openapi/types.gen.d.ts"))))
  const frames = new Set(schema.addSource(read("push-frames.d.ts")))
  const typed = (name: string): string | undefined => wire.has(name) ? `wire.${name}` : frames.has(name) ? `lib.${name}` : undefined
  const notifications = notificationTypes()
  const roots = [...PROTOCOL, ...notifications.map(([, type]) => type), ...HAND_TYPED_PUSHES.values()]
  for (const name of roots) {
    if (schema.need(name).is !== "named") throw new Error(`${name} did not become a type of its own`)
  }
  const tools = toolsOf(schema)
  if (schema.untold.length > 0) console.log(`kept as Json, because nothing published tells the members apart: ${schema.untold.join(", ")}`)
  const files = new Map<string, string>()
  const decls = [...schema.decls.values()].sort((a, b) => a.name < b.name ? -1 : 1)
  for (let at = 0; at < decls.length; at += TYPES_PER_FILE) {
    files.set(`types_${String(at / TYPES_PER_FILE + 1).padStart(2, "0")}.blood`, typesFile(decls.slice(at, at + TYPES_PER_FILE)))
  }
  for (const tool of tools) files.set(`command_${tool.space}.blood`, toolFile(tool))
  files.set("command.blood", commandFile(tools))
  files.set("push.blood", pushFile(notifications))
  const types = typeSamples(schema, typed)
  const commands = commandSamples(tools)
  const pushes = pushSamples(schema, typed, notifications)
  for (let at = 0; at * TYPES_PER_FILE < types.length; at += 1) {
    files.set(`types_${String(at + 1).padStart(2, "0")}_tests.blood`, testFile("types", types.slice(at * TYPES_PER_FILE, (at + 1) * TYPES_PER_FILE).map(typeTest), at * TYPES_PER_FILE))
  }
  files.set("command_tests.blood", testFile("commands", commands.map(({ text }) => `command_kept(${quoted(text)})?`)))
  files.set("push_tests.blood", testFile("pushes", pushes.map(({ text }) => `push_kept(${quoted(text)})?`)))
  return { files, published: [...types, ...commands, ...pushes] }
}

type Typed = (name: string) => string | undefined

const typeSamples = (schema: Schema, typed: Typed): readonly Published[] =>
  [...schema.decls.values()].filter(decl => decl.is !== "words").sort((a, b) => a.name < b.name ? -1 : 1)
    .flatMap(decl => new Samples(schema.decls).of(decl.name).map(({ variant, value }) => ({ type: decl.name, variant, is: typed(decl.name), value, text: JSON.stringify(value) })))

const typeTest = ({ type, variant, text }: Published): string => {
  const kept = `kept<${type}>(${quoted(text)})?`
  return variant === undefined ? `let _ = ${kept}` : `assert ${kept} is .${variant}(_)`
}

const commandSamples = (tools: readonly Tool[]): readonly Published[] => tools.flatMap(({ tool, actions }) => actions.flatMap(({ action, type, decls }) => {
  const samples = new Samples(new Map(decls.map(decl => [decl.name, decl]))).of(type)
  return samples.map(({ value: payload }) => {
    const empty = Object.keys(payload).length === 0
    const frame = { tool, action, ...(empty ? {} : { payload }), request_id: "r1" }
    return { type, is: empty ? "object" : `NonNullable<Parameters<lib.Commands[${JSON.stringify(tool)}][${JSON.stringify(action)}]>[0]>`, value: payload, text: JSON.stringify(frame) }
  })
}))

const pushSamples = (schema: Schema, typed: Typed, notifications: readonly (readonly [string, string])[]): readonly Published[] =>
  pushRows(notifications).flatMap(({ word, type }) => new Samples(schema.decls).of(type)
    .map(({ value: payload }) => ({ type, is: typed(type), value: payload, text: JSON.stringify({ type: word, payload }) })))

const exchangeFile = (played: readonly Exchange[]): string =>
  `namespace spacemolt\n\n${played.map(({ steps, heard }, at) => `test "exchange ${at + 1} goes as in the published library" {
    exchange_replayed([
${steps.map((step, i) => `        (${quoted(JSON.stringify(step))}, ${quoted(heard[i]!)}),`).join("\n")}
    ])?
}
`).join("\n")}`

const testFile = (what: string, calls: readonly string[], before = 0): string => {
  const tests: string[] = []
  for (let at = 0; at < calls.length; at += SAMPLES_PER_TEST) {
    tests.push(`test "generated ${what} ${before + at + 1} to ${before + Math.min(at + SAMPLES_PER_TEST, calls.length)} read and write back" {\n${calls.slice(at, at + SAMPLES_PER_TEST).map(call => `    ${call}`).join("\n")}\n}\n`)
  }
  return `namespace spacemolt\n\n${tests.join("\n")}`
}

const notificationTypes = (): readonly (readonly [string, string])[] => {
  const map = /interface NotificationPayloads \{([\s\S]*?)\n\}/.exec(read("generated/notifications.gen.d.ts"))?.[1] ?? ""
  const rows = [...map.matchAll(/"([a-z0-9_]+)": (\w+);/g)].map(row => [row[1]!, row[2]!] as const)
  if (rows.length === 0) throw new Error("the published notification map is empty")
  return rows
}

const typesFile = (decls: readonly Decl[]): string =>
  `namespace spacemolt\n\n${decls.map(decl => declText(decl, shape => typeText(shape, ""))).join("\n")}`

type Action = { readonly action: string; readonly kind: "query" | "mutation"; readonly type: string; readonly reply: string | undefined; readonly decls: readonly Decl[] }
type Tool = { readonly tool: string; readonly space: string; readonly actions: readonly Action[] }

const toolsOf = (schema: Schema): readonly Tool[] => {
  const names = [...new Set(Object.values(ACTIONS).map(def => def.tool))].sort()
  return names.map(tool => ({
    tool,
    space: tool === "spacemolt" ? "core" : tool.replace(/^spacemolt_/, ""),
    actions: Object.values(ACTIONS).filter(def => def.tool === tool).sort((a, b) => a.action < b.action ? -1 : 1).map(def => {
      const type = pascal(def.action)
      const own = new Schema()
      const fields: readonly Field[] = def.params.map(param => ({
        name: param.name,
        shape: own.inline(`${type}.${pascal(param.name)}`, param.type),
        optional: !param.required,
        nullable: false,
      }))
      own.record(type, fields)
      return { action: def.action, kind: def.kind, type, reply: replyType(schema, tool, type, def.responseType ?? def.detailsType), decls: [...own.decls.values()].reverse() }
    }),
  }))
}

const replyType = (schema: Schema, tool: string, action: string, published: string | undefined): string | undefined => {
  if (published === undefined) return undefined
  if (schema.has(published)) return typeText(schema.need(published), "spacemolt.")
  return typeText(schema.inline(`${pascal(tool.replace(/^spacemolt_?/, ""))}${action}Reply`, published), "spacemolt.")
}

const toolFile = ({ tool, space, actions }: Tool): string => {
  const own = (decls: readonly Decl[]) => {
    const names = new Set(decls.map(decl => decl.name))
    const reference = (shape: Shape): string => {
      if (shape.is === "list") return `Vec<${reference(shape.of)}>`
      if (shape.is === "map") return `Map<str, ${reference(shape.of)}>`
      return typeText(shape, shape.is === "named" && names.has(shape.name) ? "" : "spacemolt.")
    }
    return decls.map(decl => {
      if (decl.is === "union") throw new Error(`${tool}: a parameter is a union of objects`)
      return declText(decl, reference)
    }).join("\n")
  }
  const texts = actions.map(({ type, reply, decls }) => own(decls) + (reply === undefined ? "" : `
pub fn ${type}.reply(body: spacemolt.Json) -> ${reply} fails { std.json.Bad } { body.read<${reply}>()? }
`))
  return `namespace spacemolt.${space}

@derive(std.Eq)
pub enum Command {
${actions.map(({ type }) => `    ${type}(${type})`).join("\n")}
}

pub fn Command.action(c: Command) -> str {
    match c {
${actions.map(({ type, action }) => `        .${type}(_) => "${action}",`).join("\n")}
    }
}

pub fn Command.payload(c: Command) -> spacemolt.Json {
    match c {
${actions.map(({ type }) => `        .${type}(x) => spacemolt.Json.of(x),`).join("\n")}
    }
}

pub fn Command.read(action: str, payload: spacemolt.Json) -> Option<Command> fails { std.json.Bad } {
    match action {
${actions.map(({ type, action }) => `        "${action}" => .Some(.${type}(payload.read<${type}>()?)),`).join("\n")}
        _ => .None,
    }
}

${texts.join("\n")}`
}

const commandFile = (tools: readonly Tool[]): string => {
  const rows = tools.flatMap(({ tool, actions }) => actions.map(({ action, kind }) => `    ActionInfo { tool: "${tool}", action: "${action}", kind: .${pascal(kind)} }`))
  return `namespace spacemolt

@derive(std.Eq)
pub enum Command {
${tools.map(({ space }) => `    ${pascal(space)}(spacemolt.${space}.Command)`).join("\n")}
}

pub fn Command.tool(c: Command) -> str {
    match c {
${tools.map(({ space, tool }) => `        .${pascal(space)}(_) => "${tool}",`).join("\n")}
    }
}

pub fn Command.action(c: Command) -> str {
    match c {
${tools.map(({ space }) => `        .${pascal(space)}(x) => x.action(),`).join("\n")}
    }
}

pub fn Command.payload(c: Command) -> Json {
    match c {
${tools.map(({ space }) => `        .${pascal(space)}(x) => x.payload(),`).join("\n")}
    }
}

pub fn Command.read(tool: str, action: str, payload: Json) -> Option<Command> fails { std.json.Bad } {
    match tool {
${tools.map(({ space, tool }) => `        "${tool}" => match spacemolt.${space}.Command.read(action, payload)? { .Some(x) => .Some(.${pascal(space)}(x)), .None => .None },`).join("\n")}
        _ => .None,
    }
}

pub const ACTIONS: [ActionInfo; ${rows.length}] = [
${rows.join(",\n")},
]
`
}

const pushRows = (notifications: readonly (readonly [string, string])[]) =>
  notifications.filter(([word]) => !REPLIES.has(word)).map(([word, type]) => ({ word, variant: pascal(word), type: HAND_TYPED_PUSHES.get(word) ?? type }))

const pushFile = (notifications: readonly (readonly [string, string])[]): string => {
  const rows = pushRows(notifications)
  return `namespace spacemolt

@derive(std.Eq)
pub enum Push {
${rows.map(({ variant, type }) => `    ${variant}(${type})`).join("\n")}
    Unlisted { kind: str, payload: Json }
}

pub fn Push.kind(p: Push) -> str {
    match p {
${rows.map(({ variant, word }) => `        .${variant}(_) => "${word}",`).join("\n")}
        .Unlisted { kind, .. } => kind.clone(),
    }
}

pub fn Push.payload(p: Push) -> Json {
    match p {
${rows.map(({ variant }) => `        .${variant}(x) => Json.of(x),`).join("\n")}
        .Unlisted { payload, .. } => payload.clone(),
    }
}

pub fn Push.read(kind: str, payload: Json) -> Push fails { std.json.Bad } {
    match kind {
${rows.map(({ variant, word, type }) => `        "${word}" => .${variant}(payload.read<${type}>()?),`).join("\n")}
        _ => .Unlisted { kind: kind.clone(), payload: payload.clone() },
    }
}
`
}

await main()
