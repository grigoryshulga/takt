package sap

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode"
)

const (
	enhoInactiveSaveRC        = 50
	ddicSecondaryIndexMessage = "Secondary indexes (DD12V/DD17V) cannot be created, modified, or deleted via sap_write_ddic; manage table indexes in SE11."
)

var (
	ddicHeaders             = map[string]string{"DOMA": "DD01V", "DTEL": "DD04V", "TTYP": "DD40V", "TABL": "DD02V", "VIEW": "DD25V", "ENQU": "DD25V", "SHLP": "DD30V", "MSAG": "T100A", "ENHO": "ENHO"}
	ddicTablesSchema        = Object{"type": "object", "minProperties": 1, "additionalProperties": arraySchema(Object{"type": "object", "additionalProperties": s0})}
	ddicSnapshotSchema      = staticSchema(objS("name:s1,type:s1,packageName:s,hash:h64,tables:s", Object{"tables": ddicTablesSchema}))
	structureSnapshotSchema = staticSchema(objS("name:s1,packageName:s,hash:h64,tableClass:s1,inactiveVersion:b,components:a,?description:?s,?enhancementCategory:?s", Object{"components": arraySchema(Object{"type": "object"})}))
	ddicNamePattern         = regexp.MustCompile(`^(?:/[A-Z0-9_]+/)?[A-Z0-9_]+$`)
	lockObjectNamePattern   = regexp.MustCompile(`^E[ZY][A-Z0-9_]*$`)
	plainMessageClassName   = regexp.MustCompile(`^[ZY][A-Z0-9_]{0,19}$`)
	msagNumberPattern       = regexp.MustCompile(`^[0-9]{1,3}$`)
	packageNamePattern      = regexp.MustCompile(`^(?:/[A-Z0-9_]+/)?[A-Z0-9_$]+$`)
	enhoImplNamePattern     = regexp.MustCompile(`^(?:[ZY][A-Z0-9_]{0,29}|/[A-Z0-9_]+/[A-Z0-9_]+)$`)
	messageClassName        = regexp.MustCompile(`^(?:/[A-Z0-9_]+/)?[A-Z0-9_]{1,20}$`)
	messageLanguage         = regexp.MustCompile(`^[A-Z0-9]$`)
	messageTableResp        = staticSchema(objS("name=T100,rows:a", Object{"rows": arraySchema(objS("ARBGB:s1,SPRSL:s1,MSGNR:s1,TEXT:s", Object{"ARBGB": stringSchema(1, 20, ""), "SPRSL": stringSchema(1, 1, ""), "MSGNR": stringSchema(3, 3, "^[0-9]{3}$")}))}))
)

type ddicPlan struct {
	target                                        Target
	before, payload, occupancy, maintenanceDialog Object
	transport                                     selectedTransport
	pkg                                           string
}

func (a *API) ReadMessageClass(ctx context.Context, name, language string) (Object, error) {
	return runChecked(func() (Object, error) {
		name, language = upperTrim(name), cmp.Or(upperTrim(language), "R")
		failIf(len(name) > 20 || !messageClassName.MatchString(name) || !messageLanguage.MatchString(language), "INVALID_ARGUMENTS", "Choose a message class and a one-character SAP language key")
		rows := list(must(a.tableQuery(ctx, "T100", "ARBGB,SPRSL,MSGNR,TEXT", "ARBGB = '"+name+"' AND SPRSL = '"+language+"'", 1001, messageTableResp)), "rows")
		failIf(len(rows) > 1000, "INVALID_RESPONSE", "SAP returned too many messages for one language")
		seen, messages := make(map[string]bool, len(rows)), make([]Object, 0, len(rows))
		for _, value := range rows {
			row := value.(map[string]any)
			num := str(row, "MSGNR")
			failIf(str(row, "ARBGB") != name || str(row, "SPRSL") != language || seen[num], "INVALID_RESPONSE", "SAP returned inconsistent message class rows")
			seen[num], messages = true, append(messages, Object{"number": num, "text": str(row, "TEXT")})
		}
		sort.Slice(messages, func(i, j int) bool { return str(messages[i], "number") < str(messages[j], "number") })
		return Object{"name": name, "type": "MSAG", "language": language, "messages": messages}, nil
	})
}

