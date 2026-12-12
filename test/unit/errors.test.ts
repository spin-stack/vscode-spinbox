import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { SpinNotFoundError } from "../../src/cli/binary"
import { CliError } from "../../src/cli/client"
import type { ErrorCode, ErrorEnvelope } from "../../src/cli/contract"
import { ACTION_OF, ERROR_CODES } from "../../src/cli/contract"
import {
  BUTTON,
  configureErrors,
  keyToAdd,
  type Retry,
  showCliError,
  showEnvelope,
  TEXT,
} from "../../src/errors"

const vs = vi.hoisted(() => ({
  showErrorMessage: vi.fn(),
  showWarningMessage: vi.fn(),
  showInformationMessage: vi.fn(),
  withProgress: vi.fn(async (_o: unknown, task: () => Promise<unknown>) => task()),
  executeCommand: vi.fn(),
  openExternal: vi.fn(),
  writeText: vi.fn(),
  createTerminal: vi.fn(),
  onDidCloseTerminal: vi.fn(),
}))

vi.mock("vscode", () => ({
  window: {
    showErrorMessage: vs.showErrorMessage,
    showWarningMessage: vs.showWarningMessage,
    showInformationMessage: vs.showInformationMessage,
    withProgress: vs.withProgress,
    createTerminal: vs.createTerminal,
    onDidCloseTerminal: vs.onDidCloseTerminal,
  },
  commands: { executeCommand: vs.executeCommand },
  env: { openExternal: vs.openExternal, clipboard: { writeText: vs.writeText } },
  Uri: { parse: (s: string) => ({ toString: () => s }) },
  ProgressLocation: { Notification: 15 },
  version: "1.120.0",
}))

const cli = { run: vi.fn(), version: vi.fn() }
const output = { appendLine: vi.fn(), show: vi.fn() }

function cliError(code: ErrorCode, extra: Partial<ErrorEnvelope["error"]> = {}): CliError {
  return new CliError({
    error: { code, action: ACTION_OF[code], message: `${code} msg`, ...extra },
  })
}

// The one notification shown: its text and buttons, whichever of error or warning it was.
function shown(): { text: string; buttons: string[] } {
  const calls = [...vs.showErrorMessage.mock.calls, ...vs.showWarningMessage.mock.calls]
  expect(calls).toHaveLength(1)
  const [text, ...buttons] = calls[0] as [string, ...string[]]
  return { text, buttons }
}

function click(button: string | undefined): void {
  vs.showErrorMessage.mockResolvedValueOnce(button)
  vs.showWarningMessage.mockResolvedValueOnce(button)
}

const SPIN = "/opt/spin/bin/spin"

// A terminal the extension opens ends, once it is shown, with the exit code this says.
let exitCode: number | undefined

// A home whose ~/.ssh holds each of names, with nothing else in it.
function home(...names: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "spinbox-home-"))
  for (const name of names) {
    mkdirSync(join(dir, name, ".."), { recursive: true })
    writeFileSync(join(dir, name), "ssh-ed25519 AAAA test\n")
  }
  vi.stubEnv("HOME", dir)
  return dir
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
  vs.withProgress.mockImplementation(async (_o, task) => task())
  cli.version.mockResolvedValue({ cli: "v20261105.01", installation: "v20261104.01" })
  exitCode = 0
  const terminal = { show: vi.fn(), sendText: vi.fn(), exitStatus: undefined as unknown }
  vs.createTerminal.mockReturnValue(terminal)
  vs.onDidCloseTerminal.mockImplementation((listener: (t: unknown) => void) => {
    terminal.exitStatus = { code: exitCode }
    queueMicrotask(() => listener(terminal))
    return { dispose: vi.fn() }
  })
  configureErrors({ cli, output, binary: () => Promise.resolve(SPIN), extensionVersion: "0.0.1" })
})

interface Case {
  code: ErrorCode
  extra?: Partial<ErrorEnvelope["error"]>
  text: string
  button: string
  // Arranged before the error is shown.
  setup?: () => void
  // What choosing the button must have done.
  did: (retry: Retry) => void
  // What showEnvelope answers once the button is chosen: whether the command is worth running
  // again.
  again: boolean
}

const URL = "https://app.spinbox.test/w/ws-1"

