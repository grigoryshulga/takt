package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/views"
)

const (
	defaultDumpsMaxRows  = 30
	maxDumpsMaxRows      = 100
	maxDumpVariables     = 100
	maxDumpVarValueRunes = 512
)

var (
	nonDigitRe          = regexp.MustCompile(`[^0-9]+`)
	fugrPoolProgramRe   = regexp.MustCompile(`^SAPL((?:/[A-Z0-9_]+/)?[A-Z0-9_]+)$`)
	fugrInclProgramRe   = regexp.MustCompile(`^L([ZY][A-Z0-9_]+?)(?:U[0-9]{2}|TOP|XX|F[0-9]{2})$`)
	sourceLineMarkerRe  = regexp.MustCompile(`^\s*(>>>>>\s*)?(\d+)\s{1,}(.*)$`)
	snapTagHeaderRe     = regexp.MustCompile(`^(?:(?:N0|V0|X0|L0|TH|ES|SY|ZS)\d{3}|%[ME])`)
	snapFlistCols       = []string{"FLIST", "FLIST02", "FLIST03", "FLIST04", "FLIST05", "FLIST06", "FLIST07", "FLIST08"}
	snapDetailAllFields = append([]string{"AHOST", "MODNO", "SEQNO"}, snapFlistCols...)
	snapDetailChunks    = [][]string{{"FLIST", "FLIST02"}, {"FLIST03", "FLIST04"}, {"FLIST05", "FLIST06"}, {"FLIST07", "FLIST08"}}
)

type DumpListItem struct {
	ID           string  `json:"id"`
	Date         string  `json:"date"`
	Time         string  `json:"time"`
	User         string  `json:"user"`
	RuntimeError string  `json:"runtimeError"`
	Exception    string  `json:"exception"`
	Program      string  `json:"program"`
	ObjectType   *string `json:"objectType"`
	ObjectName   *string `json:"objectName"`
	Title        string  `json:"title"`
	Summary      string  `json:"summary"`
}
type DumpsListResult struct {
	Available   bool           `json:"available"`
	Env         string         `json:"env,omitempty"`
	System      string         `json:"system"`
	Client      string         `json:"client"`
	DefaultUser string         `json:"defaultUser"`
	Date        string         `json:"date"`
	Error       *string        `json:"error"`
	Items       []DumpListItem `json:"items"`
}
type DumpSourceLine struct {
	Line      int    `json:"line"`
	Text      string `json:"text"`
	Highlight bool   `json:"highlight"`
}
type DumpStackFrame struct {
	Index      int     `json:"index"`
	EventType  string  `json:"eventType"`
	EventName  string  `json:"eventName"`
	Program    string  `json:"program"`
	Include    string  `json:"include"`
	Line       int     `json:"line"`
	ObjectType *string `json:"objectType"`
	ObjectName *string `json:"objectName"`
	Method     *string `json:"method"`
	IsCustom   bool    `json:"isCustom"`
}
type DumpVariable struct {
	Name      string `json:"name"`
	Value     string `json:"value"`
	Type      string `json:"type,omitempty"`
	Truncated bool   `json:"truncated"`
}
type DumpReadResult struct {
	ID            string           `json:"id"`
	Available     bool             `json:"available"`
	Env           string           `json:"env,omitempty"`
	System        string           `json:"system"`
	Client        string           `json:"client"`
	Date          string           `json:"date"`
	Time          string           `json:"time"`
	User          string           `json:"user"`
	RuntimeError  string           `json:"runtimeError"`
	Exception     string           `json:"exception"`
	Program       string           `json:"program"`
	KernelModule  string           `json:"kernelModule,omitempty"`
	ObjectType    *string          `json:"objectType"`
	ObjectName    *string          `json:"objectName"`
	WhatHappened  string           `json:"whatHappened"`
	ErrorAnalysis string           `json:"errorAnalysis"`
	SourceExtract []DumpSourceLine `json:"sourceExtract"`
	Stack         []DumpStackFrame `json:"stack"`
	Variables     []DumpVariable   `json:"variables"`
	SpillPath     *string          `json:"spillPath"`
	AgentMarkdown string           `json:"agentMarkdown"`
	Error         *string          `json:"error,omitempty"`
}
type dumpFlatPoint struct {
	RuntimeError, Exception, Program, Include, ApplicationProgram, EventType, EventName, KernelModule string
	Line                                                                                              int
}

