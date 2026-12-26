package views

import (
	"context"
	"errors"
	"strings"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/sap"
)

const defaultProfileTransportsTimeout = 15 * time.Second

type ProfileTransportOption struct {
	Number string `json:"number"`
	Text   string `json:"text"`
}

type ProfileTransportOptionsResult struct {
	Transports   []ProfileTransportOption `json:"transports"`
	LimitReached bool                     `json:"limitReached"`
}

func ListTransportsForProfile(ctx context.Context, pool *sap.ClientPool, profile Profile, status string) (*ProfileTransportOptionsResult, error) {
	if pool == nil {
		return nil, errors.New("Адаптер SAP недоступен.")
	}
	baseURL, system, client := strings.TrimSpace(profile.BaseURL), strings.TrimSpace(profile.System), strings.TrimSpace(profile.Client)
	if baseURL == "" || system == "" {
		return nil, errors.New("Профиль SAP настроен неполностью.")
	}
	if profile.User == "" || profile.Password == "" {
		return nil, errors.New("Не удалось прочитать учётные данные профиля SAP.")
	}
	normStatus := firstNonEmptyStr(strings.ToUpper(strings.TrimSpace(status)), "D")
	if normStatus != "D" && normStatus != "R" && normStatus != "N" && normStatus != "L" {
		return nil, errors.New("Укажите допустимый статус транспорта SAP (D, R, N или L).")
	}
	timeout := profile.Timeout
	if timeout <= 0 {
		timeout = defaultProfileTransportsTimeout
	}
	spec := sap.ClientSpec{
		BaseURL: baseURL, System: system, Client: client, User: profile.User, Password: profile.Password,
		Timeout: timeout, AllowedNamespaces: profile.AllowedNamespaces,
	}
	var payload any
	if err := pool.WithRead(ctx, spec, func(wf *sap.Workflow) error {
		resp, err := wf.API.Request(ctx, "GET", "/api/ide/transports?status="+normStatus, nil, nil, false)
		if err == nil {
			payload = resp
		}
		return err
	}); err != nil {
		return nil, err
	}

	rows := extractTransportRows(payload)
	seen, transports := make(map[string]int), make([]ProfileTransportOption, 0, len(rows))
	for _, row := range rows {
		if strings.TrimSpace(strVal(row, "strkorr")) != "" {
			continue
		}
		number := strings.ToUpper(strings.TrimSpace(firstNonEmptyStr(strVal(row, "trkorr"), strVal(row, "number"))))
		if !canonical.IsValidTransport(number) {
			continue
		}
		opt := ProfileTransportOption{Number: number, Text: firstNonEmptyStr(strVal(row, "text"), strVal(row, "description"))}
		if idx, ok := seen[number]; ok {
			transports[idx] = opt
		} else {
			seen[number], transports = len(transports), append(transports, opt)
		}
	}
	return &ProfileTransportOptionsResult{Transports: transports, LimitReached: len(rows) >= 100}, nil
}

func extractTransportRows(payload any) []map[string]any {
	switch v := payload.(type) {
	case []any:
		out := make([]map[string]any, 0, len(v))
		for _, item := range v {
			if m, ok := item.(map[string]any); ok {
				out = append(out, m)
			}
		}
		return out
	case map[string]any:
		for _, k := range []string{"transports", "data"} {
			if arr, ok := sliceField(v, k); ok {
				return extractTransportRows(arr)
			}
		}
	}
	return nil
}