func ddicBridgeCapability(kind string, isDelete bool) string {
	return cmp.Or(map[string]string{"MSAG": "messageClassWrite", "ENHO": "badiImplementation"}[kind], condStr(kind == "STRUCTURE" && !isDelete, "structureWrite", condStr(isDelete, "ddicDelete", "ddicWrite")))
}
func diffJSONDocs(beforeDoc, afterDoc Object, withDiff bool) (diff, beforeText, afterText string, changed bool, err error) {
	if !withDiff && beforeDoc == nil {
		return "", "", "", true, nil
	}
	marshal := func(doc Object) ([]byte, error) {
		if withDiff {
			return json.MarshalIndent(doc, "", "  ")
		}
		return json.Marshal(doc)
	}
	var b1, b2 []byte
	if beforeDoc != nil {
		if b1, err = marshal(beforeDoc); err != nil {
			return "", "", "", false, err
		}
	}
	if b2, err = marshal(afterDoc); err != nil {
		return "", "", "", false, err
	}
	if !withDiff {
		return "", "", "", !bytes.Equal(b1, b2), nil
	}
	beforeText, afterText = condStr(len(b1) > 0, string(b1)+"\n", ""), string(b2)+"\n"
	diff, err = unifiedDiff(beforeText, afterText)
	return diff, beforeText, afterText, diff != "", err
}
func validateDDICCatalog(pkg string, creating bool, occ Object, occErr error, mismatchMsg string) error {
	if occErr != nil {
		return occErr
	}
	if !boolean(occ, "supported") {
		return problem("UNKNOWN_CTS_STATUS", "Backend cannot establish DDIC CTS occupancy")
	}
	if catPkg := str(occ, "packageName"); (creating && catPkg != "") || (!creating && (pkg == "" || pkg != catPkg)) {
		return problem("DDIC_CATALOG_MISMATCH", mismatchMsg)
	}
	return nil
}
func (c Config) ddicTarget(t Target, write bool) (Target, error) {
	t.Name = strings.ToUpper(t.Name)
	if _, ok := ddicHeaders[t.Type]; !ok && t.Type != "STRUCTURE" {
		return t, problem("INVALID_TARGET", "Choose a supported DDIC object type")
	}
	if len(t.Name) > defaultLimit(objectTypeSpecs[t.Type].maxLen, 30) || !ddicNamePattern.MatchString(t.Name) {
		return t, problem("INVALID_TARGET", "Invalid DDIC object name for this type")
	}
	if !write {
		return t, nil
	}
	if t.Type == "ENQU" && !lockObjectNamePattern.MatchString(t.Name) {
		return t, problem("INVALID_TARGET", "Customer lock object names start with EZ or EY")
	}
	if t.Type == "ENQU" {
		return t, nil
	}
	if t.Type == "MSAG" && !plainMessageClassName.MatchString(t.Name) {
		return t, problem("INVALID_TARGET", "Customer message class writes require a Z/Y name (A-Z, 0-9, _, max 20 chars)")
	}
	return t, c.writable(t)
}
func ddicPath(t Target) string {
	return condStr(t.Type == "STRUCTURE", "/api/ide/structures/", "/api/ide/ddic/"+t.Type+"/") + url.PathEscape(t.Name)
}
func hashETag(hash string) string { return `"` + strings.ToLower(hash) + `"` }

func (w *Workflow) ReadDDIC(ctx context.Context, in Input) (any, error) {
	t, err := w.API.Config.ddicTarget(in.Target, false)
	if err != nil {
		return nil, err
	}
	return w.readDDIC(ctx, t)
}
func (w *Workflow) readDDIC(ctx context.Context, t Target) (Object, error) {
	return runChecked(func() (Object, error) {
		res := must(w.API.validated(ctx, "GET", ddicPath(t), nil, nil, false, map[bool]*compiledSchema{true: structureSnapshotSchema, false: ddicSnapshotSchema}[t.Type == "STRUCTURE"]))
		failIf(str(res, "name") != t.Name || (t.Type != "STRUCTURE" && str(res, "type") != t.Type), "INVALID_RESPONSE", "DDIC response belongs to another object")
		if t.Type == "STRUCTURE" {
			failIf(str(res, "tableClass") != "INTTAB", "INVALID_DDIC_KIND", "The object is not an INTTAB structure")
			res["type"] = t.Type
		}
		failIf(t.Type == "TABL" && str(ddicHeader(obj(res, "tables"), "DD02V"), "TABCLASS") != "TRANSP", "INVALID_DDIC_KIND", "TABL requires a transparent table. Use STRUCTURE for an INTTAB structure")
		res["etag"] = hashETag(str(res, "hash"))
		return res, nil
	})
}
func ddicHeader(tables Object, key string) Object {
	if rows := list(tables, key); len(rows) == 1 {
		h, _ := rows[0].(Object)
		return h
	}
	return nil
}
func ddicPayloadHeaderField(payload Object, key, field string) string {
	if tables, ok := payload["tables"].(map[string][]map[string]string); ok && len(tables[key]) == 1 {
		return upperTrim(tables[key][0][field])
	}
	return ""
}
func checkENHOTool(before Object, msg string) error {
	if bt := upperTrim(str(ddicHeader(obj(before, "tables"), "ENHO"), "TOOL")); bt != "" && bt != "BADI_IMPL" {
		return markPreWriteRejected(problem("INVALID_DDIC_KIND", msg))
	}
	return nil
}

