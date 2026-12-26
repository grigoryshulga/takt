package plan

import (
	"bytes"
	"cmp"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/publishorder"
	"sap-ade-sidecar/internal/operations/spec"
)

const (
	PlanSchemaVersion              = 1
	ErrCodeInvalidInput            = "PLAN_INVALID_INPUT"
	ErrCodeEmptySteps              = "PLAN_EMPTY_STEPS"
	ErrCodeTooManySteps            = "PLAN_TOO_MANY_STEPS"
	ErrCodeUnknownOperation        = "PLAN_UNKNOWN_OPERATION"
	ErrCodeOperationNotAllowed     = "PLAN_OPERATION_NOT_ALLOWED"
	ErrCodeInvalidTargetEnv        = "PLAN_INVALID_TARGET_ENV"
	ErrCodeTargetEnvForbidden      = "PLAN_TARGET_ENV_FORBIDDEN"
	ErrCodeInvalidTransport        = "PLAN_INVALID_TRANSPORT_POLICY"
	ErrCodeTransportRequired       = "PLAN_TRANSPORT_REQUIRED"
	ErrCodeInvalidStep             = "PLAN_INVALID_STEP"
	ErrCodeInvalidArguments        = "PLAN_INVALID_ARGUMENTS"
	ErrCodeInvalidDependency       = "PLAN_INVALID_DEPENDENCY"
	ErrCodeDependencyCycle         = "PLAN_DEPENDENCY_CYCLE"
	ErrCodeConflictingBaseETag     = "PLAN_CONFLICTING_BASE_ETAG"
	ErrCodeIntegrityFailed         = "PLAN_INTEGRITY_FAILED"
	ErrCodeTargetDigestMismatch    = "PLAN_TARGET_DIGEST_MISMATCH"
	ErrCodePlanIDMismatch          = "PLAN_ID_MISMATCH"
	TransportModeExplicit          = TransportMode("explicit")
	TransportModeCreateNew         = TransportMode("create_new")
	TransportModeInheritParent     = TransportMode("inherit_parent")
	TransportModeLocalOnly         = TransportMode("local_only")
	NewTransportSentinel           = "$NEW_TRANSPORT"
	InheritParentTransportSentinel = "$INHERIT_PARENT_TRANSPORT"
)

type (
	TransportMode string
	PlanError     struct {
		Code    string         `json:"code"`
		Message string         `json:"message"`
		Details map[string]any `json:"details,omitempty"`
		Cause   error          `json:"-"`
	}
	TransportPolicy struct {
		Mode                 TransportMode `json:"mode"`
		RequestedTransport   string        `json:"requestedTransport,omitempty"`
		ResolvedTransport    string        `json:"resolvedTransport,omitempty"`
		TransportDescription string        `json:"transportDescription,omitempty"`
		AllowLocalTmp        bool          `json:"allowLocalTmp,omitempty"`
	}
	canonicalStepWire struct {
		OrderIndex         int                 `json:"orderIndex"`
		Operation          string              `json:"operation"`
		PolicyCategory     spec.PolicyCategory `json:"policyCategory"`
		CTSPolicy          spec.CTSPolicy      `json:"ctsPolicy"`
		Verifiable         bool                `json:"verifiable"`
		Verifiability      spec.Verifiability  `json:"verifiability"`
		UnverifiableReason string              `json:"unverifiableReason,omitempty"`
		ObjectKey          string              `json:"objectKey"`
		ObjectType         string              `json:"objectType"`
		ObjectName         string              `json:"objectName"`
		Path               string              `json:"path,omitempty"`
		ExpectedBaseETag   string              `json:"expectedBaseEtag,omitempty"`
		DependsOnIndices   []int               `json:"dependsOnIndices"`
		Arguments          json.RawMessage     `json:"arguments"`
		StepDigest         string              `json:"stepDigest,omitempty"`
	}
	canonicalPlanWire struct {
		PlanID                string              `json:"planId,omitempty"`
		SchemaVersion         int                 `json:"schemaVersion"`
		PrID                  string              `json:"prId,omitempty"`
		CommitOID             string              `json:"commitOid,omitempty"`
		ContentHash           string              `json:"contentHash,omitempty"`
		EffectiveTargetDigest string              `json:"effectiveTargetDigest,omitempty"`
		ProfileID             string              `json:"profileId"`
		TargetEnv             spec.Environment    `json:"targetEnv"`
		Transport             TransportPolicy     `json:"transport"`
		BaseETags             map[string]string   `json:"baseEtags"`
		CycleWarnings         [][]string          `json:"cycleWarnings"`
		Steps                 []canonicalStepWire `json:"steps"`
	}
	CompiledStep struct {
		w           canonicalStepWire
		sourceIndex int
	}
	PublicationPlan struct {
		w     canonicalPlanWire
		steps []CompiledStep
	}
)

