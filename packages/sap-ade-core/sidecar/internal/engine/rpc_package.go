package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/views"
)

var (
	packageChangeTADIRTypeRe = regexp.MustCompile(`^[A-Z0-9]{4}$`)
	packageChangeObjNameRe   = regexp.MustCompile(`^(?:[ZY][A-Z0-9_/]{0,39}|/[A-Z0-9_]{1,8}/[A-Z0-9_/]{1,30})$`)
	packageChangePkgNameRe   = regexp.MustCompile(`^(?:\$[A-Z0-9_]{1,29}|[ZY][A-Z0-9_]{0,29}|/[A-Z0-9_]{1,8}/[A-Z0-9_]{1,28})$`)
	packageChangeTypeMap     = map[string][2]string{
		"CLAS": {"CLAS", "CLASS"}, "CLASS": {"CLAS", "CLASS"},
		"INTF": {"INTF", "INTERFACE"}, "INTERFACE": {"INTF", "INTERFACE"},
		"PROG": {"PROG", "REPORT"}, "REPORT": {"PROG", "REPORT"}, "INCLUDE": {"PROG", "REPORT"}, "INCL": {"PROG", "REPORT"},
		"FUGR": {"FUGR", "FUNCTION_GROUP"}, "FUNCTION_GROUP": {"FUGR", "FUNCTION_GROUP"},
		"TABL": {"TABL", "TABL"}, "TABLE": {"TABL", "TABL"}, "STRU": {"TABL", "TABL"}, "STRUCTURE": {"TABL", "TABL"},
		"DTEL": {"DTEL", "DTEL"}, "DOMA": {"DOMA", "DOMA"}, "TTYP": {"TTYP", "TTYP"},
		"VIEW": {"VIEW", "VIEW"}, "ENQU": {"ENQU", "ENQU"}, "SHLP": {"SHLP", "SHLP"}, "ENHO": {"ENHO", "ENHO"},
	}
)

type SapPackageTransferRule struct {
	Allowed           bool   `json:"allowed"`
	RequiresTransport bool   `json:"requiresTransport"`
	Reason            string `json:"reason,omitempty"`
	OldPackage        string `json:"oldPackage,omitempty"`
	NewPackage        string `json:"newPackage,omitempty"`
	OldIsLocal        bool   `json:"oldIsLocal"`
	NewIsLocal        bool   `json:"newIsLocal"`
	OldTransportLayer string `json:"oldTransportLayer,omitempty"`
	NewTransportLayer string `json:"newTransportLayer,omitempty"`
}

type SapPackageInfoParams struct {
	WorkspaceID   string `json:"workspaceId,omitempty"`
	ProfileID     string `json:"profileId,omitempty"`
	System        string `json:"system,omitempty"`
	TargetEnv     string `json:"targetEnv,omitempty"`
	ObjectType    string `json:"objectType,omitempty"`
	ObjectName    string `json:"objectName,omitempty"`
	PackageName   string `json:"packageName,omitempty"`
	TargetPackage string `json:"targetPackage,omitempty"`
}

type SapPackageInfoResult struct {
	Env                   string                  `json:"env"`
	System                string                  `json:"system"`
	Client                string                  `json:"client"`
	Writable              bool                    `json:"writable"`
	ObjectType            string                  `json:"objectType,omitempty"`
	ObjectName            string                  `json:"objectName,omitempty"`
	CurrentPackage        string                  `json:"currentPackage,omitempty"`
	CurrentIsLocal        *bool                   `json:"currentIsLocal,omitempty"`
	CurrentTransportLayer string                  `json:"currentTransportLayer,omitempty"`
	PackageName           string                  `json:"packageName,omitempty"`
	Exists                *bool                   `json:"exists,omitempty"`
	IsLocal               *bool                   `json:"isLocal,omitempty"`
	TransportLayer        string                  `json:"transportLayer,omitempty"`
	Parent                string                  `json:"parent,omitempty"`
	Description           string                  `json:"description,omitempty"`
	TargetPackage         string                  `json:"targetPackage,omitempty"`
	TargetExists          *bool                   `json:"targetExists,omitempty"`
	TargetIsLocal         *bool                   `json:"targetIsLocal,omitempty"`
	TargetTransportLayer  string                  `json:"targetTransportLayer,omitempty"`
	TransferAllowed       *bool                   `json:"transferAllowed,omitempty"`
	RequiresTransport     *bool                   `json:"requiresTransport,omitempty"`
	Reason                string                  `json:"reason,omitempty"`
	TransferRule          *SapPackageTransferRule `json:"transferRule,omitempty"`
	Locks                 map[string]any          `json:"locks,omitempty"`
	Occupancy             map[string]any          `json:"occupancy,omitempty"`
}