func (w *Workflow) preflightDDIC(ctx context.Context, in Input) (*ddicPlan, error) {
	return runChecked(func() (*ddicPlan, error) {
		t, creating := must(w.API.Config.ddicTarget(in.Target, true)), in.ExpectedETag == "new"
		failIf(!creating && !etagPattern.MatchString(in.ExpectedETag), "INVALID_ETAG", "Use the quoted ETag from sap_read_ddic or new for explicit creation")
		payload := must(ddicPayload(t, in, creating))
		if t.Type == "ENHO" {
			if err := validateENHODefinition(w.API.Config, in.Tables); err != nil {
				abortIf(markPreWriteRejected(err))
			}
		}
		pkg := upperTrim(in.PackageName)
		failIf(creating && (!packageNamePattern.MatchString(pkg) || pkg == "$TMP"), "PACKAGE_REQUIRED", "Supply a transportable package for the new DDIC object")
		failIf(!creating && in.PackageName != "", "INVALID_ARGUMENTS", "packageName applies only to DDIC creation")
		var before Object
		var steps []func()
		occF := goFetch(&steps, func() (Object, error) { return w.occupancy(ctx, t) })
		brF := goFetch(&steps, func() (Object, error) { return w.API.cachedBridgeStatus(ctx) })
		var befF *future[Object]
		if creating {
			var readErr error
			if before, readErr = w.readDDIC(ctx, t); readErr != nil && !sapObjectAbsent(readErr) {
				abortIf(readErr)
			}
			failIf(before != nil, "OBJECT_EXISTS", "The DDIC object already exists")
		} else {
			befF = goFetch(&steps, func() (Object, error) { return w.readDDIC(ctx, t) })
		}
		pt := w.appendTransportPrefetch(ctx, &steps, in.Transport, true)
		runParallel(steps...)
		if befF != nil {
			before = must(befF.v, befF.err)
			if !strings.EqualFold(str(before, "etag"), in.ExpectedETag) {
				abortIf(staleETag(in.ExpectedETag, str(before, "etag"), Object{}))
			}
			failIf(t.Type == "STRUCTURE" && (boolean(before, "inactiveVersion") || len(list(before, "components")) == 0), "STRUCTURE_NOT_WRITABLE", "The structure has an inactive version or its active components could not be read")
			pkg = str(before, "packageName")
		}
		switch t.Type {
		case "TABL":
			if must(ddicIndexTablesChanged(before, in.Tables)) {
				abortIf(msagDefErr(ddicSecondaryIndexMessage))
			}
		case "MSAG":
			if !creating {
				payload["tables"] = must(normalizeMSAGTables(t.Name, payload["tables"].(map[string][]map[string]string), upperTrim(str(ddicHeader(obj(before, "tables"), "T100A"), "MASTERLANG")), true))
			}
		case "ENHO":
			if pkg == "$TMP" {
				abortIf(markPreWriteRejected(problem("PACKAGE_REQUIRED", "ENHO objects require a transportable package and X-SAP-Transport")))
			}
			if !creating {
				abortIf(checkENHOTool(before, "Only BADI_IMPL ENHO objects are supported; HOOK_IMPL cannot be modified"))
				beforeSpot, afterSpot := upperTrim(str(ddicHeader(obj(before, "tables"), "ENHO"), "SPOT_NAME")), ddicPayloadHeaderField(payload, "ENHO", "SPOT_NAME")
				if beforeSpot != "" && afterSpot != beforeSpot {
					abortIf(markPreWriteRejected(problem("INVALID_DDIC_DEFINITION", "Changing SPOT_NAME on an existing ENHO is forbidden", Object{"beforeSpotName": beforeSpot, "afterSpotName": afterSpot})))
				}
			}
		}
		abortIf(validateDDICCatalog(pkg, creating, occF.v, occF.err, "The active definition and CTS catalog do not agree. Reread the object before writing"))
		failIf(pkg == "$TMP" && in.Transport != "", "INVALID_ARGUMENTS", "Omit transport for a local DDIC replacement")
		selected := must(w.selectTransportPrefetched(ctx, in.Transport, occF.v, !creating, requireExistingTask, classEdit{}, pt))
		abortIf(brF.err)
		capName, caps := ddicBridgeCapability(t.Type, false), obj(brF.v, "capabilities")
		failIf(!boolean(caps, capName), "BRIDGE_UNAVAILABLE", "The SAP bridge does not advertise "+capName)
		dialog := must(maintenanceDialogPayload(t, pkg, payload, before, in.MaintenanceDialog, caps))
		setIf(payload, dialog != nil, "maintenanceDialog", dialog)
		return &ddicPlan{t, before, payload, occF.v, dialog, selected, pkg}, nil
	})
}

