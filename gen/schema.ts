import ts from "typescript"

export type Shape =
  | { readonly is: "text" }
  | { readonly is: "num"; readonly only?: number }
  | { readonly is: "flag"; readonly only?: boolean }
  | { readonly is: "json" }
  | { readonly is: "oneOrMany" }
  | { readonly is: "list"; readonly of: Shape }
  | { readonly is: "map"; readonly of: Shape }
  | { readonly is: "named"; readonly name: string }

export type Field = {
  readonly name: string
  readonly shape: Shape
  readonly optional: boolean
  readonly nullable: boolean
}

export type Test =
  | { readonly on: "word"; readonly key: string; readonly words: readonly string[] }
  | { readonly on: "has"; readonly key: string }
  | { readonly on: "lacks"; readonly key: string }

export type Case = {
  readonly variant: string
  readonly target: string
  readonly tests: readonly Test[]
  readonly stamp: { readonly key: string; readonly word: string } | undefined
}

export type Decl =
  | { readonly is: "record"; readonly name: string; readonly fields: readonly Field[] }
  | { readonly is: "words"; readonly name: string; readonly words: readonly string[] }
  | { readonly is: "union"; readonly name: string; readonly cases: readonly Case[] }

type Body = ts.TypeNode | ts.InterfaceDeclaration

const DISCRIMINATORS = ["action", "kind", "type"]

export const pascal = (word: string): string => {
  const joined = word.split(/[^A-Za-z0-9]+/).filter(part => part.length > 0)
    .map(part => part[0]!.toUpperCase() + part.slice(1)).join("")
  if (joined.length === 0) return "Empty"
  if (joined === "Self") return "Oneself"
  return /^[0-9]/.test(joined) ? `N${joined}` : joined
}

export class Schema {
  readonly decls = new Map<string, Decl>()
  readonly untold: string[] = []
  private readonly bodies = new Map<string, Body>()

  addSource(text: string): readonly string[] {
    const names: string[] = []
    ts.createSourceFile("source.d.ts", text, ts.ScriptTarget.Latest, true).forEachChild(node => {
      if (ts.isTypeAliasDeclaration(node) && node.typeParameters === undefined) {
        this.bodies.set(node.name.text, node.type)
        names.push(node.name.text)
      }
      if (ts.isInterfaceDeclaration(node)) {
        this.bodies.set(node.name.text, node)
        names.push(node.name.text)
      }
    })
    return names
  }

  has(name: string): boolean { return this.bodies.has(name) }

  need(name: string): Shape {
    const body = this.bodies.get(name)
    if (body === undefined) throw new Error(`the published types do not declare ${name}`)
    return this.declare(name, body)
  }

  inline(name: string, typeText: string): Shape {
    let shape: Shape | undefined
    ts.createSourceFile("inline.d.ts", `type Inline = ${typeText}`, ts.ScriptTarget.Latest, true).forEachChild(node => {
      if (ts.isTypeAliasDeclaration(node)) shape = this.shape(name, node.type)
    })
    if (shape === undefined) throw new Error(`cannot read the type of ${name}: ${typeText}`)
    return shape
  }

  record(name: string, fields: readonly Field[]): void { this.put({ is: "record", name, fields }) }

  private put(decl: Decl): void {
    if (this.decls.has(decl.name)) throw new Error(`${decl.name} is declared twice`)
    this.decls.set(decl.name, decl)
  }

  private declare(name: string, body: Body): Shape {
    if (this.decls.has(name)) return { is: "named", name }
    if (ts.isInterfaceDeclaration(body) || ts.isTypeLiteralNode(body)) {
      const members = this.members(body)
      const open = openValue(body)
      if (open !== undefined) return members.length > 0 ? { is: "json" } : this.mapOf(name, open)
      this.decls.set(name, { is: "record", name, fields: [] })
      this.decls.set(name, { is: "record", name, fields: members.flatMap(member => this.field(name, member)) })
      return { is: "named", name }
    }
    return this.shape(name, body)
  }

  private mapOf(name: string, value: ts.TypeNode): Shape {
    const of = this.shape(name, value)
    return of.is === "json" ? { is: "json" } : { is: "map", of }
  }

  private members(body: ts.InterfaceDeclaration | ts.TypeLiteralNode): readonly ts.PropertySignature[] {
    const inherited = ts.isInterfaceDeclaration(body)
      ? (body.heritageClauses ?? []).flatMap(clause => clause.types.flatMap(base => {
        const parent = this.bodies.get(base.expression.getText())
        return parent !== undefined && (ts.isInterfaceDeclaration(parent) || ts.isTypeLiteralNode(parent)) ? this.members(parent) : []
      }))
      : []
    return [...inherited, ...body.members.filter(ts.isPropertySignature)]
  }