const CASES: Case[] = [
  {
    // The update itself is the action; its failure is what the person sees.
    code: "cli_outdated",
    setup: () => cli.run.mockRejectedValue(new Error("no route")),
    text: `${TEXT.cli_outdated} Installing it failed: no route`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
  {
    code: "not_signed_in",
    setup: () => vs.executeCommand.mockResolvedValue(true),
    text: TEXT.not_signed_in,
    button: BUTTON.signIn,
    did: (retry) => {
      expect(vs.executeCommand).toHaveBeenCalledWith("spinbox.signIn")
      expect(retry).toHaveBeenCalledWith(undefined)
    },
    again: true,
  },
  {
    code: "workspace_stopped",
    text: TEXT.workspace_stopped,
    button: BUTTON.start,
    did: (retry) => expect(retry).toHaveBeenCalledWith({ start: true }),
    again: true,
  },
  {
    code: "workspace_failed",
    extra: { url: URL, message: "The disk could not be attached." },
    text: `${TEXT.workspace_failed} The disk could not be attached.`,
    button: BUTTON.dashboard,
    did: () => expect(String(vs.openExternal.mock.calls[0]?.[0])).toBe(URL),
    again: false,
  },
  {
    // spin ssh-key add runs in a terminal with the key spin connects with, and has the passkey
    // confirm it; it ending well retries.
    code: "key_not_enrolled",
    extra: { url: "https://app.spinbox.test/settings/keys" },
    setup: () => home(".ssh/id_ed25519.pub"),
    text: TEXT.key_not_enrolled,
    button: BUTTON.addKey,
    did: (retry) => {
      expect(vs.createTerminal).toHaveBeenCalledWith({
        name: "Spinbox: Add Key",
        shellPath: SPIN,
        shellArgs: [
          "ssh-key",
          "add",
          hostname(),
          join(process.env.HOME ?? "", ".ssh", "id_ed25519.pub"),
        ],
      })
      expect(retry).toHaveBeenCalledWith(undefined)
    },
    again: true,
  },
  {
    code: "no_capacity",
    text: TEXT.no_capacity,
    button: BUTTON.retry,
    did: (retry) => expect(retry).toHaveBeenCalledWith(undefined),
    again: true,
  },
  {
    code: "unreachable",
    text: TEXT.unreachable,
    button: BUTTON.retry,
    did: (retry) => expect(retry).toHaveBeenCalledWith(undefined),
    again: true,
  },
  {
    code: "unavailable",
    text: TEXT.unavailable,
    button: BUTTON.retry,
    did: (retry) => expect(retry).toHaveBeenCalledWith(undefined),
    again: true,
  },
  {
    code: "timed_out",
    text: TEXT.timed_out,
    button: BUTTON.retry,
    did: (retry) => expect(retry).toHaveBeenCalledWith(undefined),
    again: true,
  },
  {
    code: "no_extension_release",
    text: `${TEXT.no_extension_release} no_extension_release msg`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
  {
    // What resolves it is the CLI's message, shown whole.
    code: "no_vscode_server",
    text: `${TEXT.no_vscode_server} no_vscode_server msg`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
  {
    // What failed in the checkout, and what to do about it, is the CLI's message, shown whole.
    code: "project_failed",
    text: `${TEXT.project_failed} project_failed msg`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
  // What was refused is the CLI's message, shown whole, with what internal offers.
  {
    code: "usage",
    text: `${TEXT.usage} usage msg`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
  {
    code: "invalid",
    text: `${TEXT.invalid} invalid msg`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
  {
    code: "not_found",
    text: `${TEXT.not_found} not_found msg`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
  {
    code: "already_exists",
    text: `${TEXT.already_exists} already_exists msg`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
  {
    code: "permission_denied",
    text: `${TEXT.permission_denied} permission_denied msg`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
  {
    code: "not_confirmed",
    text: `${TEXT.not_confirmed} not_confirmed msg`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
  {
    code: "refused",
    text: `${TEXT.refused} refused msg`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
  {
    code: "internal",
    text: `${TEXT.internal} internal msg`,
    button: BUTTON.details,
    did: () => expect(output.show).toHaveBeenCalled(),
    again: false,
  },
]

describe("showCliError", () => {
  it("has one case per code of the contract", () => {
    expect(CASES.map((c) => c.code).sort()).toEqual([...ERROR_CODES].sort())
  })

  it.each(CASES)("$code: shows its text and its button does its action", async (c) => {
    const retry = vi.fn<Retry>().mockResolvedValue(undefined)
    c.setup?.()
    click(c.button)
    await showCliError(cliError(c.code, c.extra), retry)
    expect(shown().text).toBe(c.text)
    expect(shown().buttons).toContain(c.button)
    c.did(retry)
  })

  it.each(CASES)("$code: dismissed, does nothing", async (c) => {
    const retry = vi.fn<Retry>()
    c.setup?.()
    click(undefined)
    await showCliError(cliError(c.code, c.extra), retry)
    expect(retry).not.toHaveBeenCalled()
    expect(vs.executeCommand).not.toHaveBeenCalled()
    expect(vs.openExternal).not.toHaveBeenCalled()
    expect(vs.createTerminal).not.toHaveBeenCalled()
    expect(output.show).not.toHaveBeenCalled()
  })

  it("key_not_enrolled: a terminal that did not end well runs nothing again", async () => {
    const retry = vi.fn<Retry>()
    home(".ssh/id_ed25519.pub")
    exitCode = 1
    click(BUTTON.addKey)
    await showCliError(cliError("key_not_enrolled"), retry)
    expect(vs.createTerminal).toHaveBeenCalledOnce()
    expect(retry).not.toHaveBeenCalled()
  })

  it("key_not_enrolled: with no key, the terminal has the command that makes one and adds it, not run", async () => {
    const dir = home()
    click(BUTTON.addKey)
    await showCliError(cliError("key_not_enrolled"), vi.fn<Retry>())
    expect(vs.createTerminal).toHaveBeenCalledWith({ name: "Spinbox: Add Key" })
    const made = join(dir, ".ssh", "id_ed25519")
    const terminal = vs.createTerminal.mock.results[0]?.value as {
      sendText: ReturnType<typeof vi.fn>
    }
    expect(terminal.sendText).toHaveBeenCalledWith(
      `ssh-keygen -t ed25519 -f "${made}" && "${SPIN}" ssh-key add "${hostname()}" "${made}.pub"`,
      false,
    )
  })

  it("the key added is the one spin connects with: ~/.ssh's usual ones in order, then spin's own", () => {
    expect(keyToAdd(home())).toBeUndefined()
    const spins = home(".spin/ssh/id_ed25519.pub", ".ssh/id_other.pub")
    expect(keyToAdd(spins)).toBe(join(spins, ".spin", "ssh", "id_ed25519.pub"))
    const ecdsa = home(".spin/ssh/id_ed25519.pub", ".ssh/id_ecdsa.pub")
    expect(keyToAdd(ecdsa)).toBe(join(ecdsa, ".ssh", "id_ecdsa.pub"))
    const rsa = home(".ssh/id_ecdsa.pub", ".ssh/id_rsa.pub")
    expect(keyToAdd(rsa)).toBe(join(rsa, ".ssh", "id_rsa.pub"))
    const ed = home(".ssh/id_rsa.pub", ".ssh/id_ed25519.pub")
    expect(keyToAdd(ed)).toBe(join(ed, ".ssh", "id_ed25519.pub"))
  })

  it("cli_outdated: runs spin update and retries, showing nothing", async () => {
    const retry = vi.fn<Retry>().mockResolvedValue(undefined)
    cli.run.mockResolvedValue({})
    await showCliError(cliError("cli_outdated"), retry)
    expect(cli.run).toHaveBeenCalledWith(["update"])
    expect(retry).toHaveBeenCalledOnce()
    expect(vs.showErrorMessage).not.toHaveBeenCalled()
  })

  it("cli_outdated: a failed update shows why, with Show Details", async () => {
    const retry = vi.fn<Retry>()
    cli.run.mockRejectedValue(cliError("unreachable", { message: "no route" }))
    click(BUTTON.details)
    await showCliError(cliError("cli_outdated"), retry)
    expect(retry).not.toHaveBeenCalled()
    expect(shown()).toEqual({
      text: `${TEXT.cli_outdated} Installing it failed: no route`,
      buttons: [BUTTON.details],
    })
    expect(output.show).toHaveBeenCalled()
  })

  it("cli_outdated: still outdated after the update, it stops and shows details", async () => {
    const retry = vi.fn<Retry>().mockRejectedValueOnce(cliError("cli_outdated"))
    cli.run.mockResolvedValue({})
    await showCliError(cliError("cli_outdated"), retry)
    expect(cli.run).toHaveBeenCalledOnce()
    expect(retry).toHaveBeenCalledOnce()
    expect(shown()).toEqual({
      text: `${TEXT.cli_outdated} Spinbox installed it, and the installation still refuses the CLI.`,
      buttons: [BUTTON.details],
    })
  })

  // The installation serves only a CLI of its own release, and refuses one ahead of it as it
  // refuses one behind: what the person reads names the release spin update installs, never
  // "too old".
  it("cli_outdated: names the installation's release, the one it installs, when the CLI said it", async () => {
    const outdated = cliError("cli_outdated", { release: "v20261120.01" })
    const retry = vi.fn<Retry>().mockRejectedValueOnce(outdated)
    cli.run.mockResolvedValue({})
    await showCliError(outdated, retry)
    const said = "This spin CLI is not the release your installation runs (v20261120.01)."
    expect(vs.withProgress.mock.calls[0]?.[0]).toMatchObject({
      title: `${said} Spinbox installs v20261120.01 and tries again.`,
    })
    expect(shown().text).toBe(
      `${said} Spinbox installed v20261120.01, and the installation still refuses the CLI.`,
    )
  })

  it("cli_outdated: without the release, says what is true of a CLI behind or ahead", async () => {
    cli.run.mockRejectedValue(new Error("no route"))
    await showCliError(cliError("cli_outdated"), vi.fn<Retry>())
    expect(TEXT.cli_outdated).toBe("This spin CLI is not the release your installation runs.")
    expect(vs.withProgress.mock.calls[0]?.[0]).toMatchObject({
      title: `${TEXT.cli_outdated} Spinbox installs it and tries again.`,
    })
    expect(shown().text).toBe(`${TEXT.cli_outdated} Installing it failed: no route`)
  })

  it("cli_outdated: a failed install names the release it was installing", async () => {
    cli.run.mockRejectedValue(new Error("no route"))
    await showCliError(cliError("cli_outdated", { release: "v20261120.01" }), vi.fn<Retry>())
    expect(shown().text).toBe(
      "This spin CLI is not the release your installation runs (v20261120.01). Installing v20261120.01 failed: no route",
    )
  })

  // No spin to run: the carried CLI is missing, or spinbox.cliPath names nothing runnable.
  it("no spin to run: says why, and Open Settings opens spinbox.cliPath", async () => {
    const message = "Cannot run spin at /nowhere/spin: spawn /nowhere/spin ENOENT"
    click(BUTTON.settings)
    await showCliError(new SpinNotFoundError(message, "/nowhere/spin"), vi.fn<Retry>())
    expect(shown()).toEqual({ text: message, buttons: [BUTTON.settings] })
    expect(vs.executeCommand).toHaveBeenCalledWith(
      "workbench.action.openSettings",
      "spinbox.cliPath",
    )
  })

  it("no spin to run: dismissed, opens nothing and runs nothing again", async () => {
    const retry = vi.fn<Retry>()
    click(undefined)
    await showCliError(new SpinNotFoundError("Spinbox carries no spin CLI", null), retry)
    expect(vs.executeCommand).not.toHaveBeenCalled()
    expect(retry).not.toHaveBeenCalled()
  })

  it("key_not_enrolled: a spin that cannot be found to add the key says so, with Open Settings", async () => {
    configureErrors({
      cli,
      output,
      binary: () => Promise.reject(new SpinNotFoundError("Spinbox carries no spin CLI", null)),
      extensionVersion: "0.0.1",
    })
    vs.showErrorMessage.mockResolvedValueOnce(BUTTON.addKey).mockResolvedValueOnce(undefined)
    await showCliError(cliError("key_not_enrolled"), vi.fn<Retry>())
    expect(vs.showErrorMessage).toHaveBeenLastCalledWith(
      "Spinbox carries no spin CLI",
      BUTTON.settings,
    )
  })

  it("not_signed_in: a sign-in that did not complete runs nothing again", async () => {
    const retry = vi.fn<Retry>()
    vs.executeCommand.mockResolvedValue(false)
    click(BUTTON.signIn)
    await showCliError(cliError("not_signed_in"), retry)
    expect(vs.executeCommand).toHaveBeenCalledWith("spinbox.signIn")
    expect(retry).not.toHaveBeenCalled()
  })

  it("internal: Copy Diagnostics copies the code, the message and the versions", async () => {
    click(BUTTON.copy)
    await showCliError(cliError("internal"))
    expect(shown().buttons).toEqual([BUTTON.details, BUTTON.copy])
    const copied = String(vs.writeText.mock.calls[0]?.[0])
    for (const s of [
      "internal",
      "internal msg",
      "0.0.1",
      "1.120.0",
      "v20261105.01",
      "v20261104.01",
    ]) {
      expect(copied).toContain(s)
    }
  })

  it("an error that is not a CliError is shown as internal", async () => {
    click(undefined)
    await showCliError(new Error("boom"))
    expect(shown()).toEqual({
      text: `${TEXT.internal} boom`,
      buttons: [BUTTON.details, BUTTON.copy],
    })
  })

  it("a retry that fails again is shown by its own code", async () => {
    const retry = vi.fn<Retry>().mockRejectedValueOnce(cliError("not_signed_in"))
    vs.showErrorMessage.mockResolvedValueOnce(BUTTON.retry)
    await showCliError(cliError("unreachable"), retry)
    expect(vs.showWarningMessage).toHaveBeenCalledWith(TEXT.not_signed_in, BUTTON.signIn)
  })

  it("without a retry or a url, a code shows no button it cannot honour", async () => {
    await showCliError(cliError("no_capacity"))
    expect(shown().buttons).toEqual([])
  })

  it("logs every error to the Spinbox channel", async () => {
    await showCliError(cliError("unreachable"))
    expect(output.appendLine).toHaveBeenCalledWith("[unreachable] unreachable msg")
  })
})

// SpinboxApi.showCliError: Spinbox Remote hands over the envelope its own spin run wrote, and runs
// the command again itself when the answer is true.
describe("showEnvelope", () => {
  const envelope = (
    code: ErrorCode,
    extra: Partial<ErrorEnvelope["error"]> = {},
  ): ErrorEnvelope => ({
    error: { code, action: ACTION_OF[code], message: `${code} msg`, ...extra },
  })

  it.each(CASES)("$code: shows what Spinbox shows, and answers whether to run again", async (c) => {
    c.setup?.()
    click(c.button)
    expect(await showEnvelope(envelope(c.code, c.extra))).toBe(c.again)
    expect(shown().text).toBe(c.text)
    expect(shown().buttons).toContain(c.button)
  })

  it.each(CASES)("$code: dismissed, answers false", async (c) => {
    c.setup?.()
    click(undefined)
    expect(await showEnvelope(envelope(c.code, c.extra))).toBe(false)
  })

  it("cli_outdated: installs the installation's release and answers true, showing nothing", async () => {
    cli.run.mockResolvedValue({})
    expect(await showEnvelope(envelope("cli_outdated", { release: "v20261120.01" }))).toBe(true)
    expect(cli.run).toHaveBeenCalledWith(["update"])
    expect(vs.showErrorMessage).not.toHaveBeenCalled()
  })

  // Spinbox Remote runs the command again itself: the same release refusing the CLI after the
  // install is the install not taking, which must stop rather than install and run without end.
  it("cli_outdated: the same release refused again after the install says it did not take, and answers false", async () => {
    cli.run.mockResolvedValue({})
    const outdated = envelope("cli_outdated", { release: "v20261120.01" })
    expect(await showEnvelope(outdated)).toBe(true)
    click(undefined)
    expect(await showEnvelope(outdated)).toBe(false)
    expect(cli.run).toHaveBeenCalledOnce()
    expect(shown()).toEqual({
      text: "This spin CLI is not the release your installation runs (v20261120.01). Spinbox installed v20261120.01, and the installation still refuses the CLI.",
      buttons: [BUTTON.details],
    })

    // Said once: the next refusal installs again.
    expect(await showEnvelope(outdated)).toBe(true)
    expect(cli.run).toHaveBeenCalledTimes(2)
  })

  it("cli_outdated: an installation that moved to another release since is installed again", async () => {
    cli.run.mockResolvedValue({})
    expect(await showEnvelope(envelope("cli_outdated", { release: "v20261120.01" }))).toBe(true)
    expect(await showEnvelope(envelope("cli_outdated", { release: "v20261121.01" }))).toBe(true)
    expect(cli.run).toHaveBeenCalledTimes(2)
  })

  it("an envelope of a code the contract does not have is internal, with its message", async () => {
    click(BUTTON.retry)
    const answer = await showEnvelope({
      error: { code: "quota_exceeded", action: "retry", message: "The installation said no." },
    })
    expect(answer).toBe(false)
    expect(shown()).toEqual({
      text: `${TEXT.internal} The installation said no.`,
      buttons: [BUTTON.details, BUTTON.copy],
    })
  })

  it.each([
    ["nothing", undefined],
    ["a string", "spin failed"],
    ["an error without a message", { error: { code: "internal" } }],
  ])("%s is internal, and answers false", async (_name, value) => {
    click(undefined)
    expect(await showEnvelope(value)).toBe(false)
    const { text, buttons } = shown()
    expect(text.startsWith(TEXT.internal)).toBe(true)
    expect(buttons).toEqual([BUTTON.details, BUTTON.copy])
  })

  it("never rejects: a notification that fails answers false", async () => {
    vs.showErrorMessage.mockRejectedValue(new Error("the window closed"))
    await expect(showEnvelope(envelope("no_capacity"))).resolves.toBe(false)
  })
})
