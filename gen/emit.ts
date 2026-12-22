import type { Case, Decl, Field, Shape, Test } from "./schema.ts"
import { pascal } from "./schema.ts"

const RESERVED = new Set([
  "fn", "let", "if", "else", "for", "loop", "match", "struct", "enum", "const", "namespace", "test", "move", "mut", "view", "priv",
  "continue", "while", "return", "break", "region", "recur", "self", "true", "false", "assert", "fail", "try", "provide", "scope",
  "fork", "all", "race", "quote", "race_ok", "with_timeout", "dyn", "buf", "simd", "is", "as", "in", "where", "from", "needs",
  "fails", "catch", "extern", "service", "layer", "bundle", "default", "trait", "impl", "type", "linear", "defer", "copy",
  "errdefer", "shareable", "pub", "prop", "requires", "ensures",
])

const WIDEST_DERIVED = 100
const LARGEST_COPY = 64

export const quoted = (word: string): string => `"${word.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\$/g, "$$$$")}"`

const fieldName = (name: string): string => {
  const plain = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9_]/g, "_").toLowerCase()
  const safe = /^[0-9]/.test(plain) ? `n${plain}` : plain
  return RESERVED.has(safe) ? `r#${safe}` : safe
}

export const typeText = (shape: Shape, prefix: string): string => {
  switch (shape.is) {
    case "text": return "str"
    case "num": return `${prefix}Num`
    case "flag": return "bool"
    case "json": return `${prefix}Json`
    case "oneOrMany": return `${prefix}OneOrMany`
    case "list": return `Vec<${typeText(shape.of, prefix)}>`
    case "map": return `Map<str, ${typeText(shape.of, prefix)}>`
    case "named": return `${prefix}${shape.name}`
  }
}

export const declText = (decl: Decl, reference: (shape: Shape) => string): string => {
  switch (decl.is) {
    case "record": return recordText(decl.name, decl.fields, reference)
    case "words": return wordsText(decl.name, decl.words)
    case "union": return unionText(decl.name, decl.cases)
  }
}

