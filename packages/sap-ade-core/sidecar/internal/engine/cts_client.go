package engine

import (
	"context"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/views"
)

const (
	e070EnrichChunkSize   = 50
	e071EnrichChunkSize   = 25
	e070HeaderFields      = "TRKORR,TRFUNCTION,TRSTATUS,TARSYSTEM,AS4USER,AS4DATE,AS4TIME,STRKORR"
	defaultInspectMaxObjs = 500
	maxInspectMaxObjs     = 2000
)

var (
	transportObjTypeAliases = map[string]string{
		"CLASS": "CLAS", "CLAS": "CLAS", "INTERFACE": "INTF", "INTF": "INTF",
		"REPORT": "PROG", "PROGRAM": "PROG", "PROG": "PROG", "INCLUDE": "INCL", "INCL": "INCL",
		"FUNCTION_GROUP": "FUGR", "FUGR": "FUGR", "FGRP": "FUGR",
		"FUNCTION": "FUNC", "FUNCTION_MODULE": "FUNC", "FUNC": "FUNC", "FM": "FUNC",
		"STRUCTURE": "STRU", "STRU": "STRU", "TABLE": "TABL", "TABL": "TABL",
		"DATA_ELEMENT": "DTEL", "DTEL": "DTEL", "DOMAIN": "DOMA", "DOMA": "DOMA",
		"TABLE_TYPE": "TTYP", "TTYP": "TTYP", "MESSAGE_CLASS": "MSAG", "MSAG": "MSAG",
		"PACKAGE": "DEVC", "DEVC": "DEVC", "ENHANCEMENT": "ENHO", "ENHO": "ENHO",
		"BADI": "ENHS", "ENHS": "ENHS", "CDS": "DDLS", "DDLS": "DDLS",
		"VIEW": "VIEW", "TRANSFORMATION": "XSLT", "XSLT": "XSLT",
	}
	limuObjectTypes = map[string]bool{
		"FUNC": true, "METH": true, "CPUB": true, "CPRO": true, "CPRI": true,
		"CLSD": true, "CINC": true, "REPS": true, "FUGS": true, "FUGX": true, "DYNP": true, "CUA": true,
	}
	requestTypeLabels = map[string]string{
		"K": "Workbench", "": "Workbench", "W": "Customizing", "T": "Transport of Copies",
		"S": "Development/Correction", "Q": "Customizing Task", "R": "Repair",
	}
	sapURIEncodeReplacer = strings.NewReplacer("+", "%20", "%21", "!", "%27", "'", "%28", "(", "%29", ")", "%2A", "*")
)