func (m TransportMode) IsValid() bool {
	return m == TransportModeExplicit || m == TransportModeCreateNew || m == TransportModeInheritParent || m == TransportModeLocalOnly
}
func (e *PlanError) Error() string {
	if e == nil {
		return ""
	}
	if e.Message != "" {
		return e.Code + ": " + e.Message
	}
	return e.Code
}
func (e *PlanError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}
func IsCode(err error, code string) bool {
	var pe *PlanError
	return errors.As(err, &pe) && pe != nil && pe.Code == code
}
func newPlanError(code, msg string, details map[string]any, cause ...error) *PlanError {
	var c error
	if len(cause) > 0 {
		c = cause[0]
	}
	return &PlanError{code, msg, details, c}
}

func (s CompiledStep) OrderIndex() int                     { return s.w.OrderIndex }
func (s CompiledStep) SourceIndex() int                    { return s.sourceIndex }
func (s CompiledStep) Operation() string                   { return s.w.Operation }
func (s CompiledStep) PolicyCategory() spec.PolicyCategory { return s.w.PolicyCategory }
func (s CompiledStep) CTSPolicy() spec.CTSPolicy           { return s.w.CTSPolicy }
func (s CompiledStep) Verifiable() bool                    { return s.w.Verifiable }
func (s CompiledStep) Verifiability() spec.Verifiability   { return s.w.Verifiability }
func (s CompiledStep) UnverifiableReason() string          { return s.w.UnverifiableReason }
func (s CompiledStep) ObjectKey() string                   { return s.w.ObjectKey }
func (s CompiledStep) ObjectType() string                  { return s.w.ObjectType }
func (s CompiledStep) ObjectName() string                  { return s.w.ObjectName }
func (s CompiledStep) Path() string                        { return s.w.Path }
func (s CompiledStep) ExpectedBaseETag() string            { return s.w.ExpectedBaseETag }
func (s CompiledStep) StepDigest() string                  { return s.w.StepDigest }
func (s CompiledStep) ArgumentsJSON() string               { return cmp.Or(string(s.w.Arguments), "{}") }
func (s CompiledStep) DependsOnIndices() []int {
	if len(s.w.DependsOnIndices) == 0 {
		return []int{}
	}
	return slices.Clone(s.w.DependsOnIndices)
}
func (s CompiledStep) Arguments() map[string]any {
	if out, err := decodeCanonicalObject(s.ArgumentsJSON()); err == nil && out != nil {
		return out
	}
	return map[string]any{}
}

func (p PublicationPlan) PlanID() string                   { return p.w.PlanID }
func (p PublicationPlan) SchemaVersion() int               { return p.w.SchemaVersion }
func (p PublicationPlan) PrID() string                     { return p.w.PrID }
func (p PublicationPlan) CommitOID() string                { return p.w.CommitOID }
func (p PublicationPlan) ContentHash() string              { return p.w.ContentHash }
func (p PublicationPlan) EffectiveTargetDigest() string    { return p.w.EffectiveTargetDigest }
func (p PublicationPlan) ProfileID() string                { return p.w.ProfileID }
func (p PublicationPlan) TargetEnv() spec.Environment      { return p.w.TargetEnv }
func (p PublicationPlan) TransportPolicy() TransportPolicy { return p.w.Transport }
func (p PublicationPlan) StepCount() int                   { return len(p.steps) }
func (p PublicationPlan) HasUnverifiableSteps() bool {
	return slices.ContainsFunc(p.steps, func(s CompiledStep) bool { return !s.w.Verifiable })
}
func (p PublicationPlan) BaseETags() map[string]string {
	out := make(map[string]string, len(p.w.BaseETags))
	maps.Copy(out, p.w.BaseETags)
	return out
}
func (p PublicationPlan) Steps() []CompiledStep {
	out := make([]CompiledStep, len(p.steps))
	for i, s := range p.steps {
		s.w.DependsOnIndices = slices.Clone(s.w.DependsOnIndices)
		out[i] = s
	}
	return out
}
func (p PublicationPlan) StepAt(i int) (CompiledStep, bool) {
	if i < 0 || i >= len(p.steps) {
		return CompiledStep{}, false
	}
	s := p.steps[i]
	s.w.DependsOnIndices = slices.Clone(s.w.DependsOnIndices)
	return s, true
}
func (p PublicationPlan) CycleWarnings() [][]string {
	out := make([][]string, len(p.w.CycleWarnings))
	for i, w := range p.w.CycleWarnings {
		out[i] = slices.Clone(w)
	}
	return out
}

