import { mkdir, readFile, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { applyEdits, modify, type ParseError, parse } from "jsonc-parser"

// VS Code grants a third-party extension a proposed API only when argv.json names it in
// enable-proposed-api, read once at its start. The person's argv.json is JSONC with VS Code's
// comments in it, so it is edited in place rather than rewritten.

const KEY = "enable-proposed-api"

// As VS Code writes argv.json.
const FORMAT = { insertSpaces: false, tabSize: 4, eol: "\n" }

// argvPath answers where VS Code reads argv.json, as its main.ts getArgvConfigPath does: in
// $VSCODE_PORTABLE when it runs portable, otherwise in the data folder its product.json names, in
// the home directory.
export async function argvPath(appRoot: string): Promise<string> {
  const portable = process.env.VSCODE_PORTABLE
  if (portable) {
    return join(portable, "argv.json")
  }
  const product = JSON.parse(await readFile(join(appRoot, "product.json"), "utf8")) as {
    dataFolderName?: unknown
  }
  if (typeof product.dataFolderName !== "string" || product.dataFolderName === "") {
    throw new Error("this VS Code build names no dataFolderName in its product.json")
  }
  return join(homedir(), product.dataFolderName, "argv.json")
}

// withProposedApi answers argv.json's text with id in enable-proposed-api, and everything else as
// it was. It throws on a text that is no JSON object: VS Code starts without a broken argv.json,
// and an edit would only break it further.
export function withProposedApi(text: string, id: string): string {
  if (text.trim() === "") {
    return applyEdits(text, modify(text, [KEY], [id], { formattingOptions: FORMAT }))
  }
  const errors: ParseError[] = []
  const argv: unknown = parse(text, errors, { allowTrailingComma: true })
  if (errors.length > 0 || typeof argv !== "object" || argv === null || Array.isArray(argv)) {
    throw new Error("argv.json is not a JSON object")
  }
  const enabled = (argv as Record<string, unknown>)[KEY]
  if (Array.isArray(enabled) && enabled.includes(id)) {
    return text
  }
  // VS Code reads only an array there, so anything else is replaced.
  const edits = Array.isArray(enabled)
    ? modify(text, [KEY, -1], id, { isArrayInsertion: true, formattingOptions: FORMAT })
    : modify(text, [KEY], [id], { formattingOptions: FORMAT })
  return applyEdits(text, edits)
}

// enableProposedApi adds id to enable-proposed-api in the argv.json at file, which it makes when
// there is none.
export async function enableProposedApi(file: string, id: string): Promise<void> {
  let text = ""
  try {
    text = await readFile(file, "utf8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err
    }
  }
  const edited = withProposedApi(text, id)
  if (edited !== text) {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, edited)
  }
}