func clonePtr[T any](p *T) *T {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}
func mapStr(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if s := strings.TrimSpace(strFromMap(m, k)); s != "" {
			return s
		}
	}
	return ""
}
func mapUpper(m map[string]any, keys ...string) string { return strings.ToUpper(mapStr(m, keys...)) }
func extractMapRows(raw any, keys ...string) ([]map[string]any, bool) {
	switch v := raw.(type) {
	case []any:
		out := make([]map[string]any, 0, len(v))
		for _, item := range v {
			if m, ok := item.(map[string]any); ok && m != nil {
				out = append(out, m)
			}
		}
		return out, true
	case []map[string]any:
		return v, true
	case []map[string]string:
		out := make([]map[string]any, len(v))
		for i, item := range v {
			m := make(map[string]any, len(item))
			for k, val := range item {
				m[k] = val
			}
			out[i] = m
		}
		return out, true
	case map[string]any:
		for _, k := range keys {
			if sub := v[k]; sub != nil {
				if rows, ok := extractMapRows(sub, keys...); ok {
					return rows, true
				}
			}
		}
	}
	return nil, false
}
func extractE070Rows(res map[string]any) []map[string]any {
	rows, _ := extractMapRows(res, "rows", "data")
	return rows
}
func extractRawTransportSlice(raw any) []map[string]any {
	rows, _ := extractMapRows(raw, "transports", "requests", "items", "entries", "data", "results")
	return rows
}
func extractMapRowsOrEmpty(raw any) []map[string]any {
	rows, _ := extractMapRows(raw)
	return rows
}
func clampLimit(limit, def, maxVal int) int {
	if limit <= 0 {
		return def
	}
	return min(limit, maxVal)
}
func parseCursorOffset(cursor string) int {
	if n, err := strconv.Atoi(strings.TrimSpace(cursor)); err == nil && n > 0 {
		return n
	}
	return 0
}
func paginateSlice[T any](items []T, offset, limit int) ([]T, *string, bool) {
	if offset >= len(items) {
		return []T{}, nil, false
	}
	end := min(offset+limit, len(items))
	var next *string
	if end < len(items) {
		nc := strconv.Itoa(end)
		next = &nc
	}
	return slices.Clone(items[offset:end]), next, next != nil
}
func appendUniqueStr(dst *[]string, msg string) {
	if !slices.Contains(*dst, msg) {
		*dst = append(*dst, msg)
	}
}
func goRun(wg *sync.WaitGroup, fn func()) {
	wg.Add(1)
	go func() {
		defer wg.Done()
		fn()
	}()
}
func dedupeValidTransports(trkorrs []string) []string {
	valid := slices.DeleteFunc(uniqueStrings(trkorrs, true, true), func(k string) bool { return !canonical.IsValidTransport(k) })
	sort.Strings(valid)
	return valid
}
func ctsWhereIn(col string, chunk []string) string {
	if len(chunk) == 1 {
		return fmt.Sprintf("%s = '%s'", col, chunk[0])
	}
	return col + " IN ('" + strings.Join(chunk, "', '") + "')"
}
func findProfileByIDOrSystem(cfg *LoadedSettings, id, sys string) (*ProfileRecord, error) {
	if id != "" {
		if p, ok := cfg.Profiles[id]; ok {
			return &p, nil
		}
		if sys == "" {
			return nil, fmt.Errorf("Профиль SAP %q не найден.", id)
		}
	}
	var fallback *ProfileRecord
	for i := range cfg.ProfileList {
		if p := cfg.ProfileList[i]; strings.EqualFold(strings.TrimSpace(p.System), sys) {
			if p.Verification != "unverified" {
				return &p, nil
			}
			if fallback == nil {
				fallback = &p
			}
		}
	}
	if fallback != nil {
		return fallback, nil
	}
	return nil, fmt.Errorf("Профиль SAP для системы %q не найден.", sys)
}
func findPassthroughTool(tools []sap.MCPPassthroughTool, name string) *sap.MCPPassthroughTool {
	if idx := slices.IndexFunc(tools, func(t sap.MCPPassthroughTool) bool { return t.Name == name }); idx >= 0 {
		t := tools[idx]
		return &t
	}
	return nil
}

type ctsClient struct {
	bridge *SAPBridge
	vp     views.Profile
}

func (e *Engine) newCTSClient(vp views.Profile) ctsClient {
	var b *SAPBridge
	if e != nil {
		b = e.sapBridge
	}
	return ctsClient{bridge: b, vp: vp}
}

type e070HeaderRow struct {
	Trkorr, TRFunction, TRStatus, TargetSystem, Owner, UpdatedAt, ParentTrkorr string
}
type e071ObjectRow struct {
	Trkorr, PgmID, ObjectType, ObjectName string
	LockFlag                              bool
}

