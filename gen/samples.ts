import type { Case, Decl, Field, Shape } from "./schema.ts"

export type Sample = Readonly<Record<string, unknown>>

const TEXTS = ["plain", "with \"quotes\"", "two\nlines", "back\\slash", "caf\u00e9", ""]
const NUMBERS = [7, -3, 2.5, 0, 1700000000000, 0.125]
export const ANYTHING = { any: [1, "two", null] }
const DEEP = 2

export class Samples {
  private turn = 0

  constructor(private readonly decls: ReadonlyMap<string, Decl>) {}

  of(name: string): readonly { readonly variant: string | undefined; readonly value: Sample }[] {
    const decl = this.decl(name)
    switch (decl.is) {
      case "words": throw new Error(`${name} is a word, not an object`)
      case "record": return this.recordSamples(decl.fields).map(value => ({ variant: undefined, value }))
      case "union": return decl.cases.flatMap(entry => this.of(entry.target).map(({ value }) => ({ variant: entry.variant, value: told(entry, value) })))
    }
  }

  private recordSamples(fields: readonly Field[]): readonly Sample[] {
    const full = this.record(fields, 0)
    const least = this.record(fields, DEEP)
    return JSON.stringify(full) === JSON.stringify(least) ? [full] : [full, least]
  }

  private record(fields: readonly Field[], depth: number): Sample {
    return Object.fromEntries(fields.filter(field => !field.optional || depth < DEEP).map(field =>
      [field.name, field.nullable && !field.optional && depth >= DEEP ? null : this.value(field.shape, depth + 1)]))
  }

  private value(shape: Shape, depth: number): unknown {
    switch (shape.is) {
      case "text": return this.next(TEXTS)
      case "num": return shape.only ?? this.next(NUMBERS)
      case "flag": return shape.only ?? this.next([true, false])
      case "json": return ANYTHING
      case "oneOrMany": return this.next(["one", ["one", "two"]])
      case "list": return depth > DEEP ? [] : [this.value(shape.of, depth)]
      case "map": return { key: this.value(shape.of, depth) }
      case "named": return this.named(shape.name, depth)
    }
  }

  private named(name: string, depth: number): unknown {
    const decl = this.decl(name)
    switch (decl.is) {
      case "words": return this.next(decl.words)
      case "record": return this.record(decl.fields, depth)
      case "union": {
        const entry = this.next(decl.cases)
        return told(entry, this.named(entry.target, depth) as Sample)
      }
    }
  }

  private next<T>(from: readonly T[]): T {
    this.turn += 1
    return from[this.turn % from.length]!
  }

  private decl(name: string): Decl {
    const decl = this.decls.get(name)
    if (decl === undefined) throw new Error(`${name} has no declaration to sample`)
    return decl
  }
}

const told = (entry: Case, body: Sample): Sample => {
  const words = Object.fromEntries(entry.tests.flatMap(test => test.on === "word" && test.key in body ? [[test.key, test.words[0]!]] : []))
  return { ...(entry.stamp === undefined ? {} : { [entry.stamp.key]: entry.stamp.word }), ...body, ...words }
}
