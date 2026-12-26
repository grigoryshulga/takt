package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/engine"
	"sap-ade-sidecar/internal/sap"
)

// runMCPMode runs `sap-ade-sidecar mcp [--worktree <dir>] [--state-dir <dir>] [--profile <role>]`,
// exposing the 25-tool SAP ADE Agent MCP server over stdio with zero Node.js dependency.
func runMCPMode(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer, logger *sap.Logger) int {
	fs := flag.NewFlagSet("mcp", flag.ContinueOnError)
	fs.SetOutput(stderr)
	worktree := fs.String("worktree", "", "Absolute path to the bound Git worktree (defaults to current directory)")
	stateDir := fs.String("state-dir", "", "Directory for persistent SQLite store and audit.jsonl (defaults to ~/.sap-ade)")
	profileFlag := fs.String("profile", "", "MCP role profile: full | read-only | abap-author | cts-ops")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	root := *worktree
	if root == "" {
		wd, err := os.Getwd()
		if err != nil {
			fmt.Fprintln(stderr, "sap-ade-sidecar mcp: resolve cwd:", err)
			return 1
		}
		root = wd
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		fmt.Fprintln(stderr, "sap-ade-sidecar mcp: resolve worktree:", err)
		return 1
	}

	rawProfile := *profileFlag
	if rawProfile == "" {
		rawProfile = os.Getenv("SAP_ADE_MCP_ROLE_PROFILE")
	}
	roleProfile, err := agentmcp.NormalizeRoleProfile(rawProfile, agentmcp.DefaultRoleProfile)
	if err != nil {
		fmt.Fprintln(stderr, "sap-ade-sidecar mcp:", err)
		return 1
	}

	eng, err := engine.NewStandaloneWithVersion(ctx, absRoot, *stateDir, string(roleProfile), coreVersion())
	if err != nil {
		if logger != nil {
			fmt.Fprintln(stderr, "sap-ade-sidecar mcp:", logger.Redact(err.Error()))
		} else {
			fmt.Fprintln(stderr, "sap-ade-sidecar mcp:", err)
		}
		return 1
	}
	defer func() {
		_ = eng.Close()
	}()
	eng.Start(ctx)

	if err := eng.MCPDispatcher().ServeStdio(ctx, absRoot, roleProfile, stdin, stdout); err != nil &&
		!errors.Is(err, context.Canceled) && !errors.Is(err, io.EOF) {
		if logger != nil {
			fmt.Fprintln(stderr, "sap-ade-sidecar mcp:", logger.Redact(err.Error()))
		} else {
			fmt.Fprintln(stderr, "sap-ade-sidecar mcp:", err)
		}
		return 1
	}
	return 0
}
