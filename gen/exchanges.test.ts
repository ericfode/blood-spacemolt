import { ok, rejects } from "node:assert/strict"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { exchanges } from "./exchanges.ts"

test("the replay generator cannot reuse the previous library's correlator", async () => {
  const root = mkdtempSync(join(tmpdir(), "spacemolt-"))
  try {
    const lib = join(root, "@spacemolt/lib")
    const map = join(lib, "dist/index.js.map")
    mkdirSync(dirname(map), { recursive: true })
    copyFileSync(new URL("./node_modules/@spacemolt/lib/dist/index.js.map", import.meta.url), map)
    ok((await exchanges(lib)).length > 0)
    writeFileSync(map, JSON.stringify({ sources: [], sourcesContent: [] }))
    await rejects(exchanges(lib), /missing transport\/correlator\.ts/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