  private field(owner: string, member: ts.PropertySignature): readonly Field[] {
    const name = propertyName(member)
    const type = member.type
    if (type === undefined) throw new Error(`${owner}.${name} has no type`)
    if (type.kind === ts.SyntaxKind.UndefinedKeyword || type.kind === ts.SyntaxKind.NeverKeyword) return []
    const [body, nullable] = withoutNull(type)
    return [{
      name,
      shape: body === undefined ? { is: "json" } : this.shape(`${owner}.${pascal(name)}`, body),
      optional: member.questionToken !== undefined,
      nullable,
    }]
  }

  private shape(name: string, type: ts.TypeNode): Shape {
    if (ts.isParenthesizedTypeNode(type)) return this.shape(name, type.type)
    if (ts.isTypeOperatorNode(type)) return this.shape(name, type.type)
    if (ts.isArrayTypeNode(type)) return { is: "list", of: this.shape(name, type.elementType) }
    if (ts.isTypeLiteralNode(type)) return this.declare(name, type)
    if (ts.isTypeReferenceNode(type)) return this.reference(name, type)
    if (ts.isLiteralTypeNode(type)) return this.literal(name, type)
    if (ts.isUnionTypeNode(type)) return this.union(name, type)
    if (type.kind === ts.SyntaxKind.StringKeyword) return { is: "text" }
    if (type.kind === ts.SyntaxKind.NumberKeyword) return { is: "num" }
    if (type.kind === ts.SyntaxKind.BooleanKeyword) return { is: "flag" }
    if (type.kind === ts.SyntaxKind.UnknownKeyword || type.kind === ts.SyntaxKind.NeverKeyword) return { is: "json" }
    throw new Error(`${name} has a type this generator does not read: ${type.getText()}`)
  }

  private reference(name: string, type: ts.TypeReferenceNode): Shape {
    const target = type.typeName.getText()
    const [first, second] = type.typeArguments ?? []
    if ((target === "Array" || target === "ReadonlyArray") && first !== undefined) return { is: "list", of: this.shape(name, first) }
    if (target === "Record" && second !== undefined) return this.mapOf(name, second)
    return this.need(target)
  }

  private literal(name: string, type: ts.LiteralTypeNode): Shape {
    if (ts.isStringLiteral(type.literal)) return this.words(name, [type.literal.text])
    if (ts.isNumericLiteral(type.literal)) return { is: "num", only: Number(type.literal.text) }
    if (type.literal.kind === ts.SyntaxKind.TrueKeyword) return { is: "flag", only: true }
    if (type.literal.kind === ts.SyntaxKind.FalseKeyword) return { is: "flag", only: false }
    throw new Error(`${name} has a literal this generator does not read: ${type.getText()}`)
  }

  private words(name: string, words: readonly string[]): Shape {
    this.put({ is: "words", name, words: [...new Set(words)] })
    return { is: "named", name }
  }

  private union(name: string, type: ts.UnionTypeNode): Shape {
    const words = type.types.map(stringLiteral)
    if (words.every(word => word !== undefined)) return this.words(name, words)
    const texts = type.types.map(part => part.getText())
    if (texts.length === 2 && texts[0] === "string" && texts[1] === "string[]") return { is: "oneOrMany" }
    const members = type.types.flatMap(part => this.unionMembers(name, part))
    if (members.some(member => member === undefined)) return { is: "json" }
    this.decls.set(name, { is: "union", name, cases: [] })
    const cases = this.cases(name, members as readonly Member[])
    if (cases === undefined) {
      this.decls.delete(name)
      this.untold.push(name)
      return { is: "json" }
    }
    this.decls.set(name, { is: "union", name, cases })
    return { is: "named", name }
  }

  private unionMembers(owner: string, part: ts.TypeNode): readonly (Member | undefined)[] {
    if (ts.isParenthesizedTypeNode(part)) return this.unionMembers(owner, part.type)
    if (ts.isUnionTypeNode(part)) return part.types.flatMap(inner => this.unionMembers(owner, inner))
    if (ts.isIntersectionTypeNode(part)) return [this.stamped(owner, part)]
    if (!ts.isTypeReferenceNode(part)) return [undefined]
    const target = part.typeName.getText()
    const body = this.bodies.get(target)
    if (body === undefined) return [undefined]
    if (ts.isInterfaceDeclaration(body) || ts.isTypeLiteralNode(body)) return [this.member(target, new Map())]
    return this.unionMembers(target, body)
  }

  private stamped(owner: string, part: ts.IntersectionTypeNode): Member | undefined {
    const target = part.types.find(ts.isTypeReferenceNode)?.typeName.getText()
    const literal = part.types.find(ts.isTypeLiteralNode)
    if (target === undefined || literal === undefined) return undefined
    if (literal.members.some(member => ts.isPropertySignature(member) && literalWords(member.type).length === 0)) {
      const joined = `${owner}Body`
      this.addSource(`interface ${joined} extends ${target} ${literal.getText()}`)
      return this.member(joined, new Map())
    }
    return this.member(target, new Map(literal.members.filter(ts.isPropertySignature).map(member => [propertyName(member), literalWords(member.type)])))
  }

