package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestRunFakeSAPModeStartHealthAndShutdown(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	stdoutR, stdoutW := io.Pipe()
	t.Cleanup(func() { _ = stdoutR.Close() })

	var stderr bytes.Buffer
	exitCh := make(chan int, 1)
	go func() {
		exitCh <- runFakeSAPMode(ctx, []string{"--listen", "127.0.0.1:0"}, stdoutW, &stderr)
		_ = stdoutW.Close()
	}()
	exited := false
	t.Cleanup(func() {
		cancel()
		if !exited {
			<-exitCh
		}
	})

	lineCh := make(chan string, 1)
	readErrCh := make(chan error, 1)
	go func() {
		line, err := bufio.NewReader(stdoutR).ReadString('\n')
		if err != nil {
			readErrCh <- err
			return
		}
		lineCh <- line
	}()

	var readyLine string
	select {
	case readyLine = <-lineCh:
	case err := <-readErrCh:
		cancel()
		<-exitCh
		exited = true
		t.Fatalf("failed reading ready line: %v (stderr=%q)", err, stderr.String())
	case <-time.After(5 * time.Second):
		cancel()
		<-exitCh
		exited = true
		t.Fatalf("timed out waiting for fake-sap ready line (stderr=%q)", stderr.String())
	}

	var banner fakeSAPReadyBanner
	if err := json.Unmarshal([]byte(readyLine), &banner); err != nil {
		t.Fatalf("invalid ready JSON %q: %v", readyLine, err)
	}
	if banner.Status != "ready" {
		t.Fatalf("expected status=ready, got %+v", banner)
	}
	if !strings.HasPrefix(banner.URL, "http://127.0.0.1:") {
		t.Fatalf("expected http://127.0.0.1:<port> URL, got %q", banner.URL)
	}

	client := &http.Client{Timeout: 5 * time.Second}
	t.Cleanup(client.CloseIdleConnections)

	resp, err := client.Get(banner.URL + "/system/systems")
	if err != nil {
		t.Fatalf("GET /system/systems failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 from /system/systems, got %d", resp.StatusCode)
	}
	var systems []map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&systems); err != nil {
		t.Fatalf("decode /system/systems response: %v", err)
	}
	if len(systems) == 0 || systems[0]["id"] != "DEV" {
		t.Fatalf("unexpected /system/systems payload: %+v", systems)
	}

	bridgeResp, err := client.Get(banner.URL + "/api/ide/bridge/status")
	if err != nil {
		t.Fatalf("GET /api/ide/bridge/status failed: %v", err)
	}
	defer bridgeResp.Body.Close()
	if bridgeResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 from /api/ide/bridge/status, got %d", bridgeResp.StatusCode)
	}

	// Simulate SIGINT/SIGTERM via context cancellation and verify graceful exit.
	cancel()
	select {
	case code := <-exitCh:
		exited = true
		if code != 0 {
			t.Fatalf("expected clean exit code 0, got %d (stderr=%q)", code, stderr.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for fake-sap shutdown")
	}

	if _, err := client.Get(banner.URL + "/system/systems"); err == nil {
		t.Fatalf("expected request after shutdown to fail, but it succeeded")
	}
}

func TestRunFakeSAPModeFlagValidation(t *testing.T) {
	t.Parallel()

	t.Run("help exits 0", func(t *testing.T) {
		var out, errBuf bytes.Buffer
		if code := runFakeSAPMode(context.Background(), []string{"--help"}, &out, &errBuf); code != 0 {
			t.Fatalf("expected exit 0 for --help, got %d (stderr=%q)", code, errBuf.String())
		}
	})

	t.Run("unknown flag exits 2", func(t *testing.T) {
		var out, errBuf bytes.Buffer
		if code := runFakeSAPMode(context.Background(), []string{"--bogus"}, &out, &errBuf); code != 2 {
			t.Fatalf("expected exit 2 for unknown flag, got %d", code)
		}
	})

	t.Run("unexpected positional arg exits 2", func(t *testing.T) {
		var out, errBuf bytes.Buffer
		if code := runFakeSAPMode(context.Background(), []string{"extra"}, &out, &errBuf); code != 2 {
			t.Fatalf("expected exit 2 for positional arg, got %d", code)
		}
	})

	t.Run("invalid listen address exits 1", func(t *testing.T) {
		var out, errBuf bytes.Buffer
		if code := runFakeSAPMode(context.Background(), []string{"--listen", "127.0.0.1:999999"}, &out, &errBuf); code != 1 {
			t.Fatalf("expected exit 1 for invalid listen address, got %d", code)
		}
	})
}