type SapPackageChangeParams struct {
	WorkspaceID   string `json:"workspaceId,omitempty"`
	ProfileID     string `json:"profileId,omitempty"`
	System        string `json:"system,omitempty"`
	TargetEnv     string `json:"targetEnv,omitempty"`
	ObjectType    string `json:"objectType"`
	ObjectName    string `json:"objectName"`
	TargetPackage string `json:"targetPackage"`
	Transport     string `json:"transport,omitempty"`
	Mode          string `json:"mode,omitempty"`
	DryRun        bool   `json:"dryRun,omitempty"`
	PlanID        string `json:"planId,omitempty"`
	Confirm       bool   `json:"confirm,omitempty"`
}

type SapPackageChangePreview struct {
	ObjectType        string         `json:"objectType"`
	ObjectName        string         `json:"objectName"`
	OldPackage        string         `json:"oldPackage"`
	NewPackage        string         `json:"newPackage"`
	OldIsLocal        bool           `json:"oldIsLocal"`
	NewIsLocal        bool           `json:"newIsLocal"`
	OldTransportLayer string         `json:"oldTransportLayer,omitempty"`
	NewTransportLayer string         `json:"newTransportLayer,omitempty"`
	RequiresTransport bool           `json:"requiresTransport"`
	Transport         string         `json:"transport,omitempty"`
	Allowed           bool           `json:"allowed"`
	Reason            string         `json:"reason,omitempty"`
	Locks             map[string]any `json:"locks,omitempty"`
	Occupancy         map[string]any `json:"occupancy,omitempty"`
	Warnings          []string       `json:"warnings,omitempty"`
}

type SapPackageChangeResult struct {
	Status           string                   `json:"status"`
	Env              string                   `json:"env"`
	ObjectType       string                   `json:"objectType"`
	ObjectName       string                   `json:"objectName"`
	OldPackage       string                   `json:"oldPackage"`
	NewPackage       string                   `json:"newPackage"`
	Transport        string                   `json:"transport,omitempty"`
	PlanID           string                   `json:"planId,omitempty"`
	ReviewDigest     string                   `json:"reviewDigest,omitempty"`
	Preview          *SapPackageChangePreview `json:"preview,omitempty"`
	ReadbackVerified bool                     `json:"readbackVerified"`
	Warnings         []string                 `json:"warnings,omitempty"`
}

func (e *Engine) registerPackageRPCs() {
	e.registerRPCMap(map[string]rpcHandler{"sap.package.info": e.rpcPackageInfo, "sap.package.change": e.rpcPackageChange})
}
func boolPtr(v bool) *bool { return &v }

