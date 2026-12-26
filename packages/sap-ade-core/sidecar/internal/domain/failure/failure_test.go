package failure

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"testing"
)

type fakeNetError struct{ msg string }

func (e fakeNetError) Error() string   { return e.msg }
func (e fakeNetError) Timeout() bool   { return true }
func (e fakeNetError) Temporary() bool { return true }

type customProviderErr struct{ fail *Failure }

func (e customProviderErr) Error() string         { return e.fail.Error() }
func (e customProviderErr) CoreFailure() *Failure { return e.fail }

func TestFailureEnumsIsAsFromAndWire(t *testing.T) {
	t.Parallel()
	var _ net.Error = fakeNetError{}
	for _, tc := range []struct {
		eff        Effect
		valid, mut bool
	}{
		{EffectNone, true, false}, {EffectUnknown, true, true}, {EffectPartial, true, true},
		{EffectConfirmed, true, true}, {"", false, false}, {"bogus", false, false},
	} {
		if tc.eff.IsValid() != tc.valid || tc.eff.MayHaveMutated() != tc.mut {
			t.Errorf("Effect(%q): valid=%v mut=%v", tc.eff, tc.eff.IsValid(), tc.eff.MayHaveMutated())
		}
	}
	for _, tc := range []struct {
		r                RetryPolicy
		valid, auto, rec bool
	}{
		{RetryNone, true, false, false}, {RetrySafe, true, true, false}, {RetryAfterReconcile, true, true, true},
		{RetryAfterUserAction, true, false, false}, {"", false, false, false}, {"invalid", false, false, false},
	} {
		if tc.r.IsValid() != tc.valid || tc.r.IsAutoRetryable() != tc.auto || tc.r.NeedsReconcile() != tc.rec {
			t.Errorf("Retry(%q) mismatch", tc.r)
		}
	}

	root := errors.New("root transport failure")
	f := Wrap(root, "HTTP_503", "execute", EffectUnknown, RetryAfterReconcile, "gateway unavailable", map[string]any{"status": 503})
	wrapped := fmt.Errorf("outer: %w", f)
	var ex *Failure
	if !errors.As(wrapped, &ex) || ex.Code != "HTTP_503" || ex.Phase != "execute" || ex.Effect != EffectUnknown || ex.Retry != RetryAfterReconcile ||
		!errors.Is(wrapped, root) || !errors.Is(wrapped, CodeMatcher("http_503")) ||
		!errors.Is(wrapped, &Failure{Code: "HTTP_503", Phase: "execute", Effect: EffectUnknown, Retry: RetryAfterReconcile}) ||
		errors.Is(wrapped, &Failure{Code: "HTTP_503", Effect: EffectNone}) || errors.Is(wrapped, &Failure{}) ||
		!HasCode(wrapped, "HTTP_503") || HasCode(wrapped, "HTTP_404") || ex.SAPErrorCode() != "HTTP_503" {
		t.Fatalf("Is/As/HasCode mismatch: %+v", ex)
	}
	if mut := ex.MutationMayHaveOccurred(); mut == nil || !*mut {
		t.Fatalf("MutationMayHaveOccurred=%v", mut)
	}
	prov := customProviderErr{New("CTS_MISSING", "cts", EffectPartial, RetryAfterUserAction, "missing E071")}
	if pf, ok := As(fmt.Errorf("wrap: %w", prov)); !ok || pf.Code != "CTS_MISSING" || pf.Effect != EffectPartial || pf.Retry != RetryAfterUserAction {
		t.Fatalf("As(Provider)=(%+v, %v)", pf, ok)
	}

	for _, tc := range []struct {
		err       error
		code      string
		wantRetry RetryPolicy
	}{
		{context.Canceled, "CANCELLED", RetryNone},
		{context.DeadlineExceeded, "TRANSIENT_NETWORK", RetryAfterReconcile},
		{io.EOF, "TRANSIENT_NETWORK", RetryAfterReconcile},
		{io.ErrUnexpectedEOF, "TRANSIENT_NETWORK", RetryAfterReconcile},
		{fakeNetError{"dial tcp timeout"}, "TRANSIENT_NETWORK", RetryAfterReconcile},
		{errors.New("HTTP 503 Service Unavailable STALE_SOURCE ETag mismatch"), "INTERNAL_ERROR", RetryNone},
	} {
		if got := From(tc.err); got.Code != tc.code || got.Retry != tc.wantRetry || got.Effect != EffectUnknown {
			t.Errorf("From(%v) = %+v", tc.err, got)
		}
	}

	wf := Wrap(errors.New("secret-cause"), "CHECKPOINT_UPDATE_FAILED", "checkpoint", EffectConfirmed, RetryAfterUserAction, "failed with secret-token", map[string]any{
		"detail": "contains secret-token", "nested": map[string]any{"k": "secret-token"},
		"list": []string{"ok", "secret-token"}, "lockConflicts": []map[string]any{{"owner": "secret-token"}},
	}).Wire(func(s string) string { return strings.ReplaceAll(s, "secret-token", "[REDACTED]") })
	raw, err := json.Marshal(wf)
	if err != nil || wf.Cause != nil || strings.Contains(string(raw), "secret-token") || strings.Contains(string(raw), "secret-cause") {
		t.Fatalf("Wire leak/err=%v raw=%s", err, raw)
	}
	var dec Failure
	if err := json.Unmarshal(raw, &dec); err != nil || dec.Code != "CHECKPOINT_UPDATE_FAILED" || dec.Effect != EffectConfirmed || dec.Message != "failed with [REDACTED]" || dec.Details["detail"] != "contains [REDACTED]" {
		t.Fatalf("roundtrip=%+v err=%v", dec, err)
	}
}

