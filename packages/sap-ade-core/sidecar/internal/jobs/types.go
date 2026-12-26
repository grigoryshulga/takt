package jobs

import (
	"cmp"
	"slices"
	"strings"
	"sync"
	"time"

	"sap-ade-sidecar/internal/domain/failure"
)

const (
	TopicJobChanged              = "sap.job.changed"
	DefaultMaxSAPReadConcurrency = 2
	KindPrMerge                  = "pr_merge"
	KindPrChecks                 = "pr_checks"
	KindPrReconcile              = "pr_reconcile"
	KindPrCommitPrepare          = "pr_commit_prepare"
	StateQueued                  = "queued"
	StateRunning                 = "running"
	StateSucceeded               = "succeeded"
	StateFailed                  = "failed"
	StateSuperseded              = "superseded"
)

func IsTerminalState(s string) bool {
	return s == StateSucceeded || s == StateFailed || s == StateSuperseded
}

type JobPhaseMetric struct {
	Phase       string `json:"phase"`
	DurationMs  int64  `json:"durationMs"`
	HTTPCalls   int    `json:"httpCalls,omitempty"`
	Waves       int    `json:"waves,omitempty"`
	CacheHits   int    `json:"cacheHits,omitempty"`
	CacheMisses int    `json:"cacheMisses,omitempty"`
	StartedAt   string `json:"startedAt,omitempty"`
	FinishedAt  string `json:"finishedAt,omitempty"`
}

type BackgroundJob struct {
	ID                string           `json:"id"`
	Kind              string           `json:"kind"`
	WorkspaceID       string           `json:"workspaceId"`
	OwnerThreadID     string           `json:"ownerThreadId,omitempty"`
	ProfileID         string           `json:"profileId"`
	PrID              string           `json:"prId"`
	PrNumber          int              `json:"prNumber"`
	CommitOID         string           `json:"commitOid"`
	State             string           `json:"state"`
	Phase             string           `json:"phase"`
	Label             string           `json:"label"`
	CompletedSteps    int              `json:"completedSteps"`
	TotalSteps        int              `json:"totalSteps"`
	Pct               int              `json:"pct"`
	StepStates        []string         `json:"stepStates,omitempty"`
	ResumeAttempt     int              `json:"resumeAttempt,omitempty"`
	MaxResumeAttempts int              `json:"maxResumeAttempts,omitempty"`
	NextRetryAt       string           `json:"nextRetryAt,omitempty"`
	CreatedTRKORR     string           `json:"createdTransport,omitempty"`
	ErrorCode         string           `json:"errorCode,omitempty"`
	ErrorMessage      string           `json:"errorMessage,omitempty"`
	PhaseStats        []JobPhaseMetric `json:"phaseStats,omitempty"`
	StartedAt         string           `json:"startedAt"`
	UpdatedAt         string           `json:"updatedAt"`
	FinishedAt        string           `json:"finishedAt,omitempty"`
}

func (j BackgroundJob) Clone() BackgroundJob {
	j.StepStates, j.PhaseStats = slices.Clone(j.StepStates), slices.Clone(j.PhaseStats)
	return j
}

type JobError struct {
	Code, Phase, Message string
	Effect               failure.Effect
	Retry                failure.RetryPolicy
	Err                  error
}

