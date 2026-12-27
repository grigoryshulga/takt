package engine

import (
	"testing"
)

func TestEnrichUnitRunResultClassLevelAbort(t *testing.T) {
	t.Parallel()

	raw := map[string]any{
		"type":            "CLASS",
		"name":            "ZCL_ORDER_SERVICE",
		"runMode":         "A",
		"testsFound":      true,
		"passed":          false,
		"failureCount":    1,
		"executedMethods": 0,
		"details": []any{
			"0 методов, 1 падений",
			"LTC_ORDER_SERVICE=>: ABORT — Runtime Error <ITAB_ILLEGAL_REG>",
		},
	}

	out := enrichUnitRunResult(raw, "DEV", "S4D", "100", "CLASS", "ZCL_ORDER_SERVICE", 42)
	if w := strFromMap(out, "warning"); w != "" {
		t.Fatalf("expected empty warning on class-level abort, got %q", w)
	}
	if m := strFromMap(out, "message"); m != "" {
		t.Fatalf("expected empty message on class-level abort, got %q", m)
	}

	classes, ok := out["testClasses"].([]SapUnitTestClass)
	if !ok || len(classes) != 1 {
		t.Fatalf("expected 1 test class, got %#v", out["testClasses"])
	}
	if classes[0].Name != "LTC_ORDER_SERVICE" {
		t.Fatalf("expected class LTC_ORDER_SERVICE, got %q", classes[0].Name)
	}
	if len(classes[0].Methods) != 1 {
		t.Fatalf("expected 1 method, got %#v", classes[0].Methods)
	}
	m := classes[0].Methods[0]
	if m.Name != "ABORT" || m.Status != "failed" || m.Message != "Runtime Error <ITAB_ILLEGAL_REG>" {
		t.Fatalf("unexpected parsed class-level abort method: %+v", m)
	}

	summary, ok := out["summary"].(SapUnitSummary)
	if !ok || summary.Total != 1 || summary.Failed != 1 || summary.Passed != 0 {
		t.Fatalf("unexpected summary: %#v", out["summary"])
	}
}

func TestEnrichUnitRunResultMethodLevelAbortAndZeroMethodsFallback(t *testing.T) {
	t.Parallel()

	methodAbort := enrichUnitRunResult(map[string]any{
		"type":         "CLASS",
		"name":         "ZCL_ORDER_SERVICE",
		"testsFound":   true,
		"passed":       false,
		"failureCount": 1,
		"details": []any{
			"LTC_ORDER_SERVICE=>TEST_DUMP: ABORT — Runtime Error <COMPUTE_INT_ZERODIVIDE>",
		},
	}, "DEV", "S4D", "100", "CLASS", "ZCL_ORDER_SERVICE", 15)

	classes := methodAbort["testClasses"].([]SapUnitTestClass)
	if len(classes) != 1 || classes[0].Name != "LTC_ORDER_SERVICE" || len(classes[0].Methods) != 1 {
		t.Fatalf("unexpected method-level abort classes: %#v", classes)
	}
	if m := classes[0].Methods[0]; m.Name != "TEST_DUMP" || m.Status != "failed" || m.Message != "Runtime Error <COMPUTE_INT_ZERODIVIDE>" {
		t.Fatalf("unexpected method-level abort: %+v", m)
	}

	zeroExec := enrichUnitRunResult(map[string]any{
		"type":            "CLASS",
		"name":            "ZCL_ZERO",
		"testsFound":      true,
		"passed":          true,
		"failureCount":    0,
		"executedMethods": 0,
		"details":         []any{"0 methods, 0 failures"},
	}, "DEV", "S4D", "100", "CLASS", "ZCL_ZERO", 5)

	if boolFromMap(zeroExec, "passed") {
		t.Fatalf("expected passed=false on true zero-methods run")
	}
	if strFromMap(zeroExec, "warning") == "" || strFromMap(zeroExec, "message") == "" {
		t.Fatalf("expected zero-methods warning/message on true zero-methods run: %#v", zeroExec)
	}
}
