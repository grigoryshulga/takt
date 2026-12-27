package engine

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"sap-ade-sidecar/internal/domain/abap"
)

type SapUnitRunParams struct {
	WorkspaceID string `json:"workspaceId,omitempty"`
	ProfileID   string `json:"profileId,omitempty"`
	System      string `json:"system,omitempty"`
	TargetEnv   string `json:"targetEnv,omitempty"`
	Type        string `json:"type,omitempty"`
	Name        string `json:"name,omitempty"`
	ObjectType  string `json:"objectType,omitempty"`
	ObjectName  string `json:"objectName,omitempty"`
	RunMode     string `json:"runMode,omitempty"`
}
type SapUnitSummary struct {
	Total      int   `json:"total"`
	Passed     int   `json:"passed"`
	Failed     int   `json:"failed"`
	Skipped    int   `json:"skipped"`
	DurationMs int64 `json:"durationMs"`
}
type SapUnitTestMethod struct {
	Name       string `json:"name"`
	Status     string `json:"status"`
	DurationMs *int64 `json:"durationMs,omitempty"`
	Message    string `json:"message,omitempty"`
	Detail     string `json:"detail,omitempty"`
	Expected   string `json:"expected,omitempty"`
	Actual     string `json:"actual,omitempty"`
	ObjectType string `json:"objectType,omitempty"`
	ObjectName string `json:"objectName,omitempty"`
	Line       *int   `json:"line,omitempty"`
}
type SapUnitTestClass struct {
	Name    string              `json:"name"`
	Methods []SapUnitTestMethod `json:"methods"`
}

const (
	unitZeroMethodsWarning = "ABAP Unit reported testsFound=true, but 0 test methods were executed; result forced to passed=false."
	unitZeroMethodsMessage = "Test classes were found (testsFound=true), but 0 test methods executed, so the run is NOT considered passed (passed=false). Verify that the class and its CCAU testclasses include are active (for example via sap_activate), test methods declare FOR TESTING, and RISK LEVEL / DURATION / runMode allow execution."
)

var (
	reUnitSummaryLine    = regexp.MustCompile(`(?i)^\s*(\d+)\s+(?:метод\p{L}*|methods?(?:\(s\))?)\s*,\s*(\d+)\s+(?:падени\p{L}*|ошиб\p{L}*|failures?(?:\(s\))?|errors?(?:\(s\))?)\s*$`)
	reUnitMethodLine     = regexp.MustCompile(`(?i)^\s*([A-Za-z0-9_/$]+)=>([A-Za-z0-9_~/$]+)\s*:\s*(OK|PASS|PASSED|SUCCESS|FAIL|FAILED|ERROR|ABORT|FATAL|ASSERTION_FAILED|SKIP|SKIPPED|IGNORED)\b(.*)$`)
	reUnitClassLevelLine = regexp.MustCompile(`(?i)^\s*([A-Za-z0-9_/$]+)=>\s*:\s*(ABORT|FATAL|ERROR|FAIL|FAILED|WARNING)\b(.*)$`)
	reUnitDuration       = regexp.MustCompile(`(?i)\(\s*(\d+)\s*ms\s*\)`)
	reUnitExpected       = regexp.MustCompile(`(?i)(?:Expected|Ожидалось)\s*:\s*([^;)\r\n]+)`)
	reUnitActual         = regexp.MustCompile(`(?i)(?:Actual|Фактически)\s*:\s*([^;)\r\n]+)`)
	reUnitIncludeLine    = regexp.MustCompile(`(?i)\bInclude\s+([A-Za-z0-9_/$=]+)\s+(?:line|строка)\s*[:#]?\s*(\d+)\b`)
	reUnitObjectLine     = regexp.MustCompile(`(?i)\b((?:/[A-Z0-9_]+/)?[A-Z0-9_$=]+)\s*(?:·|\s)\s*L(\d+)\b`)
	reUnitBareLine       = regexp.MustCompile(`(?i)(?:(?:^|[^\p{L}0-9_])(?:line|строка)\s*[:#]?\s*(\d+)\b|\bL(\d+)\b)`)
)

