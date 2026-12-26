package diagnostics

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestCodesPreMutationAndNextActions(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		code string
		ok   bool
	}{{"HTTP_400", true}, {"HTTP_503", true}, {"ENV_POLICY_DENIED", true}, {"HTTP_200", false}, {"UNKNOWN_FOO", false}} {
		if got, ok := ErrorCode(tc.code); ok != tc.ok || (ok && got != tc.code) {
			t.Errorf("ErrorCode(%q)=(%q,%v) want %v", tc.code, got, ok, tc.ok)
		}
	}
	if ErrorMessage("HTTP_400") != "SAP отклонил запрос (HTTP 400)." ||
		ErrorMessage("INVALID_DDIC_DEFINITION") != "Некорректное определение DDIC." ||
		ErrorMessage("TIMEOUT") != "Запрос к SAP завершился ошибкой (TIMEOUT)." ||
		!IsValidationDetailCode("HTTP_400") || !IsValidationDetailCode("INVALID_DDIC_DEFINITION") ||
		!IsValidationDetailCode("SYNTAX_CHECK_FAILED") || !IsValidationDetailCode("OWN_TASK_REQUIRED") ||
		!IsValidationDetailCode("OPERATION_UNSUPPORTED") || IsValidationDetailCode("HTTP_500") || IsValidationDetailCode("HTTP_409") {
		t.Fatal("ErrorMessage / IsValidationDetailCode mismatch")
	}
	for _, tc := range []struct {
		c    PreMutationCause
		want bool
	}{
		{PreMutationCause{Code: "HTTP_400", Status: 400, Phase: "write"}, true},
		{PreMutationCause{SAPCode: "HTTP_400", Status: 400, Phase: "write"}, true},
		{PreMutationCause{Code: "HTTP_400", Status: 400, Phase: "patch_structure"}, true},
		{PreMutationCause{Code: "HTTP_400", Status: 400}, true},
		{PreMutationCause{Code: "HTTP_400", Status: 400, Phase: "ddic_readback"}, false},
		{PreMutationCause{Code: "HTTP_400", Status: 400, Phase: "transport_readback"}, false},
		{PreMutationCause{Code: "HTTP_400", Status: 400, Phase: "write_response"}, false},
		{PreMutationCause{Code: "HTTP_400", Status: 400, Phase: "maintenance_dialog"}, false},
		{PreMutationCause{Code: "HTTP_400", Status: 400, Phase: "write", Responded: true}, false},
		{PreMutationCause{Code: "HTTP_409", Status: 409, Phase: "write"}, false},
		{PreMutationCause{Code: "HTTP_500", Status: 500, Phase: "write"}, false},
	} {
		if got := IsPreMutationBadRequest(tc.c); got != tc.want {
			t.Errorf("IsPreMutationBadRequest(%+v)=%v want %v", tc.c, got, tc.want)
		}
	}
	for _, code := range strings.Fields("OPERATION_UNSUPPORTED CREATION_UNSUPPORTED ACTIVATION_UNSUPPORTED BUFFER_CHECK_UNSUPPORTED LANDSCAPE_WRITE_FORBIDDEN CLASS_NOT_TRANSPORTABLE INVALID_ARGUMENTS INVALID_TARGET INVALID_SOURCE INVALID_DDIC_DEFINITION INVALID_DDIC_KIND INVALID_PATH INVALID_ETAG") {
		if _, ok := ErrorCode(code); !IsFatalPreMutationCode(code) || !ok {
			t.Errorf("fatal code %s check failed", code)
		}
	}
	for _, code := range []string{"STALE_SOURCE", "HTTP_412", "SAP_PRINCIPAL_MISMATCH", "OBJECT_LOCKED", "OWN_TASK_REQUIRED", "TRANSPORT_CONFLICT", "TRANSPORT_NOT_MODIFIABLE", "TRANSPORT_REQUIRED", "ENV_POLICY_DENIED", "WRITES_DISABLED", "ATC_GATE_BLOCKED", ""} {
		if IsFatalPreMutationCode(code) {
			t.Errorf("non-fatal %q marked fatal", code)
		}
	}
	for _, code := range []string{"OWN_TASK_REQUIRED", "INVALID_DDIC_DEFINITION", "STALE_SOURCE", "OBJECT_LOCKED", "READBACK_MISMATCH", "TRANSPORT_READBACK_MISMATCH"} {
		if NextAction(code) == "" {
			t.Errorf("empty NextAction(%s)", code)
		}
	}
	if !strings.Contains(NextAction("OPERATION_UNSUPPORTED"), "SE09/SE10") || !strings.Contains(NextAction("OPERATION_UNSUPPORTED"), "типа S") ||
		!strings.Contains(NextAction("OWN_TASK_REQUIRED"), "sap_create_transport_task") || !strings.Contains(NextAction("TRANSPORT_TASK_NOT_OWNED"), "SE09/SE10") ||
		!strings.Contains(NextAction("HTTP_400"), "sap_table_definition") || strings.Contains(NextAction("HTTP_400"), "sap_read_ddic") {
		t.Fatal("NextAction guidance mismatch")
	}
}

