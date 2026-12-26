package sap

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"sap-ade-sidecar/internal/domain/failure"
)

func TestFailureModelErrorResultAndVerificationContract(t *testing.T) {
	t.Parallel()
	// Structured absence vs non-absent 404
	if !sapAbsenceStatus(404, Object{"status": float64(404), "title": "Object not found", "detail": "missing", "rfcKey": "OBJECT_NOT_EXISTING"}) {
		t.Fatal("expected sapAbsenceStatus true")
	}
	if sapAbsenceStatus(404, Object{"status": float64(404), "title": "Object not found", "detail": "missing", "rfcKey": "OTHER_KEY"}) {
		t.Fatal("expected sapAbsenceStatus false for unknown rfcKey")
	}

	// ToolError -> CoreFailure / As / ErrorResult / preWriteRejected / partial
	base := &ToolError{Code: "HTTP_404", Message: "missing", Phase: "read", Effect: failure.EffectNone, Retry: failure.RetryNone, Details: Object{"status": 404}, objectAbsent: true, preWriteRejected: true}
	var f *failure.Failure
	if !errors.As(base, &f) || f.Code != "HTTP_404" || base.SAPErrorCode() != "HTTP_404" || !*base.MutationMayHaveOccurred() == false {
		t.Fatalf("unexpected ToolError projection: f=%+v", f)
	}
	er := ErrorResult(base)
	if !boolean(er, "sapObjectAbsent") || er["mutationMayHaveOccurred"] != false || str(er, "effect") != string(failure.EffectNone) {
		t.Fatalf("unexpected ErrorResult: %#v", er)
	}
	// partial preserves pre-write rejection when write==nil, marks uncertain when write!=nil
	pPre := partial(base, "write", nil)
	if *pPre.(*ToolError).MutationMayHaveOccurred() {
		t.Fatalf("pre-write rejection with nil write must stay false: %+v", pPre)
	}
	pPost := partial(base, "readback", Object{"status": "WRITTEN"})
	if !*pPost.(*ToolError).MutationMayHaveOccurred() || pPost.(*ToolError).Effect != failure.EffectPartial {
		t.Fatalf("post-write partial must mark partial effect: %+v", pPost)
	}
	// Generic non-ToolError
	if str(ErrorResult(errors.New("boom")), "code") != "INTERNAL_ERROR" {
		t.Fatal("expected INTERNAL_ERROR for plain error")
	}

	// VerificationResult contract
	okVR := NewVerifiedResult("readback", Object{"etag": "1"}, Object{"etag": "1"})
	if !okVR.Verified() || okVR.ToError(nil) != nil || str(okVR.ToObject(), "status") != "VERIFIED" {
		t.Fatalf("unexpected verified result: %+v", okVR)
	}
	misVR := NewMismatchResult("ddic_readback", "", "", Object{"etag": "a"}, Object{"etag": "b"}, Object{"sourceVerified": true, "extra": 1})
	misErr := misVR.ToError(Object{"op": "updated"})
	gotVR, ok := VerificationFromError(misErr)
	if !ok || gotVR.Status != VerificationMismatch || !gotVR.MutationMayHaveOccurred {
		t.Fatalf("VerificationFromError mismatch: ok=%v vr=%+v", ok, gotVR)
	}
	misER := ErrorResult(misErr)
	if _, leaked := misER["sourceVerified"]; leaked || misER["extra"] != 1 || str(misER, "code") != "READBACK_MISMATCH" {
		t.Fatalf("ToError details invalid: %#v", misER)
	}
	unvErr := NewUnverifiableResult("transport_readback", context.DeadlineExceeded, Object{"tr": testTransport}).ToError(nil)
	if !failure.HasCode(unvErr, "CANCELLED") {
		t.Fatalf("expected CANCELLED for deadline exceeded, got %v", unvErr)
	}
}

func TestLoggerConfigGlobsRedactionAndCallContext(t *testing.T) {
	t.Parallel()
	// Config defaults and SAP_ADE_DEBUG auto-elevation
	cfg := LoadLogConfig(func(k string) (string, bool) {
		m := map[string]string{"SAP_ADE_DEBUG": "sidecar:*, -sidecar:http", "SAP_ADE_LOG_FORMAT": "pretty"}
		v, ok := m[k]
		return v, ok
	})
	if cfg.Level != LevelDebug || cfg.Format != "text" || !cfg.filter.matches("sidecar:workflow") || cfg.filter.matches("sidecar:http") {
		t.Fatalf("unexpected LogConfig: %+v", cfg)
	}
	if !matchGlob("a*?c", "abxc") || matchGlob("a?c", "abxc") {
		t.Fatal("matchGlob invariant failed")
	}

	// Complete credential redaction at Trace
	var buf bytes.Buffer
	secret := "SuperSecretPass99!"
	b64 := base64.StdEncoding.EncodeToString([]byte(testUser + ":" + secret))
	jwt := "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.sig123"
	logCfg := LoadLogConfig(func(k string) (string, bool) {
		if k == "SAP_ADE_LOG_LEVEL" {
			return "trace", true
		}
		return "", false
	})
	logger := NewLoggerWithWriter(logCfg, buildAuthSecrets(testUser, secret, ""), &buf).WithNS("sidecar:http")
	ctx := WithCallContext(context.Background(), "req-42", "sap_read_source")
	logger.Trace(ctx, "auth Basic "+b64+" Bearer tok12345 "+jwt+" SAP_PASSWORD=abc /tmp/foo.sap-ade-credentials",
		"password", secret,
		"source", "REPORT z_secret.",
		"lines", []string{"secret line"},
		"nested", slog.GroupValue(slog.String("token", "xyz"), slog.String("safe", "ok")),
		"err", errors.New("failed with "+secret),
		"tags", []string{"ok", "Basic " + b64},
	)
	out := buf.String()
	for _, forbidden := range []string{secret, b64, jwt, "tok12345", "SAP_PASSWORD=abc", ".sap-ade-credentials", "REPORT z_secret.", "secret line", "xyz"} {
		if strings.Contains(out, forbidden) {
			t.Fatalf("leaked %q in log output: %s", forbidden, out)
		}
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &parsed); err != nil {
		t.Fatalf("invalid json log: %v\n%s", err, out)
	}
	if parsed["level"] != "TRACE" || parsed["callId"] != "req-42" || parsed["tool"] != "sap_read_source" || parsed["ns"] != "sidecar:http" {
		t.Fatalf("unexpected structured log fields: %#v", parsed)
	}
}