func NormalizePackageChangeObjectType(raw string) (tadirType, occupancyType string, occupancySupported bool, err error) {
	u := strings.ToUpper(strings.TrimSpace(raw))
	switch u {
	case "":
		return "", "", false, errors.New("Укажите тип SAP-объекта (objectType).")
	case "FUNC", "FUNCTION":
		return "", "", false, &operations.SAPError{SAPCode: "INVALID_TARGET", Message: "Нельзя изменить пакет отдельного функционального модуля (FUNC) — пакет задаётся у его функциональной группы (FUGR)."}
	}
	if pair, ok := packageChangeTypeMap[u]; ok {
		return pair[0], pair[1], true, nil
	}
	if !packageChangeTADIRTypeRe.MatchString(u) {
		return "", "", false, &operations.SAPError{SAPCode: "INVALID_TARGET", Message: fmt.Sprintf("Недопустимый тип TADIR-объекта %q: требуется 4-символьный R3TR-тип.", raw)}
	}
	return u, "", false, nil
}
func IsLocalSAPPackage(packageName, transportLayer string) bool {
	return strings.HasPrefix(strings.ToUpper(strings.TrimSpace(packageName)), "$") || strings.TrimSpace(transportLayer) == ""
}
func EvaluatePackageTransferRule(oldPackage, oldLayer, newPackage, newLayer string) SapPackageTransferRule {
	oldPkg, newPkg := strings.ToUpper(strings.TrimSpace(oldPackage)), strings.ToUpper(strings.TrimSpace(newPackage))
	oldL, newL := strings.ToUpper(strings.TrimSpace(oldLayer)), strings.ToUpper(strings.TrimSpace(newLayer))
	oldLocal, newLocal := IsLocalSAPPackage(oldPkg, oldL), IsLocalSAPPackage(newPkg, newL)
	rule := SapPackageTransferRule{OldPackage: oldPkg, NewPackage: newPkg, OldIsLocal: oldLocal, NewIsLocal: newLocal, OldTransportLayer: oldL, NewTransportLayer: newL}
	switch {
	case oldPkg == "":
		rule.Reason = "Не удалось определить текущий пакет объекта в TADIR."
	case newPkg == "":
		rule.Reason = "Укажите целевой пакет."
	case oldPkg == newPkg:
		rule.Reason = fmt.Sprintf("Объект уже находится в пакете %s.", newPkg)
	case !oldLocal && newLocal:
		rule.Reason = fmt.Sprintf("Транспортируемый объект из пакета %s нельзя перенести в локальный пакет %s.", oldPkg, newPkg)
	case !oldLocal && !newLocal && !strings.EqualFold(oldL, newL):
		rule.Reason = fmt.Sprintf("Транспортные слои пакетов не совпадают: %s (%s) ≠ %s (%s).", oldPkg, oldL, newPkg, newL)
	default:
		rule.Allowed, rule.RequiresTransport = true, !newLocal
	}
	return rule
}

type sapPackageMetadata struct {
	PackageName, TransportLayer, Parent, Description string
	Exists, IsLocal                                  bool
}

func (e *Engine) readSAPPackageMetadata(ctx context.Context, vp views.Profile, rawPkg string) (sapPackageMetadata, error) {
	pkg := strings.ToUpper(strings.TrimSpace(rawPkg))
	if pkg == "" {
		return sapPackageMetadata{}, errors.New("Укажите имя пакета.")
	}
	if strings.HasPrefix(pkg, "$") {
		desc := "Локальные объекты"
		if pkg != "$TMP" {
			desc = "Локальный пакет " + pkg
		}
		return sapPackageMetadata{PackageName: pkg, Exists: true, IsLocal: true, Description: desc}, nil
	}
	res, err := e.sapBridge.ReadTool(ctx, vp, "sap_read_package", map[string]any{"packageName": pkg})
	if err != nil {
		return sapPackageMetadata{}, err
	}
	exists, layer := boolFromMap(res, "exists"), strings.ToUpper(strings.TrimSpace(strFromMap(res, "transportLayer")))
	return sapPackageMetadata{
		PackageName: pkg, Exists: exists, IsLocal: exists && IsLocalSAPPackage(pkg, layer), TransportLayer: layer,
		Parent:      strings.ToUpper(firstNonEmptyStr(strFromMap(res, "parent"), strFromMap(res, "superPackage"))),
		Description: strings.TrimSpace(strFromMap(res, "description")),
	}, nil
}

type sapObjectPackageSnapshot struct {
	CurrentPackage   string
	Locks, Occupancy map[string]any
}

func (e *Engine) readSAPObjectPackageSnapshot(ctx context.Context, vp views.Profile, tadirType, occupancyType string, occupancySupported bool, objName string) (sapObjectPackageSnapshot, error) {
	if occupancySupported {
		res, err := e.sapBridge.ReadTool(ctx, vp, "sap_object_status", map[string]any{"type": occupancyType, "name": objName})
		if err != nil {
			return sapObjectPackageSnapshot{}, err
		}
		locks, _ := res["locks"].(map[string]any)
		occ, _ := res["occupancy"].(map[string]any)
		return sapObjectPackageSnapshot{CurrentPackage: strings.ToUpper(strings.TrimSpace(strFromMap(occ, "packageName"))), Locks: locks, Occupancy: occ}, nil
	}
	where := fmt.Sprintf("PGMID = 'R3TR' AND OBJECT = '%s' AND OBJ_NAME = '%s'", tadirType, strings.ReplaceAll(objName, "'", "''"))
	res, err := e.sapBridge.ReadTool(ctx, vp, "sap_table_data", map[string]any{"table": "TADIR", "fields": []string{"DEVCLASS"}, "where": where, "maxRows": 1})
	if err != nil {
		return sapObjectPackageSnapshot{}, err
	}
	pkg := ""
	if rows := extractMapRowsOrEmpty(res["rows"]); len(rows) > 0 {
		pkg = strings.ToUpper(strings.TrimSpace(strFromMap(rows[0], "DEVCLASS")))
	}
	return sapObjectPackageSnapshot{
		CurrentPackage: pkg,
		Locks:          map[string]any{"type": tadirType, "name": objName, "locked": false, "supported": false},
		Occupancy:      map[string]any{"type": tadirType, "name": objName, "packageName": pkg, "supported": true, "entries": []any{}},
	}, nil
}

