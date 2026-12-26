package agentmcp

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"maps"
	"sap-ade-sidecar/internal/protocol"
	"slices"
	"sync"
	"time"
)

type TaskStatus string

const (
	TaskStatusWorking       TaskStatus = "working"
	TaskStatusInputRequired TaskStatus = "input_required"
	TaskStatusCompleted     TaskStatus = "completed"
	TaskStatusFailed        TaskStatus = "failed"
	TaskStatusCancelled     TaskStatus = "cancelled"
)

var (
	ErrTaskNotFound = errors.New("task not found or expired")
	ErrTaskTerminal = errors.New("task is already in a terminal status")
	ErrTooManyTasks = errors.New("too many active background tasks")
	rpcTaskCanceled = &protocol.RPCError{Code: protocol.CodeRequestCancelled, Message: "Task was cancelled"}
)

func (s TaskStatus) IsTerminal() bool {
	return s == TaskStatusCompleted || s == TaskStatusFailed || s == TaskStatusCancelled
}

type Task struct {
	TaskID        string     `json:"taskId"`
	Status        TaskStatus `json:"status"`
	StatusMessage string     `json:"statusMessage,omitempty"`
	CreatedAt     string     `json:"createdAt"`
	LastUpdatedAt string     `json:"lastUpdatedAt"`
	TTL           *int64     `json:"ttl"`
	PollInterval  int64      `json:"pollInterval,omitempty"`
}
type CreateTaskResult struct {
	Task Task `json:"task"`
}
type ListTasksResult struct {
	Tasks      []Task `json:"tasks"`
	NextCursor string `json:"nextCursor,omitempty"`
}
type TaskOptions struct {
	DefaultTTL, MaxTTL, PollInterval, ExecutionTimeout time.Duration
	MaxActiveTasks, MaxStoredTasks                     int
}
type NotificationSink func(raw json.RawMessage)
type TaskProgressFunc func(progress, total float64, message string)

func WithTaskProgress(c context.Context, fn TaskProgressFunc) context.Context {
	return withCtx(c, taskProgressKey, fn)
}
func ReportTaskProgress(ctx context.Context, p, tot float64, msg string) {
	if fn := ctxVal[TaskProgressFunc](ctx, taskProgressKey); fn != nil {
		fn(p, tot, msg)
	}
}

type taskRecord struct {
	Task
	exp    time.Time
	cancel context.CancelFunc
	done   chan struct{}
	result *ToolCallResult
	rpcErr *protocol.RPCError
}
type taskManager struct {
	sync.Mutex
	tasks   map[string]*taskRecord
	opts    TaskOptions
	now     func() time.Time
	sink    NotificationSink
	baseCtx context.Context
	cancel  context.CancelFunc
	wg      sync.WaitGroup
}

