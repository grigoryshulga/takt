package codeexec

import (
	"fmt"

	"sap-ade-sidecar/internal/domain/failure"
)

const (
	BridgeFunctionName    = "Z_MCP_EXEC_CALL"
	BridgePackage         = "$TMP"
	BridgeAuthObject      = "Z_MCP_EXEC"
	BridgeHTTPPath        = "/api/ide/exec/call"
	BridgeContractVersion = 1
	SubrcClientForbidden  = 50
	SubrcAuthDenied       = 51
	bridgeInstallHint     = "Установите ручной RFC-модуль " + BridgeFunctionName + " строго в локальный пакет " + BridgePackage + " (вне транспортных запросов CTS) только в манданте DEV, защитите его объектами полномочий S_RFC и " + BridgeAuthObject + " и включите маршрут " + BridgeHTTPPath + " на шлюзе sap-mcp. Остальные инструменты SAP ADE продолжают работать без изменений."
)

type BridgeContract struct {
	FunctionName    string `json:"functionName"`
	PackageName     string `json:"packageName"`
	AuthObject      string `json:"authObject"`
	HTTPPath        string `json:"httpPath"`
	ContractVersion int    `json:"contractVersion"`
	Phase           string `json:"phase"`
	Transportable   bool   `json:"transportable"`
	InstallHint     string `json:"installHint"`
}

func Phase1ABridgeContract() BridgeContract {
	return BridgeContract{BridgeFunctionName, BridgePackage, BridgeAuthObject, BridgeHTTPPath, BridgeContractVersion, "1A", false, bridgeInstallHint}
}
func NewBridgeUnavailableFailure(cause error) *failure.Failure {
	return failure.Wrap(cause, CodeBridgeUnavailable, "code_exec", failure.EffectNone, failure.RetryAfterUserAction, fmt.Sprintf("Мост исполнения ABAP (%s) не установлен в подключённом DEV-мандантe SAP или маршрут %s отключён на шлюзе sap-mcp. %s", BridgeFunctionName, BridgeHTTPPath, bridgeInstallHint), map[string]any{"bridgeFunction": BridgeFunctionName, "bridgePackage": BridgePackage, "bridgeEndpoint": BridgeHTTPPath, "authObject": BridgeAuthObject, "contractVersion": BridgeContractVersion, "phase": "1A", "installRequired": true})
}

// BridgeABAPTemplate is the ABAP 7.02 template (<=72 chars/line) for Z_MCP_EXEC_CALL.
const BridgeABAPTemplate = `* Z_MCP_EXEC_CALL (Phase 1A, RFC-136) — $TMP ONLY, NEVER in CTS!
* Auth: S_RFC + Z_MCP_EXEC (ACTVT='16'). ABAP 7.02+ compatible.
FUNCTION z_mcp_exec_call.
  DATA: lv_cat TYPE t000-cccategory, lv_t0 TYPE i, lv_t1 TYPE i,
        lx_err TYPE REF TO cx_root.
  CLEAR: ev_subrc, ev_rollback_done, ev_truncated, ev_duration_ms,
         ev_result_json, ev_exception.
  SELECT SINGLE cccategory FROM t000 INTO lv_cat WHERE mandt = sy-mandt.
  IF sy-subrc <> 0 OR ( lv_cat <> 'D' AND lv_cat <> 'S' ).
    ev_subrc = 50.
    ev_exception = 'CODE_EXEC_ENV_FORBIDDEN: T000-CCCATEGORY not D/S'.
    RETURN.
  ENDIF.
  AUTHORITY-CHECK OBJECT 'Z_MCP_EXEC' ID 'ACTVT' FIELD '16'.
  IF sy-subrc <> 0.
    ev_subrc = 51.
    ev_exception = 'CODE_EXEC_AUTH_DENIED: missing Z_MCP_EXEC ACTVT=16'.
    RETURN.
  ENDIF.
  IF iv_commit = abap_true AND iv_force_rollback = abap_true.
    ev_subrc = 40.
    ev_exception = 'CODE_EXEC_INVALID_ARGUMENTS: commit/rollback clash'.
    RETURN.
  ENDIF.
  GET RUN TIME FIELD lv_t0.
  TRY.
      ev_subrc = 0.
    CATCH cx_root INTO lx_err.
      ev_subrc = 8.
      ev_exception = lx_err->get_text( ).
  ENDTRY.
  IF iv_commit <> abap_true OR iv_force_rollback = abap_true
     OR ev_subrc <> 0.
    ROLLBACK WORK.
    ev_rollback_done = abap_true.
  ELSE.
    CALL FUNCTION 'BAPI_TRANSACTION_COMMIT' EXPORTING wait = abap_true.
    ev_rollback_done = abap_false.
  ENDIF.
  GET RUN TIME FIELD lv_t1.
  ev_duration_ms = ( lv_t1 - lv_t0 ) / 1000.
ENDFUNCTION.
`
