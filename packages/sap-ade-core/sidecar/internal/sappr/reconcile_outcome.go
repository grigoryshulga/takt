package sappr

import (
	"cmp"
	"encoding/json"
	"fmt"
	"strings"

	"sap-ade-sidecar/internal/sappr/plan"
)

type (
	ReconcileOutcome string
	CTSOutcome       string
)

const (
	ReconcileConfirmedApplied    ReconcileOutcome = "confirmed_applied"
	ReconcileConfirmedNotApplied ReconcileOutcome = "confirmed_not_applied"
	ReconcileConflict            ReconcileOutcome = "conflict"
	ReconcileUnknown             ReconcileOutcome = "unknown"
	CTSConfirmed                 CTSOutcome       = "confirmed"
	CTSMissing                   CTSOutcome       = "missing"
	CTSNotRequired               CTSOutcome       = "not_required"
	CTSUnknown                   CTSOutcome       = "unknown"
)

func (o ReconcileOutcome) IsValid() bool {
	return o == ReconcileConfirmedApplied || o == ReconcileConfirmedNotApplied || o == ReconcileConflict || o == ReconcileUnknown
}
func (o ReconcileOutcome) LegacyState() string {
	return cmp.Or(map[ReconcileOutcome]string{ReconcileConfirmedApplied: "recorded", ReconcileConfirmedNotApplied: "remaining", ReconcileConflict: "conflict"}[o], "unknown")
}
func NormalizeReconcileOutcome(raw string) ReconcileOutcome {
	return cmp.Or(map[string]ReconcileOutcome{"confirmed_applied": ReconcileConfirmedApplied, "recorded": ReconcileConfirmedApplied, "confirmed_not_applied": ReconcileConfirmedNotApplied, "remaining": ReconcileConfirmedNotApplied, "conflict": ReconcileConflict}[strings.ToLower(strings.TrimSpace(raw))], ReconcileUnknown)
}
func (c CTSOutcome) IsValid() bool {
	return c == CTSConfirmed || c == CTSMissing || c == CTSNotRequired || c == CTSUnknown
}

type (
	CTSEvidence struct {
		Outcome   CTSOutcome `json:"outcome"`
		Transport string     `json:"transport,omitempty"`
		Task      string     `json:"task,omitempty"`
		Package   string     `json:"package,omitempty"`
		Reason    string     `json:"reason,omitempty"`
	}
	StepIdentity struct {
		Index     int    `json:"index"`
		Operation string `json:"operation,omitempty"`
		ObjectKey string `json:"objectKey,omitempty"`
		Method    string `json:"method,omitempty"`
		Path      string `json:"path,omitempty"`
	}
	PlanExtractionResult struct {
		Steps        []MergeStep
		CycleIndices []int
		VerifiedNoOp bool
		PlanID       string
		CompiledPlan *plan.PublicationPlan
		Err          error
	}
	ReconcileEvidenceInput struct {
		ExpectedSteps       int
		ExpectedTransport   string
		VerifiedNoOp        bool
		PlanErr, InspectErr error
		Statuses            []StepReconcileStatus
	}
	ReconcileSummary struct {
		ExpectedSteps, ObservedSteps, RecordedSteps, RemainingSteps, ConflictSteps, UnknownSteps int
		CTSConfirmedSteps, CTSMissingSteps, CTSNotRequiredSteps, CTSUnknownSteps                 int
		VerifiedNoOp, PlanIncomplete, ExplicitCTSBlocked                                         bool
		PlanErr, InspectErr                                                                      error
		RecordedIndices                                                                          map[int]bool
		RecordedCTS                                                                              map[int]CTSEvidence
		ConflictReasons, UnknownReasons, DriftedObjects                                          []string
		StepStatuses                                                                             []ReconcileStepStatus
		WriteResults                                                                             []StepWriteResult
		AggregateOutcome                                                                         ReconcileOutcome
		CanFinalizeMerged, CanAutoResume, CanRevertToOpen, InSync                                bool
	}
)