func (e *JobError) Error() string {
	if e == nil {
		return ""
	}
	if e.Message == "" && e.Err != nil {
		return e.Err.Error()
	}
	return cmp.Or(e.Message, e.Code)
}
func (e *JobError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}
func (e *JobError) SAPErrorCode() string {
	if e == nil {
		return ""
	}
	return e.Code
}
func (e *JobError) Is(t error) bool { return e != nil && e.CoreFailure().Is(t) }
func (e *JobError) As(t any) bool {
	if dst, ok := t.(**failure.Failure); e != nil && ok {
		*dst = e.CoreFailure()
		return true
	}
	return false
}
func (e *JobError) CoreFailure() *failure.Failure {
	if e == nil {
		return nil
	}
	code, phase, eff, retry := strings.TrimSpace(e.Code), strings.TrimSpace(e.Phase), e.Effect, e.Retry
	var details map[string]any
	if in, ok := failure.As(e.Err); ok && in != nil {
		code, phase, details = firstNonEmpty(code, in.Code), firstNonEmpty(phase, in.Phase), in.Details
		if !eff.IsValid() && in.Effect.IsValid() {
			eff = in.Effect
		}
		if !retry.IsValid() && in.Retry.IsValid() && (strings.EqualFold(code, in.Code) || strings.TrimSpace(e.Code) == "") {
			retry = in.Retry
		}
	}
	return (&failure.Failure{Code: code, Phase: phase, Effect: eff, Retry: retry, Message: e.Error(), Details: details, Cause: e.Err}).Normalized()
}
func NewJobError(code, msg string, err error) *JobError {
	return NewJobFailure(code, "", "", "", msg, err)
}
func NewJobFailure(code, phase string, eff failure.Effect, retry failure.RetryPolicy, msg string, err error) *JobError {
	if msg == "" && err != nil {
		msg = err.Error()
	}
	return &JobError{code, phase, msg, eff, retry, err}
}

type phaseEntry struct {
	m        JobPhaseMetric
	start    time.Time
	finished bool
}
type PhaseStatsTracker struct {
	mu      sync.Mutex
	clock   func() time.Time
	entries []phaseEntry
}
type PhaseHandle struct {
	t   *PhaseStatsTracker
	idx int
}

func NewPhaseStatsTracker(clock ...func() time.Time) *PhaseStatsTracker {
	clk := time.Now
	if len(clock) > 0 && clock[0] != nil {
		clk = clock[0]
	}
	return &PhaseStatsTracker{clock: clk}
}
func (t *PhaseStatsTracker) StartPhase(phase string) *PhaseHandle {
	now := t.clock()
	t.mu.Lock()
	idx := len(t.entries)
	t.entries = append(t.entries, phaseEntry{JobPhaseMetric{Phase: phase, StartedAt: now.UTC().Format(time.RFC3339Nano)}, now, false})
	t.mu.Unlock()
	return &PhaseHandle{t, idx}
}
func (h *PhaseHandle) mod(fn func(*phaseEntry)) {
	if h != nil && h.t != nil {
		h.t.mu.Lock()
		fn(&h.t.entries[h.idx])
		h.t.mu.Unlock()
	}
}
func (h *PhaseHandle) AddHTTPCalls(n int) { h.mod(func(e *phaseEntry) { e.m.HTTPCalls += max(n, 0) }) }
func (h *PhaseHandle) AddWaves(n int)     { h.mod(func(e *phaseEntry) { e.m.Waves += max(n, 0) }) }
func (h *PhaseHandle) AddCacheHit()       { h.mod(func(e *phaseEntry) { e.m.CacheHits++ }) }
func (h *PhaseHandle) AddCacheMiss()      { h.mod(func(e *phaseEntry) { e.m.CacheMisses++ }) }
func (h *PhaseHandle) End() {
	h.mod(func(e *phaseEntry) {
		if !e.finished {
			now := h.t.clock()
			e.finished, e.m.DurationMs, e.m.FinishedAt = true, max(now.Sub(e.start).Milliseconds(), 0), now.UTC().Format(time.RFC3339Nano)
		}
	})
}
func (t *PhaseStatsTracker) Snapshot() []JobPhaseMetric {
	if t == nil {
		return nil
	}
	now := t.clock()
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.entries) == 0 {
		return nil
	}
	out := make([]JobPhaseMetric, len(t.entries))
	for i, e := range t.entries {
		if out[i] = e.m; !e.finished {
			out[i].DurationMs = max(now.Sub(e.start).Milliseconds(), 0)
		}
	}
	return out
}
