package sappr

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/store"
)

const (
	CheckKindPreflightEtag   = "preflight_etag"
	CheckKindSyntaxArch      = "syntax_arch"
	CheckKindATCGate         = "atc_gate"
	CheckKindWorktreeOverlap = "worktree_overlap"
	CheckKindStackDependency = "stack_dependency"
	CheckKindABAPUnit        = "abap_unit"
	CheckReasonStaleSource   = "stale_source"
	CheckReasonForeignLock   = "foreign_lock"
	CheckStatusPending       = "pending"
	CheckStatusRunning       = "running"
	CheckStatusSuccess       = "success"
	CheckStatusWarning       = "warning"
	CheckStatusFailure       = "failure"
	CheckStatusSkipped       = "skipped"
)

var canonicalCheckOrder = map[string]int{CheckKindStackDependency: 1, CheckKindWorktreeOverlap: 2, CheckKindPreflightEtag: 3, CheckKindSyntaxArch: 4, CheckKindATCGate: 5, CheckKindABAPUnit: 6}

type (
	CheckSummary struct {
		Overall       string   `json:"overall"`
		Blocking      bool     `json:"blocking"`
		Total         int      `json:"total"`
		Passed        int      `json:"passed"`
		Failed        int      `json:"failed"`
		Warnings      int      `json:"warnings"`
		Pending       int      `json:"pending"`
		Running       int      `json:"running"`
		BlockingKinds []string `json:"blockingKinds,omitempty"`
	}
	OverlapConflict struct {
		ObjectKey     string   `json:"objectKey"`
		Methods       []string `json:"methods,omitempty"`
		OtherPrID     string   `json:"otherPrId,omitempty"`
		OtherPrNumber int      `json:"otherPrNumber,omitempty"`
		OtherBranch   string   `json:"otherBranch,omitempty"`
		SameWorktree  bool     `json:"sameWorktree,omitempty"`
		Blocking      bool     `json:"blocking,omitempty"`
	}
)

func matchTypedErr(err error, pred func(string) bool) bool {
	if err == nil {
		return false
	}
	if f, ok := failure.As(err); ok && f != nil && pred(f.Code) {
		return true
	}
	var ce codedError
	return errors.As(err, &ce) && pred(ce.SAPErrorCode())
}
func IsForeignLockError(err error) bool { return matchTypedErr(err, failure.IsForeignLockCode) }
func IsStaleSourceError(err error) bool { return matchTypedErr(err, failure.IsStaleSourceCode) }
func IsForeignLockReason(raw string) bool {
	s := strings.ToLower(strings.TrimSpace(raw))
	return s == CheckReasonForeignLock || strings.Contains(s, "locked_by_other_transport") || strings.Contains(s, "foreign_transport")
}
func IsStaleSourceReason(raw string) bool {
	s := strings.ToLower(strings.TrimSpace(raw))
	return s != "" && slices.ContainsFunc([]string{CheckReasonStaleSource, "http_412", "http 412", "status 412", "etag mismatch", "if-match"}, func(t string) bool { return strings.Contains(s, t) })
}

func UpsertCheck(checks []SapPrCheck, check SapPrCheck) []SapPrCheck {
	out := slices.Clone(checks)
	if idx := slices.IndexFunc(out, func(c SapPrCheck) bool { return c.Kind == check.Kind }); idx >= 0 {
		out[idx] = check
	} else {
		out = append(out, check)
	}
	slices.SortStableFunc(out, func(a, b SapPrCheck) int {
		oa, oka := canonicalCheckOrder[a.Kind]
		ob, okb := canonicalCheckOrder[b.Kind]
		if oka && okb && oa != ob {
			return oa - ob
		}
		if oka != okb {
			if oka {
				return -1
			}
			return 1
		}
		return cmp.Compare(a.Kind, b.Kind)
	})
	return out
}