func normalizeDumpDate(raw string) string {
	if d := nonDigitRe.ReplaceAllString(strings.TrimSpace(raw), ""); len(d) >= 8 {
		return d[:8]
	}
	return time.Now().Format("20060102")
}
func normalizeDumpTime(raw string) string {
	if d := nonDigitRe.ReplaceAllString(strings.TrimSpace(raw), ""); len(d) >= 6 {
		return d[:6]
	}
	return strings.TrimSpace(raw)
}
func resolveAbapObjectFromProgram(program, include, eventType, eventName string) (objType, objName, method *string, isCustom bool) {
	prog, incl := strings.ToUpper(strings.TrimSpace(program)), strings.ToUpper(strings.TrimSpace(include))
	evType, evName := strings.ToUpper(strings.TrimSpace(eventType)), strings.ToUpper(strings.TrimSpace(eventName))
	detect := func(cand string) (string, string) {
		if cand == "" {
			return "", ""
		}
		if p := abap.ParseProgramIncludeName(cand); p.IsInclude && p.ObjectType != "" {
			return p.ObjectType, p.BaseName
		}
		if m := fugrPoolProgramRe.FindStringSubmatch(cand); m != nil {
			return "FUGR", m[1]
		}
		if m := fugrInclProgramRe.FindStringSubmatch(cand); m != nil {
			return "FUGR", m[1]
		}
		return "PROG", cand
	}
	t, n := detect(prog)
	if (t == "" || t == "PROG") && incl != "" {
		if it, in := detect(incl); it == "CLAS" || it == "INTF" || it == "FUGR" {
			t, n = it, in
		}
	}
	if evType == "FUNCTION" && evName != "" {
		t, n = "FUNC", evName
	}
	if (evType == "METHOD" || evType == "CLASS-METHOD" || t == "CLAS") && evName != "" {
		method = &evName
	}
	if t != "" && n != "" {
		objType, objName = &t, &n
	}
	return objType, objName, method, isCustomSapName(n) || isCustomSapName(prog) || isCustomSapName(incl)
}
func isCustomSapName(name string) bool {
	up := strings.ToUpper(strings.TrimSpace(name))
	return up != "" && (strings.HasPrefix(up, "Z") || strings.HasPrefix(up, "Y") ||
		(strings.HasPrefix(up, "/") && strings.Count(up, "/") >= 2) ||
		strings.HasPrefix(up, "SAPLZ") || strings.HasPrefix(up, "SAPLY") || strings.HasPrefix(up, "SAPL/"))
}
func applyExplicitAbapObject(m map[string]any, incl string, objType, objName **string) bool {
	if et := mapUpper(m, "objectType"); et != "" {
		*objType = &et
	}
	if en := mapUpper(m, "objectName"); en != "" {
		curType := ""
		if *objType != nil {
			curType = **objType
		}
		norm := abap.NormalizeObjectTarget(curType, en, incl)
		cleanName := norm.ObjectName
		*objName = &cleanName
		if norm.ObjectType != "" {
			cleanType := norm.ObjectType
			*objType = &cleanType
		}
		return isCustomSapName(cleanName)
	}
	return false
}
func redactDumpError(vp views.Profile, msg string) *string {
	creds := diagnostics.Credentials{User: vp.User, Password: vp.Password}
	r := store.RedactAuditText(diagnostics.CredentialRedactor(creds)(msg), creds, nil)
	return &r
}
func (e *Engine) resolveDumpProfile(ctx context.Context, wsID, profID, sys, targetEnv, rpcName string) (views.Profile, *ResolvedContext, string, bool, *string, error) {
	vp, _, rc, target, err := e.resolveProfileForRPCWithEnv(ctx, wsID, profID, sys, targetEnv, rpcName)
	if err != nil {
		var pde *policy.PolicyDeniedError
		if errors.As(err, &pde) {
			return views.Profile{}, nil, "", false, nil, err
		}
		msg := store.RedactAuditText(err.Error(), diagnostics.Credentials{}, nil)
		return views.Profile{}, nil, "", false, &msg, nil
	}
	env, allowSnap := "", true
	if target != nil {
		env, allowSnap = string(target.Env), target.Env != policy.EnvPRD || target.Capabilities.SE16Read
	}
	return vp, rc, env, allowSnap, nil, nil
}
func (e *Engine) callDumpPassthrough(ctx context.Context, vp views.Profile, toolName string, buildArgs func(schema map[string]any) map[string]any) (any, []sap.MCPPassthroughTool, string) {
	if e.sapBridge == nil {
		return nil, nil, "SAP MCP passthrough client is not configured."
	}
	tools := e.sapBridge.ListPassthroughTools(ctx, vp)
	meta := findPassthroughTool(tools, toolName)
	if meta == nil {
		return nil, tools, fmt.Sprintf("Tool sap_%s is not advertised by SAP MCP endpoint for system %s", toolName, vp.System)
	}
	res, err := e.sapBridge.CallPassthroughTool(ctx, vp, toolName, buildArgs(meta.InputSchema))
	if err != nil {
		return nil, tools, err.Error()
	}
	return res, tools, ""
}
func (e *Engine) rpcDumpsList(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID, ProfileID, System, TargetEnv, Date, User, Program string
		MaxRows                                                        int
	}](raw)
	normDate, maxRows := normalizeDumpDate(in.Date), clampLimit(in.MaxRows, defaultDumpsMaxRows, maxDumpsMaxRows)
	vp, _, resolvedEnv, allowSnap, errMsg, err := e.resolveDumpProfile(ctx, in.WorkspaceID, in.ProfileID, in.System, in.TargetEnv, "sap.dumps.list")
	if err != nil {
		return nil, err
	}
	if errMsg != nil {
		return DumpsListResult{System: strings.TrimSpace(in.System), Date: normDate, Error: errMsg, Items: []DumpListItem{}}, nil
	}
	defaultUser, filterUser, filterProg := strings.ToUpper(strings.TrimSpace(vp.User)), strings.ToUpper(strings.TrimSpace(in.User)), strings.ToUpper(strings.TrimSpace(in.Program))
	if filterUser == "*" {
		filterUser = ""
	}
	rawRes, tools, callErrMsg := e.callDumpPassthrough(ctx, vp, "list_dumps", func(s map[string]any) map[string]any {
		args := map[string]any{
			resolveSchemaParamKey(s, "date", "date", "datum", "fromDate"):                        normDate,
			resolveSchemaParamKey(s, "maxResults", "maxResults", "limit", "maxRows", "maxCount"): maxRows,
		}
		if filterUser != "" {
			args[resolveSchemaParamKey(s, "user", "user", "username", "userName", "uname")] = filterUser
		}
		if filterProg != "" {
			args[resolveSchemaParamKey(s, "program", "program", "programName", "prog")] = filterProg
		}
		return args
	})
	if callErrMsg != "" {
		return DumpsListResult{System: vp.System, Client: vp.Client, DefaultUser: defaultUser, Date: normDate, Error: redactDumpError(vp, callErrMsg), Items: []DumpListItem{}}, nil
	}
	items := normalizeDumpListItems(rawRes, normDate)
	if filterUser == "" && allowSnap {
		if m, _ := rawRes.(map[string]any); mapStr(m, "user", "uname", "username", "userName") != "" && mapStr(m, "user", "uname", "username", "userName") != "*" {
			if snapItems, ok := e.readSnapDumpsFallback(ctx, vp, tools, normDate, filterProg, maxRows); ok {
				items = snapItems
			}
		}
	}
	return DumpsListResult{Available: true, Env: resolvedEnv, System: vp.System, Client: vp.Client, DefaultUser: defaultUser, Date: normDate, Items: items}, nil
}
func extractSnapRows(raw any) ([]map[string]any, bool) {
	return extractMapRows(raw, "rows", "data", "entries", "items", "results")
}
func (e *Engine) callSnapReadTable(ctx context.Context, vp views.Profile, meta *sap.MCPPassthroughTool, fieldsCSV, where string) ([]map[string]any, bool) {
	ptRes, err := e.sapBridge.CallPassthroughTool(ctx, vp, "read_table_data", map[string]any{
		resolveSchemaParamKey(meta.InputSchema, "tableName", "tableName", "table", "tabname"):            "SNAP",
		resolveSchemaParamKey(meta.InputSchema, "fields", "fields", "columns"):                           fieldsCSV,
		resolveSchemaParamKey(meta.InputSchema, "whereClause", "whereClause", "where", "options"):        where,
		resolveSchemaParamKey(meta.InputSchema, "maxRows", "maxRows", "limit", "maxResults", "rowCount"): 500,
	})
	if err != nil || ptRes == nil {
		return nil, false
	}
	return extractSnapRows(ptRes)
}
func (e *Engine) readSnapDumpsFallback(ctx context.Context, vp views.Profile, tools []sap.MCPPassthroughTool, normDate, filterProg string, maxRows int) ([]DumpListItem, bool) {
	where := fmt.Sprintf("DATUM = '%s' AND SEQNO = '000'", normDate)
	if res, err := e.sapBridge.ReadTool(ctx, vp, "sap_table_data", map[string]any{
		"table": "SNAP", "fields": []string{"DATUM", "UZEIT", "UNAME", "FLIST"}, "where": where, "maxRows": 500,
	}); err == nil && res != nil {
		if rows, ok := extractSnapRows(res); ok {
			return normalizeSnapDumpRows(rows, normDate, filterProg, maxRows), true
		}
	}
	if meta := findPassthroughTool(tools, "read_table_data"); meta != nil {
		if rows, ok := e.callSnapReadTable(ctx, vp, meta, "DATUM,UZEIT,UNAME,FLIST", where); ok {
			return normalizeSnapDumpRows(rows, normDate, filterProg, maxRows), true
		}
	}
	return nil, false
}
func parseSnapLen3(r []rune) (int, bool) {
	if len(r) < 3 || r[0] < '0' || r[0] > '9' || r[1] < '0' || r[1] > '9' || r[2] < '0' || r[2] > '9' {
		return 0, false
	}
	return int(r[0]-'0')*100 + int(r[1]-'0')*10 + int(r[2]-'0'), true
}
func parseSnapFlist(flist string) map[string]string {
	fields := make(map[string]string)
	for _, ent := range parseSnapSeqLineEntries([]rune(flist), nil) {
		if tag, val := strings.TrimSpace(ent.tag), strings.TrimSpace(ent.val); tag != "" && val != "" && !hasKey(fields, tag) {
			fields[tag] = val
		}
	}
	return fields
}
func buildDumpListItem(d, t, u, rtErr, exc, prog, incl, explicitID, explicitTitle, explicitSummary string, explicitObj map[string]any) DumpListItem {
	objType, objName, _, _ := resolveAbapObjectFromProgram(prog, incl, "", "")
	if explicitObj != nil {
		applyExplicitAbapObject(explicitObj, incl, &objType, &objName)
	}
	title, summary := firstNonEmptyStr(explicitTitle, rtErr, exc, "ABAP Runtime Error"), explicitSummary
	if summary == "" {
		parts := make([]string, 0, 2)
		if exc != "" && exc != title {
			parts = append(parts, exc)
		}
		if objName != nil {
			parts = append(parts, *objName)
		} else if prog != "" {
			parts = append(parts, prog)
		}
		summary = strings.Join(parts, " · ")
	}
	return DumpListItem{
		ID: firstNonEmptyStr(explicitID, d+"-"+t+"-"+u), Date: d, Time: t, User: u,
		RuntimeError: rtErr, Exception: exc, Program: prog, ObjectType: objType, ObjectName: objName, Title: title, Summary: summary,
	}
}
func normalizeSnapDumpRows(rows []map[string]any, fallbackDate, filterProg string, maxRows int) []DumpListItem {
	items, upperFilter := []DumpListItem{}, strings.ToUpper(strings.TrimSpace(filterProg))
	for _, row := range rows {
		d, t, u := normalizeDumpDate(firstNonEmptyStr(mapStr(row, "DATUM", "datum"), fallbackDate)), normalizeDumpTime(mapStr(row, "UZEIT", "uzeit")), mapUpper(row, "UNAME", "uname")
		tlv := parseSnapFlist(mapStr(row, "FLIST", "flist"))
		rtErr, exc, prog, appProg, incl := tlv["FC"], tlv["XC"], strings.ToUpper(tlv["AP"]), strings.ToUpper(tlv["SP"]), strings.ToUpper(tlv["AI"])
		displayProg := firstNonEmptyStr(prog, appProg)
		if u == "" && t == "" && rtErr == "" && displayProg == "" {
			continue
		}
		item := buildDumpListItem(d, t, u, rtErr, exc, displayProg, incl, "", "", "", nil)
		if upperFilter != "" && !strings.Contains(prog, upperFilter) && !strings.Contains(appProg, upperFilter) && !strings.Contains(incl, upperFilter) && (item.ObjectName == nil || !strings.Contains(*item.ObjectName, upperFilter)) {
			continue
		}
		items = append(items, item)
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].Date != items[j].Date {
			return items[i].Date > items[j].Date
		}
		if items[i].Time != items[j].Time {
			return items[i].Time > items[j].Time
		}
		return items[i].User > items[j].User
	})
	if maxRows > 0 && len(items) > maxRows {
		return items[:maxRows]
	}
	return items
}
func normalizeDumpListItems(raw any, fallbackDate string) []DumpListItem {
	items := []DumpListItem{}
	rawRows, _ := extractMapRows(raw, "dumps", "items", "entries", "rows", "results", "data")
	for _, m := range rawRows {
		items = append(items, buildDumpListItem(
			normalizeDumpDate(firstNonEmptyStr(mapStr(m, "date", "datum"), fallbackDate)),
			normalizeDumpTime(mapStr(m, "time", "uzeit")), mapUpper(m, "user", "uname", "username", "userName"),
			mapStr(m, "runtimeError", "errorId", "shortDump", "name"), mapStr(m, "exception", "exceptionName", "cxClass"),
			mapUpper(m, "program", "programName", "prog"), mapUpper(m, "include", "includeName"),
			mapStr(m, "id", "dumpId"), mapStr(m, "title"), mapStr(m, "summary", "whatHappened", "shortText", "description"), m,
		))
	}
	return items
}
func (e *Engine) rpcDumpsRead(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID, ProfileID, System, TargetEnv, Date, Time, User string
		IncludeSnap                                                 *bool
	}](raw)
	normDate, normTime, includeSnap := normalizeDumpDate(in.Date), normalizeDumpTime(in.Time), in.IncludeSnap == nil || *in.IncludeSnap
	vp, rc, resolvedEnv, allowSnap, errMsg, err := e.resolveDumpProfile(ctx, in.WorkspaceID, in.ProfileID, in.System, in.TargetEnv, "sap.dumps.read")
	if err != nil {
		return nil, err
	}
	if errMsg != nil {
		u := strings.ToUpper(strings.TrimSpace(in.User))
		return DumpReadResult{ID: normDate + "-" + normTime + "-" + u, System: strings.TrimSpace(in.System), Date: normDate, Time: normTime, User: u, SourceExtract: []DumpSourceLine{}, Stack: []DumpStackFrame{}, Variables: []DumpVariable{}, Error: errMsg}, nil
	}
	user := strings.ToUpper(firstNonEmptyStr(in.User, vp.User))
	unavailable := func(msg string) DumpReadResult {
		return DumpReadResult{ID: normDate + "-" + normTime + "-" + user, System: vp.System, Client: vp.Client, Date: normDate, Time: normTime, User: user, SourceExtract: []DumpSourceLine{}, Stack: []DumpStackFrame{}, Variables: []DumpVariable{}, Error: redactDumpError(vp, msg)}
	}
	if normTime == "" {
		return unavailable("Dump time is required."), nil
	}
	rawRes, tools, callErrMsg := e.callDumpPassthrough(ctx, vp, "read_dump", func(s map[string]any) map[string]any {
		return map[string]any{
			resolveSchemaParamKey(s, "date", "date", "datum"):                                                normDate,
			resolveSchemaParamKey(s, "time", "time", "uzeit"):                                                normTime,
			resolveSchemaParamKey(s, "user", "user", "username", "userName", "uname"):                        user,
			resolveSchemaParamKey(s, "includeRaw", "includeRaw", "includeRawSnap", "includeSnap", "rawSnap"): includeSnap,
		}
	})
	if callErrMsg != "" {
		return unavailable(callErrMsg), nil
	}
	res, flatPoint, hasExplicitStack := normalizeDumpReadResultWithMeta(rawRes, vp.System, vp.Client, normDate, normTime, user)
	res.Env = resolvedEnv
	if !hasExplicitStack && allowSnap {
		redact := diagnostics.CredentialRedactor(diagnostics.Credentials{User: vp.User, Password: vp.Password})
		if snapFrames, snapVars, ok := e.readSnapDumpDetailFallback(ctx, vp, tools, res.Date, res.Time, res.User, flatPoint, redact); ok {
			if len(snapFrames) > 0 {
				res.Stack = mergeCrashPointWithSnapStack(flatPoint, snapFrames)
			}
			if len(res.Variables) == 0 && len(snapVars) > 0 {
				res.Variables = snapVars
			}
		}
	}
	if len(res.Stack) == 0 {
		res.Stack = buildSyntheticDumpStack(flatPoint)
	}
	applyCustomObjectFromStack(&res)
	if rc != nil && strings.TrimSpace(rc.Workspace.Path) != "" {
		if relPath, wErr := writeDumpSpillFile(ctx, strings.TrimSpace(rc.Workspace.Path), res.Date, res.Time, rawRes); wErr == nil && relPath != "" {
			res.SpillPath = &relPath
		}
	}
	res.AgentMarkdown = buildDumpAgentMarkdown(res)
	return res, nil
}
func parseDumpLineInt(v any) int {
	if s, ok := v.(string); ok {
		n, _ := strconv.Atoi(strings.TrimSpace(s))
		return n
	}
	return intFromAny(v)
}
func firstLineInt(vals ...any) int {
	for _, v := range vals {
		if n := parseDumpLineInt(v); n != 0 {
			return n
		}
	}
	return 0
}
func stripOuterParens(s string) string {
	s = strings.TrimSpace(s)
	if len(s) < 2 || s[0] != '(' || s[len(s)-1] != ')' {
		return s
	}
	for i, depth := 0, 0; i < len(s); i++ {
		if s[i] == '(' {
			depth++
		} else if s[i] == ')' {
			depth--
			if depth == 0 && i < len(s)-1 {
				return s
			}
		}
	}
	return strings.TrimSpace(s[1 : len(s)-1])
}
func parseDumpEvent(raw string) (string, string) {
	s := strings.TrimSpace(raw)
	if s == "" || s[len(s)-1] != ')' {
		return s, ""
	}
	for i, depth := len(s)-1, 0; i >= 0; i-- {
		if s[i] == ')' {
			depth++
		} else if s[i] == '(' {
			depth--
			if depth == 0 {
				if p, in := strings.TrimSpace(s[:i]), strings.TrimSpace(s[i+1:len(s)-1]); p != "" && in != "" {
					return p, in
				}
				break
			}
		}
	}
	return s, ""
}
func isNumericOnly(s string) bool {
	if s = strings.TrimSpace(s); s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}
