// Command errcodes holds the extension's error codes to the spin CLI's: every code, and the action
// it pairs with, in failureKinds of spin's cmd/cli/cmd package is ACTION_OF in
// src/cli/contract.ts, and nothing else is. A code spin adds or drops is a failure here, not an
// envelope the extension quietly reads as internal (task contract:spin reads spin's package at the
// release versions.yaml pins). The whole package is read, not a file: the codes and the table that
// pairs them live in files of their own, and have moved between them before.
//
//	go run ./hack/errcodes -spin <spin>/cmd/cli/cmd -contract src/cli/contract.ts
package main

import (
	"errors"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

func main() {
	spinDir := flag.String("spin", "", "spin's cmd/cli/cmd package directory")
	contractPath := flag.String("contract", "src/cli/contract.ts", "the extension's contract")
	flag.Parse()
	if err := check(*spinDir, *contractPath); err != nil {
		fmt.Fprintln(os.Stderr, "errcodes:", err)
		os.Exit(1)
	}
	fmt.Println("errcodes: the contract's codes are spin's")
}

func check(spinDir, contractPath string) error {
	spinSrc, err := packageSources(spinDir)
	if err != nil {
		return err
	}
	contractSrc, err := os.ReadFile(contractPath)
	if err != nil {
		return err
	}
	spin, err := spinActions(spinSrc)
	if err != nil {
		return fmt.Errorf("%s: %w", spinDir, err)
	}
	contract, err := contractActions(string(contractSrc))
	if err != nil {
		return fmt.Errorf("%s: %w", contractPath, err)
	}
	if d := diff(spin, contract); len(d) > 0 {
		return errors.New("the contract is not spin's:\n  " + strings.Join(d, "\n  "))
	}
	return nil
}

// packageSources reads each Go file of dir that is not a test, by name.
func packageSources(dir string) (map[string][]byte, error) {
	names, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil {
		return nil, err
	}
	srcs := map[string][]byte{}
	for _, name := range names {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		src, err := os.ReadFile(name)
		if err != nil {
			return nil, err
		}
		srcs[filepath.Base(name)] = src
	}
	if len(srcs) == 0 {
		return nil, fmt.Errorf("%s holds no Go file", dir)
	}
	return srcs, nil
}

// spinActions reads failureKinds: each row a constant of type errorCode, its action, and the status
// spin exits with, which the extension does not read. The constants may be in any file.
func spinActions(srcs map[string][]byte) (map[string]string, error) {
	codes := map[string]string{}
	var table *ast.CompositeLit
	for name, src := range srcs {
		f, err := parser.ParseFile(token.NewFileSet(), name, src, 0)
		if err != nil {
			return nil, err
		}
		for _, decl := range f.Decls {
			gen, ok := decl.(*ast.GenDecl)
			if !ok {
				continue
			}
			for _, spec := range gen.Specs {
				vs, ok := spec.(*ast.ValueSpec)
				if !ok {
					continue
				}
				for i, name := range vs.Names {
					if i >= len(vs.Values) {
						continue
					}
					switch gen.Tok {
					case token.CONST:
						if s, ok := stringLit(vs.Values[i]); ok {
							codes[name.Name] = s
						}
					case token.VAR:
						if lit, ok := vs.Values[i].(*ast.CompositeLit); ok && name.Name == "failureKinds" {
							table = lit
						}
					}
				}
			}
		}
	}
	if table == nil {
		return nil, errors.New("no failureKinds")
	}
	actions := map[string]string{}
	for _, elt := range table.Elts {
		row, ok := elt.(*ast.CompositeLit)
		if !ok || len(row.Elts) < 2 {
			return nil, errors.New("failureKinds holds a row that is no {code, action, status}")
		}
		key, ok := row.Elts[0].(*ast.Ident)
		if !ok {
			return nil, errors.New("failureKinds has a code that is no constant")
		}
		code, ok := codes[key.Name]
		if !ok {
			return nil, fmt.Errorf("failureKinds names %s, which is no string constant", key.Name)
		}
		action, ok := stringLit(row.Elts[1])
		if !ok {
			return nil, fmt.Errorf("failureKinds pairs %s with no string", code)
		}
		actions[code] = action
	}
	return actions, nil
}

func stringLit(e ast.Expr) (string, bool) {
	lit, ok := e.(*ast.BasicLit)
	if !ok || lit.Kind != token.STRING {
		return "", false
	}
	s, err := strconv.Unquote(lit.Value)
	return s, err == nil
}

var (
	tableStart = regexp.MustCompile(`(?m)^export const ACTION_OF = \{$`)
	tableEntry = regexp.MustCompile(`^\s*([a-z_]+): "([a-z_]+)",?$`)
)

// contractActions reads ACTION_OF, one `code: "action",` to a line, up to its closing brace.
func contractActions(src string) (map[string]string, error) {
	start := tableStart.FindStringIndex(src)
	if start == nil {
		return nil, errors.New("no ACTION_OF")
	}
	actions := map[string]string{}
	for _, line := range strings.Split(src[start[1]:], "\n")[1:] {
		if strings.HasPrefix(line, "}") {
			return actions, nil
		}
		m := tableEntry.FindStringSubmatch(line)
		if m == nil {
			return nil, fmt.Errorf("ACTION_OF holds %q, which is no `code: \"action\",`", line)
		}
		actions[m[1]] = m[2]
	}
	return nil, errors.New("ACTION_OF does not end")
}

// diff says, sorted, each code one side has and the other lacks, and each the two pair otherwise.
func diff(spin, contract map[string]string) []string {
	var out []string
	for code, action := range spin {
		got, ok := contract[code]
		switch {
		case !ok:
			out = append(out, fmt.Sprintf("spin writes %s (%s), which the contract lacks", code, action))
		case got != action:
			out = append(out, fmt.Sprintf("%s: spin pairs %s, the contract %s", code, action, got))
		}
	}
	for code := range contract {
		if _, ok := spin[code]; !ok {
			out = append(out, fmt.Sprintf("the contract has %s, which spin no longer writes", code))
		}
	}
	sort.Strings(out)
	return out
}