func (e *Engine) rpcPackageInfo(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[SapPackageInfoParams](raw, "Некорректные параметры запроса sap.package.info.")
	if err != nil {
		return nil, err
	}
	if e == nil || e.sapBridge == nil {
		return nil, errors.New("SAP bridge is not configured.")
	}
	vp, _, _, target, err := e.resolveProfileForRPCWithEnv(ctx, in.WorkspaceID, in.ProfileID, in.System, in.TargetEnv, "sap.package.info")
	if err != nil {
		return nil, err
	}
	env := resolvedCanonicalEnv(vp, target)
	out := SapPackageInfoResult{Env: string(env), System: vp.System, Client: vp.Client, Writable: env == policy.EnvDEV}
	if rawObjType, objName := strings.TrimSpace(in.ObjectType), strings.ToUpper(strings.TrimSpace(in.ObjectName)); rawObjType != "" || objName != "" {
		if rawObjType == "" || objName == "" {
			return nil, errors.New("Для инспекции объекта укажите оба поля: objectType и objectName.")
		}
		tadirType, occType, occSupp, err := NormalizePackageChangeObjectType(rawObjType)
		if err != nil {
			return nil, err
		}
		snap, err := e.readSAPObjectPackageSnapshot(ctx, vp, tadirType, occType, occSupp, objName)
		if err != nil {
			return nil, err
		}
		out.ObjectType, out.ObjectName, out.Locks, out.Occupancy, out.CurrentPackage = tadirType, objName, snap.Locks, snap.Occupancy, snap.CurrentPackage
		if snap.CurrentPackage != "" {
			if curMeta, err := e.readSAPPackageMetadata(ctx, vp, snap.CurrentPackage); err == nil {
				out.CurrentIsLocal, out.CurrentTransportLayer = boolPtr(curMeta.IsLocal), curMeta.TransportLayer
			} else if strings.HasPrefix(snap.CurrentPackage, "$") {
				out.CurrentIsLocal = boolPtr(true)
			}
		}
	}
	targetPkg := strings.ToUpper(strings.TrimSpace(in.TargetPackage))
	queryPkg := strings.ToUpper(firstNonEmptyStr(in.PackageName, targetPkg))
	var inspectedMeta *sapPackageMetadata
	if queryPkg != "" {
		meta, err := e.readSAPPackageMetadata(ctx, vp, queryPkg)
		if err != nil {
			return nil, err
		}
		inspectedMeta = &meta
		out.PackageName, out.Exists, out.IsLocal, out.TransportLayer, out.Parent, out.Description =
			meta.PackageName, boolPtr(meta.Exists), boolPtr(meta.IsLocal), meta.TransportLayer, meta.Parent, meta.Description
	}
	if targetPkg != "" {
		var tMeta sapPackageMetadata
		if inspectedMeta != nil && inspectedMeta.PackageName == targetPkg {
			tMeta = *inspectedMeta
		} else if tMeta, err = e.readSAPPackageMetadata(ctx, vp, targetPkg); err != nil {
			return nil, err
		}
		out.TargetPackage, out.TargetExists, out.TargetIsLocal, out.TargetTransportLayer =
			tMeta.PackageName, boolPtr(tMeta.Exists), boolPtr(tMeta.IsLocal), tMeta.TransportLayer
		if out.ObjectType != "" {
			rule := EvaluatePackageTransferRule(out.CurrentPackage, out.CurrentTransportLayer, tMeta.PackageName, tMeta.TransportLayer)
			if !tMeta.Exists {
				rule = SapPackageTransferRule{
					Reason: fmt.Sprintf("Целевой пакет %s не существует в SAP.", tMeta.PackageName), OldPackage: out.CurrentPackage,
					NewPackage: tMeta.PackageName, OldIsLocal: out.CurrentIsLocal != nil && *out.CurrentIsLocal, OldTransportLayer: out.CurrentTransportLayer,
				}
			}
			out.TransferAllowed, out.RequiresTransport, out.Reason, out.TransferRule = boolPtr(rule.Allowed), boolPtr(rule.RequiresTransport), rule.Reason, &rule
		}
	}
	return out, nil
}

