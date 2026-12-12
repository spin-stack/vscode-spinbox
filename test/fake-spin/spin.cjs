#!/usr/bin/env node
// A fake spin CLI that answers as the contract in spin-stack/spin#833 and #1605 says the real one does, so
// the extension is tested against every answer and every error code without an installation.
//
// What it answers, per command (version, login, workspace list, code, or any other):
//
//   FAKE_SPIN_ERROR=<code>      every command fails with that code's envelope and exit status
//   FAKE_SPIN_SCENARIO=<file>   a JSON object keyed by command ("version", "workspace list", ...,
//                               "*" for any): {"stdout": [<object>, ...], "stderr": "<text>",
//                               "exit": <n>, "delayMs": <n>, "lineDelayMs": <n between lines>}
//                               or {"error": "<code>", "message",
//                               "action", "release", "workspaceId", "url", "delayMs"}. A command it does not name gets the default answer.
//   FAKE_SPIN_LOGIN_DELAY_MS    how long login waits between its two lines (default 0)
//   FAKE_SPIN_LOG=<file>        every invocation's arguments appended as one JSON line
//
// Each document is written as the real CLI writes it: indented over many lines, but login's and
// code's {"preparing": {...}} steps one to a line (JSON Lines). code writes its steps for a
// server being prepared, then its result, which a scenario writes as its stdout in that order.
//
// With neither, each command answers the contract's example. Without -o json it refuses, exit 2:
// the extension never runs a command without it.
"use strict"

const fs = require("node:fs")

// Each code's action and the status spin exits with for it, as failureKinds in spin's
// cmd/cli/cmd/exitcodes.go pairs them (`spin help exit-codes`).
const KIND_OF = {
  cli_outdated: ["update", 1],
  not_signed_in: ["login", 77],
  workspace_stopped: ["start", 1],
  workspace_failed: ["open_dashboard", 1],
  project_failed: ["details", 1],
  key_not_enrolled: ["add_key", 77],
  no_capacity: ["retry", 75],
  unreachable: ["retry", 69],
  no_extension_release: ["details", 1],
  no_vscode_server: ["details", 1],
  usage: ["help", 64],
  invalid: ["details", 65],
  not_found: ["details", 66],
  already_exists: ["details", 65],
  permission_denied: ["details", 77],
  not_confirmed: ["confirm", 77],
  refused: ["details", 1],
  unavailable: ["retry", 75],
  timed_out: ["retry", 75],
  internal: ["details", 1],
}

const USER = { id: "u-1", email: "dev@example.com", name: "Dev" }
const ENDPOINT = "https://app.spinbox.test"

const WORKSPACE = {
  id: "ws-1",
  name: "my-ws",
  teamId: "t-1",
  hostId: "h-1",
  image: "ghcr.io/spin-stack/base:latest",
  resources: {
    cpuCores: 2,
    memoryMb: 4096,
    diskGb: 20,
    maxCpuCores: 0,
    maxMemoryMb: 0,
    bandwidthMbps: 0,
  },
  state: "WORKSPACE_STATE_RUNNING",
  url: "https://my-ws.spinbox.test",
  env: {},
  createdAt: "2026-11-05T10:00:00Z",
  updatedAt: "2026-11-05T10:01:00Z",
  snapshotCount: 0,
  failureReason: "",
  networkTags: [],
  hostConnected: true,
  waitingReason: "",
  failure: "WORKSPACE_FAILURE_UNSPECIFIED",
  networkWatch: false,
  floorCpuCores: 2,
  floorMemoryMb: 4096,
  quarantineHeld: false,
  allowedActions: ["WORKSPACE_ACTION_STOP", "WORKSPACE_ACTION_SUSPEND", "WORKSPACE_ACTION_DELETE"],
  failureSummary: "",
  readyAt: "2026-11-05T10:01:00Z",
  traceId: "",
  role: "owner",
  accessSigned: true,
  memoryMachineGone: false,
  suspendsFor: "WORKSPACE_EVENT_TYPE_UNSPECIFIED",
  leases: [],
  projectId: "",
  ref: "",
  wakeOnAccess: false,
  suspendedSnapshotId: "",
  fromPrebuildId: "",
  agentMinMemoryMb: 0,
  projectError: "",
}