func maintenanceDialogPayload(t Target, pkg string, payload, before Object, requested *MaintenanceDialog, capabilities Object) (Object, error) {
	if requested == nil {
		return nil, nil
	}
	return runChecked(func() (Object, error) {
		failIf(t.Type != "TABL" && t.Type != "VIEW", "INVALID_ARGUMENTS", "maintenanceDialog applies only to a transparent table or maintenance view")
		failIf(pkg == "" || pkg == "$TMP", "INVALID_ARGUMENTS", "maintenanceDialog requires a transportable DDIC object")
		failIf(!boolean(capabilities, "maintenanceDialog"), "BRIDGE_UNAVAILABLE", "The SAP bridge does not advertise maintenanceDialog")
		failIf(t.Type == "VIEW" && cmp.Or(ddicPayloadHeaderField(payload, "DD25V", "VIEWCLASS"), upperTrim(str(ddicHeader(obj(before, "tables"), "DD25V"), "VIEWCLASS"))) != "C", "INVALID_DDIC_KIND", "maintenanceDialog requires a maintenance view (VIEWCLASS=C)")
		fg := t.Name
		if requested.FunctionGroup != nil {
			fg = upperTrim(*requested.FunctionGroup)
		}
		failIf(!customerFunctionGroupName.MatchString(fg), "INVALID_ARGUMENTS", "maintenanceDialog functionGroup must match [ZY][A-Z0-9_]{0,25}")
		dialog := Object{"functionGroup": fg}
		if group := upperTrim(derefString(requested.AuthorizationGroup)); group != "" {
			failIf(utf16CodeUnits(group) > 4, "INVALID_ARGUMENTS", "maintenanceDialog authorizationGroup is limited to four characters")
			dialog["authorizationGroup"] = group
		}
		return dialog, nil
	})
}

func ddicPayload(t Target, in Input, creating bool) (Object, error) {
	return runChecked(func() (Object, error) {
		if t.Type == "STRUCTURE" {
			failIf(in.Tables != nil || len(in.Components) == 0, "INVALID_DDIC_DEFINITION", "Supply the complete list of structure components")
			failIf(creating && strings.TrimSpace(in.Description) == "", "INVALID_DDIC_DEFINITION", "Supply a description for the new structure")
			payload := Object{"components": in.Components}
			setNonEmpty(payload, "description", in.Description)
			setIf(payload, in.EnhancementCategory != nil, "enhancementCategory", derefString(in.EnhancementCategory))
			return payload, nil
		}
		failIf(in.Components != nil || in.Description != "" || in.EnhancementCategory != nil, "INVALID_DDIC_DEFINITION", "Supply DDIF rows in tables for this type")
		header := in.Tables[ddicHeaders[t.Type]]
		failIf(len(header) != 1 || len(header[0]) == 0, "INVALID_DDIC_DEFINITION", "Supply one header row in "+ddicHeaders[t.Type])
		failIf(t.Type == "TABL" && header[0]["TABCLASS"] != "" && header[0]["TABCLASS"] != "TRANSP", "INVALID_DDIC_DEFINITION", "TABL writes require DD02V-TABCLASS TRANSP")
		if t.Type == "MSAG" {
			return Object{"tables": must(normalizeMSAGTables(t.Name, in.Tables, "", false))}, nil
		}
		return Object{"tables": in.Tables}, nil
	})
}