func (e *Engine) buildPackageChangePreview(ctx context.Context, vp views.Profile, rawObjectType, rawObjectName, rawTargetPackage, rawTransport string) (*SapPackageChangePreview, error) {
	tadirType, occType, occSupp, err := NormalizePackageChangeObjectType(rawObjectType)
	if err != nil {
		return nil, err
	}
	objName, targetPkg, transport := strings.ToUpper(strings.TrimSpace(rawObjectName)), strings.ToUpper(strings.TrimSpace(rawTargetPackage)), strings.ToUpper(strings.TrimSpace(rawTransport))
	if objName == "" || !packageChangeObjNameRe.MatchString(objName) {
		return nil, &operations.SAPError{SAPCode: "INVALID_TARGET", Message: "Смена пакета поддерживается только для клиентских Z/Y или namespaced (/NS/...) объектов."}
	}
	if targetPkg == "" || !packageChangePkgNameRe.MatchString(targetPkg) {
		return nil, &operations.SAPError{SAPCode: "INVALID_ARGUMENTS", Message: "Укажите корректное имя целевого пакета ($TMP, Z*/Y* или /NS/...)."}
	}
	if transport != "" && !canonical.IsValidTransport(transport) {
		return nil, &operations.SAPError{SAPCode: "INVALID_ARGUMENTS", Message: fmt.Sprintf("Некорректный номер CTS-запроса: %s.", transport)}
	}
	snap, err := e.readSAPObjectPackageSnapshot(ctx, vp, tadirType, occType, occSupp, objName)
	if err != nil {
		return nil, err
	}
	if snap.CurrentPackage == "" {
		return nil, &operations.SAPError{SAPCode: "OBJECT_NOT_FOUND", Message: fmt.Sprintf("Объект %s %s не найден в TADIR.", tadirType, objName)}
	}
	oldMeta, err := e.readSAPPackageMetadata(ctx, vp, snap.CurrentPackage)
	if err != nil {
		return nil, err
	}
	newMeta, err := e.readSAPPackageMetadata(ctx, vp, targetPkg)
	if err != nil {
		return nil, err
	}
	preview := &SapPackageChangePreview{
		ObjectType: tadirType, ObjectName: objName, OldPackage: snap.CurrentPackage, NewPackage: targetPkg,
		OldIsLocal: oldMeta.IsLocal, NewIsLocal: newMeta.IsLocal, OldTransportLayer: oldMeta.TransportLayer,
		NewTransportLayer: newMeta.TransportLayer, Locks: snap.Locks, Occupancy: snap.Occupancy,
	}
	if !newMeta.Exists {
		preview.Reason = fmt.Sprintf("Целевой пакет %s не существует в SAP.", targetPkg)
		return preview, nil
	}
	rule := EvaluatePackageTransferRule(snap.CurrentPackage, oldMeta.TransportLayer, targetPkg, newMeta.TransportLayer)
	preview.OldIsLocal, preview.NewIsLocal, preview.RequiresTransport, preview.Allowed, preview.Reason =
		rule.OldIsLocal, rule.NewIsLocal, rule.RequiresTransport, rule.Allowed, rule.Reason
	if rule.RequiresTransport {
		preview.Transport = transport
	} else if transport != "" {
		preview.Warnings = append(preview.Warnings, "Для локального целевого пакета CTS-запрос не требуется и будет опущен.")
	}
	if !rule.Allowed {
		return preview, nil
	}
	if boolFromMap(snap.Locks, "locked") {
		preview.Allowed = false
		if owner := strings.TrimSpace(strFromMap(snap.Locks, "owner")); owner != "" {
			preview.Reason = fmt.Sprintf("Объект %s %s заблокирован в SM12 пользователем %s.", tadirType, objName, owner)
		} else {
			preview.Reason = fmt.Sprintf("Объект %s %s заблокирован в редакторе SAP (SM12).", tadirType, objName)
		}
		return preview, nil
	}
	if rule.RequiresTransport {
		if transport == "" {
			preview.Warnings = append(preview.Warnings, "Для переноса в транспортируемый пакет необходимо указать открытый Workbench-запрос (CTS).")
		} else {
			reqRaw, err := e.sapBridge.ReadTool(ctx, vp, "sap_get_transport", map[string]any{"transport": transport})
			if err != nil {
				preview.Allowed, preview.Reason = false, err.Error()
				return preview, nil
			}
			hdr, _ := reqRaw["header"].(map[string]any)
			if trStatus := strings.ToUpper(strings.TrimSpace(strFromMap(hdr, "status"))); trStatus != "" && trStatus != "D" && trStatus != "L" {
				preview.Allowed, preview.Reason = false, fmt.Sprintf("CTS-запрос %s не находится в статусе Modifiable (статус: %s).", transport, trStatus)
				return preview, nil
			}
			if entries, err := operations.CTSRows(snap.Occupancy); err == nil {
				if conflict := operations.CheckCTSOccupancyConflict(entries, strings.ToUpper(firstNonEmptyStr(strFromMap(hdr, "strkorr"), transport)), nil, nil, ""); conflict != nil {
					preview.Allowed, preview.Reason = false, conflict.Error()
					return preview, nil
				}
			}
		}
	}
	return preview, nil
}