func parseE070Rows(rows []map[string]any) []e070HeaderRow {
	if len(rows) == 0 {
		return nil
	}
	out := make([]e070HeaderRow, 0, len(rows))
	for _, row := range rows {
		tr := mapUpper(row, "TRKORR", "trkorr")
		if !canonical.IsValidTransport(tr) {
			continue
		}
		out = append(out, e070HeaderRow{
			Trkorr: tr, TRFunction: mapUpper(row, "TRFUNCTION", "trfunction"),
			TRStatus: mapUpper(row, "TRSTATUS", "trstatus"), TargetSystem: mapUpper(row, "TARSYSTEM", "tarsystem"),
			Owner: mapUpper(row, "AS4USER", "as4user"), ParentTrkorr: mapUpper(row, "STRKORR", "strkorr"),
			UpdatedAt: formatTransportDateTime(mapStr(row, "AS4DATE", "as4date"), mapStr(row, "AS4TIME", "as4time")),
		})
	}
	return out
}
func (c ctsClient) queryTable(ctx context.Context, table, fields, where string, maxRows int) ([]map[string]any, error) {
	if c.bridge == nil {
		return nil, nil
	}
	res, err := c.bridge.ReadTool(ctx, c.vp, "sap_table_data", map[string]any{"table": table, "fields": fields, "where": where, "maxRows": maxRows})
	if err != nil || res == nil {
		return nil, err
	}
	return extractE070Rows(res), nil
}
func (c ctsClient) queryTableChunked(ctx context.Context, table, fields, col string, trkorrs []string, chunkSize int, maxRowsFn func(int) int, onRows func([]map[string]any) bool) {
	if c.bridge == nil {
		return
	}
	for chunk := range slices.Chunk(dedupeValidTransports(trkorrs), chunkSize) {
		if ctx.Err() != nil {
			break
		}
		maxRows := maxRowsFn(len(chunk))
		if maxRows <= 0 {
			break
		}
		if rows, err := c.queryTable(ctx, table, fields, ctsWhereIn(col, chunk), maxRows); err == nil && len(rows) > 0 && !onRows(rows) {
			break
		}
	}
}
func (c ctsClient) queryE070(ctx context.Context, where string, maxRows int) ([]e070HeaderRow, error) {
	rows, err := c.queryTable(ctx, "E070", e070HeaderFields, where, maxRows)
	return parseE070Rows(rows), err
}
func (c ctsClient) queryE070ByCol(ctx context.Context, col string, keys []string, chunkSize, rowMult int) []e070HeaderRow {
	var all []e070HeaderRow
	c.queryTableChunked(ctx, "E070", e070HeaderFields, col, keys, chunkSize, func(n int) int { return n * rowMult }, func(rows []map[string]any) bool {
		all = append(all, parseE070Rows(rows)...)
		return true
	})
	return all
}
func (c ctsClient) queryE070Meta(ctx context.Context, trkorrs []string) map[string]e070HeaderRow {
	out := make(map[string]e070HeaderRow)
	c.queryTableChunked(ctx, "E070", "TRKORR,TRFUNCTION,TARSYSTEM", "TRKORR", trkorrs, e070EnrichChunkSize, func(n int) int { return n }, func(rows []map[string]any) bool {
		for _, r := range parseE070Rows(rows) {
			out[r.Trkorr] = r
		}
		return true
	})
	return out
}
func (c ctsClient) queryE07TDescriptions(ctx context.Context, trkorrs []string) map[string]string {
	result, bestPrio, langPrio := make(map[string]string), make(map[string]int), map[string]int{"E": 3, "R": 2}
	c.queryTableChunked(ctx, "E07T", "TRKORR,LANGU,AS4TEXT", "TRKORR", trkorrs, e070EnrichChunkSize, func(n int) int { return n * 3 }, func(rows []map[string]any) bool {
		for _, row := range rows {
			tr, txt := mapUpper(row, "TRKORR", "trkorr"), mapStr(row, "AS4TEXT", "as4text")
			if !canonical.IsValidTransport(tr) || txt == "" {
				continue
			}
			if p := max(langPrio[mapUpper(row, "LANGU", "langu")], 1); p >= bestPrio[tr] {
				bestPrio[tr], result[tr] = p, txt
			}
		}
		return true
	})
	return result
}
func (c ctsClient) queryE071Objects(ctx context.Context, trkorrs []string, maxObjects int) ([]e071ObjectRow, bool) {
	maxObjects = clampLimit(maxObjects, defaultInspectMaxObjs, maxInspectMaxObjs)
	var all []e071ObjectRow
	var truncated bool
	c.queryTableChunked(ctx, "E071", "TRKORR,PGMID,OBJECT,OBJ_NAME,LOCKFLAG", "TRKORR", trkorrs, e071EnrichChunkSize, func(int) int {
		if rem := maxObjects - len(all); rem <= 0 {
			truncated = true
			return 0
		} else {
			return min(rem+1, 500)
		}
	}, func(rows []map[string]any) bool {
		for _, row := range rows {
			if len(all) >= maxObjects {
				truncated = true
				return false
			}
			obj, rawName := mapUpper(row, "OBJECT", "object"), firstNonEmptyStr(strFromMap(row, "OBJ_NAME"), strFromMap(row, "obj_name"), strFromMap(row, "objName"))
			if obj == "" && strings.TrimSpace(rawName) == "" {
				continue
			}
			ls := mapUpper(row, "LOCKFLAG", "lockflag", "lockFlag")
			all = append(all, e071ObjectRow{
				Trkorr: mapUpper(row, "TRKORR", "trkorr"), PgmID: mapUpper(row, "PGMID", "pgmid"),
				ObjectType: obj, ObjectName: rawName, LockFlag: ls == "X" || ls == "TRUE" || ls == "1",
			})
		}
		return true
	})
	return all, truncated
}
func (c ctsClient) getTransportMergedRow(ctx context.Context, trkorr string) (map[string]any, error) {
	res, err := c.bridge.ReadTool(ctx, c.vp, "sap_get_transport", map[string]any{"transport": trkorr})
	if err != nil || res == nil {
		return nil, err
	}
	hdr, _ := res["header"].(map[string]any)
	if hdr == nil {
		hdr = res
	}
	cp := maps.Clone(hdr)
	if !hasKey(cp, "trkorr") {
		cp["trkorr"] = trkorr
	}
	for _, k := range []string{"tasks", "objects"} {
		if !hasKey(cp, k) {
			if v, exists := res[k]; exists {
				cp[k] = v
			}
		}
	}
	return cp, nil
}
func (c ctsClient) spawnListByStatuses(ctx context.Context, wg *sync.WaitGroup, statuses []string, onRows func([]map[string]any), onErr func(error)) {
	for _, statusCode := range statuses {
		goRun(wg, func() {
			res, err := c.bridge.ReadTool(ctx, c.vp, "sap_list_transports", map[string]any{"status": statusCode})
			if err != nil {
				if onErr != nil {
					onErr(err)
				}
				return
			}
			rows := extractRawTransportSlice(res)
			for i, row := range rows {
				if strFromMap(row, "status") == "" && strFromMap(row, "trstatus") == "" {
					cp := maps.Clone(row)
					cp["status"] = statusCode
					rows[i] = cp
				}
			}
			onRows(rows)
		})
	}
}
func (c ctsClient) spawnListByUsers(ctx context.Context, wg *sync.WaitGroup, users, statuses []string, onRows func([]map[string]any)) {
	if len(users) == 0 || c.bridge == nil {
		return
	}
	ptTool := findPassthroughTool(c.bridge.ListPassthroughTools(ctx, c.vp), "transport_list_by_user")
	if ptTool == nil {
		return
	}
	userKey, statusKey := resolveSchemaParamKey(ptTool.InputSchema, "user", "user", "username", "userName", "owner"), resolveSchemaParamKey(ptTool.InputSchema, "status", "status", "trstatus")
	for _, user := range users {
		goRun(wg, func() {
			for _, st := range statuses {
				if res, err := c.bridge.CallPassthroughTool(ctx, c.vp, "transport_list_by_user", map[string]any{userKey: user, statusKey: st}); err == nil && res != nil {
					onRows(extractRawTransportSlice(res))
				}
			}
		})
	}
}

