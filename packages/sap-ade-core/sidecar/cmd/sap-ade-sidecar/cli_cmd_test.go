package main

import (
	"bytes"
	"context"
	"encoding/json"
	"runtime"
	"strings"
	"testing"

	"sap-ade-sidecar/internal/protocol"
)

func TestRunCLICommandPassthroughForNonCLIModes(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		args []string
	}{
		{name: "nil args", args: nil},
		{name: "empty args", args: []string{}},
		{name: "host mode", args: []string{"host", "--state-dir", "/tmp/state"}},
		{name: "mcp mode", args: []string{"mcp", "--worktree", "/tmp/wt"}},
		{name: "fake-sap mode", args: []string{"fake-sap", "--listen", "127.0.0.1:0"}},
		{name: "unknown top-level arg", args: []string{"--some-legacy-flag"}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var out, errBuf bytes.Buffer
			handled, code := runCLICommand(context.Background(), tc.args, &out, &errBuf)
			if handled {
				t.Fatalf("expected handled=false for %v, got handled=true (exit=%d, stdout=%q, stderr=%q)",
					tc.args, code, out.String(), errBuf.String())
			}
			if code != 0 {
				t.Fatalf("expected exitCode=0 when unhandled, got %d", code)
			}
		})
	}
}

func TestRunCLIVersionAndHelp(t *testing.T) {
	t.Run("version text", func(t *testing.T) {
		var out, errBuf bytes.Buffer
		handled, code := runCLICommand(context.Background(), []string{"version"}, &out, &errBuf)
		if !handled || code != 0 {
			t.Fatalf("version failed: handled=%v code=%d stderr=%q", handled, code, errBuf.String())
		}
		got := out.String()
		for _, want := range []string{coreVersion(), protocol.ProtocolVersion, runtime.Version(), runtime.GOOS, runtime.GOARCH} {
			if !strings.Contains(got, want) {
				t.Errorf("version output %q missing %q", got, want)
			}
		}
	})

	t.Run("--version reflects injected main.version and falls back to dev", func(t *testing.T) {
		prev := version
		t.Cleanup(func() { version = prev })

		version = "  "
		if got := coreVersion(); got != "dev" {
			t.Fatalf("expected empty version fallback to dev, got %q", got)
		}

		version = "2.3.4"
		var out, errBuf bytes.Buffer
		handled, code := runCLICommand(context.Background(), []string{"--version"}, &out, &errBuf)
		if !handled || code != 0 {
			t.Fatalf("--version failed: handled=%v code=%d stderr=%q", handled, code, errBuf.String())
		}
		if !strings.Contains(out.String(), "sap-ade-sidecar 2.3.4 ") {
			t.Fatalf("expected injected version in output, got %q", out.String())
		}
	})

	t.Run("cli version json", func(t *testing.T) {
		var out, errBuf bytes.Buffer
		handled, code := runCLICommand(context.Background(), []string{"cli", "version", "--json"}, &out, &errBuf)
		if !handled || code != 0 {
			t.Fatalf("cli version --json failed: handled=%v code=%d stderr=%q", handled, code, errBuf.String())
		}
		var info cliVersionInfo
		if err := json.Unmarshal(out.Bytes(), &info); err != nil {
			t.Fatalf("invalid JSON: %v\n%s", err, out.String())
		}
		if info.CoreVersion != coreVersion() || info.ProtocolVersion != protocol.ProtocolVersion ||
			info.GoVersion != runtime.Version() || info.GOOS != runtime.GOOS || info.GOARCH != runtime.GOARCH {
			t.Fatalf("unexpected version info: %+v", info)
		}
	})

	for _, helpArgs := range [][]string{{"help"}, {"--help"}, {"-h"}, {"cli"}, {"cli", "help"}} {
		t.Run("help "+strings.Join(helpArgs, "_"), func(t *testing.T) {
			var out, errBuf bytes.Buffer
			handled, code := runCLICommand(context.Background(), helpArgs, &out, &errBuf)
			if !handled || code != 0 {
				t.Fatalf("help %v failed: handled=%v code=%d stderr=%q", helpArgs, handled, code, errBuf.String())
			}
			got := out.String()
			for _, want := range []string{"host", "mcp", "fake-sap", "version", "help"} {
				if !strings.Contains(got, want) {
					t.Errorf("help output missing %q", want)
				}
			}
		})
	}

	t.Run("cli unknown subcommand", func(t *testing.T) {
		var out, errBuf bytes.Buffer
		handled, code := runCLICommand(context.Background(), []string{"cli", "bogus"}, &out, &errBuf)
		if !handled || code != 2 {
			t.Fatalf("expected handled=true exit=2, got handled=%v code=%d", handled, code)
		}
		if !strings.Contains(errBuf.String(), "unknown subcommand") {
			t.Fatalf("expected unknown subcommand message, got %q", errBuf.String())
		}
	})
}
