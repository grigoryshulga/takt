package agentmcp

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"sap-ade-sidecar/internal/protocol"
)

func rpcCallJSON(t *testing.T, d *Dispatcher, id protocol.McpIdentity, msg jObj) jObj {
	t.Helper()
	raw, _ := json.Marshal(msg)
	resp, err := d.HandleRequest(context.Background(), id, raw)
	if err != nil {
		t.Fatalf("HandleRequest: %v", err)
	}
	var out jObj
	if err := json.Unmarshal(resp, &out); err != nil {
		t.Fatalf("unmarshal: %v (%s)", err, string(resp))
	}
	return out
}

func TestTasksLifecycleProgressCancelAndTTL(t *testing.T) {
	t.Parallel()
	nowMu := sync.Mutex{}
	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	getNow := func() time.Time { nowMu.Lock(); defer nowMu.Unlock(); return now }
	advance := func(dt time.Duration) { nowMu.Lock(); now = now.Add(dt); nowMu.Unlock() }

	started := make(chan struct{}, 2)
	release := make(chan struct{})
	var notifsMu sync.Mutex
	var notifs []string

	be := &stubBackend{
		onCall: func(ctx context.Context, _ *Scope, tool string, args jObj) (any, error) {
			if tool == "sap_atc" && stringFromMap(args, "objectName") == "ZBLOCK" {
				started <- struct{}{}
				ReportTaskProgress(ctx, 50, 100, "halfway")
				select {
				case <-release:
					return jObj{"done": true}, nil
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			}
			return jObj{"ok": true}, nil
		},
	}
	d := NewDispatcher(DispatcherConfig{
		Backend:      be,
		DisableSpill: true,
		Now:          getNow,
		TaskOptions:  &TaskOptions{DefaultTTL: time.Minute, MaxTTL: 2 * time.Minute, MaxActiveTasks: 2, MaxStoredTasks: 4},
		OnNotification: func(raw json.RawMessage) {
			notifsMu.Lock()
			notifs = append(notifs, string(raw))
			notifsMu.Unlock()
		},
	})
	defer d.Close()
	id := protocol.McpIdentity{WorktreeRoot: "/tmp/wt", ThreadId: "th-tasks"}

	// 1. Start async task on task-capable tool sap_atc
	createResp := rpcCallJSON(t, d, id, jObj{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": jObj{"name": "sap_atc", "arguments": jObj{"action": "check", "objectName": "ZBLOCK"}, "task": jObj{"ttl": 30000}, "_meta": jObj{"progressToken": "p-1"}},
	})
	taskObj := createResp["result"].(jObj)["task"].(jObj)
	tid := taskObj["taskId"].(string)
	if tid == "" || taskObj["status"] != string(TaskStatusWorking) {
		t.Fatalf("unexpected CreateTaskResult: %+v", createResp)
	}
	<-started

	// 2. tasks/get and tasks/list see the working task
	getResp := rpcCallJSON(t, d, id, jObj{"jsonrpc": "2.0", "id": 2, "method": "tasks/get", "params": jObj{"taskId": tid}})
	if getResp["result"].(jObj)["taskId"] != tid {
		t.Fatalf("tasks/get mismatch: %+v", getResp)
	}
	listResp := rpcCallJSON(t, d, id, jObj{"jsonrpc": "2.0", "id": 3, "method": "tasks/list"})
	if len(listResp["result"].(jObj)["tasks"].([]any)) != 1 {
		t.Fatalf("tasks/list mismatch: %+v", listResp)
	}

	// 3. Release and await tasks/result
	close(release)
	resResp := rpcCallJSON(t, d, id, jObj{"jsonrpc": "2.0", "id": 4, "method": "tasks/result", "params": jObj{"taskId": tid}})
	resObj := resResp["result"].(jObj)
	if resObj["isError"] == true || resObj["_meta"].(jObj)["io.modelcontextprotocol/related-task"].(jObj)["taskId"] != tid {
		t.Fatalf("tasks/result mismatch: %+v", resResp)
	}

	// 4. Cancel terminal task fails; TTL expiry prunes it
	cancelTerm := rpcCallJSON(t, d, id, jObj{"jsonrpc": "2.0", "id": 5, "method": "tasks/cancel", "params": jObj{"taskId": tid}})
	if cancelTerm["error"] == nil {
		t.Fatalf("expected error cancelling completed task: %+v", cancelTerm)
	}
	advance(2 * time.Minute)
	expiredResp := rpcCallJSON(t, d, id, jObj{"jsonrpc": "2.0", "id": 6, "method": "tasks/get", "params": jObj{"taskId": tid}})
	if expiredResp["error"] == nil {
		t.Fatalf("expected expired task error: %+v", expiredResp)
	}

	// 5. Non-task tool rejects task param
	badTask := rpcCallJSON(t, d, id, jObj{"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": jObj{"name": "sap_search", "arguments": jObj{"query": "Z*"}, "task": jObj{}}})
	if badTask["error"] == nil {
		t.Fatalf("expected error for task on non-task tool: %+v", badTask)
	}

	// 6. Active task cancellation & Close
	release2 := make(chan struct{})
	be.onCall = func(ctx context.Context, _ *Scope, _ string, _ jObj) (any, error) {
		started <- struct{}{}
		select {
		case <-release2:
			return jObj{"ok": true}, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	c2 := rpcCallJSON(t, d, id, jObj{"jsonrpc": "2.0", "id": 8, "method": "tools/call", "params": jObj{"name": "sap_atc", "arguments": jObj{"action": "variants"}, "task": jObj{}}})
	tid2 := c2["result"].(jObj)["task"].(jObj)["taskId"].(string)
	<-started
	canc := rpcCallJSON(t, d, id, jObj{"jsonrpc": "2.0", "id": 9, "method": "tasks/cancel", "params": jObj{"taskId": tid2}})
	if canc["result"].(jObj)["status"] != string(TaskStatusCancelled) {
		t.Fatalf("expected cancelled status, got %+v", canc)
	}
	resCanc := rpcCallJSON(t, d, id, jObj{"jsonrpc": "2.0", "id": 10, "method": "tasks/result", "params": jObj{"taskId": tid2}})
	if resCanc["error"] == nil {
		t.Fatalf("expected RPC error from cancelled task result: %+v", resCanc)
	}
	notifsMu.Lock()
	nCount := len(notifs)
	notifsMu.Unlock()
	if nCount == 0 {
		t.Fatal("expected progress/status notifications")
	}
	if !TaskStatusCancelled.IsTerminal() || TaskStatusWorking.IsTerminal() {
		t.Fatal("IsTerminal mismatch")
	}
	if _, err := d.tasks.startTask("sap_atc", ptrInt64(0), time.Second, nil, func(context.Context) (any, error) { return nil, errors.New("x") }); err == nil {
		t.Fatal("expected ttl<=0 rejection")
	}
}

func ptrInt64(v int64) *int64 { return &v }
