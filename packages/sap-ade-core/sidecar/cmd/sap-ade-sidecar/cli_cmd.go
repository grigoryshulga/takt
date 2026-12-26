package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"runtime"
	"strings"

	"sap-ade-sidecar/internal/protocol"
)

var version = "dev"

func coreVersion() string {
	v := strings.TrimSpace(version)
	if v == "" {
		return "dev"
	}
	return v
}

// runCLICommand dispatches version/help commands for sap-ade-sidecar.
// It returns handled=false for empty args and host/mcp modes so main.go
// can handle them directly.
func runCLICommand(_ context.Context, args []string, stdout, stderr io.Writer) (handled bool, exitCode int) {
	if stdout == nil {
		stdout = io.Discard
	}
	if stderr == nil {
		stderr = io.Discard
	}
	if len(args) == 0 {
		return false, 0
	}

	first := args[0]
	if first == "host" || first == "mcp" || first == "fake-sap" {
		return false, 0
	}

	explicitCLI := false
	cmd := first
	rest := args[1:]
	if cmd == "cli" {
		explicitCLI = true
		if len(rest) == 0 {
			printCLIHelp(stdout)
			return true, 0
		}
		cmd = rest[0]
		rest = rest[1:]
	}

	switch cmd {
	case "version", "--version":
		return true, runCLIVersion(rest, stdout, stderr)
	case "help", "--help", "-h":
		printCLIHelp(stdout)
		return true, 0
	default:
		if explicitCLI {
			fmt.Fprintf(stderr, "sap-ade-sidecar cli: unknown subcommand %q\n\n", cmd)
			printCLIHelp(stderr)
			return true, 2
		}
		return false, 0
	}
}

func printCLIHelp(w io.Writer) {
	fmt.Fprint(w, `sap-ade-sidecar — Pure-Go SAP ADE engine, host daemon, and MCP server

Usage:
  sap-ade-sidecar <mode> [flags]

Daemon & Server Modes:
  host        Bidirectional JSON-RPC 2.0 host daemon over stdio (RFC-0001)
  mcp         Standalone agent MCP server over stdio
  fake-sap    In-memory fake SAP REST server for E2E and staging QA
  (no args)   Legacy env-configured SAP MCP server (SAP_* environment variables)

Utility Commands:
  version     Print core, protocol, Go, and platform version information
  help        Show this help message
`)
}

type cliVersionInfo struct {
	CoreVersion     string `json:"coreVersion"`
	ProtocolVersion string `json:"protocolVersion"`
	GoVersion       string `json:"goVersion"`
	GOOS            string `json:"goos"`
	GOARCH          string `json:"goarch"`
}

func runCLIVersion(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("version", flag.ContinueOnError)
	fs.SetOutput(stderr)
	jsonOut := fs.Bool("json", false, "output version information as JSON")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	info := cliVersionInfo{
		CoreVersion:     coreVersion(),
		ProtocolVersion: protocol.ProtocolVersion,
		GoVersion:       runtime.Version(),
		GOOS:            runtime.GOOS,
		GOARCH:          runtime.GOARCH,
	}
	if *jsonOut {
		enc := json.NewEncoder(stdout)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(info); err != nil {
			fmt.Fprintf(stderr, "version: %v\n", err)
			return 1
		}
		return 0
	}
	fmt.Fprintf(stdout, "sap-ade-sidecar %s (protocol %s, %s, %s/%s)\n",
		info.CoreVersion, info.ProtocolVersion, info.GoVersion, info.GOOS, info.GOARCH)
	return 0
}
