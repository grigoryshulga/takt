package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"

	"sap-ade-sidecar/internal/fakesaptest"
)

type fakeSAPReadyBanner struct {
	URL    string `json:"url"`
	Status string `json:"status"`
}

// runFakeSAPMode runs `sap-ade-sidecar fake-sap [--listen 127.0.0.1:0]`,
// serving the in-memory fakesaptest HTTP backend for E2E and staging QA.
func runFakeSAPMode(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if ctx == nil {
		ctx = context.Background()
	}
	if stdout == nil {
		stdout = io.Discard
	}
	if stderr == nil {
		stderr = io.Discard
	}

	fs := flag.NewFlagSet("fake-sap", flag.ContinueOnError)
	fs.SetOutput(stderr)
	listenAddr := fs.String("listen", "127.0.0.1:0", "TCP address to listen on")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "sap-ade-sidecar fake-sap: unexpected positional arguments: %s\n", strings.Join(fs.Args(), " "))
		return 2
	}

	ln, err := (&net.ListenConfig{}).Listen(ctx, "tcp", strings.TrimSpace(*listenAddr))
	if err != nil {
		fmt.Fprintf(stderr, "sap-ade-sidecar fake-sap: listen %q: %v\n", *listenAddr, err)
		return 1
	}

	srv := &http.Server{
		Handler:           fakesaptest.New(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	serveErrCh := make(chan error, 1)
	go func() {
		err := srv.Serve(ln)
		if errors.Is(err, http.ErrServerClosed) {
			err = nil
		}
		serveErrCh <- err
	}()

	enc := json.NewEncoder(stdout)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(fakeSAPReadyBanner{
		URL:    formatFakeSAPURL(ln.Addr()),
		Status: "ready",
	}); err != nil {
		_ = srv.Close()
		<-serveErrCh
		fmt.Fprintf(stderr, "sap-ade-sidecar fake-sap: write ready status: %v\n", err)
		return 1
	}

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			_ = srv.Close()
		}
		if err := <-serveErrCh; err != nil {
			fmt.Fprintf(stderr, "sap-ade-sidecar fake-sap: %v\n", err)
			return 1
		}
		return 0
	case err := <-serveErrCh:
		if err != nil {
			fmt.Fprintf(stderr, "sap-ade-sidecar fake-sap: %v\n", err)
			return 1
		}
		return 0
	}
}

func formatFakeSAPURL(addr net.Addr) string {
	raw := addr.String()
	host, port, err := net.SplitHostPort(raw)
	if err != nil {
		return "http://" + raw
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port)
}