func enrichUnitRunResult(raw map[string]any, env, system, client, defaultObjType, defaultObjName string, durationMs int64) map[string]any {
	out := maps.Clone(raw)
	if out == nil {
		out = make(map[string]any, 5)
	}
	passedVerdict, hasPassed := raw["passed"].(bool)
	testClasses, summary, hasSummaryLine := parseUnitDetails(
		stringSliceFromAny(raw["details"]),
		canonicalUnitObjectType(firstNonEmptyStr(strFromMap(raw, "type"), defaultObjType)),
		strings.ToUpper(strings.TrimSpace(firstNonEmptyStr(strFromMap(raw, "name"), defaultObjName))),
		hasPassed, passedVerdict, intFromAny(raw["failureCount"]), max(durationMs, 0),
	)
	if boolFromMap(raw, "testsFound") && len(testClasses) == 0 && intFromAny(raw["failureCount"]) == 0 && ((hasSummaryLine && summary.Total == 0) || hasExplicitZeroExecutedMethods(raw)) {
		out["passed"] = false
		if strings.TrimSpace(strFromMap(out, "warning")) == "" {
			out["warning"] = unitZeroMethodsWarning
		}
		if strings.TrimSpace(strFromMap(out, "message")) == "" {
			out["message"] = unitZeroMethodsMessage
		}
	}
	out["env"], out["system"], out["client"], out["summary"], out["testClasses"] = env, system, client, summary, testClasses
	return out
}
func hasExplicitZeroExecutedMethods(raw map[string]any) bool {
	switch v := raw["executedMethods"].(type) {
	case int:
		return v == 0
	case int64:
		return v == 0
	case float64:
		return v == 0
	}
	return false
}
func canonicalUnitObjectType(raw string) string {
	if norm, ok := abap.NormalizeSourceType(raw); ok {
		return norm
	}
	if u := strings.ToUpper(strings.TrimSpace(raw)); u == "FUGR" || u == "FUNCTION_GROUP" {
		return "FUGR"
	} else {
		return u
	}
}
func parseUnitDetails(details []string, defaultObjType, defaultObjName string, hasPassed, passedVerdict bool, failureCount int, durationMs int64) ([]SapUnitTestClass, SapUnitSummary, bool) {
	var classOrder, unstructured []string
	classMap := make(map[string]*SapUnitTestClass)
	var summaryLineTotal, summaryLineFailed int
	var hasSummaryLine bool
	addMethod := func(clsName string, m SapUnitTestMethod) {
		cls, ok := classMap[clsName]
		if !ok {
			cls = &SapUnitTestClass{Name: clsName, Methods: []SapUnitTestMethod{}}
			classMap[clsName], classOrder = cls, append(classOrder, clsName)
		}
		cls.Methods = append(cls.Methods, m)
	}
	for _, rawLine := range details {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if sm := reUnitSummaryLine.FindStringSubmatch(line); len(sm) == 3 {
			if t, err := strconv.Atoi(sm[1]); err == nil {
				summaryLineTotal, hasSummaryLine = t, true
			}
			summaryLineFailed, _ = strconv.Atoi(sm[2])
		} else if mm := reUnitMethodLine.FindStringSubmatch(line); len(mm) == 5 {
			status := "failed"
			switch strings.ToUpper(strings.TrimSpace(mm[3])) {
			case "OK", "PASS", "PASSED", "SUCCESS":
				status = "passed"
			case "SKIP", "SKIPPED", "IGNORED":
				status = "skipped"
			}
			addMethod(strings.ToUpper(strings.TrimSpace(mm[1])), parseUnitMethodPayload(
				strings.ToUpper(strings.TrimSpace(mm[2])), status, strings.TrimSpace(mm[4]), defaultObjType, defaultObjName,
			))
		} else if cm := reUnitClassLevelLine.FindStringSubmatch(line); len(cm) == 4 {
			statusWord := strings.ToUpper(strings.TrimSpace(cm[2]))
			addMethod(strings.ToUpper(strings.TrimSpace(cm[1])), parseUnitMethodPayload(
				firstNonEmptyStr(statusWord, "CLASS_ABORT"), "failed", strings.TrimSpace(cm[3]), defaultObjType, defaultObjName,
			))
		} else {
			unstructured = append(unstructured, line)
		}
	}
	if len(classOrder) == 0 && len(unstructured) > 0 {
		synthClass, fallbackStatus := firstNonEmptyStr(defaultObjName, "ABAP_UNIT"), "failed"
		if failureCount == 0 && (!hasPassed || passedVerdict) {
			fallbackStatus = "passed"
		}
		for i, line := range unstructured {
			addMethod(synthClass, parseUnitMethodPayload(fmt.Sprintf("DETAIL_%d", i+1), fallbackStatus, line, defaultObjType, defaultObjName))
		}
	}
	classes := make([]SapUnitTestClass, 0, len(classOrder))
	var passed, failed, skipped int
	for _, clsName := range classOrder {
		cls := classMap[clsName]
		for _, m := range cls.Methods {
			switch m.Status {
			case "passed":
				passed++
			case "failed":
				failed++
			case "skipped":
				skipped++
			}
		}
		classes = append(classes, *cls)
	}
	total := passed + failed + skipped
	if total == 0 {
		if hasSummaryLine {
			total, failed, passed = summaryLineTotal, summaryLineFailed, max(summaryLineTotal-summaryLineFailed, 0)
		} else if failureCount > 0 {
			total, failed = failureCount, failureCount
		}
	}
	return classes, SapUnitSummary{Total: total, Passed: passed, Failed: failed, Skipped: skipped, DurationMs: durationMs}, hasSummaryLine
}
func parseUnitMethodPayload(name, status, rest, defaultObjType, defaultObjName string) SapUnitTestMethod {
	m := SapUnitTestMethod{Name: name, Status: status}
	if rest == "" {
		return m
	}
	if dm := reUnitDuration.FindStringSubmatchIndex(rest); dm != nil {
		if ms, err := strconv.ParseInt(rest[dm[2]:dm[3]], 10, 64); err == nil && ms >= 0 {
			m.DurationMs = &ms
		}
		rest = strings.TrimSpace(rest[:dm[0]] + " " + rest[dm[1]:])
	}
	for {
		trimmed := rest
		for _, p := range []string{"—", "–", "-", "·", ":"} {
			if strings.HasPrefix(rest, p) {
				rest = strings.TrimSpace(strings.TrimPrefix(rest, p))
				break
			}
		}
		if rest == trimmed {
			break
		}
	}
	if rest == "" {
		return m
	}
	m.Message = rest
	if idx := strings.LastIndex(rest, "("); idx >= 0 && strings.HasSuffix(rest, ")") {
		if cand := strings.TrimSpace(rest[idx+1 : len(rest)-1]); cand != "" {
			m.Detail, m.Message = cand, strings.TrimSpace(rest[:idx])
		}
	}
	if em := reUnitExpected.FindStringSubmatch(rest); len(em) == 2 {
		m.Expected = strings.TrimSpace(em[1])
	}
	if am := reUnitActual.FindStringSubmatch(rest); len(am) == 2 {
		m.Actual = strings.TrimSpace(am[1])
	}
	if objType, objName, ln := extractUnitLocation(rest, defaultObjType, defaultObjName); ln > 0 {
		m.Line, m.ObjectType, m.ObjectName = &ln, objType, objName
	}
	return m
}
func extractUnitLocation(text, defaultObjType, defaultObjName string) (string, string, int) {
	if m := reUnitIncludeLine.FindStringSubmatch(text); len(m) == 3 {
		if ln, err := strconv.Atoi(m[2]); err == nil && ln > 0 {
			t, n := normalizeUnitObjectRef(m[1], "", "", true)
			return t, n, ln
		}
	}
	if m := reUnitObjectLine.FindStringSubmatch(text); len(m) == 3 {
		if ln, err := strconv.Atoi(m[2]); err == nil && ln > 0 {
			t, n := normalizeUnitObjectRef(m[1], defaultObjType, defaultObjName, false)
			return t, n, ln
		}
	}
	if m := reUnitBareLine.FindStringSubmatch(text); len(m) == 3 {
		if ln, err := strconv.Atoi(firstNonEmptyStr(m[1], m[2])); err == nil && ln > 0 {
			return defaultObjType, defaultObjName, ln
		}
	}
	return "", "", 0
}
func normalizeUnitObjectRef(raw, defaultObjType, defaultObjName string, isInclude bool) (string, string) {
	upper := strings.ToUpper(strings.TrimSpace(raw))
	if parsed := abap.ParseProgramIncludeName(upper); parsed.IsInclude {
		if parsed.ObjectType == "INTF" {
			return "INTERFACE", parsed.BaseName
		}
		if parsed.ObjectType == "CLAS" {
			return "CLASS", parsed.BaseName
		}
	}
	if isInclude {
		if m := fugrPoolProgramRe.FindStringSubmatch(upper); len(m) == 2 {
			return "FUGR", m[1]
		}
		if m := fugrInclProgramRe.FindStringSubmatch(upper); len(m) == 2 {
			return "FUGR", m[1]
		}
		return "INCLUDE", upper
	}
	if upper == defaultObjName && defaultObjType != "" {
		return defaultObjType, upper
	}
	hasPref := func(ps ...string) bool {
		return slices.ContainsFunc(ps, func(p string) bool { return strings.HasPrefix(upper, p) })
	}
	if hasPref("ZCL_", "YCL_", "CL_", "LTC_") {
		return "CLASS", upper
	}
	if hasPref("ZIF_", "YIF_", "IF_") {
		return "INTERFACE", upper
	}
	return firstNonEmptyStr(defaultObjType, "CLASS"), upper
}