func (s CompiledStep) wire(withDigest bool) canonicalStepWire {
	w := s.w
	w.DependsOnIndices, w.Arguments = s.DependsOnIndices(), json.RawMessage(s.ArgumentsJSON())
	if !withDigest {
		w.StepDigest = ""
	}
	return w
}
func (p PublicationPlan) wire(withPlanID bool) canonicalPlanWire {
	w := p.w
	w.BaseETags, w.CycleWarnings, w.Steps = p.BaseETags(), p.CycleWarnings(), make([]canonicalStepWire, len(p.steps))
	for i, s := range p.steps {
		w.Steps[i] = s.wire(true)
	}
	if !withPlanID {
		w.PlanID = ""
	}
	return w
}
func stepFromWire(sw canonicalStepWire) (CompiledStep, error) {
	argsCanon := "{}"
	if trimmed := bytes.TrimSpace(sw.Arguments); len(trimmed) > 0 && !bytes.Equal(trimmed, []byte("null")) {
		obj, err := decodeCanonicalObject(string(trimmed))
		if err == nil {
			argsCanon, err = canonical.CanonicalJSON(obj)
		}
		if err != nil {
			return CompiledStep{}, newPlanError(ErrCodeInvalidArguments, fmt.Sprintf("step arguments invalid: %v", err), nil, err)
		}
	}
	sw.Arguments, sw.DependsOnIndices = json.RawMessage(argsCanon), slices.Clone(sw.DependsOnIndices)
	return CompiledStep{sw, sw.OrderIndex}, nil
}

func computeStepDigest(s CompiledStep) (string, error) { return canonical.Digest(s.wire(false)) }
func computePlanID(p PublicationPlan) (string, error)  { return canonical.Digest(p.wire(false)) }
func (p PublicationPlan) CanonicalJSON() (string, error) {
	return canonical.CanonicalJSON(p.wire(true))
}
func (p PublicationPlan) MarshalJSON() ([]byte, error) {
	c, e := p.CanonicalJSON()
	return []byte(c), e
}
func (s CompiledStep) MarshalJSON() ([]byte, error) {
	c, e := canonical.CanonicalJSON(s.wire(true))
	return []byte(c), e
}

func decodeJSONStrict(data []byte, dst any, disallowUnknown bool) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	if disallowUnknown {
		dec.DisallowUnknownFields()
	}
	var trailing any
	if err := dec.Decode(dst); err != nil {
		return newPlanError(ErrCodeInvalidInput, fmt.Sprintf("invalid JSON: %v", err), nil, err)
	}
	if dec.Decode(&trailing) != io.EOF {
		return newPlanError(ErrCodeInvalidInput, "unexpected trailing JSON token", nil)
	}
	return nil
}

func (p *PublicationPlan) UnmarshalJSON(data []byte) error {
	var w canonicalPlanWire
	if p == nil {
		return newPlanError(ErrCodeInvalidInput, "nil PublicationPlan", nil)
	}
	if err := decodeJSONStrict(data, &w, true); err != nil {
		return err
	}
	steps := make([]CompiledStep, len(w.Steps))
	for i, sw := range w.Steps {
		cs, err := stepFromWire(sw)
		if err != nil {
			return err
		}
		steps[i] = cs
	}
	w.Steps = nil
	*p = PublicationPlan{w, steps}
	return nil
}
func (s *CompiledStep) UnmarshalJSON(data []byte) error {
	var sw canonicalStepWire
	if s == nil {
		return newPlanError(ErrCodeInvalidInput, "nil CompiledStep", nil)
	}
	if err := decodeJSONStrict(data, &sw, true); err != nil {
		return err
	}
	cs, err := stepFromWire(sw)
	if err == nil {
		*s = cs
	}
	return err
}
func UnmarshalVerified(data []byte) (PublicationPlan, error) {
	var p PublicationPlan
	if err := json.Unmarshal(data, &p); err != nil {
		return PublicationPlan{}, err
	}
	return p, p.VerifyIntegrity()
}