func (e CTSEvidence) Normalized() CTSEvidence {
	if !e.Outcome.IsValid() {
		e.Outcome = CTSUnknown
	}
	return e
}
func (e CTSEvidence) IsConfirmedLocal() bool {
	return strings.EqualFold(strings.TrimSpace(e.Package), "$TMP")
}
func IsNonE071Operation(op string) bool {
	return strings.EqualFold(strings.TrimSpace(op), "sap_delete_editor_buffer")
}
func (e CTSEvidence) IsSatisfiedForStep(op, expTR string) bool {
	n := e.Normalized()
	return (n.Outcome == CTSNotRequired && IsNonE071Operation(op)) || n.IsSatisfiedFor(expTR)
}
func (e CTSEvidence) IsSatisfiedFor(expTR string) bool {
	n, want := e.Normalized(), strings.ToUpper(strings.TrimSpace(expTR))
	if n.Outcome == CTSConfirmed {
		got := strings.ToUpper(strings.TrimSpace(n.Transport))
		return got != "" && (want == "" || strings.EqualFold(got, want))
	}
	return n.Outcome == CTSNotRequired && n.IsConfirmedLocal()
}
func isCTSMissingBlock(cts CTSEvidence, expTR string) bool {
	n, want, got := cts.Normalized(), strings.ToUpper(strings.TrimSpace(expTR)), strings.ToUpper(strings.TrimSpace(cts.Transport))
	return n.Outcome == CTSMissing || (n.Outcome == CTSConfirmed && want != "" && got != "" && !strings.EqualFold(got, want))
}
func formatCTSDiagnosticReason(objKey string, cts CTSEvidence, expTR string) string {
	n, want, got, code := cts.Normalized(), strings.ToUpper(strings.TrimSpace(expTR)), strings.ToUpper(strings.TrimSpace(cts.Transport)), "cts_unknown"
	switch n.Outcome {
	case CTSConfirmed:
		code = "cts_transport_missing"
		if want != "" && got == "" {
			code = "cts_transport_unverified"
		} else if want != "" && !strings.EqualFold(got, want) {
			code = "cts_transport_mismatch"
		}
	case CTSNotRequired:
		code = "cts_not_required_rejected"
	case CTSMissing:
		code = "cts_missing"
	}
	meta := []string{"object=" + firstNonEmpty(objKey, "unknown_object")}
	if want != "" {
		meta = append(meta, "expectedTransport="+want)
	}
	if got != "" && (want == "" || !strings.EqualFold(got, want)) {
		meta = append(meta, "transport="+got)
	}
	if pkg := strings.TrimSpace(n.Package); pkg != "" {
		meta = append(meta, "package="+pkg)
	}
	if r := strings.TrimSpace(n.Reason); r != "" {
		meta = append(meta, "reason="+r)
	}
	return fmt.Sprintf("%s (%s)", code, strings.Join(meta, ", "))
}

func IdentityOf(st MergeStep) StepIdentity {
	op, am := plan.ParseStepOpAndArgs(st.Raw)
	method := ""
	if (op == "" || op == "sap_write_source" || op == "sap_write_class_method") && (CanonicalObjectType(st.ObjectType) == "" || CanonicalObjectType(st.ObjectType) == "CLASS") {
		method = plan.StepFieldFromRaw(st.Raw, am, "method")
	}
	return StepIdentity{st.Index, strings.TrimSpace(op), strings.TrimSpace(st.ObjectKey), method, plan.NormalizePRPath(st.Path)}
}
func (id StepIdentity) Matches(o StepIdentity) bool {
	return id.Index == o.Index && (id.ObjectKey == "" || o.ObjectKey == "" || strings.EqualFold(id.ObjectKey, o.ObjectKey)) &&
		(id.Path == "" || o.Path == "" || plan.NormalizePRPath(id.Path) == plan.NormalizePRPath(o.Path)) &&
		(id.Operation == "" || o.Operation == "" || strings.EqualFold(id.Operation, o.Operation)) &&
		((id.Method == "" && o.Method == "") || strings.EqualFold(strings.TrimSpace(id.Method), strings.TrimSpace(o.Method)))
}
func resolveEffectiveOutcome(o ReconcileOutcome, st string) ReconcileOutcome {
	if o != "" {
		if o.IsValid() {
			return o
		}
		return ReconcileUnknown
	}
	return NormalizeReconcileOutcome(st)
}
func resolveEffectiveCTS(cts *CTSEvidence, inE071 bool) CTSEvidence {
	if cts != nil {
		return cts.Normalized()
	}
	if inE071 {
		return CTSEvidence{Outcome: CTSConfirmed}
	}
	return CTSEvidence{Outcome: CTSUnknown}
}
func (s StepReconcileStatus) EffectiveOutcome() ReconcileOutcome {
	return resolveEffectiveOutcome(s.Outcome, s.State)
}
func (s StepReconcileStatus) EffectiveCTS() CTSEvidence { return resolveEffectiveCTS(s.CTS, s.InE071) }
func (s ReconcileStepStatus) EffectiveOutcome() ReconcileOutcome {
	return resolveEffectiveOutcome(s.Outcome, s.State)
}
func (s ReconcileStepStatus) EffectiveCTS() CTSEvidence { return resolveEffectiveCTS(s.CTS, s.InE071) }