func TestCredentialsAndTransportRedaction(t *testing.T) {
	t.Parallel()
	creds := Credentials{"DEV", "SuperSecretPassword!42"}
	basic := base64.StdEncoding.EncodeToString([]byte(creds.User + ":" + creds.Password))
	basicRaw := base64.RawStdEncoding.EncodeToString([]byte(creds.User + ":" + creds.Password))
	basicURL := base64.RawURLEncoding.EncodeToString([]byte(creds.User + ":" + creds.Password))
	if !ContainsCredential("dev", creds, true) || ContainsCredential("dev", creds, false) ||
		!ContainsCredential("x "+creds.Password+" y", creds, true) || !ContainsCredential("Basic "+basicRaw, creds, false) ||
		!ContainsCredential("t="+basicURL, creds, false) || ContainsCredential("my p@ss word", Credentials{"DEV", "p@ss"}, false) ||
		!ContainsCredential("p@ss", Credentials{"DEV", "p@ss"}, false) {
		t.Fatal("ContainsCredential mismatch")
	}
	redactor, guard := CredentialRedactor(creds), CredentialTextGuard(creds)
	safe := "Transport DEVK900100 for ZCL_DEV_DEMO"
	if guard(safe) || redactor(safe) != safe {
		t.Fatalf("false positive on %q", safe)
	}
	leaky := "Login failed for dev (DEV) with " + creds.Password + " and Basic " + basic + " on DEVK900100"
	red := redactor(leaky)
	if !guard(leaky) || strings.Contains(red, creds.Password) || strings.Contains(red, basic) || !strings.Contains(red, "DEVK900100") || strings.Contains(red, " dev ") || strings.Contains(red, "(DEV)") {
		t.Fatalf("redaction mismatch: %q", red)
	}
	if id, ok := SafeTransportIdentifier("DEVK900100", creds); !ok || id != "DEVK900100" {
		t.Fatal("DEVK900100 rejected")
	}
	if _, ok := SafeTransportIdentifier("DEV", creds); ok {
		t.Fatal("user login accepted as transport")
	}
	if _, ok := SafeTransportIdentifier("invalid-id!", creds); ok {
		t.Fatal("invalid transport accepted")
	}

	got := RedactTransportIdentifiers(map[string]any{
		"trkorr": "DEVK900100", "transport": "DEVUSER", "owner": "DEVUSER",
		"lockOwner": "SecretPassword1", "tasks": []any{"DEVK900101", "DEVUSER"}, "other": "DEVUSER",
	}, Credentials{"DEVUSER", "SecretPassword1"}, "").(map[string]any)
	if got["trkorr"] != "DEVK900100" || got["transport"] != nil || got["owner"] != "DEVUSER" || got["lockOwner"] != nil || got["other"] != "DEVUSER" ||
		got["tasks"].([]any)[0] != "DEVK900101" || got["tasks"].([]any)[1] != nil {
		t.Fatalf("RedactTransportIdentifiers=%+v", got)
	}
}