func (e *Engine) resolveProfileForPackageChange(ctx context.Context, in SapPackageChangeParams) (views.Profile, *ProfileRecord, *ResolvedContext, error) {
	if strings.TrimSpace(in.ProfileID) != "" || strings.TrimSpace(in.System) != "" {
		vp, profRec, rc, _, err := e.resolveProfileForRPCWithEnv(ctx, in.WorkspaceID, in.ProfileID, in.System, "", "")
		return vp, profRec, rc, err
	}
	rc, err := e.activeContext(ctx, in.WorkspaceID, true)
	if err != nil {
		return views.Profile{}, nil, nil, err
	}
	return rc.toViewsContext().Profile, rc.Profile, rc, nil
}

func packageChangeResultFromPreview(status string, preview *SapPackageChangePreview, planID, reviewDigest string, readbackOK bool) SapPackageChangeResult {
	return SapPackageChangeResult{
		Status: status, Env: string(policy.EnvDEV), ObjectType: preview.ObjectType, ObjectName: preview.ObjectName,
		OldPackage: preview.OldPackage, NewPackage: preview.NewPackage, Transport: preview.Transport,
		PlanID: planID, ReviewDigest: reviewDigest, Preview: preview, ReadbackVerified: readbackOK, Warnings: preview.Warnings,
	}
}