func SummarizeChecks(checks []SapPrCheck) CheckSummary {
	s := CheckSummary{Overall: CheckStatusSuccess, Total: len(checks)}
	for _, c := range checks {
		switch c.Status {
		case CheckStatusFailure:
			s.Failed++
		case CheckStatusRunning:
			s.Running++
		case CheckStatusPending:
			s.Pending++
		case CheckStatusWarning:
			s.Warnings++
		case CheckStatusSuccess, CheckStatusSkipped:
			s.Passed++
		}
		if c.Blocking && c.Status != CheckStatusSuccess && c.Status != CheckStatusSkipped {
			s.Blocking, s.BlockingKinds = true, append(s.BlockingKinds, c.Kind)
		}
	}
	switch {
	case s.Failed > 0:
		s.Overall = CheckStatusFailure
	case s.Running > 0:
		s.Overall = CheckStatusRunning
	case s.Pending > 0:
		s.Overall = CheckStatusPending
	case s.Warnings > 0:
		s.Overall = CheckStatusWarning
	}
	return s
}

func EvaluateWorktreeOverlapCheck(conflicts []OverlapConflict, commitOID, now string) SapPrCheck {
	if len(conflicts) == 0 {
		return SapPrCheck{Kind: CheckKindWorktreeOverlap, Status: CheckStatusSuccess, Summary: "No worktree or PR overlaps detected", CommitOID: commitOID, UpdatedAt: now}
	}
	blocking, prSet, objSet := false, map[int]bool{}, map[string]bool{}
	for _, c := range conflicts {
		blocking = blocking || c.Blocking
		if c.ObjectKey != "" {
			objSet[c.ObjectKey] = true
		}
		if c.OtherPrNumber > 0 {
			prSet[c.OtherPrNumber] = true
		}
	}
	prNums, objects := slices.Sorted(maps.Keys(prSet)), slices.Sorted(maps.Keys(objSet))
	status, hint := CheckStatusWarning, fmt.Sprintf("Overlaps detected on %s in sibling worktrees.", strings.Join(objects, ", "))
	if blocking {
		status = CheckStatusFailure
	}
	if len(prNums) > 0 {
		p := prNums[0]
		hint = fmt.Sprintf("Overlaps on %s with PR#%d. Add commits to PR#%d or link via dependsOn: %d.", strings.Join(objects, ", "), p, p, p)
	}
	return SapPrCheck{Kind: CheckKindWorktreeOverlap, Status: status, Reason: "worktree_overlap", Summary: hint, Blocking: blocking, CommitOID: commitOID, UpdatedAt: now, Details: map[string]any{"objects": objects, "conflictingPrNums": prNums, "conflicts": conflicts}}
}

func CheckMatchesPRHead(pr *SapPullRequest, c SapPrCheck) bool {
	if pr == nil {
		return false
	}
	co, ho := strings.TrimSpace(c.CommitOID), strings.TrimSpace(pr.HeadCommitOID)
	return co == "" || ho == "" || co == ho
}
func AreChecksCurrentForPR(pr *SapPullRequest, checks []SapPrCheck) bool {
	return pr != nil && !slices.ContainsFunc(checks, func(c SapPrCheck) bool { return !CheckMatchesPRHead(pr, c) })
}
func FilterChecksForPRHead(pr *SapPullRequest, checks []SapPrCheck) []SapPrCheck {
	if pr == nil || len(checks) == 0 {
		return nil
	}
	out := make([]SapPrCheck, 0, len(checks))
	for _, c := range checks {
		if CheckMatchesPRHead(pr, c) {
			out = append(out, c)
		}
	}
	return out
}
func ApplyChecksForPR(existing []SapPrCheck, incoming ...SapPrCheck) ([]SapPrCheck, bool) {
	if len(incoming) == 0 {
		return existing, false
	}
	next := slices.Clone(existing)
	for _, c := range incoming {
		next = UpsertCheck(next, c)
	}
	if len(existing) == len(next) {
		if len(existing) == 0 {
			return existing, false
		}
		if ja, ea := canonical.CanonicalJSON(existing); ea == nil {
			if jb, eb := canonical.CanonicalJSON(next); eb == nil && ja == jb {
				return existing, false
			}
		} else if reflect.DeepEqual(existing, next) {
			return existing, false
		}
	}
	return next, true
}
func (m *Manager) SetChecksCAS(ctx context.Context, prID string, expected PRVersion, checks ...SapPrCheck) (*SapPullRequest, bool, error) {
	if m == nil || m.store == nil {
		return nil, false, store.ErrNilStore
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.store.UpdatePRChecksCAS(ctx, prID, expected, m.nowRFC3339(), checks...)
}
