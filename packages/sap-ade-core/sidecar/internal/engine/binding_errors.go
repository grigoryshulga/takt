package engine

import (
	"errors"

	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/sappr"
)

const (
	ErrCodeThreadRequired          = "THREAD_REQUIRED"
	ErrCodeThreadScopeMismatch     = "THREAD_SCOPE_MISMATCH"
	ErrCodeInvalidBindingParams    = "INVALID_BINDING_PARAMS"
	ErrCodeProfileNotFound         = "PROFILE_NOT_FOUND"
	ErrCodeProfileUnverified       = "PROFILE_UNVERIFIED"
	ErrCodeProfileRouteChanged     = "PROFILE_ROUTE_CHANGED"
	ErrCodeBindingBusy             = "BINDING_BUSY"
	ErrCodeBindingOwnerRequired    = "BINDING_OWNER_REQUIRED"
	ErrCodeBindingOwnerUnavailable = "BINDING_OWNER_UNAVAILABLE"
	ErrCodeBindingWorkNotFound     = "BINDING_WORK_NOT_FOUND"
	ErrCodeBindingWorkTargetUnk    = "BINDING_WORK_TARGET_UNKNOWN"
	ErrCodeBindingOwnerMismatch    = "BINDING_OWNER_MISMATCH"
	ErrCodeBindingOwnerConflict    = "BINDING_OWNER_CONFLICT"
	ErrCodeBindingForbidden        = "FORBIDDEN"
	ErrCodeBindingUndoExpired      = "BINDING_UNDO_EXPIRED"
	ErrCodeBindingStale            = "BINDING_STALE"
	ErrCodeBindingPrActive         = "BINDING_PR_ACTIVE"
	ErrCodeBindingPlanPending      = "BINDING_PLAN_PENDING"
	ErrCodeBindingTransportOpen    = "BINDING_TRANSPORT_OPEN"
	ErrCodeBindingStateUnknown     = "BINDING_STATE_UNKNOWN"
	ErrCodeBindingStoreError       = "BINDING_STORE_ERROR"
	ErrCodeTestReadOnly            = "TEST_READ_ONLY"
	ErrCodePrdReadOnly             = "PRD_READ_ONLY"
	ErrCodeLandscapeEnvNotCfg      = "LANDSCAPE_ENV_NOT_CONFIGURED"

	msgThreadRequired          = "Откройте тред Takt и повторите действие."
	msgThreadProfileNotBound   = "Для этого треда не задан SAP-профиль."
	msgThreadScopeMismatch     = "Тред недоступен в этой сессии. Откройте его заново."
	msgInvalidSetParamsUI      = "Укажите ID профиля или пустую строку для отвязки."
	msgInvalidAssignParamsUI   = "Укажите корректные параметры назначения владельца."
	msgInvalidBindParamsMCP    = "Укажите непустой profileId из sap_task_context."
	msgProfileNotFound         = "Профиль недоступен. Выберите другой профиль."
	msgProfileUnverified       = "Проверьте и сохраните профиль в настройках SAP."
	msgProfileRouteChanged     = "Цель профиля изменилась. Проверьте маршрут и заново выберите профиль."
	msgBindingBusy             = "Дождитесь завершения текущей операции SAP."
	msgBindingOwnerRequired    = "Назначьте тред-владелец общей работы в нативной карточке. До назначения доступно только чтение этой работы."
	msgBindingOwnerUnavailable = "Тред-владелец недоступен. Доступно только чтение; назначьте нового владельца исходной системы."
	msgBindingWorkNotFound     = "Работа недоступна. Обновите историю."
	msgBindingWorkTargetUnk    = "Исходная SAP-система работы не определена. Доступно только чтение."
	msgBindingOwnerMismatch    = "Выберите доступный тред исходного проекта, каталога и SAP-системы."
	msgBindingOwnerConflict    = "Работа уже назначена другому треду или состав работы изменился. Обновите карточку."
	msgBindingForbidden        = "Недостаточно прав для этого действия."
	msgBindingUndoExpired      = "Время для отмены истекло. Обновите профиль треда."
	msgBindingStale            = "Привязка уже изменилась. Обновите тред."
	msgBindingUndoStale        = "Отмена устарела. Профиль уже изменён."
	msgBindingPrActive         = "В этом треде открыт SAP PR. Завершите или закройте PR перед сменой профиля."
	msgBindingPlanPending      = "План не завершён. Проверьте выполненные шаги или разберите частичную запись в исходной системе."
	msgBindingTransportOpen    = "У связанного транспорта нет подтверждения релиза. Проверьте запрос в CTS."
	msgBindingStateUnknown     = "Не удалось проверить незавершённые операции. Восстановите связь и повторите."
	msgBindingStoreError       = "Не удалось прочитать или сохранить привязку. Повторите действие."
	msgTestReadOnly            = "В TEST разрешено только чтение. Выберите DEV для записи."
	msgPrdReadOnly             = "В PRD разрешено только чтение. Выберите DEV для записи."
	msgLandscapeEnvNotCfg      = "Контур SAP не настроен или отключён. Проверьте профиль и контур в настройках."
)