func buildDumpStackFrame(index int, prog, incl string, line int, evType, evName, className string) DumpStackFrame {
	prog, incl, evType, evName, className = strings.ToUpper(strings.TrimSpace(prog)), strings.ToUpper(strings.TrimSpace(incl)), strings.TrimSpace(evType), strings.TrimSpace(evName), strings.ToUpper(strings.TrimSpace(className))
	objType, objName, method, isCustom := resolveAbapObjectFromProgram(prog, incl, evType, evName)
	if className != "" && (objType == nil || *objType == "PROG") {
		clas := "CLAS"
		objType, objName, isCustom = &clas, &className, isCustom || isCustomSapName(className)
		if method == nil && evName != "" {
			mName := strings.ToUpper(evName)
			method = &mName
		}
	}
	return DumpStackFrame{Index: index, EventType: evType, EventName: evName, Program: prog, Include: incl, Line: line, ObjectType: objType, ObjectName: objName, Method: method, IsCustom: isCustom}
}
func buildSyntheticDumpStack(fp dumpFlatPoint) []DumpStackFrame {
	frames := []DumpStackFrame{}
	if fp.Program != "" || fp.Include != "" || fp.EventName != "" {
		frames = append(frames, buildDumpStackFrame(1, fp.Program, fp.Include, fp.Line, fp.EventType, fp.EventName, ""))
	}
	if fp.ApplicationProgram != "" && !strings.EqualFold(fp.ApplicationProgram, fp.Program) {
		frames = append(frames, buildDumpStackFrame(len(frames)+1, fp.ApplicationProgram, "", 0, "", "", ""))
	}
	return frames
}
func mergeCrashPointWithSnapStack(fp dumpFlatPoint, snapFrames []DumpStackFrame) []DumpStackFrame {
	if len(snapFrames) == 0 {
		return buildSyntheticDumpStack(fp)
	}
	out := make([]DumpStackFrame, 0, len(snapFrames)+1)
	if fp.Program != "" || fp.Include != "" {
		top := snapFrames[0]
		if !((fp.Program == "" || strings.EqualFold(top.Program, fp.Program)) &&
			(fp.Include == "" || top.Include == "" || strings.EqualFold(top.Include, fp.Include)) &&
			(fp.Line <= 0 || top.Line <= 0 || top.Line == fp.Line)) {
			out = append(out, buildDumpStackFrame(1, fp.Program, fp.Include, fp.Line, fp.EventType, fp.EventName, ""))
		}
	}
	out = append(out, snapFrames...)
	for i := range out {
		out[i].Index = i + 1
	}
	return out
}
func applyCustomObjectFromStack(res *DumpReadResult) {
	if res == nil || res.ObjectType != nil {
		return
	}
	for _, f := range res.Stack {
		if f.IsCustom && f.ObjectType != nil && f.ObjectName != nil {
			res.ObjectType, res.ObjectName = f.ObjectType, f.ObjectName
			return
		}
	}
}
func normalizeDumpReadResultWithMeta(raw any, system, client, date, tm, user string) (DumpReadResult, dumpFlatPoint, bool) {
	m, _ := raw.(map[string]any)
	if nested, ok := m["dump"].(map[string]any); ok && nested != nil {
		m = nested
	}
	rawTLV, pickApp := parseSnapFlist(strFromMap(m, "rawBody")), ""
	for _, k := range []string{"AM", "SP"} {
		if v := strings.TrimSpace(rawTLV[k]); v != "" && !isNumericOnly(v) {
			pickApp = v
			break
		}
	}
	d, t, u := normalizeDumpDate(firstNonEmptyStr(mapStr(m, "date", "datum"), date)), normalizeDumpTime(firstNonEmptyStr(mapStr(m, "time", "uzeit"), tm)), strings.ToUpper(firstNonEmptyStr(mapStr(m, "user", "uname", "username"), user))
	rtErr, exc := firstNonEmptyStr(mapStr(m, "runtimeError", "dumpName", "errorId", "shortDump", "title"), rawTLV["FC"]), firstNonEmptyStr(mapStr(m, "exception", "exceptionClass", "exceptionName", "cxClass"), rawTLV["XC"])
	prog, incl := strings.ToUpper(firstNonEmptyStr(mapStr(m, "program", "programName", "prog"), rawTLV["AP"])), strings.ToUpper(firstNonEmptyStr(mapStr(m, "include", "includeName"), rawTLV["AI"]))
	appProg, line := strings.ToUpper(firstNonEmptyStr(mapStr(m, "applicationProgram", "appProgram"), pickApp)), firstLineInt(m["line"], m["lineNumber"], rawTLV["AL"])
	evName, evType := parseDumpEvent(strFromMap(m, "event"))
	evName, evType = firstNonEmptyStr(strFromMap(m, "eventName"), evName, rawTLV["EV"]), firstNonEmptyStr(strFromMap(m, "eventType"), evType, stripOuterParens(rawTLV["ET"]))
	kernelModule, displayProg := mapStr(m, "kernelModule"), firstNonEmptyStr(prog, appProg)
	objType, objName, _, _ := resolveAbapObjectFromProgram(displayProg, incl, evType, evName)
	if et := mapUpper(m, "objectType"); et != "" {
		objType = &et
	}
	if en := mapUpper(m, "objectName"); en != "" {
		objName = &en
	}
	stack := normalizeDumpStack(m)
	fp := dumpFlatPoint{rtErr, exc, prog, incl, appProg, evType, evName, kernelModule, line}
	return DumpReadResult{
		ID: firstNonEmptyStr(mapStr(m, "id", "dumpId"), d+"-"+t+"-"+u), Available: true,
		System: system, Client: client, Date: d, Time: t, User: u, RuntimeError: rtErr, Exception: exc,
		Program: displayProg, KernelModule: kernelModule, ObjectType: objType, ObjectName: objName,
		WhatHappened: mapStr(m, "whatHappened", "shortText", "summary"), ErrorAnalysis: mapStr(m, "errorAnalysis", "analysis", "howToCorrect"),
		SourceExtract: normalizeDumpSourceExtract(m), Stack: stack, Variables: normalizeDumpVariables(m),
	}, fp, len(stack) > 0
}
func (e *Engine) readSnapDumpDetailFallback(ctx context.Context, vp views.Profile, tools []sap.MCPPassthroughTool, normDate, normTime, user string, fp dumpFlatPoint, redact func(string) string) ([]DumpStackFrame, []DumpVariable, bool) {
	if normDate == "" || normTime == "" || user == "" {
		return nil, nil, false
	}
	where := fmt.Sprintf("DATUM = '%s' AND UZEIT = '%s' AND UNAME = '%s'", normDate, normTime, strings.ReplaceAll(user, "'", "''"))
	var rows []map[string]any
	if res, err := e.sapBridge.ReadTool(ctx, vp, "sap_table_data", map[string]any{"table": "SNAP", "fields": snapDetailAllFields, "where": where, "maxRows": 500}); err == nil && res != nil {
		if extracted, ok := extractSnapRows(res); ok && len(extracted) > 0 {
			rows = extracted
		}
	}
	if len(rows) == 0 {
		meta := findPassthroughTool(tools, "read_table_data")
		if meta == nil {
			return nil, nil, false
		}
		mergedByKey, keyOrder := make(map[string]map[string]any), make([]string, 0)
		for chunkIdx, pair := range snapDetailChunks {
			chunkRows, ok := e.callSnapReadTable(ctx, vp, meta, "AHOST,MODNO,SEQNO,"+pair[0]+","+pair[1], where)
			if !ok {
				if chunkIdx == 0 {
					return nil, nil, false
				}
				break
			}
			for _, cr := range chunkRows {
				ahost, modno, seqno := mapStr(cr, "AHOST", "ahost"), mapStr(cr, "MODNO", "modno"), mapStr(cr, "SEQNO", "seqno")
				rk := ahost + "|" + modno + "|" + seqno
				dst, ok := mergedByKey[rk]
				if !ok {
					dst = map[string]any{"AHOST": ahost, "MODNO": modno, "SEQNO": seqno}
					mergedByKey[rk], keyOrder = dst, append(keyOrder, rk)
				}
				for _, col := range pair {
					if v, ok := snapColRawString(cr, col); ok {
						dst[col] = v
					}
				}
			}
		}
		for _, rk := range keyOrder {
			rows = append(rows, mergedByKey[rk])
		}
	}
	if len(rows) == 0 {
		return nil, nil, false
	}
	frames, vars := parseSnapDetailRows(rows, fp, vp, redact)
	return frames, vars, len(frames) > 0 || len(vars) > 0
}
func snapColRawString(row map[string]any, col string) (string, bool) {
	for _, k := range []string{col, strings.ToLower(col)} {
		if s, ok := row[k].(string); ok {
			return s, true
		}
	}
	return "", false
}
func reassembleSnapSeqLine(row map[string]any) ([]rune, []int) {
	cols, first, last := make([][]rune, len(snapFlistCols)), -1, -1
	for i, col := range snapFlistCols {
		if s, ok := snapColRawString(row, col); ok && s != "" {
			cols[i], last = []rune(s), i
			if first < 0 {
				first = i
			}
		}
	}
	if last < 0 {
		return nil, nil
	}
	var buf []rune
	boundaries := make([]int, 0, last-first)
	for i := first; i <= last; i++ {
		if i > first {
			boundaries = append(boundaries, len(buf))
		}
		buf = append(buf, cols[i]...)
		for pad := 200 - len(cols[i]); pad > 0; pad-- {
			buf = append(buf, ' ')
		}
	}
	return buf, boundaries
}

