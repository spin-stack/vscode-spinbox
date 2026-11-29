import * as assert from "node:assert/strict"
import { join } from "node:path"
import * as vscode from "vscode"
import type { SpinboxApi } from "../../src/api"
import { COMMANDS } from "../../src/commands"
import { route } from "../../src/remote/resolver"

// Run in VS Code's extension host by @vscode/test-electron: a rejection fails the run.
export async function run(): Promise<void> {
  const ext = vscode.extensions.getExtension("spin-stack.spinbox")
  assert.ok(ext, "spin-stack.spinbox is not loaded")
  const api: SpinboxApi = await ext.activate()
  assert.equal(ext.isActive, true)
  // What Spinbox Remote reads (src/api.ts), from the exports VS Code hands it.
  assert.equal(ext.exports, api)
  assert.equal(api.apiVersion, 1)
  assert.equal(typeof api.showCliError, "function")

  const registered = await vscode.commands.getCommands(true)
  for (const id of COMMANDS) {
    assert.ok(registered.includes(id), `${id} is not registered`)
  }

  // The fake spin's login is the account VS Code's Accounts menu shows for the provider.
  const fakeSpin = join(ext.extensionPath, "test/fake-spin/spin.cjs")
  await vscode.workspace
    .getConfiguration("spinbox")
    .update("cliPath", fakeSpin, vscode.ConfigurationTarget.Global)
  // spinbox.cliPath is the one setting: Spinbox Remote runs the spin it names too.
  assert.equal(await api.cliPath(), fakeSpin)
  // getAccounts, not getSession: VS Code hands a session only to an extension the person allowed
  // to use that account, even the one that registered the provider, and silent never asks.
  const accounts = await vscode.authentication.getAccounts("spinbox")
  assert.deepEqual(
    accounts.map((a) => a.label),
    ["dev@example.com"],
  )

  // The resolver is detected by its activation, which only the proposed API lets through
  // (run.mjs says which of missing, disabled and spin each run is).
  const want = process.env.SPINBOX_WANT_ROUTE
  assert.deepEqual(await route(), want === "spin" ? { spin: true } : { spin: false, because: want })
}