func (s *ReconcileStepStatus) UnmarshalJSON(data []byte) error {
	type alias ReconcileStepStatus
	var raw alias
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*s = ReconcileStepStatus(raw)
	s.Outcome = resolveEffectiveOutcome(s.Outcome, s.State)
	s.State = firstNonEmpty(s.State, s.Outcome.LegacyState())
	if s.CTS != nil {
		n := s.CTS.Normalized()
		s.CTS = &n
	}
	if s.Identity != nil {
		s.Identity.Path, s.Identity.Method = plan.NormalizePRPath(s.Identity.Path), strings.ToUpper(strings.TrimSpace(s.Identity.Method))
	}
	s.Path = plan.NormalizePRPath(s.Path)
	return nil
}
func (r *ReconcileReport) HasUnknownOutcomes() bool {
	if r == nil {
		return false
	}
	if r.UnknownSteps > 0 {
		return true
	}
	for _, st := range r.StepStatuses {
		if eff := st.EffectiveOutcome(); eff == ReconcileUnknown || (eff == ReconcileConfirmedNotApplied && st.Identity != nil && IsUnverifiableMutation(st.Identity.Operation)) {
			return true
		}
	}
	return false
}

func SummarizeReconcileEvidence(in ReconcileEvidenceInput) ReconcileSummary {
	s := ReconcileSummary{
		ExpectedSteps: in.ExpectedSteps, ObservedSteps: len(in.Statuses), VerifiedNoOp: in.VerifiedNoOp,
		PlanErr: in.PlanErr, InspectErr: in.InspectErr, RecordedIndices: map[int]bool{}, RecordedCTS: map[int]CTSEvidence{},
		StepStatuses: make([]ReconcileStepStatus, 0, len(in.Statuses)), WriteResults: make([]StepWriteResult, 0, len(in.Statuses)),
	}
	seenIdx := make(map[int]bool, len(in.Statuses))
	for _, st := range in.Statuses {
		outcome, id, reasonText, inE071 := st.EffectiveOutcome(), st.Identity, st.Reason, st.InE071
		id.Index, id.ObjectKey, id.Path, id.Method = cmp.Or(id.Index, st.StepIndex), firstNonEmpty(id.ObjectKey, st.ObjectKey), plan.NormalizePRPath(firstNonEmpty(id.Path, st.Path)), strings.ToUpper(strings.TrimSpace(id.Method))
		var ctsCopy *CTSEvidence
		if st.CTS != nil {
			n := st.CTS.Normalized()
			ctsCopy = &n
		}
		if outcome == ReconcileConfirmedNotApplied {
			if unvReason, unv := UnverifiableMutationReason(id.Operation); unv {
				outcome, inE071 = ReconcileUnknown, false
				if strings.TrimSpace(reasonText) == "" {
					reasonText = unvReason
				} else if !strings.Contains(reasonText, unvReason) {
					reasonText += "; " + unvReason
				}
				tr := ""
				if ctsCopy != nil {
					tr = ctsCopy.Transport
				}
				ctsCopy = &CTSEvidence{Outcome: CTSUnknown, Transport: tr, Reason: unvReason}
			}
		}
		idCopy := id
		persisted := ReconcileStepStatus{st.StepIndex, &idCopy, st.ObjectKey, plan.NormalizePRPath(st.Path), outcome, outcome.LegacyState(), ctsCopy, inE071, st.ActualETag, reasonText}
		s.StepStatuses = append(s.StepStatuses, persisted)
		if (in.ExpectedSteps >= 0 && (st.StepIndex < 0 || st.StepIndex >= in.ExpectedSteps)) || seenIdx[st.StepIndex] {
			r := "step_index_out_of_range"
			if seenIdx[st.StepIndex] {
				r = "duplicate_step_index"
			}
			s.UnknownSteps, s.PlanIncomplete, s.UnknownReasons = s.UnknownSteps+1, true, append(s.UnknownReasons, r)
			if st.ObjectKey != "" {
				s.DriftedObjects = append(s.DriftedObjects, st.ObjectKey)
			}
			continue
		}
		seenIdx[st.StepIndex] = true
		cts := persisted.EffectiveCTS()
		ctsSat := cts.IsSatisfiedForStep(id.Operation, in.ExpectedTransport)
		if outcome == ReconcileConfirmedApplied && !ctsSat {
			if isCTSMissingBlock(cts, in.ExpectedTransport) {
				s.CTSMissingSteps++
			} else {
				s.CTSUnknownSteps++
			}
		} else {
			switch cts.Outcome {
			case CTSConfirmed:
				s.CTSConfirmedSteps++
			case CTSMissing:
				s.CTSMissingSteps++
			case CTSNotRequired:
				s.CTSNotRequiredSteps++
			default:
				s.CTSUnknownSteps++
			}
		}
		switch outcome {
		case ReconcileConfirmedApplied:
			s.RecordedSteps++
			_, _, isPart := plan.ParseClassPartSuffix(st.Path)
			s.WriteResults = append(s.WriteResults, StepWriteResult{StepIndex: st.StepIndex, ObjectKey: st.ObjectKey, Path: st.Path, Method: id.Method, IsClassPart: isPart || id.Operation == "sap_write_class_part", ActualETag: st.ActualETag, CTS: ctsCopy, NormalizedReadback: true, ReadbackLines: st.ReadbackLines, ReadbackLocals: st.ReadbackLocals})
			if !ctsSat {
				s.ExplicitCTSBlocked = true
				lbl := firstNonEmpty(st.ObjectKey, st.Path)
				diag := lbl
				if id.Method != "" {
					diag += "#" + id.Method
				}
				reason := formatCTSDiagnosticReason(diag, cts, in.ExpectedTransport)
				if isCTSMissingBlock(cts, in.ExpectedTransport) {
					s.ConflictReasons = append(s.ConflictReasons, reason)
				} else {
					s.UnknownReasons = append(s.UnknownReasons, reason)
				}
				if lbl != "" {
					s.DriftedObjects = append(s.DriftedObjects, lbl)
				}
				last := &s.StepStatuses[len(s.StepStatuses)-1]
				last.InE071 = false
				if last.CTS == nil {
					last.CTS = &CTSEvidence{Outcome: CTSUnknown, Transport: strings.ToUpper(strings.TrimSpace(in.ExpectedTransport)), Reason: "cts_not_verified"}
				}
			} else {
				s.RecordedIndices[st.StepIndex], s.RecordedCTS[st.StepIndex] = true, cts
			}
		case ReconcileConfirmedNotApplied:
			s.RemainingSteps++
		case ReconcileConflict:
			s.ConflictSteps++
			if st.ObjectKey != "" {
				s.DriftedObjects = append(s.DriftedObjects, st.ObjectKey)
			}
			if st.Reason != "" {
				s.ConflictReasons = append(s.ConflictReasons, st.Reason)
			}
		default:
			s.UnknownSteps++
			if st.ObjectKey != "" {
				s.DriftedObjects = append(s.DriftedObjects, st.ObjectKey)
			}
			s.UnknownReasons = append(s.UnknownReasons, firstNonEmpty(reasonText, "step_outcome_unknown"))
		}
	}
	if in.PlanErr != nil {
		s.PlanIncomplete, s.UnknownSteps = true, max(1, s.UnknownSteps)
		if len(s.UnknownReasons) == 0 {
			s.UnknownReasons = append(s.UnknownReasons, "plan_extraction_failed")
		}
	}
	if in.ExpectedSteps < 0 || (in.ExpectedSteps == 0 && !in.VerifiedNoOp) {
		s.PlanIncomplete = true
	} else if in.ExpectedSteps > 0 && len(seenIdx) != in.ExpectedSteps {
		s.PlanIncomplete = true
		if m := in.ExpectedSteps - len(seenIdx); m > 0 {
			s.UnknownSteps, s.UnknownReasons = s.UnknownSteps+m, append(s.UnknownReasons, "incomplete_step_statuses")
		}
	}
	clean := in.PlanErr == nil && !s.PlanIncomplete && in.InspectErr == nil && s.ConflictSteps == 0 && s.UnknownSteps == 0 && !s.ExplicitCTSBlocked
	s.CanFinalizeMerged = clean && s.RemainingSteps == 0 && ((in.ExpectedSteps == 0 && in.VerifiedNoOp) || (in.ExpectedSteps > 0 && s.RecordedSteps == in.ExpectedSteps))
	s.CanAutoResume = clean && !s.CanFinalizeMerged && s.RemainingSteps > 0
	s.CanRevertToOpen = clean && s.RecordedSteps == 0 && in.ExpectedSteps > 0 && s.RemainingSteps == in.ExpectedSteps
	switch {
	case s.ConflictSteps > 0:
		s.AggregateOutcome = ReconcileConflict
	case !clean:
		s.AggregateOutcome = ReconcileUnknown
	case s.CanFinalizeMerged:
		s.AggregateOutcome = ReconcileConfirmedApplied
	case s.CanRevertToOpen:
		s.AggregateOutcome = ReconcileConfirmedNotApplied
	case s.RecordedSteps > 0 && s.RemainingSteps > 0:
		s.AggregateOutcome = ReconcileConflict
	default:
		s.AggregateOutcome = ReconcileUnknown
	}
	s.InSync = s.CanFinalizeMerged || s.CanRevertToOpen
	return s
}
func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}