type snapTLVEntry struct {
	tag, val string
	pos      int
}

func parseSnapSeqLineEntries(runes []rune, boundaries []int) []snapTLVEntry {
	entries := make([]snapTLVEntry, 0, 16)
	for pos := 0; pos+2 <= len(runes); {
		if (runes[pos] == '%' && (runes[pos+1] == 'M' || runes[pos+1] == 'E')) || pos+5 > len(runes) {
			break
		}
		valLen, ok := parseSnapLen3(runes[pos+2 : pos+5])
		if !ok {
			break
		}
		tag, valStart, valEnd := string(runes[pos:pos+2]), pos+5, pos+5+valLen
		for _, b := range boundaries {
			if pos < b && valEnd > b && b < len(runes) && snapTagHeaderRe.MatchString(string(runes[b:min(b+6, len(runes))])) {
				valEnd = b
				break
			}
		}
		if valEnd > len(runes) {
			if tag == "ES" && len(runes)-valStart >= 169 {
				valEnd = len(runes)
			} else {
				break
			}
		}
		entries, pos = append(entries, snapTLVEntry{tag, string(runes[valStart:valEnd]), pos}), valEnd
	}
	return entries
}

type snapESFrame struct {
	level int
	frame DumpStackFrame
}

func parseSnapESPayload(payload string) (snapESFrame, bool) {
	r := []rune(payload)
	if len(r) < 169 {
		return snapESFrame{}, false
	}
	level, err := strconv.Atoi(strings.TrimSpace(string(r[0:6])))
	prog, incl := strings.TrimSpace(string(r[6:46])), strings.TrimSpace(string(r[46:86]))
	if err != nil || level <= 0 || (prog == "" && incl == "") || !isPrintableSnapToken(prog) || !isPrintableSnapToken(incl) {
		return snapESFrame{}, false
	}
	className := ""
	if len(r) > 169 {
		className = strings.TrimSpace(string(r[169:min(201, len(r))]))
	}
	return snapESFrame{level, buildDumpStackFrame(0, prog, incl, parseDumpLineInt(string(r[86:96])), strings.TrimSpace(string(r[96:108])), strings.TrimSpace(string(r[108:169])), className)}, true
}
func isPrintableSnapToken(s string) bool {
	for _, r := range s {
		if r < 0x20 || r == 0x7f || r == '\ufffd' {
			return false
		}
	}
	return true
}
func sanitizeSnapVarValue(raw string, vp views.Profile, redact func(string) string) (string, bool) {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		switch {
		case r == '\t' || r == '\r' || r == '\n':
			b.WriteByte(' ')
		case r < 0x20 || r == 0x7f || r == '\ufffd' || !unicode.IsPrint(r):
			return "", false
		default:
			b.WriteRune(r)
		}
	}
	val := strings.TrimSpace(b.String())
	if redact != nil {
		val = redact(val)
	}
	return store.RedactAuditText(val, diagnostics.Credentials{User: vp.User, Password: vp.Password}, nil), true
}
func parseSnapSYTag(raw string) (string, string, bool) {
	s := strings.TrimSpace(raw)
	var k, v string
	if before, after, ok := strings.Cut(s, "="); ok && strings.TrimSpace(before) != "" {
		k, v = strings.ToUpper(strings.TrimSpace(before)), strings.TrimSpace(after)
	} else if fields := strings.Fields(s); len(fields) >= 2 {
		k, v = strings.ToUpper(fields[0]), strings.TrimSpace(strings.TrimPrefix(s, fields[0]))
	} else {
		return "", "", false
	}
	if !strings.HasPrefix(k, "SY-") {
		k = "SY-" + k
	}
	return k, v, true
}
func parseSnapDetailRows(rows []map[string]any, fp dumpFlatPoint, vp views.Profile, redact func(string) string) ([]DumpStackFrame, []DumpVariable) {
	type seqRow struct {
		seqno string
		row   map[string]any
	}
	groups, groupOrder := make(map[string][]seqRow), make([]string, 0)
	for _, r := range rows {
		gk := mapStr(r, "AHOST", "ahost") + "|" + mapStr(r, "MODNO", "modno")
		if !hasKey(groups, gk) {
			groupOrder = append(groupOrder, gk)
		}
		groups[gk] = append(groups[gk], seqRow{mapStr(r, "SEQNO", "seqno"), r})
	}
	if len(groupOrder) == 0 {
		return nil, nil
	}
	bestKey, bestScore := groupOrder[0], -1
	for _, gk := range groupOrder {
		gRows := groups[gk]
		sort.SliceStable(gRows, func(i, j int) bool {
			ai, ei := strconv.Atoi(gRows[i].seqno)
			aj, ej := strconv.Atoi(gRows[j].seqno)
			if ei == nil && ej == nil && ai != aj {
				return ai < aj
			}
			return gRows[i].seqno < gRows[j].seqno
		})
		score := 0
		if runes, bounds := reassembleSnapSeqLine(gRows[0].row); len(runes) > 0 {
			tlv := make(map[string]string)
			for _, ent := range parseSnapSeqLineEntries(runes, bounds) {
				if k, v := strings.TrimSpace(ent.tag), strings.TrimSpace(ent.val); k != "" && v != "" && tlv[k] == "" {
					tlv[k] = v
				}
			}
			if fp.RuntimeError != "" && strings.EqualFold(tlv["FC"], fp.RuntimeError) {
				score += 4
			}
			if fp.Program != "" && strings.EqualFold(tlv["AP"], fp.Program) {
				score += 3
			}
			if fp.Include != "" && strings.EqualFold(tlv["AI"], fp.Include) {
				score += 2
			}
			if fp.Line > 0 && parseDumpLineInt(tlv["AL"]) == fp.Line {
				score++
			}
		}
		if score > bestScore {
			bestScore, bestKey = score, gk
		}
	}
	var esFrames []snapESFrame
	var vars []DumpVariable
	seenVars, pendingVarName := make(map[string]bool), ""
	addSnapVar := func(name, rawVal, typ string) {
		n := strings.TrimSpace(name)
		if len(vars) >= maxDumpVariables || n == "" || !isPrintableSnapToken(n) || seenVars[n] {
			return
		}
		val, ok := sanitizeSnapVarValue(rawVal, vp, redact)
		if !ok {
			return
		}
		up := strings.ToUpper(n)
		if slices.ContainsFunc([]string{"PASSW", "SECRET", "TOKEN", "CREDENTIAL", "API_KEY", "APIKEY"}, func(kw string) bool { return strings.Contains(up, kw) }) {
			val = "[REDACTED]"
		}
		seenVars[n] = true
		tv, trunc := truncateRunes(val, maxDumpVarValueRunes)
		vars = append(vars, DumpVariable{Name: n, Value: tv, Type: typ, Truncated: trunc})
	}
	for _, sr := range groups[bestKey] {
		runes, bounds := reassembleSnapSeqLine(sr.row)
		if len(runes) == 0 {
			continue
		}
		parsedESPos := make(map[int]bool)
		for _, ent := range parseSnapSeqLineEntries(runes, bounds) {
			switch strings.TrimSpace(ent.tag) {
			case "ES":
				if f, ok := parseSnapESPayload(ent.val); ok {
					esFrames, parsedESPos[ent.pos] = append(esFrames, f), true
				}
			case "SY":
				if k, v, ok := parseSnapSYTag(ent.val); ok {
					addSnapVar(k, v, "SY")
				}
			case "N0", "N":
				pendingVarName = strings.TrimSpace(ent.val)
			case "V0", "V":
				if pendingVarName != "" {
					addSnapVar(pendingVarName, ent.val, "")
					pendingVarName = ""
				}
			}
		}
		for i := 0; i+174 <= len(runes); i++ {
			if parsedESPos[i] || runes[i] != 'E' || runes[i+1] != 'S' {
				continue
			}
			if valLen, ok := parseSnapLen3(runes[i+2 : i+5]); ok && valLen >= 169 && valLen <= 300 {
				valEnd := min(i+5+valLen, len(runes))
				if f, ok := parseSnapESPayload(string(runes[i+5 : valEnd])); ok {
					esFrames, parsedESPos[i], i = append(esFrames, f), true, valEnd-1
				}
			}
		}
	}
	sort.SliceStable(esFrames, func(i, j int) bool { return esFrames[i].level > esFrames[j].level })
	frames := make([]DumpStackFrame, len(esFrames))
	for i, ef := range esFrames {
		ef.frame.Index = i + 1
		frames[i] = ef.frame
	}
	return frames, vars
}
func normalizeDumpSourceExtract(m map[string]any) []DumpSourceLine {
	lines := []DumpSourceLine{}
	var rawSrc any
	for _, k := range []string{"sourceExtract", "sourceCode", "source", "codeExtract"} {
		if m[k] != nil {
			rawSrc = m[k]
			break
		}
	}
	parseStrLine := func(rawLine string, fallback int) DumpSourceLine {
		if match := sourceLineMarkerRe.FindStringSubmatch(rawLine); match != nil {
			num, err := strconv.Atoi(match[2])
			if err != nil {
				num = fallback
			}
			return DumpSourceLine{Line: num, Text: match[3], Highlight: strings.TrimSpace(match[1]) != ""}
		}
		return DumpSourceLine{Line: fallback, Text: rawLine, Highlight: strings.Contains(rawLine, ">>>>>")}
	}
	switch v := rawSrc.(type) {
	case string:
		for rawLine := range strings.SplitSeq(strings.ReplaceAll(v, "\r\n", "\n"), "\n") {
			if strings.TrimSpace(rawLine) != "" || len(lines) > 0 {
				lines = append(lines, parseStrLine(rawLine, len(lines)+1))
			}
		}
	case []any:
		for idx, item := range v {
			switch it := item.(type) {
			case string:
				lines = append(lines, parseStrLine(it, idx+1))
			case map[string]any:
				lineNo := firstLineInt(it["line"], it["lineNumber"])
				if lineNo == 0 {
					lineNo = idx + 1
				}
				lines = append(lines, DumpSourceLine{
					Line: lineNo, Text: mapStr(it, "text", "code", "source"),
					Highlight: boolFromMap(it, "highlight") || boolFromMap(it, "isCurrent") || boolFromMap(it, "current") || boolFromMap(it, "active"),
				})
			}
		}
	}
	return lines
}
func normalizeDumpStack(m map[string]any) []DumpStackFrame {
	frames := []DumpStackFrame{}
	rawStack, _ := extractMapRows(m, "stack", "activeCalls", "callStack", "calls", "abapStack")
	for i, fm := range rawStack {
		idx := firstLineInt(fm["index"], fm["no"])
		if idx <= 0 {
			idx = i + 1
		}
		evType, evName, prog, incl := mapStr(fm, "eventType", "type", "kind"), mapStr(fm, "eventName", "method", "event", "name"), mapUpper(fm, "program", "programName", "prog"), mapUpper(fm, "include", "includeName")
		objType, objName, method, isCustom := resolveAbapObjectFromProgram(prog, incl, evType, evName)
		if applyExplicitAbapObject(fm, incl, &objType, &objName) {
			isCustom = true
		}
		if em := mapUpper(fm, "method"); em != "" {
			method = &em
		}
		frames = append(frames, DumpStackFrame{Index: idx, EventType: evType, EventName: evName, Program: prog, Include: incl, Line: firstLineInt(fm["line"], fm["lineNumber"]), ObjectType: objType, ObjectName: objName, Method: method, IsCustom: isCustom})
	}
	return frames
}
func truncateRunes(s string, maxRunes int) (string, bool) {
	if maxRunes <= 0 {
		return s, false
	}
	for i := range s {
		if maxRunes == 0 {
			return s[:i], true
		}
		maxRunes--
	}
	return s, false
}
func normalizeDumpVariables(m map[string]any) []DumpVariable {
	vars, seen := []DumpVariable{}, make(map[string]bool)
	addVar := func(name, val, typ string) {
		n := strings.TrimSpace(name)
		if len(vars) >= maxDumpVariables || n == "" || seen[n] {
			return
		}
		seen[n] = true
		tv, trunc := truncateRunes(val, maxDumpVarValueRunes)
		vars = append(vars, DumpVariable{Name: n, Value: tv, Type: strings.TrimSpace(typ), Truncated: trunc})
	}
	valStr := func(v any) string {
		switch x := v.(type) {
		case nil:
			return ""
		case string:
			return x
		case json.Number:
			return x.String()
		case bool:
			return strconv.FormatBool(x)
		case int:
			return strconv.Itoa(x)
		case int64:
			return strconv.FormatInt(x, 10)
		case float64:
			return strconv.FormatFloat(x, 'f', -1, 64)
		default:
			if b, err := json.Marshal(v); err == nil {
				return string(b)
			}
			return fmt.Sprint(v)
		}
	}
	var collect func(any)
	collect = func(raw any) {
		switch x := raw.(type) {
		case []any:
			for _, item := range x {
				if vm, ok := item.(map[string]any); ok && vm != nil && len(vars) < maxDumpVariables {
					addVar(mapStr(vm, "name", "field", "variable", "key"), firstNonEmptyStr(valStr(vm["value"]), valStr(vm["val"])), mapStr(vm, "type", "dataType"))
				}
			}
		case map[string]any:
			for _, k := range slices.Sorted(maps.Keys(x)) {
				if len(vars) < maxDumpVariables {
					addVar(k, valStr(x[k]), "")
				}
			}
		}
	}
	for _, k := range []string{"variables", "chosenVariables", "systemFields"} {
		if m[k] != nil {
			collect(m[k])
		}
	}
	for _, k := range []string{"snap", "rawSnap"} {
		if snap, ok := m[k].(map[string]any); ok {
			if inner, has := snap["variables"]; has {
				collect(inner)
			} else {
				collect(snap)
			}
		} else if arr, ok := m[k].([]any); ok {
			collect(arr)
		}
	}
	return vars
}
func writeDumpSpillFile(ctx context.Context, worktreeRoot, date, tm string, rawPayload any) (string, error) {
	realRoot, err := filepath.EvalSymlinks(worktreeRoot)
	if err != nil {
		return "", err
	}
	_ = ensureSapAdeGitInfoExclude(ctx, realRoot)
	out, err := agentmcp.SpillPayload(ctx, agentmcp.SpillOptions{
		WorktreeRoot: worktreeRoot, Tool: "sap_read_dump", Value: rawPayload,
		ThresholdBytes: 1, ContextDirectory: agentmcp.DefaultContextDirectory,
	})
	if err != nil || !out.Spilled {
		return "", err
	}
	spilled, ok := out.Value.(*agentmcp.SpilledResult)
	if !ok || spilled == nil || spilled.FilePath == "" {
		return "", nil
	}
	filename := fmt.Sprintf("dump_%s_%s.json", firstNonEmptyStr(nonDigitRe.ReplaceAllString(date, ""), time.Now().Format("20060102")), firstNonEmptyStr(nonDigitRe.ReplaceAllString(tm, ""), "000000"))
	wtRoot, err := os.OpenRoot(realRoot)
	if err != nil {
		return "", err
	}
	defer wtRoot.Close()
	ctxRoot, err := wtRoot.OpenRoot(agentmcp.DefaultContextDirectory)
	if err != nil {
		return "", err
	}
	defer ctxRoot.Close()
	if err := ctxRoot.Rename(filepath.Base(spilled.FilePath), filename); err != nil {
		return "", err
	}
	return agentmcp.DefaultContextDirectory + "/" + filename, nil
}
func buildDumpAgentMarkdown(res DumpReadResult) string {
	var b strings.Builder
	title := firstNonEmptyStr(res.RuntimeError, res.Exception, "ST22 Short Dump")
	fmt.Fprintf(&b, "## ST22 Dump: %s\n", title)
	if res.Exception != "" && res.Exception != title {
		fmt.Fprintf(&b, "- **Exception:** `%s`\n", res.Exception)
	}
	fmt.Fprintf(&b, "- **System:** `%s/%s` · **Date/Time:** `%s %s` · **User:** `%s`\n", res.System, res.Client, res.Date, res.Time, res.User)
	if res.ObjectType != nil && res.ObjectName != nil {
		fmt.Fprintf(&b, "- **Object:** `%s %s` (program `%s`)\n", *res.ObjectType, *res.ObjectName, res.Program)
	} else if res.Program != "" {
		fmt.Fprintf(&b, "- **Program:** `%s`\n", res.Program)
	}
	if res.KernelModule != "" {
		fmt.Fprintf(&b, "- **Kernel module:** `%s`\n", res.KernelModule)
	}
	if res.SpillPath != nil && *res.SpillPath != "" {
		fmt.Fprintf(&b, "- **Full dump artifact:** `%s`\n", *res.SpillPath)
	}
	for _, sec := range [][2]string{{"What Happened", res.WhatHappened}, {"Error Analysis", res.ErrorAnalysis}} {
		if trimmed := strings.TrimSpace(sec[1]); trimmed != "" {
			excerpt, _ := truncateRunes(trimmed, 600)
			fmt.Fprintf(&b, "\n### %s\n%s\n", sec[0], excerpt)
		}
	}
	if len(res.Stack) > 0 {
		b.WriteString("\n### Top Call Stack\n")
		for _, f := range res.Stack[:min(len(res.Stack), 10)] {
			marker, target, ev := "", f.Program, f.EventName
			if f.IsCustom {
				marker = " **[custom]**"
			}
			if f.ObjectType != nil && f.ObjectName != nil {
				target = *f.ObjectType + " " + *f.ObjectName
			}
			if f.Method != nil && *f.Method != "" {
				ev = *f.Method
			}
			fmt.Fprintf(&b, "%d. `%s` `%s` (line %d)%s\n", f.Index, target, ev, f.Line, marker)
		}
	}
	if len(res.Variables) > 0 {
		b.WriteString("\n### Key Variables\n")
		for _, v := range res.Variables[:min(len(res.Variables), 15)] {
			val, _ := truncateRunes(v.Value, 120)
			fmt.Fprintf(&b, "- `%s` = `%s`\n", v.Name, strings.ReplaceAll(val, "\n", " "))
		}
	}
	return strings.TrimSpace(b.String())
}