func TestPushOutcomeReportAuthSanitizationAndGuards(t *testing.T) {
	t.Parallel()
	// Normalization & sanitization cap at MaxPushOutcomeObjects + redaction
	if NormalizePushOutcomeResult("SUCCESS") != PushResultCompleted || NormalizePushOutcomeResult("partial_stopped") != PushResultPartial || NormalizePushOutcomeResult("unknown") != PushResultFailed {
		t.Fatal("NormalizePushOutcomeResult mismatch")
	}
	if NormalizePushObjectStatus("recorded") != PushObjectCompleted || NormalizePushObjectStatus("pending") != PushObjectSkipped || NormalizePushObjectStatus("oops") != PushObjectFailed {
		t.Fatal("NormalizePushObjectStatus mismatch")
	}
	if NormalizePushObjectKind("clas") != "CLASS" {
		t.Fatalf("NormalizePushObjectKind(clas)=%q", NormalizePushObjectKind("clas"))
	}
	many := make([]PushOutcomeObject, MaxPushOutcomeObjects+5)
	for i := range many {
		many[i] = PushOutcomeObject{Kind: "clas", Name: "ZCL_X", Status: "ok", Message: "secret123"}
	}
	san := SanitizePushOutcomeRequest(PushOutcomeRequest{Result: "ok", Reason: "pass=secret123", Objects: many}, "secret123")
	if len(san.Objects) != MaxPushOutcomeObjects || strings.Contains(san.Reason, "secret123") || strings.Contains(san.Objects[0].Message, "secret123") {
		t.Fatalf("unexpected sanitized push request: %+v", san)
	}

	// Auth modes: Basic, Bearer, X-SAP-User headers, HTTP errors, 204
	var gotHeaders http.Header
	var statusCode int
	var respBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotHeaders = r.Header.Clone()
		w.WriteHeader(statusCode)
		_, _ = w.Write([]byte(respBody))
	}))
	defer srv.Close()

	statusCode, respBody = 200, `{"id":"push-abc"}`
	id, err := SendPushOutcomeReport(context.Background(), PushReportTargetFromSpec(ClientSpec{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword}), PushOutcomeRequest{Result: "completed"})
	if err != nil || id != "push-abc" || !strings.HasPrefix(gotHeaders.Get("Authorization"), "Basic ") || gotHeaders.Get("X-SAP-System") != "DEV" {
		t.Fatalf("basic push failed: id=%q err=%v hdr=%v", id, err, gotHeaders)
	}

	statusCode, respBody = 204, ""
	id, err = SendPushOutcomeReport(context.Background(), PushReportTarget{BaseURL: srv.URL, BearerToken: "tok-99", ClientVersion: "1.9.0"}, PushOutcomeRequest{Result: "partial"})
	if err != nil || id != "" || gotHeaders.Get("Authorization") != "Bearer tok-99" || gotHeaders.Get("X-Client-Version") != "1.9.0" {
		t.Fatalf("bearer push failed: id=%q err=%v hdr=%v", id, err, gotHeaders)
	}

	statusCode, respBody = 200, `{"id":"push-hdr"}`
	id, err = SendPushOutcomeReport(context.Background(), PushReportTarget{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword, UseSAPUserHeader: true}, PushOutcomeRequest{Result: "completed"})
	if err != nil || id != "push-hdr" || gotHeaders.Get("X-SAP-User") != testUser || gotHeaders.Get("X-SAP-Password") != testPassword {
		t.Fatalf("header auth push failed: id=%q err=%v hdr=%v", id, err, gotHeaders)
	}

	statusCode, respBody = 502, `{"detail":"upstream failed for `+testPassword+`"}`
	if _, err := SendPushOutcomeReport(context.Background(), PushReportTarget{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword}, PushOutcomeRequest{Result: "failed"}); err == nil || strings.Contains(err.Error(), testPassword) {
		t.Fatalf("expected redacted HTTP 502 error, got %v", err)
	}
	// Guards: missing creds, control chars, colon in Basic user
	for _, tgt := range []PushReportTarget{
		{BaseURL: srv.URL},
		{BaseURL: srv.URL, User: "A\nB", Password: "p"},
		{BaseURL: srv.URL, User: "A:B", Password: "p"},
	} {
		if _, err := SendPushOutcomeReport(context.Background(), tgt, PushOutcomeRequest{Result: "failed", Objects: nil}); err == nil {
			t.Fatalf("expected guard rejection for %+v", tgt)
		}
	}
	_ = time.Second
}