func (p PublicationPlan) VerifyIntegrity() error {
	return p.VerifyIntegrityWithCatalog(spec.Registry())
}
func (p PublicationPlan) VerifyIntegrityWithCatalog(cat *spec.Catalog) error {
	cat = cmp.Or(cat, spec.Registry())
	fail := func(msg string, cause ...error) error {
		return newPlanError(ErrCodeIntegrityFailed, msg, nil, cause...)
	}
	w := p.w
	if w.SchemaVersion != PlanSchemaVersion || !canonical.IsValidHex64(w.PlanID) || strings.TrimSpace(w.ProfileID) == "" ||
		w.ProfileID != strings.TrimSpace(w.ProfileID) || !w.TargetEnv.IsValid() || w.TargetEnv == spec.EnvDevData || w.TargetEnv == spec.EnvPRD ||
		(w.EffectiveTargetDigest != "" && !canonical.IsValidHex64(w.EffectiveTargetDigest)) || len(p.steps) == 0 || len(p.steps) > publishorder.MaxSteps ||
		validateTransportPolicyIntegrity(w.Transport) != nil {
		return fail("plan header integrity failed")
	}
	for i, st := range p.steps {
		sw := st.w
		ct, cn := publishorder.CanonicalType(sw.ObjectType), strings.ToUpper(strings.TrimSpace(sw.ObjectName))
		opSpec, ok := cat.Lookup(sw.Operation)
		wantReason, _ := opSpec.UnverifiableDiagnosticReason()
		if sw.OrderIndex != i || !ok || sw.Operation != opSpec.Name || !opSpec.MutatesSAP || !opSpec.HasSurface(spec.SurfacePRStep) || !opSpec.SupportsEnv(w.TargetEnv) ||
			(w.Transport.Mode == TransportModeLocalOnly && (sw.CTSPolicy == spec.CTSE071Required || sw.CTSPolicy == spec.CTSE070Transport)) ||
			sw.ObjectType != ct || sw.ObjectName != cn || sw.ObjectKey != ct+":"+cn || sw.PolicyCategory != opSpec.PolicyCategory || sw.CTSPolicy != opSpec.CTSPolicy ||
			sw.Verifiability != opSpec.Verifiability || sw.Verifiable != (opSpec.Verifiability == spec.VerifiabilityVerifiable) || sw.UnverifiableReason != wantReason ||
			!canonical.IsValidHex64(sw.StepDigest) {
			return fail(fmt.Sprintf("step %d integrity failed", i))
		}
		for j, dep := range sw.DependsOnIndices {
			if dep < 0 || dep >= i || (j > 0 && dep <= sw.DependsOnIndices[j-1]) {
				return fail(fmt.Sprintf("step %d invalid dependsOn %d", i, dep))
			}
		}
		if _, err := decodeCanonicalObject(string(sw.Arguments)); err != nil {
			return fail(fmt.Sprintf("step %d corrupt args", i), err)
		}
		if recomputed, err := computeStepDigest(st); err != nil || !constantTimeHexEqual(sw.StepDigest, recomputed) {
			return fail(fmt.Sprintf("step %d digest mismatch", i), err)
		}
	}
	if recomputed, err := computePlanID(p); err != nil || !constantTimeHexEqual(w.PlanID, recomputed) {
		return fail("planId mismatch", err)
	}
	return nil
}

func (p PublicationPlan) MatchesTargetDigest(expected string) error {
	return p.matchBoundHex64(ErrCodeTargetDigestMismatch, p.w.EffectiveTargetDigest, expected)
}
func (p PublicationPlan) MatchesPlanID(expected string) error {
	return p.matchBoundHex64(ErrCodePlanIDMismatch, p.w.PlanID, expected)
}
func (p PublicationPlan) matchBoundHex64(code, actual, expected string) error {
	if err := p.VerifyIntegrity(); err != nil {
		return err
	}
	if want := strings.TrimSpace(expected); !canonical.IsValidHex64(want) || actual == "" || !constantTimeHexEqual(actual, want) {
		return newPlanError(code, "bound digest/planId mismatch", map[string]any{"planId": p.w.PlanID, "expected": want, "actual": actual})
	}
	return nil
}
func constantTimeHexEqual(a, b string) bool {
	return len(a) == len(b) && subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}
func decodeCanonicalObject(raw string) (map[string]any, error) {
	var parsed any
	if strings.TrimSpace(raw) == "" {
		return nil, errors.New("empty JSON object")
	}
	if err := decodeJSONStrict([]byte(raw), &parsed, false); err != nil {
		return nil, err
	}
	if obj, ok := parsed.(map[string]any); ok {
		return obj, nil
	}
	return nil, fmt.Errorf("expected JSON object, got %T", parsed)
}