const recordText = (name: string, fields: readonly Field[], reference: (shape: Shape) => string): string => {
  if (fields.length === 0) return `@derive(std.Eq, std.Json, Copy)\npub struct ${name} {}\n`
  const lines = fields.map(field => {
    const own = fieldName(field.name)
    const attrs = [
      ...(own.replace(/^r#/, "") === field.name ? [] : [`rename: ${quoted(field.name)}`]),
      ...(field.optional ? ["omit_empty: true"] : []),
    ]
    const type = field.optional || field.nullable ? `Option<${reference(field.shape)}>` : reference(field.shape)
    return `    ${attrs.length > 0 ? `@std.Json(${attrs.join(", ")}) ` : ""}pub ${own}: ${type}${field.optional ? " = .None" : ""}`
  })
  const body = `pub struct ${name} {\n${lines.join("\n")}\n}\n`
  return fields.length > WIDEST_DERIVED ? wideRecordText(name, fields, body, reference) : `@derive(std.Eq, std.Json${copies(fields) ? ", Copy" : ""})\n${body}`
}

const copies = (fields: readonly Field[]): boolean =>
  fields.reduce((bytes, field) => bytes + fieldBytes(field), 0) <= LARGEST_COPY

const fieldBytes = ({ shape, optional, nullable }: Field): number => {
  const tag = optional || nullable ? 8 : 0
  return shape.is === "num" ? 16 + tag : shape.is === "flag" ? 8 : Infinity
}

const wideRecordText = (name: string, fields: readonly Field[], body: string, reference: (shape: Shape) => string): string => {
  const needed = fields.find(field => !field.optional)
  if (needed !== undefined) throw new Error(`${name} is too wide to derive and requires ${needed.name}`)
  return `@derive(std.Eq${copies(fields) ? ", Copy" : ""})
${body.replace(/@std\.Json\([^)]*\) /g, "")}
impl std.Json for ${name} {
    fn to_json(x: Self, mut out: [u8], mut at: u64) {
        let open: u8 = '{'
${fields.map(field => `        put_field(${quoted(field.name)}, x.${fieldName(field.name)}, mut open, mut out, mut at)`).join("\n")}
        close_fields(open, mut out, mut at)
    }
${readerText(name, depth => `${depth}: u64) -> ${name} fails { std.json.Bad } {
        let fields = Map<str, Json>.from_json_at(bytes, mut at, ${depth})?
        ${name} {
${fields.map(field => `            ${fieldName(field.name)}: take_field<${reference(field.shape)}>(fields, ${quoted(field.name)})?,`).join("\n")}
        }
    }`)}
}
`
}

const readerText = (name: string, body: (depth: string) => string): string =>
  `    fn from_json(bytes: [u8], mut at: u64) -> ${name} fails { std.json.Bad } { ${name}.from_json_at(bytes, mut at, 0)? }
    fn from_json_at(bytes: [u8], mut at: u64, ${body("depth")}
    fn absent() -> ${name} fails { std.json.Bad } { fail std.json.Bad { at: 0, expected: "${name}", found: .Missing } }`

const wordsText = (name: string, words: readonly string[]): string => {
  const variants = words.map(word => [pascal(word), word] as const)
  if (new Set(variants.map(([variant]) => variant)).size !== variants.length) throw new Error(`${name} repeats a word`)
  return `@derive(std.Eq, std.Show)
pub enum ${name} {
${variants.map(([variant]) => `    ${variant}`).join("\n")}
    Unlisted(str)
}

pub fn ${name}.of(word: str) -> ${name} {
    match word {
${variants.map(([variant, word]) => `        ${quoted(word)} => .${variant},`).join("\n")}
        _ => .Unlisted(word.clone()),
    }
}

pub fn ${name}.word(x: ${name}) -> str {
    match x {
${variants.map(([variant, word]) => `        .${variant} => ${quoted(word)},`).join("\n")}
        .Unlisted(word) => word.clone(),
    }
}

impl std.Json for ${name} {
    fn to_json(x: Self, mut out: [u8], mut at: u64) { x.word().to_json(mut out, mut at) }
${readerText(name, () => `_depth: u64) -> ${name} fails { std.json.Bad } { ${name}.of(std.json.get_str(bytes, mut at)?) }`)}
}
`
}

const testText = (test: Test): string => {
  switch (test.on) {
    case "has": return `has(seen, ${quoted(test.key)})`
    case "lacks": return `!has(seen, ${quoted(test.key)})`
    case "word": return test.words.length === 1
      ? `says(seen, ${quoted(test.key)}, ${quoted(test.words[0]!)})`
      : `(${test.words.map(word => `says(seen, ${quoted(test.key)}, ${quoted(word)})`).join(" || ")})`
  }
}

const unionText = (name: string, cases: readonly Case[]): string => {
  const write = (entry: Case): string => entry.stamp === undefined
    ? `v.to_json(mut out, mut at)`
    : `put_stamped(${quoted(`{"${entry.stamp.key}":"${entry.stamp.word}"`)}, v, mut out, mut at)`
  return `@derive(std.Eq)
pub enum ${name} {
${cases.map(entry => `    ${entry.variant}(${entry.target})`).join("\n")}
    Unlisted(Json)
}

impl std.Json for ${name} {
    fn to_json(x: Self, mut out: [u8], mut at: u64) {
        match x {
${cases.map(entry => `            .${entry.variant}(v) => ${write(entry)},`).join("\n")}
            .Unlisted(v) => v.to_json(mut out, mut at),
        }
    }
${readerText(name, depth => `${depth}: u64) -> ${name} fails { std.json.Bad } {
        let seen = see(bytes, at)?
${cases.map(entry => `        if ${entry.tests.map(testText).join(" && ")} { return .${entry.variant}(${entry.target}.from_json_at(bytes, mut at, ${depth})?) }`).join("\n")}
        .Unlisted(Json.from_json_at(bytes, mut at, ${depth})?)
    }`)}
}
`
}