func (e *Engine) rpcPackageChange(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	started := time.Now()
	in, err := decodeRPCChecked[SapPackageChangeParams](raw, "Некорректные параметры запроса sap.package.change.")
	if err != nil {
		return nil, err
	}
	if e == nil || e.sapBridge == nil {
		return nil, errors.New("SAP bridge is not configured.")
	}
	vp, profRec, rc, err := e.resolveProfileForPackageChange(ctx, in)
	if err != nil {
		return nil, err
	}
	if err := e.assertWriteTargetAllowed(profRec, in.TargetEnv, "sap_change_package"); err != nil {
		return nil, err
	}
	mode := strings.ToLower(firstNonEmptyStr(in.Mode, "execute"))
	if in.DryRun {
		mode = "preview"
	}
	if mode != "preview" && mode != "prepare" && mode != "execute" {
		return nil, fmt.Errorf("Неподдерживаемый режим sap.package.change: %q (ожидается preview, prepare или execute).", in.Mode)
	}
	preview, err := e.buildPackageChangePreview(ctx, vp, in.ObjectType, in.ObjectName, in.TargetPackage, in.Transport)
	if err != nil {
		return nil, err
	}
	if mode == "preview" {
		return packageChangeResultFromPreview("preview", preview, "", "", false), nil
	}
	if !preview.Allowed {
		return nil, &operations.SAPError{SAPCode: "INVALID_ARGUMENTS", Message: firstNonEmptyStr(preview.Reason, "Смена пакета запрещена правилами переноса.")}
	}
	if preview.RequiresTransport && preview.Transport == "" {
		return nil, &operations.SAPError{SAPCode: "TRANSPORT_REQUIRED", Message: "Для переноса в транспортируемый пакет укажите открытый Workbench CTS-запрос."}
	}
	moveArgs := map[string]any{"type": preview.ObjectType, "name": preview.ObjectName, "packageName": preview.NewPackage}
	if preview.RequiresTransport {
		setIfNonEmpty(moveArgs, "transport", preview.Transport)
	}
	if mode == "prepare" {
		return nil, &operations.SAPError{SAPCode: "SAP_PR_REQUIRED", Message: "Для подготовки смены пакета используйте sap.package.change (mode=execute) или шаг sap_move_object_package в SAP Pull Request."}
	}
	env := string(profRec.PrimaryEnv())
	adHocCtx := &operations.WorkspaceContext{Profile: &operations.ProfileConfig{
		ID: profRec.ID, Label: profRec.Label, Env: env, Environment: env, BaseURL: profRec.BaseURL, System: profRec.System, Client: profRec.Client,
		Credentials: diagnostics.Credentials{User: vp.User, Password: vp.Password},
	}}
	rawRes, err := e.sapBridge.Run(ctx, adHocCtx, "sap_move_object_package", operations.SessionOptions{}, func(sctx context.Context, sess *operations.Session) (any, error) {
		return sess.Call(sctx, "sap_move_object_package", moveArgs)
	})
	if err != nil {
		e.recordPackageChangeAudit(ctx, profRec, rc, preview.ObjectType, preview.ObjectName, preview.OldPackage, preview.NewPackage, preview.Transport, "", "error", err, started)
		return nil, err
	}
	resMap, _ := rawRes.(map[string]any)
	readbackOK := boolFromMap(resMap, "packageVerified") || strings.EqualFold(strFromMap(resMap, "status"), "PACKAGE_CHANGED")
	if rc != nil {
		e.updateBaselinePackageAfterMove(ctx, rc.Workspace.ID, preview.ObjectType, preview.ObjectName, preview.NewPackage)
	}
	e.recordPackageChangeAudit(ctx, profRec, rc, preview.ObjectType, preview.ObjectName, preview.OldPackage, preview.NewPackage, preview.Transport, "", "ok", nil, started)
	return packageChangeResultFromPreview("completed", preview, "", "", readbackOK), nil
}

func (e *Engine) updateBaselinePackageAfterMove(ctx context.Context, workspaceID, tadirType, objName, newPkg string) {
	if e == nil || workspaceID == "" || objName == "" || newPkg == "" {
		return
	}
	saved, err := e.loadEffectiveBinding(ctx, workspaceID)
	if err != nil || saved == nil || len(saved.Baselines) == 0 {
		return
	}
	changed := false
	for k, b := range saved.Baselines {
		if parts := strings.SplitN(k, ":", 2); len(parts) == 2 && strings.EqualFold(strings.TrimSpace(parts[1]), objName) {
			if bType, _, _, err := NormalizePackageChangeObjectType(parts[0]); err == nil && strings.EqualFold(bType, tadirType) {
				b.PackageName = newPkg
				saved.Baselines[k], changed = b, true
			}
		}
	}
	if changed {
		_ = e.saveEffectiveBinding(ctx, workspaceID, *saved)
	}
}

func (e *Engine) recordPackageChangeAudit(ctx context.Context, profRec *ProfileRecord, rc *ResolvedContext, objType, objName, oldPkg, newPkg, transport, planID, outcome string, err error, started time.Time) {
	if e == nil || e.audit == nil {
		return
	}
	draft := store.AuditEventDraft{
		Actor: "user", Kind: "confirm", Tool: "sap.package.change", Operation: "sap_move_object_package",
		Env: string(policy.EnvDEV), ProposalID: planID, Decision: "allow", Outcome: outcome,
		DurationMs: float64(time.Since(started).Milliseconds()), Target: &store.AuditTarget{Type: objType, Name: objName},
		Metadata: map[string]any{"oldPackage": oldPkg, "newPackage": newPkg, "transport": transport},
	}
	if profRec != nil {
		draft.ProfileID, draft.System, draft.Client = profRec.ID, profRec.System, profRec.Client
	}
	if rc != nil && rc.Workspace.ID != "" {
		draft.WorkspaceID = rc.Workspace.ID
	}
	if err != nil {
		draft.ErrorMessage = err.Error()
		if se, ok := operations.AsSAPError(err); ok {
			draft.ErrorCode = se.SAPCode
		}
	}
	_ = e.audit.Record(ctx, draft, store.SanitizeOptions{})
}