func msagDefErr(msg string) error {
	return problem("INVALID_DDIC_DEFINITION", msg, Object{"detail": msg})
}
func failMSAG(cond bool, msg string) {
	if cond {
		abortIf(msagDefErr(msg))
	}
}
func normalizeMSAGTables(name string, raw map[string][]map[string]string, currentMasterLang string, fillFromCurrent bool) (map[string][]map[string]string, error) {
	return runChecked(func() (map[string][]map[string]string, error) {
		checkFields := func(row map[string]string, sec string, allowed []string) {
			for f := range row {
				failMSAG(!slices.Contains(allowed, f), "MSAG "+sec+" field "+f+" is not writable; allowed fields: "+strings.Join(allowed, ", "))
			}
		}
		for section := range raw {
			failMSAG(section != "T100A" && section != "T100", "Only T100A and T100 sections are writable for MSAG; translations and long texts must be edited in SE91/SE63")
		}
		failMSAG(len(raw["T100A"]) != 1, "MSAG requires exactly one header row in T100A")
		headIn := raw["T100A"][0]
		checkFields(headIn, "T100A", []string{"ARBGB", "MASTERLANG", "STEXT"})
		arbgb, stext, masterLang, curLang := upperTrim(headIn["ARBGB"]), strings.TrimRightFunc(headIn["STEXT"], unicode.IsSpace), upperTrim(headIn["MASTERLANG"]), upperTrim(currentMasterLang)
		failMSAG(arbgb != "" && arbgb != name, "MSAG T100A-ARBGB must match object name "+name)
		failMSAG(strings.TrimSpace(stext) == "" || utf16CodeUnits(stext) > 60, "MSAG T100A-STEXT must be 1 to 60 UTF-16 code units")
		failMSAG(masterLang != "" && !messageLanguage.MatchString(masterLang), "MSAG T100A-MASTERLANG must be a one-character SAP language key")
		failMSAG(curLang != "" && masterLang != "" && masterLang != curLang, "Changing MASTERLANG of an existing MSAG is not supported")
		effectiveLang := cmp.Or(masterLang, curLang)
		putField := func(dst map[string]string, key, val, fb string) {
			if v := cmp.Or(val, condStr(fillFromCurrent, fb, "")); v != "" {
				dst[key] = v
			}
		}
		headOut := map[string]string{"STEXT": stext}
		putField(headOut, "ARBGB", arbgb, name)
		putField(headOut, "MASTERLANG", masterLang, curLang)
		seen, msgRows := make(map[string]bool, len(raw["T100"])), make([]map[string]string, 0, len(raw["T100"]))
		for _, rowIn := range raw["T100"] {
			checkFields(rowIn, "T100", []string{"SPRSL", "ARBGB", "MSGNR", "TEXT"})
			rowArbgb, sprsl := upperTrim(rowIn["ARBGB"]), upperTrim(rowIn["SPRSL"])
			failMSAG(rowArbgb != "" && rowArbgb != name, "MSAG T100-ARBGB must match object name "+name)
			if sprsl != "" {
				failMSAG(!messageLanguage.MatchString(sprsl), "MSAG T100-SPRSL must be a one-character SAP language key")
				failMSAG(effectiveLang != "" && sprsl != effectiveLang, "Only master language messages are writable for MSAG; translations are not supported")
				effectiveLang = cmp.Or(effectiveLang, sprsl)
			}
			rawNum := strings.TrimSpace(rowIn["MSGNR"])
			failMSAG(!msagNumberPattern.MatchString(rawNum), "MSAG T100-MSGNR must consist of 1 to 3 ASCII digits")
			num := strings.Repeat("0", 3-len(rawNum)) + rawNum
			failMSAG(seen[num], "Duplicate MSAG message number "+num)
			seen[num] = true
			text := strings.TrimRightFunc(rowIn["TEXT"], unicode.IsSpace)
			failMSAG(utf16CodeUnits(text) > 73, "MSAG T100-TEXT for message "+num+" exceeds 73 UTF-16 code units")
			rowOut := map[string]string{"MSGNR": num}
			putField(rowOut, "SPRSL", sprsl, effectiveLang)
			putField(rowOut, "ARBGB", rowArbgb, name)
			if text != "" {
				rowOut["TEXT"] = text
			}
			msgRows = append(msgRows, rowOut)
		}
		sort.Slice(msgRows, func(i, j int) bool { return msgRows[i]["MSGNR"] < msgRows[j]["MSGNR"] })
		out := map[string][]map[string]string{"T100A": {headOut}}
		if len(msgRows) > 0 {
			out["T100"] = msgRows
		}
		return out, nil
	})
}

func MSAGTablesMatch(name string, liveRaw, targetRaw any) bool {
	liveTables, ok1 := toStringTablesStrict(liveRaw)
	targetTables, ok2 := toStringTablesStrict(targetRaw)
	if !ok1 || !ok2 {
		return false
	}
	liveMaster := ""
	if hdr := liveTables["T100A"]; len(hdr) == 1 {
		liveMaster = upperTrim(hdr[0]["MASTERLANG"])
	}
	normName := upperTrim(name)
	canonLive, err1 := normalizeMSAGTables(normName, liveTables, liveMaster, true)
	canonTarget, err2 := normalizeMSAGTables(normName, targetTables, liveMaster, true)
	b1, e1 := json.Marshal(canonLive)
	b2, e2 := json.Marshal(canonTarget)
	return err1 == nil && err2 == nil && e1 == nil && e2 == nil && bytes.Equal(b1, b2)
}
func toStringTablesStrict(raw any) (map[string][]map[string]string, bool) {
	if typed, ok := raw.(map[string][]map[string]string); ok {
		return typed, len(typed) > 0
	}
	typed, ok := raw.(map[string]any)
	if !ok || len(typed) == 0 {
		return nil, false
	}
	out := make(map[string][]map[string]string, len(typed))
	for tableName, rawRows := range typed {
		if strRows, ok := rawRows.([]map[string]string); ok {
			out[tableName] = strRows
			continue
		}
		rowList, ok := rawRows.([]any)
		if !ok {
			return nil, false
		}
		rows := make([]map[string]string, len(rowList))
		for i, rawRow := range rowList {
			rowMap, ok := rawRow.(map[string]any)
			if !ok {
				return nil, false
			}
			row := make(map[string]string, len(rowMap))
			for k, v := range rowMap {
				s, ok := v.(string)
				if !ok {
					return nil, false
				}
				row[k] = s
			}
			rows[i] = row
		}
		out[tableName] = rows
	}
	return out, true
}