func TestClassifyCodeMatrix(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		code, phase string
		inEff       Effect
		eff         Effect
		retry       RetryPolicy
	}{
		{"STALE_SOURCE", "preflight", "", EffectNone, RetryAfterUserAction},
		{"HTTP_412", "execute", "", EffectNone, RetryAfterUserAction},
		{"LOCKED_BY_OTHER_TRANSPORT", "preflight", "", EffectNone, RetryAfterUserAction},
		{"SAP_PR_SCOPE_MISMATCH", "scope", "", EffectNone, RetryAfterUserAction},
		{"SAP_PR_CHECKPOINT_PENDING", "checkpoint", "", EffectConfirmed, RetryAfterUserAction},
		{"CHECKPOINT_UPDATE_FAILED", "checkpoint", "", EffectConfirmed, RetryAfterUserAction},
		{"CTS_MISSING", "cts", "", EffectPartial, RetryAfterUserAction},
		{"CTS_UNKNOWN", "cts", "", EffectUnknown, RetryAfterUserAction},
		{"RECONCILE_UNKNOWN", "reconcile", "", EffectUnknown, RetryAfterUserAction},
		{"HTTP_429", "http", EffectNone, EffectNone, RetrySafe},
		{"HTTP_503", "read", EffectNone, EffectNone, RetrySafe},
		{"HTTP_503", "execute", EffectUnknown, EffectUnknown, RetryAfterReconcile},
		{"HTTP_500", "execute", EffectUnknown, EffectUnknown, RetryNone},
		{"INVALID_RESPONSE", "read", EffectNone, EffectNone, RetryNone},
		{"INVALID_RESPONSE", "execute", EffectUnknown, EffectUnknown, RetryAfterReconcile},
		{"OPERATION_UNSUPPORTED", "preflight", "", EffectNone, RetryNone},
		{"LANDSCAPE_WRITE_FORBIDDEN", "policy", "", EffectNone, RetryNone},
		{"SAP_PR_POST_ATC_STALE", "post_atc", "", EffectNone, RetryNone},
	} {
		if eff, retry := ClassifyCode(tc.code, tc.inEff, tc.phase); eff != tc.eff || retry != tc.retry {
			t.Errorf("ClassifyCode(%q,%q,%q)=(%q,%q) want (%q,%q)", tc.code, tc.inEff, tc.phase, eff, retry, tc.eff, tc.retry)
		}
	}
}
