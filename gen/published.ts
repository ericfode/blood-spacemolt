import { readFileSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"
import { corrected } from "./corrections.ts"
import { ANYTHING, type Sample } from "./samples.ts"

export type Published = { readonly type: string; readonly variant?: string | undefined; readonly is: string | undefined; readonly value: Sample; readonly text: string }

const IMPORTS = [`import type * as lib from "./dist/index.js"`, `import type * as wire from "./dist/generated/openapi/types.gen.js"`]

export const refusals = (lib: string, samples: readonly Published[]): readonly string[] => {
  const anything = JSON.stringify(ANYTHING)
  const name = join(lib, "samples.ts")
  const named = samples.filter(({ is }) => is !== undefined)
  const lines = named.map(({ is, value }, at) => `const s${at}: ${is} = ${JSON.stringify(value).replaceAll(anything, `(${anything} as never)`)}; void s${at}`)
  const text = [...IMPORTS, ...lines].join("\n")
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true, noEmit: true, skipLibCheck: true, types: [],
  }
  const host = ts.createCompilerHost(options)
  const { getSourceFile, fileExists } = host
  host.getSourceFile = (file, version, ...rest) => {
    if (file === name) return ts.createSourceFile(file, text, version, true)
    if (file.endsWith("/generated/openapi/types.gen.d.ts")) return ts.createSourceFile(file, corrected(readFileSync(file, "utf8")), version, true)
    return getSourceFile.call(host, file, version, ...rest)
  }
  host.fileExists = file => file === name || fileExists.call(host, file)
  const program = ts.createProgram([name], options, host)
  return ts.getPreEmitDiagnostics(program).map(found => {
    const line = found.file === undefined || found.start === undefined ? 0 : found.file.getLineAndCharacterOfPosition(found.start).line
    return `${named[line - IMPORTS.length]?.type ?? "?"}: ${ts.flattenDiagnosticMessageText(found.messageText, " ")}`.slice(0, 400)
  })
}