func validateENHODefinition(cfg Config, tables map[string][]map[string]string) error {
	_, err := runChecked(func() (struct{}, error) {
		headerRows := must(ddicInputRows(tables, "ENHO"))
		failIf(len(headerRows) != 1 || len(headerRows[0]) == 0, "INVALID_DDIC_DEFINITION", "Supply one header row in ENHO")
		tool, spot := upperTrim(headerRows[0]["TOOL"]), upperTrim(headerRows[0]["SPOT_NAME"])
		failIf(tool == "HOOK_IMPL", "INVALID_DDIC_DEFINITION", "ENHO tool HOOK_IMPL is not supported; only BADI_IMPL is allowed")
		failIf(tool != "BADI_IMPL", "INVALID_DDIC_DEFINITION", "ENHO requires TOOL=BADI_IMPL")
		failIf(spot == "" || len(spot) > 30 || !ddicNamePattern.MatchString(spot), "INVALID_DDIC_DEFINITION", "ENHO requires a valid SPOT_NAME (up to 30 characters)")
		implRows := must(ddicInputRows(tables, "ENH_BADI_IMPL_DATA"))
		seen := make(map[string]bool, len(implRows))
		for _, row := range implRows {
			implName := upperTrim(row["IMPL_NAME"])
			failIf(implName == "" || len(implName) > 30 || !enhoImplNamePattern.MatchString(implName) || !cfg.ownsObjectName(implName), "INVALID_DDIC_DEFINITION", "ENH_BADI_IMPL_DATA IMPL_NAME must be a customer Z/Y or allowed-namespace name (up to 30 characters)")
			failIf(seen[implName], "INVALID_DDIC_DEFINITION", "Duplicate IMPL_NAME in ENH_BADI_IMPL_DATA", Object{"implName": implName})
			seen[implName] = true
			for _, field := range []string{"BADI_NAME", "IMPL_CLASS"} {
				val := upperTrim(row[field])
				failIf(val == "" || len(val) > 30 || !ddicNamePattern.MatchString(val), "INVALID_DDIC_DEFINITION", "ENH_BADI_IMPL_DATA requires a valid "+field+" (up to 30 characters)")
			}
			for _, flag := range []string{"ACTIVE", "IS_DEFAULT"} {
				failIf(row[flag] != "" && row[flag] != "X", "INVALID_DDIC_DEFINITION", `ENH_BADI_IMPL_DATA `+flag+` must be "X" or empty`)
			}
		}
		return struct{}{}, nil
	})
	return err
}

func ddicIndexTablesChanged(before Object, after map[string][]map[string]string) (bool, error) {
	beforeTables := obj(before, "tables")
	for _, key := range []string{"DD12V", "DD17V"} {
		afterRows, err := ddicInputRows(after, key)
		if err != nil {
			return false, err
		}
		raw := list(beforeTables, key)
		if len(raw) != len(afterRows) {
			return true, nil
		}
		for i, item := range raw {
			entry, _ := item.(Object)
			n := 0
			for k, v := range afterRows[i] {
				if v != "" {
					if str(entry, k) != v {
						return true, nil
					}
					n++
				}
			}
			for _, v := range entry {
				if s, ok := v.(string); ok && s != "" {
					n--
				}
			}
			if n != 0 {
				return true, nil
			}
		}
	}
	return false, nil
}
func ddicInputRows(tables map[string][]map[string]string, target string) ([]map[string]string, error) {
	var found []map[string]string
	matched := false
	for key, rows := range tables {
		if strings.EqualFold(key, target) {
			if matched {
				return nil, msagDefErr("Duplicate " + target + " table key in DDIC tables")
			}
			matched, found = true, rows
		}
	}
	return found, nil
}
func staleETag(expected, current string, details Object) error {
	details["expectedEtag"], details["currentEtag"] = expected, current
	return problem("STALE_SOURCE", "SAP version changed since the read. Reread and review the diff before writing", details)
}
func (p *ddicPlan) beforeDefinition() Object {
	if p.before == nil {
		return nil
	}
	if p.target.Type == "STRUCTURE" {
		def := Object{"components": p.before["components"]}
		for _, key := range []string{"description", "enhancementCategory"} {
			setIf(def, p.payload[key] != nil, key, p.before[key])
		}
		return def
	}
	return Object{"tables": p.before["tables"]}
}

