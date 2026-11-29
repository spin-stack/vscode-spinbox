package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// spinSrc is spin's cmd/cli/cmd as it writes the two: the codes in errcode.go, and failureKinds,
// which pairs each with its action and exit status, in exitcodes.go.
var spinSrc = map[string][]byte{
	"errcode.go":   []byte(errcodeSrc),
	"exitcodes.go": []byte(exitcodesSrc),
}

const errcodeSrc = `package cmd

type errorCode string

const (
	codeNotSignedIn errorCode = "not_signed_in"
	// The key this machine logs in with is none the control plane certifies.
	codeKeyNotEnrolled errorCode = "key_not_enrolled"
	codeInternal       errorCode = "internal"
)

const muxPersist = "10m"
`

const exitcodesSrc = `package cmd

var failureKinds = []failureKind{
	{codeInternal, "details", exitFailed},
	{codeNotSignedIn, "login", exitNotAllowed},
	{codeKeyNotEnrolled, "add_key", exitNotAllowed},
}
`

// withExitcodes is spinSrc with exitcodes.go's text replaced, old by new.
func withExitcodes(old, new string) map[string][]byte {
	return map[string][]byte{
		"errcode.go":   []byte(errcodeSrc),
		"exitcodes.go": []byte(strings.Replace(exitcodesSrc, old, new, 1)),
	}
}

const contractSrc = `export type Action = "login" | "add_key" | "details"

export const ACTION_OF = {
  not_signed_in: "login",
  key_not_enrolled: "add_key",
  internal: "details",
} as const satisfies Record<ErrorCode, Action>
`

func TestSpinActions(t *testing.T) {
	got, err := spinActions(spinSrc)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"not_signed_in": "login", "key_not_enrolled": "add_key", "internal": "details"}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s: got %q, want %q", k, got[k], v)
		}
	}
}

func TestContractActions(t *testing.T) {
	got, err := contractActions(contractSrc)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 || got["key_not_enrolled"] != "add_key" {
		t.Fatalf("got %v", got)
	}
}

// The contract this repository holds parses: the check is never green for reading nothing.
func TestTheContractParses(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "src", "cli", "contract.ts"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := contractActions(string(src))
	if err != nil {
		t.Fatal(err)
	}
	if got["internal"] != "details" {
		t.Fatalf("ACTION_OF read as %v", got)
	}
}

func TestDiff(t *testing.T) {
	for _, tc := range []struct {
		name     string
		contract string
		want     []string
	}{
		{name: "the same", contract: contractSrc},
		{
			name:     "a code spin added",
			contract: strings.Replace(contractSrc, "  key_not_enrolled: \"add_key\",\n", "", 1),
			want:     []string{"spin writes key_not_enrolled (add_key), which the contract lacks"},
		},
		{
			name:     "a code spin dropped",
			contract: strings.Replace(contractSrc, "  internal:", "  no_key_held: \"add_key\",\n  internal:", 1),
			want:     []string{"the contract has no_key_held, which spin no longer writes"},
		},
		{
			name:     "another action",
			contract: strings.Replace(contractSrc, `not_signed_in: "login"`, `not_signed_in: "details"`, 1),
			want:     []string{"not_signed_in: spin pairs login, the contract details"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			spin, err := spinActions(spinSrc)
			if err != nil {
				t.Fatal(err)
			}
			contract, err := contractActions(tc.contract)
			if err != nil {
				t.Fatal(err)
			}
			got := diff(spin, contract)
			if strings.Join(got, "|") != strings.Join(tc.want, "|") {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestRefused(t *testing.T) {
	for _, tc := range []struct {
		name     string
		spin     map[string][]byte
		contract string
		want     string
	}{
		{"no Go file", map[string][]byte{}, contractSrc, "no Go file"},
		{"no table in spin", map[string][]byte{"errcode.go": []byte(errcodeSrc)}, contractSrc, "no failureKinds"},
		{"a code that is no constant", withExitcodes(`{codeInternal, "details"`, `{"internal", "details"`), contractSrc, "no constant"},
		{"a row that is no row", withExitcodes(`{codeInternal, "details", exitFailed},`, `internalKind,`), contractSrc, "no {code"},
		{"no table in the contract", spinSrc, "export const X = {}\n", "no ACTION_OF"},
		{"an entry that is no pair", spinSrc, strings.Replace(contractSrc, `  internal: "details",`, `  ...MORE,`, 1), "no `code"},
		{"a table that does not end", spinSrc, "export const ACTION_OF = {\n  internal: \"details\",", "does not end"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			for name, src := range tc.spin {
				if err := os.WriteFile(filepath.Join(dir, name), src, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			contract := filepath.Join(t.TempDir(), "contract.ts")
			if err := os.WriteFile(contract, []byte(tc.contract), 0o600); err != nil {
				t.Fatal(err)
			}
			err := check(dir, contract)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got %v, want an error holding %q", err, tc.want)
			}
		})
	}
}

// A test file of spin's is not its table: a fixture there names codes spin does not write.
func TestTestFilesAreNotRead(t *testing.T) {
	dir := t.TempDir()
	files := map[string]string{
		"errcode.go":        errcodeSrc,
		"exitcodes.go":      exitcodesSrc,
		"exitcodes_test.go": "package cmd\n\nvar failureKinds = []failureKind{{codeGone, \"details\", exitFailed}}\n",
	}
	for name, src := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(src), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	contract := filepath.Join(t.TempDir(), "contract.ts")
	if err := os.WriteFile(contract, []byte(contractSrc), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := check(dir, contract); err != nil {
		t.Fatal(err)
	}
}
