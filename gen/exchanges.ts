import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve, sep } from "node:path"

type Correlator = {
  awaitQuery(id: string): Promise<unknown>
  awaitMutation(id: string, onAck: (ack: { command: string }) => void): Promise<unknown>
  handle(frame: unknown): boolean
  cancel(id: string): void
  rejectAll(err: Error): void
}
export type Step = Readonly<Record<string, unknown>>
export type Exchange = { readonly steps: readonly Step[]; readonly heard: readonly string[] }

const SCRIPTS = 60
const STEPS = 40
const IDS = ["a", "b", "c", "d"]

export const exchanges = async (lib: string): Promise<readonly Exchange[]> => {
  const home = mkdtempSync(resolve(tmpdir(), "spacemolt-sources-"))
  try {
    const make = await published(lib, home)
    const told: Exchange[] = []
    for (let seed = 1; seed <= SCRIPTS; seed += 1) told.push(await play(make(), script(random(seed))))
    return told
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

const published = async (lib: string, home: string): Promise<() => Correlator> => {
  const map = JSON.parse(readFileSync(join(lib, "dist/index.js.map"), "utf8")) as { sources: string[]; sourcesContent: string[] }
  map.sources.forEach((source, at) => {
    const path = /(?:^|\/)src\/(.*)$/.exec(source)?.[1]
    if (path === undefined) return
    const file = resolve(home, path)
    if (!file.startsWith(home + sep)) throw new Error("published source lies outside the source directory")
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, map.sourcesContent[at]!)
  })
  const module = join(home, "transport/correlator.ts")
  if (!existsSync(module)) throw new Error("published source map is missing transport/correlator.ts")
  const { Correlator } = await import(module) as { Correlator: new () => Correlator }
  return () => new Correlator()
}

const random = (seed: number) => {
  let state = seed
  return (below: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return (state >>> 16) % below
  }
}

const script = (pick: (below: number) => number): readonly Step[] => Array.from({ length: STEPS }, () => {
  const id = IDS[pick(IDS.length)]!
  const turn = pick(20)
  if (turn < 7) return { do: "send", id, kind: pick(3) === 0 ? "query" : "mutation" }
  if (turn === 7) return { do: "forget", id }
  if (turn === 8) return { do: "close" }
  return { do: "arrive", frame: frame(pick, id) }
})

const frame = (pick: (below: number) => number, id: string): Step => {
  const command = ["jump", "craft"][pick(2)]
  const tick = pick(100)
  const frames: readonly Step[] = [
    { type: "result", request_id: id, payload: { result: "text", structuredContent: { command, pending: true, message: "queued" } } },
    { type: "result", request_id: id, payload: { result: "text", structuredContent: { details: { pending: true, command }, queue: {} } } },
    { type: "result", request_id: id, payload: { result: { n: tick }, structuredContent: { command, dry_run: true } } },
    { type: "result", request_id: id, payload: { result: "text", structuredContent: { pending: "true", details: [true] } } },
    { type: "result", request_id: id, payload: { result: "text" } },
    { type: "result", request_id: id, payload: { result: "text", structuredContent: [1] } },
    { type: "result", request_id: id },
    { type: "action_result", request_id: id, payload: { command, tick, result: { credits: tick } } },
    { type: "action_result", request_id: id, payload: { command, tick, result: {} } },
    { type: "action_result", request_id: id, payload: { command, result: {} } },
    { type: "action_error", request_id: id, payload: { command, tick, code: "no_fuel", message: "dry" } },
    { type: "action_error", request_id: id, payload: { command, tick, code: 7, message: "dry" } },
    { type: "error", request_id: id, payload: { code: "not_docked", message: "no" } },
    { type: "error", request_id: id, payload: { message: "no" } },
    { type: "action_result", payload: { command, tick, result: {} } },
    { type: "chat_message", request_id: id, payload: {} },
    { type: "pong" },
  ]
  return frames[pick(frames.length)]!
}

const play = async (correlator: Correlator, planned: readonly Step[]): Promise<Exchange> => {
  const kinds = new Map<string, string>()
  const steps: Step[] = []
  const heard: string[] = []
  let now: string[] = []
  const settled = (id: string, text: string): void => {
    kinds.delete(id)
    now.push(`${id} ${text}`)
  }
  for (const step of planned) {
    const id = String(step.id)
    if (step.do === "send" && kinds.has(id)) continue
    now = []
    if (step.do === "send") {
      const kind = String(step.kind)
      kinds.set(id, kind)
      const answer = kind === "query" ? correlator.awaitQuery(id) : correlator.awaitMutation(id, ack => now.push(`${id} accepted ${ack.command}`))
      answer.then(value => settled(id, answered(kind, value)), error => settled(id, refused(error)))
    }
    if (step.do === "forget") {
      correlator.cancel(id)
      if (kinds.delete(id)) now.push(`${id} forgotten`)
    }
    if (step.do === "close") correlator.rejectAll(new Error("closed"))
    if (step.do === "arrive" && !correlator.handle(step.frame)) now.push("unmatched")
    await new Promise(resolve => setImmediate(resolve))
    steps.push(step)
    heard.push([...now].sort().join("; "))
  }
  return { steps, heard }
}

const answered = (kind: string, value: unknown): string => {
  if (kind === "query") return `answered ${JSON.stringify(value)}`
  const { tick, command, delta } = value as { tick: number; command: string; delta: Step }
  if (tick === 0 && Object.keys(delta).join() === "details") return `answered {"structuredContent":${JSON.stringify(delta.details) ?? "null"}}`
  return `done ${command} ${tick} ${JSON.stringify(delta)}`
}

const refused = (error: unknown): string => {
  const { code, command, tick, message } = error as { code?: string; command?: string; tick?: number; message: string }
  if (code === undefined) return message
  return code === "invalid_response" ? "unreadable" : ["refused", code, command, tick].filter(part => part !== undefined).join(" ")
}
