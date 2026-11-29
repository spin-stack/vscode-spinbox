// What Spinbox's activate returns, which Spinbox Remote (spin-stack.spinbox-remote) reads as this
// extension's exports. An installation serves only a CLI of its own release, so the two cannot
// run copies of their own: one updated by `spin update` and the other not, a connection keeps
// failing on the copy left behind. Spinbox owns the spin CLI and every word a person reads of its
// failures; Spinbox Remote owns the connection. It declares the same interface on its side, and a
// change to it is a change to both and to apiVersion.
export interface SpinboxApi {
  // The version of this contract. A resolver that finds no exports, or a version it does not
  // know, refuses with "update Spinbox".
  readonly apiVersion: 1

  // The spin CLI Spinbox runs (SpinBinary.path): spinbox.cliPath when set, otherwise the copy the
  // VSIX carries, installed into Spinbox's global storage, which `spin update` replaces. Rejects
  // with a SpinNotFoundError, whose message says why there is none.
  cliPath(): Promise<string>

  // Shows a failure the CLI reported, as its `-o json` error envelope, the way Spinbox shows its
  // own (errors' showEnvelope). Resolves once the person answered and the action ran: true when
  // the command is worth running again now, false when dismissed or when there is nothing to run
  // again. Never rejects; what is no envelope of the contract is shown as internal.
  showCliError(envelope: unknown): Promise<boolean>
}
