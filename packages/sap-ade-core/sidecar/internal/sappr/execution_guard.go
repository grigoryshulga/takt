package sappr

import (
	"fmt"
	"maps"
	"strings"
)

type ExecutionGuard struct {
	PrID  string `json:"prId,omitempty"`
	Epoch uint64 `json:"epoch"`
	JobID string `json:"jobId,omitempty"`
}

func NewExecutionGuard(prID string, epoch uint64, jobID string) ExecutionGuard {
	return ExecutionGuard{strings.TrimSpace(prID), epoch, strings.TrimSpace(jobID)}
}
func (g ExecutionGuard) Validate(pr *SapPullRequest) error {
	switch {
	case pr == nil:
		return NewDomainError(ErrCodeNotFound, "pull request is nil", nil)
	case g.PrID != "" && pr.ID != g.PrID:
		return NewStaleExecutionError(pr, g, fmt.Sprintf("execution guard PR mismatch: expected %q, actual %q", g.PrID, pr.ID))
	case pr.ExecutionEpoch != g.Epoch:
		return NewStaleExecutionError(pr, g, fmt.Sprintf("execution epoch mismatch: expected %d, actual %d", g.Epoch, pr.ExecutionEpoch))
	case g.JobID != "" && pr.ActiveJobID != g.JobID:
		return NewStaleExecutionError(pr, g, fmt.Sprintf("active job mismatch: expected %q, actual %q", g.JobID, pr.ActiveJobID))
	}
	return nil
}
func NewStaleExecutionError(pr *SapPullRequest, g ExecutionGuard, reason string) *DomainError {
	d, lbl := map[string]any{"expectedEpoch": g.Epoch, "guardJobId": g.JobID}, g.PrID
	if g.PrID != "" {
		d["expectedPrId"] = g.PrID
	}
	if pr != nil {
		d["prId"], d["actualEpoch"], d["activeJobId"], d["state"], lbl = pr.ID, pr.ExecutionEpoch, pr.ActiveJobID, pr.State, fmt.Sprintf("PR#%d", pr.Number)
	}
	msg := strings.TrimSpace(reason)
	if msg == "" {
		msg = fmt.Sprintf("stale execution callback rejected for %s", lbl)
	} else if lbl != "" {
		msg = lbl + ": " + msg
	}
	return NewDomainError(ErrCodeStaleExecution, msg, d)
}
func NewExecutionConflictError(pr *SapPullRequest, msg string, details map[string]any) *DomainError {
	m := make(map[string]any, len(details)+3)
	maps.Copy(m, details)
	if pr != nil {
		m["prId"], m["actualEpoch"], m["activeJobId"] = pr.ID, pr.ExecutionEpoch, pr.ActiveJobID
	}
	return NewDomainError(ErrCodeExecutionConflict, msg, m)
}
func IsStaleExecutionError(err error) bool { return IsCode(err, ErrCodeStaleExecution) }