var bindingCanonicalMessages = map[string]string{
	ErrCodeThreadRequired: msgThreadRequired, ErrCodeThreadScopeMismatch: msgThreadScopeMismatch,
	ErrCodeInvalidBindingParams: msgInvalidSetParamsUI, ErrCodeProfileNotFound: msgProfileNotFound,
	ErrCodeProfileUnverified: msgProfileUnverified, ErrCodeProfileRouteChanged: msgProfileRouteChanged,
	ErrCodeBindingBusy: msgBindingBusy, ErrCodeBindingOwnerRequired: msgBindingOwnerRequired,
	ErrCodeBindingOwnerUnavailable: msgBindingOwnerUnavailable, ErrCodeBindingWorkNotFound: msgBindingWorkNotFound,
	ErrCodeBindingWorkTargetUnk: msgBindingWorkTargetUnk, ErrCodeBindingOwnerMismatch: msgBindingOwnerMismatch,
	ErrCodeBindingOwnerConflict: msgBindingOwnerConflict, ErrCodeBindingForbidden: msgBindingForbidden,
	ErrCodeBindingUndoExpired: msgBindingUndoExpired, ErrCodeBindingStale: msgBindingStale,
	ErrCodeBindingPrActive: msgBindingPrActive, ErrCodeBindingPlanPending: msgBindingPlanPending,
	ErrCodeBindingTransportOpen: msgBindingTransportOpen, ErrCodeBindingStateUnknown: msgBindingStateUnknown,
	ErrCodeBindingStoreError: msgBindingStoreError, ErrCodeTestReadOnly: msgTestReadOnly,
	ErrCodePrdReadOnly: msgPrdReadOnly, ErrCodeLandscapeEnvNotCfg: msgLandscapeEnvNotCfg,
}

func bindingError(code, message string, details map[string]any) *sappr.DomainError {
	return sappr.NewDomainError(code, message, details)
}

func bindingCanonicalMessage(code string) string {
	return firstNonEmptyStr(bindingCanonicalMessages[code], msgBindingStateUnknown)
}

func mapLandscapeWriteError(err error, env policy.Environment) error {
	var pde *policy.PolicyDeniedError
	if err == nil || !errors.As(err, &pde) || pde == nil || pde.SAPCode != policy.CodeLandscapeWriteForbidden {
		return err
	}
	if env == "" {
		if normalized, ok := policy.NormalizeEnvironment(string(pde.Env)); ok {
			env = normalized
		}
	}
	switch env {
	case policy.EnvTEST:
		return bindingError(ErrCodeTestReadOnly, msgTestReadOnly, map[string]any{"sourceCode": policy.CodeLandscapeWriteForbidden, "env": string(policy.EnvTEST)})
	case policy.EnvPRD:
		return bindingError(ErrCodePrdReadOnly, msgPrdReadOnly, map[string]any{"sourceCode": policy.CodeLandscapeWriteForbidden, "env": string(policy.EnvPRD)})
	default:
		return err
	}
}