type ctsDetailHeader struct {
	Key, Description, StatusRaw, ExplicitReqType, Owner, TargetSys, ChangedAt, CreatedAt string
	RawTasks                                                                             []any
}

func extractTransportDetailHeader(trRes map[string]any, fallbackKey string) ctsDetailHeader {
	hdr, _ := trRes["header"].(map[string]any)
	if hdr == nil {
		hdr = trRes
	}
	changedAt := firstNonEmptyStr(mapStr(hdr, "changedAt", "updatedAt"), formatTransportDateTime(mapStr(hdr, "as4date", "date"), mapStr(hdr, "as4time", "time")))
	rawTasks, _ := hdr["tasks"].([]any)
	if len(rawTasks) == 0 {
		rawTasks, _ = trRes["tasks"].([]any)
	}
	return ctsDetailHeader{
		Key: strings.ToUpper(firstNonEmptyStr(mapStr(hdr, "trkorr"), fallbackKey)), Description: mapStr(hdr, "text", "as4text", "description", "title"),
		StatusRaw: mapStr(hdr, "status", "trstatus"), ExplicitReqType: mapUpper(hdr, "requestType", "trfunction", "type"),
		Owner: mapUpper(hdr, "owner", "as4user", "user"), TargetSys: mapUpper(hdr, "targetSystem", "tarsystem", "target"),
		ChangedAt: changedAt, CreatedAt: firstNonEmptyStr(mapStr(hdr, "createdAt"), changedAt), RawTasks: rawTasks,
	}
}

