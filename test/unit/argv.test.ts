import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse } from "jsonc-parser"
import { afterEach, describe, expect, it, vi } from "vitest"
import { argvPath, withProposedApi } from "../../src/remote/argv"

const ID = "spin-stack.spinbox-remote"

// The argv.json VS Code writes on its first start: JSONC, tab-indented, with comments.
const VSCODE_ARGV = `// This configuration file allows you to pass permanent command line arguments to VS Code.
// Only a subset of arguments is currently supported to reduce the likelihood of breaking
// the installation.
//
// PLEASE DO NOT CHANGE WITHOUT UNDERSTANDING THE IMPACT
//
// NOTE: Changing this file requires a restart of VS Code.
{
	// Use software rendering instead of hardware accelerated rendering.
	// This can help in cases where you see rendering issues in VS Code.
	// "disable-hardware-acceleration": true,

	// Allows to disable crash reporting.
	// Should restart the app if the value is changed.
	"enable-crash-reporter": true,

	// Unique id used for correlating crash reports sent from this instance.
	// Do not edit this value.
	"crash-reporter-id": "0c5b5e8e-7f5e-4c61-a2a9-6b1d6f3c2e11"
}
`

function comments(text: string): string[] {
  return text.split("\n").filter((l) => l.trim().startsWith("//"))
}

describe("withProposedApi", () => {
  it("adds the resolver to VS Code's own argv.json, keeping its settings and comments", () => {
    const edited = withProposedApi(VSCODE_ARGV, ID)
    expect(parse(edited)).toEqual({
      "enable-crash-reporter": true,
      "crash-reporter-id": "0c5b5e8e-7f5e-4c61-a2a9-6b1d6f3c2e11",
      "enable-proposed-api": [ID],
    })
    expect(comments(edited)).toEqual(comments(VSCODE_ARGV))
  })

  it("keeps the extensions already enabled, and their comment", () => {
    const text = `{\n\t"enable-proposed-api": ["someone.else"] // theirs\n}\n`
    const edited = withProposedApi(text, ID)
    expect(parse(edited)).toEqual({ "enable-proposed-api": ["someone.else", ID] })
    expect(edited).toContain("// theirs")
  })

  it("leaves a file that names the resolver already as it is", () => {
    const text = `{\n\t// mine\n\t"enable-proposed-api": ["${ID}"],\n}\n`
    expect(withProposedApi(text, ID)).toBe(text)
  })

  it("makes a missing or empty file one that names the resolver", () => {
    expect(parse(withProposedApi("", ID))).toEqual({ "enable-proposed-api": [ID] })
    expect(parse(withProposedApi("\n", ID))).toEqual({ "enable-proposed-api": [ID] })
  })

  // An edit would only break it further, and VS Code would start without any of it.
  it.each([
    ["is cut short", '{ "enable-crash-reporter": '],
    ["is no object", '["enable-proposed-api"]'],
  ])("refuses a file that %s", (_why, text) => {
    expect(() => withProposedApi(text, ID)).toThrow(/argv.json/)
  })
})

describe("argvPath", () => {
  afterEach(() => vi.unstubAllEnvs())

  function appRoot(product: object): string {
    const dir = mkdtempSync(join(tmpdir(), "spinbox-approot-"))
    writeFileSync(join(dir, "product.json"), JSON.stringify(product))
    return dir
  }

  it("is in the data folder product.json names, in the home directory", async () => {
    const home = mkdtempSync(join(tmpdir(), "spinbox-home-"))
    vi.stubEnv("HOME", home)
    vi.stubEnv("VSCODE_PORTABLE", "")
    expect(await argvPath(appRoot({ dataFolderName: ".vscode" }))).toBe(
      join(home, ".vscode", "argv.json"),
    )
  })

  it("is in $VSCODE_PORTABLE when VS Code runs portable", async () => {
    const portable = mkdtempSync(join(tmpdir(), "spinbox-portable-"))
    vi.stubEnv("VSCODE_PORTABLE", portable)
    expect(await argvPath(appRoot({ dataFolderName: ".vscode" }))).toBe(join(portable, "argv.json"))
  })

  it("fails on a product.json that names no data folder", async () => {
    vi.stubEnv("VSCODE_PORTABLE", "")
    await expect(argvPath(appRoot({ commit: "abc" }))).rejects.toThrow(/dataFolderName/)
  })
})