func TestToolDiagnosticsAndSyntaxFormatting(t *testing.T) {
	t.Parallel()
	creds := Credentials{"DEVUSER", "SuperSecretPassword1"}
	basic := base64.StdEncoding.EncodeToString([]byte(creds.User + ":" + creds.Password))
	d := ToolDiagnostics(map[string]any{
		"code": "HTTP_400", "status": 400, "backendCode": "DDIC_INDEX_UNSUPPORTED",
		"detail": "Secondary indexes DD12V/DD17V not supported for DEVUSER " + creds.Password + " " + basic + "\nline2",
	}, creds, ToolDiagnosticsOptions{})
	det := d["detail"].(string)
	if d["backendCode"] != "DDIC_INDEX_UNSUPPORTED" || !strings.Contains(det, "Secondary indexes DD12V/DD17V") ||
		strings.Contains(det, creds.Password) || strings.Contains(det, basic) || strings.Contains(det, "DEVUSER") || strings.ContainsAny(det, "\r\n") {
		t.Fatalf("bad HTTP_400 diag: %+v", d)
	}
	longStr := ToolDiagnostics(map[string]any{"code": "HTTP_400", "detail": strings.Repeat("x", 800)}, Credentials{}, ToolDiagnosticsOptions{})["detail"].(string)
	if len([]rune(longStr)) != 500 || !strings.HasSuffix(longStr, "…") {
		t.Fatalf("clamp failed: len=%d", len([]rune(longStr)))
	}
	for _, tc := range []struct {
		code   string
		status int
	}{{"HTTP_500", 500}, {"HTTP_503", 503}, {"HTTP_409", 409}} {
		sd := ToolDiagnostics(map[string]any{"code": tc.code, "status": tc.status, "detail": "raw", "lockOwner": "COLLEAGUE", "existingTransport": "DEVK900001"}, Credentials{}, ToolDiagnosticsOptions{})
		if _, has := sd["detail"]; has || sd["lockOwner"] != "COLLEAGUE" || sd["existingTransport"] != "DEVK900001" {
			t.Fatalf("%s diag mismatch: %+v", tc.code, sd)
		}
	}
	if FormatToolDiagnostics(ErrorMessage("HTTP_400"), map[string]any{"detail": "Index unsupported", "backendCode": "BAD_DDIC"}) != "SAP отклонил запрос (HTTP 400). Index unsupported backendCode=BAD_DDIC" ||
		FormatToolDiagnostics("Conflict.", map[string]any{"lockOwner": "COLLEAGUE", "existingTransport": "DEVK900001"}) != "Conflict. lockOwner=COLLEAGUE · existingTransport=DEVK900001" {
		t.Fatal("FormatToolDiagnostics mismatch")
	}

	syntax := map[string]any{
		"program": "ZCL_DEMO_SYNTAX", "errors": []any{
			map[string]any{"line": 14, "column": 7, "include": "ZCL_DEMO_SYNTAX================CM001", "message": `Field "LV_MISSING" is unknown (secret SuperSecretPassword1 redacted).`},
			map[string]any{"line": 22, "message": `Type "TY_BAD" is unknown.`},
			map[string]any{"line": 30, "message": `Extra error 3.`},
		},
	}
	sum := FormatSyntaxErrors(syntax, creds, 2)
	if !strings.Contains(sum, "ZCL_DEMO_SYNTAX================CM001 (line 14, col 7)") || !strings.Contains(sum, `Field "LV_MISSING" is unknown`) || !strings.Contains(sum, "(+1 more)") || strings.Contains(sum, creds.Password) {
		t.Fatalf("FormatSyntaxErrors=%q", sum)
	}
	td := ToolDiagnostics(map[string]any{"code": "SYNTAX_CHECK_FAILED", "syntax": syntax}, creds, ToolDiagnosticsOptions{})
	if errs := td["syntax"].(map[string]any)["errors"].([]map[string]any); len(errs) != 3 || errs[0]["line"] != 14 {
		t.Fatalf("structured syntax=%+v", td)
	}
	own := ToolDiagnostics(map[string]any{"code": "OWN_TASK_REQUIRED", "message": "No open task for DEVUSER with " + creds.Password}, creds, ToolDiagnosticsOptions{IncludeNextAction: true})
	if od := own["detail"].(string); od == "" || strings.Contains(od, "DEVUSER") || strings.Contains(od, creds.Password) || !strings.Contains(own["nextAction"].(string), "sap_create_transport_task") {
		t.Fatalf("OWN_TASK_REQUIRED diag=%+v", own)
	}
}