const DEFAULTS = {
  version: {
    stdout: [
      {
        cli: "v20261105.01",
        profile: "default",
        endpoint: ENDPOINT,
        signedIn: true,
        installation: "v20261105.01",
        user: USER,
      },
    ],
  },
  login: {
    stdout: [
      {
        verificationUrl: `${ENDPOINT}/device?code=ABCD-EFGH`,
        userCode: "ABCD-EFGH",
        expiresIn: 600,
      },
      { profile: "default", endpoint: ENDPOINT, user: USER },
    ],
  },
  "workspace list": { stdout: [{ items: [WORKSPACE] }] },
  code: {
    stdout: [
      {
        workspaceId: "ws-1",
        host: "spin.my-ws",
        folderUri: "vscode-remote://ssh-remote+spin.my-ws/root",
        server: "carried",
      },
    ],
  },
  "*": { stdout: [{}] },
}

// The flags that take a value, so the command is what is left once they are dropped.
const VALUED = new Set([
  "-o",
  "--output",
  "--endpoint",
  "--vscode-commit",
  "--vscode-version",
  "--traceparent",
  "--profile",
])

function parse(argv) {
  const words = []
  let output = "text"
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "-o" || a === "--output") {
      output = argv[++i]
    } else if (a.startsWith("--output=")) {
      output = a.slice("--output=".length)
    } else if (VALUED.has(a)) {
      i++
    } else if (!a.startsWith("-")) {
      words.push(a)
    }
  }
  const command = words[0] === "workspace" ? words.slice(0, 2).join(" ") : (words[0] ?? "")
  return { command, output }
}

function envelope(code, extra) {
  if (!Object.hasOwn(KIND_OF, code)) {
    throw new Error(`fake spin: unknown error code ${code}`)
  }
  // A scenario may set any envelope field, the action among them to answer one that is wrong.
  const fields = {}
  for (const k of ["message", "action", "release", "workspaceId", "url"]) {
    if (extra && k in extra) {
      fields[k] = extra[k]
    }
  }
  return {
    stdout: [
      {
        error: {
          code,
          message: `fake ${code}`,
          action: KIND_OF[code][0],
          ...(code === "cli_outdated" ? { release: "v20261105.01" } : {}),
          ...(code === "key_not_enrolled" ? { url: `${ENDPOINT}/settings/keys` } : {}),
          ...fields,
        },
      },
    ],
    exit: KIND_OF[code][1],
  }
}

function answer(command) {
  if (process.env.FAKE_SPIN_ERROR) {
    return envelope(process.env.FAKE_SPIN_ERROR)
  }
  let scenario = {}
  if (process.env.FAKE_SPIN_SCENARIO) {
    scenario = JSON.parse(fs.readFileSync(process.env.FAKE_SPIN_SCENARIO, "utf8"))
  }
  const a = scenario[command] ?? scenario["*"]
  if (a?.error) {
    return { ...envelope(a.error, a), delayMs: a.delayMs }
  }
  return a ?? DEFAULTS[command] ?? DEFAULTS["*"]
}

// A document as the real CLI writes it (spin's cmd/cli/cmd/output.go): indented over many lines
// (emit), but login's two documents and code's preparing steps each on one line (emitLine).
function encode(command, doc) {
  const line =
    command === "login" ||
    (command === "code" && typeof doc === "object" && doc !== null && "preparing" in doc)
  return line ? JSON.stringify(doc) : JSON.stringify(doc, null, 2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const argv = process.argv.slice(2)
  if (process.env.FAKE_SPIN_LOG) {
    fs.appendFileSync(process.env.FAKE_SPIN_LOG, `${JSON.stringify(argv)}\n`)
  }
  const { command, output } = parse(argv)
  if (output !== "json") {
    process.stderr.write("fake spin: run without -o json\n")
    return 2
  }
  const a = answer(command)
  await sleep(a.delayMs ?? 0)
  if (a.stderr) {
    process.stderr.write(a.stderr)
  }
  const lines = a.stdout ?? []
  for (const [i, line] of lines.entries()) {
    if (command === "login" && i > 0) {
      await sleep(Number(process.env.FAKE_SPIN_LOGIN_DELAY_MS ?? 0))
    }
    if (i > 0) {
      await sleep(a.lineDelayMs ?? 0)
    }
    process.stdout.write(`${encode(command, line)}\n`)
  }
  return a.exit ?? 0
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (err) => {
    process.stderr.write(`${err.message}\n`)
    process.exitCode = 3
  },
)