func (w *Workflow) PreviewDDIC(ctx context.Context, in Input) (any, error) {
	return runChecked(func() (any, error) {
		p := must(w.preflightDDIC(ctx, in))
		diff, beforeText, afterText, changed, err := diffJSONDocs(p.beforeDefinition(), p.payload, true)
		abortIf(err)
		res := Object{
			"system": w.API.Config.System, "target": p.target, "expectedEtag": in.ExpectedETag, "transport": p.transport.number, "packageName": p.pkg, "occupancy": p.occupancy,
			"creation": p.before == nil, "changed": changed || (p.target.Type == "ENHO" && boolean(p.before, "inactiveVersion")),
			"diff": diff, "beforeText": beforeText, "afterText": afterText, "writeState": "ACTIVE",
			"note": "Read-only preview. DDIC enqueue, repository validation and activation run on the backend during submission.",
		}
		setIf(res, p.maintenanceDialog != nil, "maintenanceDialog", p.maintenanceDialog)
		if p.target.Type == "TABL" && p.before != nil {
			after := map[string]bool{}
			for _, row := range p.payload["tables"].(map[string][]map[string]string)["DD03P"] {
				after[strings.ToUpper(row["FIELDNAME"])] = true
			}
			var removed []string
			for _, row := range list(obj(p.before, "tables"), "DD03P") {
				if field := str(row.(Object), "FIELDNAME"); field != "" && !after[strings.ToUpper(field)] {
					removed = append(removed, field)
				}
			}
			if len(removed) > 0 {
				res["removedTableFields"], res["warning"] = removed, "Activating this table definition may permanently remove data from the listed columns."
			}
		}
		return res, nil
	})
}

func (w *Workflow) WriteDDIC(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		p := must(w.preflightDDIC(ctx, in))
		if p.maintenanceDialog == nil && p.before != nil && !(p.target.Type == "ENHO" && boolean(p.before, "inactiveVersion")) {
			_, _, _, changed, err := diffJSONDocs(p.beforeDefinition(), p.payload, false)
			abortIf(err)
			if !changed {
				return Object{"status": "UNCHANGED", "mutationPerformed": false, "etag": in.ExpectedETag}, nil
			}
		}
		path, method, operation, ifMatch := ddicPath(p.target), "PUT", "updated", in.ExpectedETag
		if p.before == nil {
			method, operation, ifMatch, p.payload["packageName"] = "POST", "created", "", p.pkg
			if p.target.Type == "STRUCTURE" {
				path, p.payload["name"] = "/api/ide/structures", p.target.Name
			}
		}
		raw, err := w.API.Request(ctx, method, path, p.payload, ddicReqHeaders(ifMatch, p.transport.number), true)
		if err != nil {
			var toolErr *ToolError
			abortP(condStr(p.maintenanceDialog != nil && errors.As(err, &toolErr) && isMaintenanceDialogFailure(toolErr), "maintenance_dialog", "write"), nil, err)
		}
		result, _ := raw.(Object)
		hash, err := validateDDICWriteResult(p.target, result, operation, p.pkg, p.transport)
		abortP("write_response", raw, err)
		if mdVR := verifyMaintenanceDialogResult(p, result); !mdVR.Verified() {
			return nil, mdVR.ToError(result)
		}
		var rbSteps []func()
		actF := goFetch(&rbSteps, func() (Object, error) { return w.readDDIC(ctx, p.target) })
		ctsRB := w.parallelCTSReadback(ctx, p.target, p.transport, true, false, rbSteps...)
		activationRC := int(result["activationRc"].(float64))
		savedInactive := p.target.Type == "ENHO" && activationRC == enhoInactiveSaveRC
		actual, vr := w.retryDDICReadback(ctx, "ddic_readback", p.target, hashETag(hash), p.pkg, savedInactive, "The active DDIC definition does not match the backend write result", actF.v, actF.err)
		if !vr.Verified() {
			return nil, vr.ToError(result)
		}
		task, ctsSel := str(result, "task"), p.transport
		if ctsSel.number != "" {
			ctsSel.task = task
		}
		occ, ctsErr := w.verifyLifecycleMembershipWithPkg(ctx, p.target, ctsSel, p.pkg, func(part any) bool { return part == nil }, ctsRB)
		if ctsErr != nil {
			expCTS := Object{"type": p.target.Type, "name": p.target.Name, "packageName": p.pkg, "transport": p.transport.parent}
			setNonEmpty(expCTS, "task", task)
			return nil, classifyTransportVerificationError("transport_readback", ctsErr, expCTS, occ).ToError(result)
		}
		res := Object{
			"status": strings.ToUpper(operation), "state": condStr(savedInactive, "INACTIVE", "ACTIVE"),
			"mutationPerformed": true, "definitionVerified": true, "transportVerified": true,
			"etag": actual["etag"], "activationIssues": activationRC >= 8, "write": result,
			"definition": actual, "occupancy": occ, "verification": vr,
		}
		if savedInactive {
			warnMsg := "ENHO was saved without activation (code 50); verify and activate the inactive version in SAP."
			for _, key := range []string{"warnings", "activationLog"} {
				var parts []string
				for _, s := range extractStringSlice(result[key]) {
					if t := strings.TrimSpace(s); t != "" {
						parts = append(parts, t)
					}
				}
				if len(parts) > 0 {
					warnMsg = strings.Join(parts, "; ")
					break
				}
			}
			res["inactiveVersionWarning"], res["warning"] = true, warnMsg
		}
		setIf(res, p.maintenanceDialog != nil, "maintenanceDialog", result["maintenanceDialog"])
		return res, nil
	})
}