func newTaskManager(opts *TaskOptions, now func() time.Time, sink NotificationSink) *taskManager {
	o := derefOr(opts, TaskOptions{})
	defTTL := posOr(o.DefaultTTL, 5*time.Minute)
	bCtx, bCancel := context.WithCancel(context.Background())
	return &taskManager{tasks: map[string]*taskRecord{}, opts: TaskOptions{defTTL, max(posOr(o.MaxTTL, time.Hour), defTTL), posOr(o.PollInterval, time.Second), o.ExecutionTimeout, posOr(o.MaxActiveTasks, 16), posOr(o.MaxStoredTasks, 128)}, now: now, sink: sink, baseCtx: bCtx, cancel: bCancel}
}
func (tm *taskManager) pruneLocked(now time.Time) {
	maps.DeleteFunc(tm.tasks, func(_ string, r *taskRecord) bool {
		return r.Status.IsTerminal() && !r.exp.IsZero() && !now.Before(r.exp)
	})
}
func (tm *taskManager) finishLocked(r *taskRecord, st TaskStatus, msg string, now time.Time, res *ToolCallResult, rpcErr *protocol.RPCError) {
	if res != nil {
		if res.Meta == nil {
			res.Meta = jObj{}
		}
		res.Meta["io.modelcontextprotocol/related-task"] = jObj{"taskId": r.TaskID}
	}
	r.Status, r.StatusMessage, r.LastUpdatedAt, r.exp, r.result, r.rpcErr = st, msg, now.Format(time.RFC3339Nano), now.Add(time.Duration(*r.TTL)*time.Millisecond), res, rpcErr
	close(r.done)
}
func (tm *taskManager) startTask(tool string, reqTTLMs *int64, execTimeout time.Duration, progTok any, run func(context.Context) (any, error)) (Task, error) {
	ttl := tm.opts.DefaultTTL
	if reqTTLMs != nil {
		if *reqTTLMs <= 0 {
			return Task{}, errors.New("task.ttl must be a positive integer")
		}
		ttl = min(time.Duration(*reqTTLMs)*time.Millisecond, tm.opts.MaxTTL)
	}
	tm.Lock()
	defer tm.Unlock()
	if tm.baseCtx.Err() != nil {
		return Task{}, errors.New("task manager is closed")
	}
	now, active := nowUTC(tm.now), 0
	tm.pruneLocked(now)
	for id, r := range tm.tasks {
		if !r.Status.IsTerminal() {
			active++
		} else if len(tm.tasks) >= tm.opts.MaxStoredTasks {
			delete(tm.tasks, id)
		}
	}
	if active >= tm.opts.MaxActiveTasks || len(tm.tasks) >= tm.opts.MaxStoredTasks {
		return Task{}, ErrTooManyTasks
	}
	id, ttlMs, ts, to := uuid.NewString(), max(ttl.Milliseconds(), 1), now.Format(time.RFC3339Nano), cmp.Or(tm.opts.ExecutionTimeout, execTimeout)
	tCtx, tCancel := context.WithTimeout(tm.baseCtx, pick(to > 0, to, 24*time.Hour))
	r := &taskRecord{Task{id, TaskStatusWorking, "Running " + tool, ts, ts, &ttlMs, tm.opts.PollInterval.Milliseconds()}, time.Time{}, tCancel, make(chan struct{}), nil, nil}
	tm.tasks[id] = r
	tm.wg.Add(1)
	go func() {
		defer func() { tCancel(); tm.wg.Done() }()
		v, err := run(WithTaskProgress(tCtx, func(p, tot float64, msg string) {
			tm.Lock()
			ok := !r.Status.IsTerminal()
			if ok {
				r.LastUpdatedAt, r.StatusMessage = nowUTC(tm.now).Format(time.RFC3339Nano), cmp.Or(trim(msg), r.StatusMessage)
			}
			s := r.Task
			tm.Unlock()
			if ok {
				tm.emitNotif(s, progTok, p, tot)
			}
		}))
		tm.Lock()
		ok := !r.Status.IsTerminal()
		if ok {
			st, msg, res := TaskStatusCompleted, "Completed "+tool, FormatResultForTool(tool, pick[any](err != nil, err, v), err != nil)
			if err != nil {
				st, msg = TaskStatusFailed, pick(errors.Is(tCtx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded), "Task timed out: "+err.Error(), err.Error())
				res.Content = []TextContent{{Type: "text", Text: msg}}
			}
			tm.finishLocked(r, st, msg, nowUTC(tm.now), &res, nil)
		}
		s := r.Task
		tm.Unlock()
		if ok {
			tm.emitNotif(s, progTok, 100, 100)
		}
	}()
	return r.Task, nil
}
func (tm *taskManager) taskRPC(ctx context.Context, method, id, cursor string) (any, *protocol.RPCError, error) {
	tm.Lock()
	now := nowUTC(tm.now)
	tm.pruneLocked(now)
	if method == "tasks/list" {
		tasks := make([]Task, 0, len(tm.tasks))
		for _, r := range tm.tasks {
			tasks = append(tasks, r.Task)
		}
		tm.Unlock()
		slices.SortFunc(tasks, func(a, b Task) int {
			return cmp.Or(cmp.Compare(a.CreatedAt, b.CreatedAt), cmp.Compare(a.TaskID, b.TaskID))
		})
		page, next, err := paginateSlice(tasks, cursor, 50)
		return ListTasksResult{page, next}, nil, err
	}
	r := tm.tasks[id]
	if r == nil || (method == "tasks/cancel" && r.Status.IsTerminal()) {
		err := pick(r == nil, ErrTaskNotFound, fmt.Errorf("%w: %s", ErrTaskTerminal, derefOr(r, taskRecord{}).Status))
		tm.Unlock()
		return nil, nil, err
	}
	if method == "tasks/cancel" {
		tm.finishLocked(r, TaskStatusCancelled, "Task cancelled by client", now, nil, rpcTaskCanceled)
	}
	snap := r.Task
	tm.Unlock()
	if method == "tasks/cancel" {
		r.cancel()
		tm.emitNotif(snap, nil, 0, 0)
	}
	if method != "tasks/result" {
		return snap, nil, nil
	}
	select {
	case <-r.done:
		return r.result, r.rpcErr, nil
	case <-ctx.Done():
		return nil, &protocol.RPCError{Code: protocol.CodeRequestCancelled, Message: "Request cancelled"}, nil
	}
}
func (tm *taskManager) Close() {
	tm.Lock()
	tm.cancel()
	now := nowUTC(tm.now)
	for _, r := range tm.tasks {
		if !r.Status.IsTerminal() {
			tm.finishLocked(r, TaskStatusCancelled, "Task cancelled: session closed", now, nil, rpcTaskCanceled)
		}
	}
	tm.Unlock()
	tm.wg.Wait()
}
func (tm *taskManager) emitNotif(snap Task, tok any, p, tot float64) {
	send := func(method string, params any) {
		if b, err := marshalJSON(jObj{"jsonrpc": protocol.JSONRPCVersion, "method": method, "params": params}, false); err == nil && tm.sink != nil {
			tm.sink(b)
		}
	}
	send("notifications/tasks/status", snap)
	if tok != nil {
		m := jObj{"progressToken": tok, "progress": p, "message": trim(snap.StatusMessage)}
		if tot > 0 {
			m["total"] = tot
		}
		send("notifications/progress", m)
	}
}
