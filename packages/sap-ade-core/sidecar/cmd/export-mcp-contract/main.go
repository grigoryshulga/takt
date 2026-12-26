package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"sap-ade-sidecar/internal/agentmcp"
)

func main() {
	outPath := flag.String("out", "", "Write deterministic MCP tools contract JSON to this path (default: stdout)")
	flag.Parse()

	data, err := agentmcp.MarshalMCPToolsContractJSON()
	if err != nil {
		fmt.Fprintf(os.Stderr, "export-mcp-contract: %v\n", err)
		os.Exit(1)
	}

	if *outPath == "" {
		if _, err := os.Stdout.Write(data); err != nil {
			fmt.Fprintf(os.Stderr, "export-mcp-contract: write stdout: %v\n", err)
			os.Exit(1)
		}
		return
	}

	if err := os.MkdirAll(filepath.Dir(*outPath), 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "export-mcp-contract: mkdir: %v\n", err)
		os.Exit(1)
	}
	if err := os.WriteFile(*outPath, data, 0o644); err != nil {
		fmt.Fprintf(os.Stderr, "export-mcp-contract: write %s: %v\n", *outPath, err)
		os.Exit(1)
	}
}
