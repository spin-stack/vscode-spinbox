import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  fileProxyStatus,
  type ProxyStatus,
  type ProxyStatusSource,
  proxyFailure,
  readProxyStatus,
  SAYS,
  watchProxy,
} from "../../src/remote/proxy"

const HOST = "spin.my-ws"
const T0 = Date.parse("2026-11-12T22:00:00Z")
const at = (ms: number) => new Date(T0 + ms).toISOString()

// A status file as spin writes it since spin#1605, version 2: shared, workspaceId and error left
// out when they have no value.
function status(phase: ProxyStatus["phase"], o: Partial<ProxyStatus> = {}): ProxyStatus {
  return {
    version: 2,
    host: HOST,
    sshPid: 4242,
    phase,
    startedAt: at(0),
    updatedAt: at(1),
    ...o,
  }
}

const KEY_NOT_ENROLLED = {
  code: "key_not_enrolled",
  message: "this machine's key is not enrolled",
  action: "add_key",
  url: "https://app.spinbox.test/settings/keys",
}

// A source that answers each status in turn, then the last one again.
function fixture(...statuses: (ProxyStatus | undefined)[]): ProxyStatusSource {
  let i = 0
  return { read: async () => statuses[Math.min(i++, statuses.length - 1)] }
}

describe("readProxyStatus", () => {
  it("reads a refusal with the CLI's error envelope", () => {
    const body = JSON.stringify({
      version: 2,
      host: HOST,
      sshPid: 4242,
      phase: "refused",
      workspaceId: "ws-1",
      error: KEY_NOT_ENROLLED,
      startedAt: "2026-11-12T22:00:00.123456789Z",
      updatedAt: "2026-11-12T22:00:01.5Z",
    })
    expect(readProxyStatus(body)?.error).toEqual(KEY_NOT_ENROLLED)
  })

  it("reads a shared connection", () => {
    expect(readProxyStatus(JSON.stringify(status("connected", { shared: true })))).toEqual(
      status("connected", { shared: true }),
    )
  })

  it.each([
    // What a spin before spin#1605 left in the directory.
    [
      "version 1",
      {
        version: 1,
        host: HOST,
        ssh_pid: 4242,
        phase: "connected",
        started_at: at(0),
        updated_at: at(1),
      },
    ],
    ["no version", { ...status("connected"), version: undefined }],
    ["an unknown phase", { ...status("connected"), phase: "maybe" }],
    ["no host", { ...status("connected"), host: undefined }],
    ["no pid", { ...status("connected"), sshPid: "4242" }],
    ["a time that is no time", { ...status("connected"), updatedAt: "soon" }],
    ["an error that is no envelope", { ...status("refused"), error: { code: "x" } }],
  ])("is nothing for %s", (_what, v) => {
    expect(readProxyStatus(JSON.stringify(v))).toBeUndefined()
  })

  it("is nothing for a file that is not JSON", () => {
    expect(readProxyStatus('{"version": 1, "ho')).toBeUndefined()
  })
})

describe("fileProxyStatus", () => {
  function dir(files: Record<string, unknown>): string {
    const d = mkdtempSync(join(tmpdir(), "proxy-status-"))
    for (const [name, v] of Object.entries(files)) {
      writeFileSync(join(d, name), typeof v === "string" ? v : JSON.stringify(v))
    }
    return d
  }

  it("reads the window's host's connection, last updated, begun since the window began", async () => {
    const d = dir({
      "100.json": status("failed", {
        sshPid: 100,
        startedAt: at(-60_000),
        updatedAt: at(-59_000),
      }),
      "200.json": status("connected", { sshPid: 200, host: "spin.other", updatedAt: at(9_000) }),
      "300.json": status("resolving", { sshPid: 300, updatedAt: at(1_000) }),
      "400.json": status("connecting", { sshPid: 400, updatedAt: at(2_000) }),
      "500.json": { ...status("connected", { sshPid: 500, updatedAt: at(8_000) }), version: 3 },
      "notes.txt": "not a status",
    })
    expect((await fileProxyStatus(d, HOST, T0).read())?.sshPid).toBe(400)
  })

  it("is nothing before any connection of the host is written", async () => {
    const d = dir({ "100.json": status("failed", { startedAt: at(-1) }) })
    expect(await fileProxyStatus(d, HOST, T0).read()).toBeUndefined()
  })

  it("is nothing for a directory that is not there", async () => {
    expect(await fileProxyStatus(join(tmpdir(), "no-such-status"), HOST, 0).read()).toBeUndefined()
  })
})

describe("proxyFailure", () => {
  it.each([
    ["a refusal", "refused", KEY_NOT_ENROLLED],
    ["a failure", "failed", { code: "no_capacity", action: "retry", message: "full" }],
  ] as const)("is the CLI's envelope, with its action, for %s", (_what, phase, error) => {
    expect(proxyFailure(status(phase, { error }))).toEqual({ envelope: { error } })
  })

  // A release newer than the contract can write a code it does not know yet.
  it("is the message and its page for a code the contract does not know", () => {
    const error = { ...KEY_NOT_ENROLLED, code: "key_revoked" }
    expect(proxyFailure(status("refused", { error }))).toEqual({
      message: `Spinbox could not connect to ${HOST}: ${error.message}`,
      url: error.url,
    })
  })

  it("names the host when there is no error", () => {
    expect(proxyFailure(status("failed"))).toEqual({
      message: `Spinbox could not connect to ${HOST}.`,
    })
  })

  it.each(["resolving", "connecting", "connected"] as const)("is nothing while %s", (phase) => {
    expect(proxyFailure(status(phase))).toBeUndefined()
  })
})

describe("watchProxy", () => {
  const opts = (said: string[]) => ({
    intervalMs: 1,
    timeoutMs: 1_000,
    report: (m: string) => said.push(m),
  })

  it("says each phase once, and answers the refusal", async () => {
    const said: string[] = []
    const refused = status("refused", { error: KEY_NOT_ENROLLED })
    const got = await watchProxy(
      fixture(
        undefined,
        status("resolving"),
        status("resolving"),
        status("connecting"),
        status("connecting"),
        refused,
      ),
      opts(said),
    )
    expect(got).toEqual(refused)
    expect(said).toEqual([SAYS.resolving, SAYS.connecting])
  })

  it.each(["connected", "failed"] as const)("answers %s", async (phase) => {
    expect((await watchProxy(fixture(status(phase)), opts([])))?.phase).toBe(phase)
  })

  it("gives up quietly when nothing is written", async () => {
    const said: string[] = []
    expect(await watchProxy(fixture(undefined), { ...opts(said), timeoutMs: 20 })).toBeUndefined()
    expect(said).toEqual([])
  })
})
