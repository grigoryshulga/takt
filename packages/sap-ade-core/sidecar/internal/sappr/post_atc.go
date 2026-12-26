package sappr

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/views"
)

type (
	SapPrPostAtcResult  = views.SapPrPostAtcResult
	PostAtcPolicy       func(*views.SapPrPostAtcResult) bool
	SapPrPostAtcBlocker struct {
		PrID             string                  `json:"prId,omitempty"`
		PrNumber         int                     `json:"prNumber,omitempty"`
		EntryID          string                  `json:"entryId,omitempty"`
		Title            string                  `json:"title,omitempty"`
		Summary          views.SapPostAtcSummary `json:"summary"`
		ViolatingSummary views.SapPostAtcSummary `json:"violatingSummary"`
		Status           string                  `json:"status"`
	}
)

const (
	ErrCodeATCActionRequired    = "ATC_ACTION_REQUIRED"
	PostAtcStatusActionRequired = views.PostAtcStatusActionRequired
	PostAtcTargetLabelObjects   = "Объекты публикации"
)

func FormatPostAtcViolations(s views.SapPostAtcSummary) string {
	var parts []string
	for _, p := range []struct {
		n int
		l string
	}{{s.P1, "P1"}, {s.P2, "P2"}, {s.P3, "P3"}} {
		if p.n > 0 {
			parts = append(parts, fmt.Sprintf("%d %s", p.n, p.l))
		}
	}
	return strings.Join(parts, " · ")
}
func formatPostAtcMsg(prefix string, s views.SapPostAtcSummary) string {
	if d := FormatPostAtcViolations(s); d != "" {
		return prefix + ": " + d
	}
	return prefix
}
func FormatPostAtcPRBlockedMessage(num int, s views.SapPostAtcSummary) string {
	return formatPostAtcMsg(fmt.Sprintf("ATC PR #%d требует исправления", num), s)
}
func FormatPostAtcPublicationBlockedMessage(title string, s views.SapPostAtcSummary) string {
	return formatPostAtcMsg(fmt.Sprintf("ATC публикация «%s» требует исправления", firstNonEmpty(title, "публикация")), s)
}
func BuildPostAtcBlocker(pr *SapPullRequest) *SapPrPostAtcBlocker {
	if pr == nil || pr.PostAtc == nil || pr.PostAtc.Status != PostAtcStatusActionRequired {
		return nil
	}
	return &SapPrPostAtcBlocker{PrID: pr.ID, PrNumber: pr.Number, Title: pr.Title, Summary: pr.PostAtc.Summary, ViolatingSummary: pr.PostAtc.ViolatingSummary, Status: PostAtcStatusActionRequired}
}
func NewPostAtcActionRequiredError(b *SapPrPostAtcBlocker) *DomainError {
	if b == nil {
		return NewDomainError(ErrCodeATCActionRequired, "ATC требует исправления", nil)
	}
	msg := FormatPostAtcPublicationBlockedMessage(b.Title, b.ViolatingSummary)
	if b.PrNumber > 0 {
		msg = FormatPostAtcPRBlockedMessage(b.PrNumber, b.ViolatingSummary)
	}
	return NewDomainError(ErrCodeATCActionRequired, msg, map[string]any{"blockedByPostAtc": b})
}
func PostAtcObjectsFromPR(pr *SapPullRequest) []views.SapPostAtcTarget {
	if pr == nil {
		return nil
	}
	seen, out := map[string]bool{}, []views.SapPostAtcTarget(nil)
	add := func(t, n string) {
		if ct, cn := CanonicalObjectType(t), strings.ToUpper(strings.TrimSpace(n)); ct != "" && cn != "" && ct != "TRKORR" && ct != "DEVC" && !seen[ct+":"+cn] {
			seen[ct+":"+cn], out = true, append(out, views.SapPostAtcTarget{Kind: "object", ObjectType: ct, ObjectName: cn})
		}
	}
	for _, st := range ExtractMergeSteps(pr) {
		add(st.ObjectType, st.ObjectName)
	}
	if head := pr.HeadCommit(); head != nil {
		for _, o := range head.TouchedObjects {
			add(o.ObjectType, o.ObjectName)
		}
	}
	slices.SortFunc(out, func(a, b views.SapPostAtcTarget) int {
		return cmp.Or(cmp.Compare(a.ObjectType, b.ObjectType), cmp.Compare(a.ObjectName, b.ObjectName))
	})
	return out
}
func PRTransportForPostAtc(pr *SapPullRequest) string { return resolveExpectedTransport(pr) }
func prTouchesTransportsOrObjects(pr *SapPullRequest, trs []string, objKeys map[string]bool) bool {
	if pr == nil {
		return false
	}
	for _, raw := range trs {
		if tr := strings.ToUpper(strings.TrimSpace(raw)); tr != "" && (strings.EqualFold(PRTransportForPostAtc(pr), tr) || (pr.PostAtc != nil && (strings.EqualFold(strings.TrimSpace(pr.PostAtc.Scope.Trkorr), tr) || slices.ContainsFunc(pr.PostAtc.Targets, func(t views.SapPostAtcTarget) bool { return strings.EqualFold(strings.TrimSpace(t.Trkorr), tr) })))) {
			return true
		}
	}
	if len(objKeys) > 0 {
		return slices.ContainsFunc(PostAtcObjectsFromPR(pr), func(o views.SapPostAtcTarget) bool { return objKeys[CanonicalObjectKey(o.ObjectType, o.ObjectName)] }) ||
			(pr.PostAtc != nil && slices.ContainsFunc(pr.PostAtc.Targets, func(t views.SapPostAtcTarget) bool {
				return t.Kind == "object" && objKeys[CanonicalObjectKey(t.ObjectType, t.ObjectName)]
			}))
	}
	return false
}
func (m *Manager) FindPostAtcBlockerForPR(ctx context.Context, pr *SapPullRequest, policies ...PostAtcPolicy) (*SapPrPostAtcBlocker, error) {
	if m == nil || pr == nil {
		return nil, nil
	}
	all, err := m.store.ListAllPRs(cmp.Or(ctx, context.Background()))
	if err != nil || len(all) == 0 {
		return nil, err
	}
	blocks := func(p *SapPullRequest) bool {
		return p != nil && p.PostAtc != nil && p.PostAtc.Status == PostAtcStatusActionRequired && (len(policies) == 0 || policies[0](p.PostAtc))
	}
	prsByID := make(map[string]*SapPullRequest, len(all)+1)
	for _, p := range all {
		if p != nil {
			prsByID[p.ID] = p
		}
	}
	prsByID[pr.ID] = pr
	if parent := prsByID[strings.TrimSpace(pr.DependsOn)]; blocks(parent) {
		return BuildPostAtcBlocker(parent), nil
	}
	var trs []string
	if tr := PRTransportForPostAtc(pr); tr != "" {
		trs = []string{tr}
	}
	objKeys := map[string]bool{}
	for _, o := range PostAtcObjectsFromPR(pr) {
		objKeys[CanonicalObjectKey(o.ObjectType, o.ObjectName)] = true
	}
	if pr.PostAtc != nil {
		for _, t := range pr.PostAtc.Targets {
			if t.Kind == "object" {
				objKeys[CanonicalObjectKey(t.ObjectType, t.ObjectName)] = true
			}
		}
	}
	var cands []*SapPullRequest
	for _, p := range all {
		if p == nil || p.ID == pr.ID || p.ProfileID != pr.ProfileID || !blocks(p) {
			continue
		}
		if AreRelatedInStack(prsByID, pr.ID, p.ID) {
			if pr.DependsOn == p.ID || isAncestor(prsByID, p.ID, pr.ID) {
				cands = append(cands, p)
			}
		} else if prTouchesTransportsOrObjects(p, trs, objKeys) {
			cands = append(cands, p)
		}
	}
	if len(cands) == 0 {
		return nil, nil
	}
	slices.SortFunc(cands, func(a, b *SapPullRequest) int {
		return cmp.Or(cmp.Compare(a.Number, b.Number), cmp.Compare(a.ID, b.ID))
	})
	return BuildPostAtcBlocker(cands[0]), nil
}
func IsPostAtcResultCurrentForPR(pr *SapPullRequest, res *SapPrPostAtcResult) bool {
	if pr == nil {
		return false
	} else if res == nil {
		return true
	}
	if pid := strings.TrimSpace(res.PublicationID); pid != "" && pid != pr.ID {
		return false
	}
	ro, ho := strings.TrimSpace(res.CommitOID), strings.TrimSpace(pr.HeadCommitOID)
	return ro == "" || ho == "" || ro == ho
}
func ClonePostAtcResult(res *SapPrPostAtcResult) *SapPrPostAtcResult {
	if res == nil {
		return nil
	}
	cp := *res
	cp.Findings, cp.Targets = slices.Clone(res.Findings), slices.Clone(res.Targets)
	return &cp
}
func PostAtcResultsEqual(a, b *SapPrPostAtcResult) bool {
	if a == nil || b == nil {
		return a == b
	}
	na, nb := ClonePostAtcResult(a), ClonePostAtcResult(b)
	for _, n := range []*SapPrPostAtcResult{na, nb} {
		if len(n.Findings) == 0 {
			n.Findings = nil
		}
		if len(n.Targets) == 0 {
			n.Targets = nil
		}
	}
	if ja, ea := canonical.CanonicalJSON(na); ea == nil {
		if jb, eb := canonical.CanonicalJSON(nb); eb == nil {
			return ja == jb
		}
	}
	return reflect.DeepEqual(na, nb)
}
func (m *Manager) SetPostAtcCAS(ctx context.Context, prID string, expected PRVersion, res *SapPrPostAtcResult) (*SapPullRequest, bool, error) {
	if m == nil || m.store == nil {
		return nil, false, store.ErrNilStore
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	var updated *SapPullRequest
	var applied bool
	if err := m.store.RunInTx(ctx, func(tx *PublicationTx) error {
		pr, ok, changed, e := tx.updatePRPostAtcCAS(prID, expected, m.nowRFC3339(), res)
		if e != nil {
			return e
		}
		if ok && changed {
			if _, e = m.propagateParentTransitionWithPreETagsTx(tx, pr, pr.UpdatedAt, nil, nil, false); e != nil {
				return e
			}
		}
		updated, applied = pr, ok
		return nil
	}); err != nil {
		return nil, false, err
	}
	return updated, applied, nil
}
