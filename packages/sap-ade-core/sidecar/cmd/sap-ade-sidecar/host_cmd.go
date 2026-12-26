package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"

	"sap-ade-sidecar/internal/engine"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
)

// runHostMode runs `sap-ade-sidecar host [--state-dir <dir>]`, speaking RFC-0001
// bidirectional NDJSON JSON-RPC 2.0 over stdin/stdout.
func runHostMode(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer, logger *sap.Logger) int {
	fs := flag.NewFlagSet("host", flag.ContinueOnError)
	fs.SetOutput(stderr)
	stateDir := fs.String("state-dir", "", "Directory for persistent SQLite KV store, settings.json, and audit.jsonl")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	eng := engine.NewUnstarted(engine.Options{
		StateDir:    *stateDir,
		Logger:      logger,
		CoreVersion: coreVersion(),
	})
	defer func() {
		_ = eng.Close()
	}()

	conn := protocol.NewConn(stdin, stdout)
	defer func() {
		_ = conn.Close()
	}()

	if err := eng.ServeConn(ctx, conn); err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, io.EOF) {
		if logger != nil {
			fmt.Fprintln(stderr, "sap-ade-sidecar host:", logger.Redact(err.Error()))
		} else {
			fmt.Fprintln(stderr, "sap-ade-sidecar host:", err.Error())
		}
		return 1
	}
	return 0
}