type ctsCandidate struct {
	Trkorr, Description, Owner, RawStatus, StatusCode, StatusLabel string
	RequestType, TargetSystem, CreatedAt, ChangedAt                string
	TaskCount, ObjectCount                                         int
	HasExplicitType                                                bool
	TaskOwners, TaskNums                                           map[string]bool
}
type ctsCandidateSet struct {
	mu    sync.Mutex
	items map[string]*ctsCandidate
}

func newCTSCandidateSet() *ctsCandidateSet {
	return &ctsCandidateSet{items: make(map[string]*ctsCandidate)}
}
func (s *ctsCandidateSet) upsert(trkorr, desc, owner, statusRaw, reqTypeRaw, targetSys, createdAt, changedAt string, taskCount, objCount int, explicitType bool) *ctsCandidate {
	tr := strings.ToUpper(strings.TrimSpace(trkorr))
	if !canonical.IsValidTransport(tr) {
		return nil
	}
	stCode, stLabel := normalizeTransportStatusCode(statusRaw)
	rawSt, reqType := strings.ToUpper(firstNonEmptyStr(statusRaw, "D")), strings.ToUpper(firstNonEmptyStr(reqTypeRaw, "K"))
	ownerUp, targetUp, descTrim := strings.ToUpper(strings.TrimSpace(owner)), strings.ToUpper(strings.TrimSpace(targetSys)), strings.TrimSpace(desc)
	createdAt, changedAt = firstNonEmptyStr(createdAt, changedAt), firstNonEmptyStr(changedAt, createdAt)
	c, exists := s.items[tr]
	if !exists {
		c = &ctsCandidate{
			Trkorr: tr, Description: descTrim, Owner: ownerUp, RawStatus: rawSt, StatusCode: stCode, StatusLabel: stLabel,
			RequestType: reqType, TargetSystem: targetUp, CreatedAt: createdAt, ChangedAt: changedAt,
			TaskCount: taskCount, ObjectCount: objCount, HasExplicitType: explicitType && strings.TrimSpace(reqTypeRaw) != "",
			TaskOwners: make(map[string]bool), TaskNums: make(map[string]bool),
		}
		s.items[tr] = c
		return c
	}
	if !c.HasExplicitType && explicitType && strings.TrimSpace(reqTypeRaw) != "" {
		c.RequestType, c.HasExplicitType = reqType, true
	}
	c.Description, c.Owner, c.TargetSystem = firstNonEmptyStr(c.Description, descTrim), firstNonEmptyStr(c.Owner, ownerUp), firstNonEmptyStr(c.TargetSystem, targetUp)
	c.ChangedAt, c.CreatedAt = firstNonEmptyStr(c.ChangedAt, changedAt), firstNonEmptyStr(c.CreatedAt, createdAt)
	c.TaskCount, c.ObjectCount = max(c.TaskCount, taskCount), max(c.ObjectCount, objCount)
	return c
}
func (s *ctsCandidateSet) ingestRawRows(rows []map[string]any) {
	var subtasks []map[string]any
	for _, row := range rows {
		tr := mapUpper(row, "trkorr", "number", "key")
		if !canonical.IsValidTransport(tr) {
			continue
		}
		if parent := mapUpper(row, "strkorr", "parentTransport", "parent"); parent != "" && parent != tr {
			subtasks = append(subtasks, row)
			continue
		}
		explicitReq := mapUpper(row, "requestType", "trfunction", "type")
		changedAt := firstNonEmptyStr(mapStr(row, "changedAt", "updatedAt"), formatTransportDateTime(mapStr(row, "as4date", "date"), mapStr(row, "as4time", "time")))
		objCount := intFromAny(row["objectCount"])
		if objCount == 0 {
			if objs, ok := row["objects"].([]any); ok {
				objCount = len(objs)
			}
		}
		if c := s.upsert(
			tr, mapStr(row, "description", "title", "text", "as4text"), mapStr(row, "owner", "as4user", "user"),
			firstNonEmptyStr(mapStr(row, "status", "trstatus"), "D"), explicitReq, mapStr(row, "targetSystem", "tarsystem", "target"),
			firstNonEmptyStr(mapStr(row, "createdAt"), changedAt), changedAt, intFromAny(row["taskCount"]), objCount, explicitReq != "",
		); c != nil {
			for _, tm := range extractMapRowsOrEmpty(row["tasks"]) {
				if tNum := mapUpper(tm, "number", "trkorr"); tNum != "" {
					c.TaskNums[tNum] = true
				}
				if tOwner := mapUpper(tm, "owner", "as4user", "user"); tOwner != "" {
					c.TaskOwners[tOwner] = true
				}
			}
		}
	}
	for _, row := range subtasks {
		if c, ok := s.items[mapUpper(row, "strkorr", "parentTransport", "parent")]; ok {
			if tr := mapUpper(row, "trkorr", "number", "key"); tr != "" {
				c.TaskNums[tr] = true
			}
			if tOwner := mapUpper(row, "owner", "as4user", "user"); tOwner != "" {
				c.TaskOwners[tOwner] = true
			}
		}
	}
}
func (s *ctsCandidateSet) ingestE070(rows []e070HeaderRow) {
	for _, row := range rows {
		if row.ParentTrkorr != "" && row.ParentTrkorr != row.Trkorr {
			if c, ok := s.items[row.ParentTrkorr]; ok {
				c.TaskNums[row.Trkorr] = true
				if row.Owner != "" {
					c.TaskOwners[row.Owner] = true
				}
			}
			continue
		}
		s.upsert(row.Trkorr, "", row.Owner, row.TRStatus, row.TRFunction, row.TargetSystem, row.UpdatedAt, row.UpdatedAt, 0, 0, row.TRFunction != "")
	}
}
func requestTypeLabel(code string) string {
	up := strings.ToUpper(strings.TrimSpace(code))
	if lbl, ok := requestTypeLabels[up]; ok {
		return lbl
	}
	return up
}
func formatTransportDateTime(dateStr, timeStr string) string {
	d, t := nonDigitRe.ReplaceAllString(strings.TrimSpace(dateStr), ""), nonDigitRe.ReplaceAllString(strings.TrimSpace(timeStr), "")
	if len(d) == 8 {
		iso := d[0:4] + "-" + d[4:6] + "-" + d[6:8]
		if len(t) == 6 {
			return iso + "T" + t[0:2] + ":" + t[2:4] + ":" + t[4:6] + "Z"
		}
		return iso
	}
	return strings.TrimSpace(dateStr)
}
func normalizeTransportStatusCode(raw string) (string, string) {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "R", "O", "N", "RELEASED", "CLOSED":
		return "R", "Released"
	default:
		return "D", "Modifiable"
	}
}
func normalizeSearchStatusFilter(raw string) []string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "modifiable", "open", "d", "l":
		return []string{"D"}
	case "released", "closed", "r", "o", "n":
		return []string{"R"}
	default:
		return []string{"D", "R"}
	}
}
func normalizeTransportTypeSlug(requestType string) string {
	switch up := strings.ToUpper(strings.TrimSpace(requestType)); up {
	case "K", "":
		return "workbench"
	case "W":
		return "customizing"
	case "T":
		return "transport_of_copies"
	default:
		return strings.ToLower(up)
	}
}
func normalizeSearchTypeFilter(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "all":
		return ""
	case "workbench", "k":
		return "K"
	case "customizing", "w":
		return "W"
	case "transport_of_copies", "copy", "toc", "t":
		return "T"
	default:
		return strings.ToUpper(strings.TrimSpace(raw))
	}
}
func encodeSapURIComponent(s string) string { return sapURIEncodeReplacer.Replace(url.QueryEscape(s)) }
func normalizeTransportObjectType(raw string) string {
	up := strings.ToUpper(strings.TrimSpace(raw))
	if mapped, ok := transportObjTypeAliases[up]; ok {
		return mapped
	}
	return up
}
func defaultTransportPgmID(pgmID, objectType string) string {
	if pgm := strings.ToUpper(strings.TrimSpace(pgmID)); pgm != "" {
		return pgm
	}
	if obj := strings.ToUpper(strings.TrimSpace(objectType)); obj == "" {
		return ""
	} else if limuObjectTypes[obj] {
		return "LIMU"
	}
	return "R3TR"
}
func programOrIncludeSapURI(defaultType, name string) (string, bool) {
	if parsed := abap.ParseProgramIncludeName(name); parsed.IsInclude && (parsed.ObjectType == "CLAS" || parsed.ObjectType == "INTF") {
		base := "sap://object/" + encodeSapURIComponent(parsed.ObjectType) + "/" + encodeSapURIComponent(parsed.BaseName)
		if !parsed.IsMainPool {
			return base + "?view=source&include=" + encodeSapURIComponent(parsed.Raw), true
		}
		return base + "?view=overview", true
	}
	return "sap://object/" + defaultType + "/" + encodeSapURIComponent(name) + "?view=source", true
}
func BuildTransportObjectSapURI(pgmid, objectType, objectName string) (string, bool) {
	pgm, obj, name := strings.ToUpper(strings.TrimSpace(pgmid)), strings.ToUpper(strings.TrimSpace(objectType)), strings.ToUpper(strings.TrimSpace(objectName))
	if obj == "" || name == "" {
		return "", false
	}
	clasOverview := func(n string) (string, bool) {
		return "sap://object/CLAS/" + encodeSapURIComponent(n) + "?view=overview", true
	}
	if pgm == "LIMU" {
		switch obj {
		case "METH":
			cls := name
			if len(objectName) > 30 {
				cls = strings.ToUpper(strings.TrimSpace(objectName[:30]))
			}
			if cls = abap.ParseProgramIncludeName(cls).BaseName; cls == "" {
				return "", false
			}
			return clasOverview(cls)
		case "CPUB", "CPRO", "CPRI", "CLSD", "CINC":
			return clasOverview(abap.NormalizeObjectTarget("CLAS", name, "").ObjectName)
		case "FUNC":
			return "sap://fm/" + encodeSapURIComponent(name), true
		case "REPS":
			return programOrIncludeSapURI("PROG", name)
		case "FUGS", "FUGX":
			return "sap://object/FUGR/" + encodeSapURIComponent(name) + "?view=source", true
		case "DYNP", "CUA":
			return "", false
		}
	}
	switch obj {
	case "CLAS", "CLASS":
		return clasOverview(abap.NormalizeObjectTarget("CLAS", name, "").ObjectName)
	case "INTF", "INTERFACE":
		return "sap://object/INTF/" + encodeSapURIComponent(abap.NormalizeObjectTarget("INTF", name, "").ObjectName) + "?view=overview", true
	case "PROG", "PROGRAM", "REPORT", "REPS":
		return programOrIncludeSapURI("PROG", name)
	case "INCL", "INCLUDE":
		return programOrIncludeSapURI("INCL", name)
	case "FUGR", "FUNCTION_GROUP", "DDLS":
		code := "FUGR"
		if obj == "DDLS" {
			code = "DDLS"
		}
		return "sap://object/" + code + "/" + encodeSapURIComponent(name) + "?view=source", true
	case "FUNC", "FUNCTION":
		return "sap://fm/" + encodeSapURIComponent(name), true
	case "TABL", "STRU", "TTYP", "VIEW":
		return "sap://table/" + encodeSapURIComponent(name) + "?mode=struct", true
	case "DTEL", "DOMA", "MSAG":
		return "sap://object/" + obj + "/" + encodeSapURIComponent(name) + "?view=definition", true
	case "DEVC":
		return "sap://object/DEVC/" + encodeSapURIComponent(name) + "?view=overview", true
	default:
		return "", false
	}
}
func parseLockFlag(m map[string]any) bool {
	for _, key := range []string{"lockFlag", "lockflag", "LOCKFLAG", "locked"} {
		switch x := m[key].(type) {
		case bool:
			return x
		case string:
			up := strings.ToUpper(strings.TrimSpace(x))
			return up == "X" || up == "TRUE" || up == "1"
		}
	}
	return false
}
func normalizeStageEnv(role, system string) policy.Environment {
	for _, cand := range []string{role, inferLandscapeRole(system)} {
		if env, ok := policy.NormalizeEnvironment(cand); ok && policy.IsSTMSEnvironment(env) {
			return env
		}
	}
	return policy.EnvUnknown
}
func nonEmptyStrPtr(s string) *string {
	if trimmed := strings.TrimSpace(s); trimmed != "" {
		return &trimmed
	}
	return nil
}
func buildTransportStmsRoute(profRec *ProfileRecord, statusCode, changedAt string, impHist *TransportImportHistoryResult, stmsAllowedForTarget, prdStmsAllowed bool) []TransportStmsStage {
	sysByEnv := make(map[policy.Environment]TransportImportHistorySystem, len(policy.STMSEnvironments))
	if impHist != nil && impHist.Available {
		for _, s := range impHist.Systems {
			if env := normalizeStageEnv(s.Role, s.System); policy.IsSTMSEnvironment(env) {
				if prev, ok := sysByEnv[env]; !ok || (s.MaxRC != nil && (prev.MaxRC == nil || *s.MaxRC > *prev.MaxRC)) {
					sysByEnv[env] = s
				}
			}
		}
	}
	stages := make([]TransportStmsStage, 0, len(policy.STMSEnvironments))
	for _, env := range policy.STMSEnvironments {
		sys := ""
		if profRec != nil {
			if rec, ok := profRec.Environment(env); ok {
				sys = strings.ToUpper(strings.TrimSpace(rec.System))
			}
		}
		stage := TransportStmsStage{Env: string(env), State: "pending", System: sys}
		histSys, hasHist := sysByEnv[env]
		switch {
		case env == policy.EnvPRD && !prdStmsAllowed:
			stage.CapabilityBlocked, stage.Note = true, "STMS status is disabled for PRD by profile capability."
		case env == policy.EnvDEV:
			stage.Available = true
			if hasHist && histSys.MaxRC != nil {
				rcVal := *histSys.MaxRC
				stage.State, stage.RC, stage.ImportedAt = normalizeImportStatus(&rcVal), &rcVal, nonEmptyStrPtr(histSys.LastImportedAt)
				stage.System = firstNonEmptyStr(histSys.System, stage.System)
			} else if statusCode == "R" {
				zero := 0
				stage.State, stage.RC, stage.ImportedAt = "ok", &zero, nonEmptyStrPtr(changedAt)
			}
		case !stmsAllowedForTarget:
			stage.Note = "STMS status unavailable for target environment."
		case hasHist:
			if histSys.MaxRC != nil {
				rcVal := *histSys.MaxRC
				stage.RC, stage.State = &rcVal, normalizeImportStatus(&rcVal)
			}
			stage.ImportedAt, stage.System, stage.Available = nonEmptyStrPtr(histSys.LastImportedAt), firstNonEmptyStr(histSys.System, stage.System), true
		default:
			stage.Available = impHist != nil && impHist.Available
		}
		stages = append(stages, stage)
	}
	return stages
}
