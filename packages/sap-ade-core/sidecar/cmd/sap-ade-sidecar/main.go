package main

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"os/signal"
	"syscall"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"sap-ade-sidecar/internal/engine"
	"sap-ade-sidecar/internal/sap"
)

func main() {
	cv := coreVersion()
	sap.SetClientVersion(cv)
	engine.SetCoreVersion(cv)

	logCfg := sap.LoadLogConfig(os.LookupEnv)
	logger := sap.NewLogger(logCfg, nil)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	args := os.Args[1:]
	if len(args) > 0 {
		switch args[0] {
		case "host":
			os.Exit(runHostMode(ctx, args[1:], os.Stdin, os.Stdout, os.Stderr, logger.WithNS("sidecar:host")))
		case "mcp":
			os.Exit(runMCPMode(ctx, args[1:], os.Stdin, os.Stdout, os.Stderr, logger.WithNS("sidecar:mcp")))
		case "fake-sap":
			os.Exit(runFakeSAPMode(ctx, args[1:], os.Stdout, os.Stderr))
		default:
			if handled, code := runCLICommand(ctx, args, os.Stdout, os.Stderr); handled {
				os.Exit(code)
			}
		}
	}

	config, err := sap.LoadConfig()
	if err != nil {
		fmt.Fprintln(os.Stderr, "sap-ade-sidecar:", logger.Redact(err.Error()))
		os.Exit(1)
	}
	logger = sap.NewLogger(logCfg, config.LogSecrets())
	config.Logger = logger
	mainLog := logger.WithNS("sidecar:main")

	if mainLog.Enabled(ctx, sap.LevelInfo) {
		host := ""
		if u, parseErr := url.Parse(config.BaseURL); parseErr == nil {
			host = u.Host
		}
		mainLog.Info(ctx, "starting sap-ade-sidecar",
			"system", config.System,
			"host", host,
			"writeEnabled", config.WriteEnabled,
			"timeoutMs", config.Timeout.Milliseconds(),
			"allowedNamespaces", len(config.AllowedNamespaces),
		)
	}
	if err = sap.NewServer(config).Run(ctx, &mcp.StdioTransport{}); err != nil && ctx.Err() == nil {
		mainLog.Error(ctx, "protocol error", "err", err.Error())
		os.Exit(1)
	}
}