func isMaintenanceDialogFailure(err *ToolError) bool {
	if err == nil || err.Code != "HTTP_409" || str(err.Details, "title") != "SAP rejected the write" {
		return false
	}
	detail := strings.ToLower(str(err.Details, "detail"))
	hasAny := func(markers ...string) bool {
		return slices.ContainsFunc(markers, func(m string) bool { return strings.Contains(detail, m) })
	}
	return hasAny("диалог ведения", "записан и активирован", "не сгенерирован") || hasAny("ddic", "se54", "maintenance") && hasAny("se54", "maintenance", "already written", "already active")
}
func verifyMaintenanceDialogResult(p *ddicPlan, result Object) VerificationResult {
	if p.maintenanceDialog == nil {
		return NewVerifiedResult("maintenance_dialog_readback", nil, nil)
	}
	expGroup, expObj := str(p.maintenanceDialog, "functionGroup"), p.target.Name+condStr(p.target.Type == "VIEW", "V", "S")
	expected, dialog := Object{"functionGroup": expGroup, "transportObject": expObj}, obj(result, "maintenanceDialog")
	if dialog == nil {
		return NewUnverifiableResult("maintenance_dialog_readback", problem("INVALID_RESPONSE", "SE54 generation did not return its maintenanceDialog result"), expected)
	}
	actGroup, actObj := str(dialog, "functionGroup"), str(dialog, "transportObject")
	actual := Object{"functionGroup": actGroup, "transportObject": actObj}
	if !strings.EqualFold(actGroup, expGroup) {
		return NewMismatchResult("maintenance_dialog_readback", "INVALID_RESPONSE", "SE54 returned a different function group", expected, actual, Object{"expected": expGroup, "actual": actGroup})
	}
	if !strings.EqualFold(actObj, expObj) {
		return NewMismatchResult("maintenance_dialog_readback", "INVALID_RESPONSE", "SE54 returned an unexpected transport object", expected, actual, Object{"expected": expObj, "actual": actObj})
	}
	return NewVerifiedResult("maintenance_dialog_readback", expected, actual)
}
func validateDDICWriteResult(t Target, result Object, operation, pkg string, tr selectedTransport) (string, error) {
	resultObj := obj(result, "object")
	hash, nameMatches := str(resultObj, "hash"), str(result, "name") == t.Name && str(result, "type") == t.Type && str(resultObj, "name") == t.Name && str(resultObj, "type") == t.Type
	if t.Type == "ENHO" && resultObj == nil {
		hash, nameMatches = str(result, "hash"), str(result, "name") == t.Name && str(result, "type") == t.Type
	} else if t.Type == "STRUCTURE" {
		hash, nameMatches = str(result, "hash"), strings.EqualFold(str(result, "structureName"), t.Name) && strings.EqualFold(str(obj(result, "structure"), "name"), t.Name)
	}
	task := str(result, "task")
	rc, validRC := result["activationRc"].(float64)
	if !nameMatches || !etagPattern.MatchString(hashETag(hash)) || str(result, "operation") != operation || str(result, "packageName") != pkg || str(result, "request") != tr.parent ||
		(tr.number == "") != (task == "") || tr.task != "" && task != tr.task || !validRC || rc < 0 || rc != float64(int(rc)) {
		return "", problem("INVALID_RESPONSE", "DDIC write response does not confirm the expected object, activation and transport")
	}
	return hash, nil
}