  private member(target: string, stamp: ReadonlyMap<string, readonly string[]>): Member | undefined {
    const body = this.bodies.get(target)
    if (body === undefined || !(ts.isInterfaceDeclaration(body) || ts.isTypeLiteralNode(body))) return undefined
    this.need(target)
    const own = this.members(body)
    const words = new Map<string, readonly string[]>()
    const absent = new Set<string>()
    for (const field of own) {
      if (field.type?.kind === ts.SyntaxKind.UndefinedKeyword) absent.add(propertyName(field))
      const values = literalWords(field.type)
      if (values.length > 0 && field.questionToken === undefined) words.set(propertyName(field), values)
    }
    for (const [key, values] of stamp) words.set(key, values)
    return {
      target, words, absent,
      keys: new Set(own.map(propertyName)),
      required: own.filter(field => field.questionToken === undefined).map(propertyName),
      stamps: [...stamp].filter(([key]) => !own.some(field => propertyName(field) === key)),
    }
  }

  private cases(name: string, members: readonly Member[]): readonly Case[] | undefined {
    const told = members.map(member => {
      const others = members.filter(other => other !== member)
      const tests = separate(member, others)
      if (tests === undefined) return undefined
      const word = tests.find(test => test.on === "word")
      const stamp = member.stamps[0]
      return {
        variant: word !== undefined && word.words.length === 1 ? pascal(word.words[0]!) : shortName(member.target),
        target: member.target,
        tests,
        stamp: stamp === undefined ? undefined : { key: stamp[0], word: stamp[1][0]! },
      }
    })
    if (told.some(entry => entry === undefined)) return undefined
    const cases = told as readonly Case[]
    const taken = new Map<string, number>()
    for (const { variant } of cases) taken.set(variant, (taken.get(variant) ?? 0) + 1)
    const renamed = cases.map(entry => (taken.get(entry.variant) ?? 0) > 1 ? { ...entry, variant: shortName(entry.target) } : entry)
    if (new Set(renamed.map(entry => entry.variant)).size !== renamed.length) throw new Error(`${name} repeats a variant name`)
    return renamed
  }
}

type Member = {
  readonly target: string
  readonly words: ReadonlyMap<string, readonly string[]>
  readonly absent: ReadonlySet<string>
  readonly keys: ReadonlySet<string>
  readonly required: readonly string[]
  readonly stamps: readonly (readonly [string, readonly string[]])[]
}

const separate = (member: Member, others: readonly Member[]): readonly Test[] | undefined => {
  const tests: Test[] = [...member.absent].map(key => ({ on: "lacks", key }))
  let rivals = others.filter(other => ![...member.absent].some(key => other.required.includes(key)))
  for (const key of DISCRIMINATORS) {
    const words = member.words.get(key)
    if (words === undefined) continue
    const left = rivals.filter(other => other.words.get(key)?.some(word => words.includes(word)) ?? !other.absent.has(key))
    if (left.length === rivals.length && rivals.length > 0) continue
    tests.push({ on: "word", key, words })
    rivals = left
    if (rivals.length === 0) return tests
  }
  if (rivals.length === 0) return tests
  const key = member.required.find(candidate => rivals.every(other => !other.keys.has(candidate)))
  if (key === undefined) return undefined
  return tests.some(test => test.on === "word" && test.key === key) ? tests : [...tests, { on: "has", key }]
}

const shortName = (target: string): string => target.replace(/^Ok(?=[A-Z])/, "").replace(/Response$/, "")

const propertyName = (member: ts.PropertySignature): string =>
  ts.isStringLiteral(member.name) || ts.isIdentifier(member.name) ? member.name.text : member.name.getText()

const stringLiteral = (type: ts.TypeNode): string | undefined =>
  ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal) ? type.literal.text : undefined

const literalWords = (type: ts.TypeNode | undefined): readonly string[] => {
  if (type === undefined) return []
  const words = (ts.isUnionTypeNode(type) ? [...type.types] : [type]).map(stringLiteral)
  return words.every(word => word !== undefined) ? words : []
}

const openValue = (body: ts.InterfaceDeclaration | ts.TypeLiteralNode): ts.TypeNode | undefined =>
  body.members.find(ts.isIndexSignatureDeclaration)?.type

const isNull = (type: ts.TypeNode): boolean => ts.isLiteralTypeNode(type) && type.literal.kind === ts.SyntaxKind.NullKeyword

const withoutNull = (type: ts.TypeNode): readonly [ts.TypeNode | undefined, boolean] => {
  if (!ts.isUnionTypeNode(type) || !type.types.some(isNull)) return [type, false]
  const rest = type.types.filter(part => !isNull(part))
  return [rest.length === 1 ? rest[0] : undefined, true]
}
