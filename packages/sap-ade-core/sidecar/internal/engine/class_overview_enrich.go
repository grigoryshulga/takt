package engine

import (
	"context"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/odvcencio/gotreesitter"

	"sap-ade-sidecar/internal/abapoutline"
	"sap-ade-sidecar/internal/views"
)

const (
	maxClassOverviewInterfaces         = 8
	maxClassOverviewEnrichConcurrency  = 3
	classOverviewEnrichTimeout         = 5 * time.Second
	classInspectorEnrichTimeout        = 2500 * time.Millisecond
	classOverviewEnrichCacheTTL        = 60 * time.Second
	classOverviewEnrichCacheMaxEntries = 256
)

var (
	reABAPClassOrIntfHeader  = regexp.MustCompile(`(?im)^\s*(?:CLASS|INTERFACE)\s+`)
	reABAPSectionHeader      = regexp.MustCompile(`(?im)^\s*(?:PUBLIC|PROTECTED|PRIVATE)\s+SECTION\b`)
	reABAPStringOrSpaces     = regexp.MustCompile(`'(?:[^']|'')*'|` + "`(?:[^`]|``)*`" + `|\s+`)
	reABAPMethodParamKeyword = regexp.MustCompile(`(?i)\b(?:IMPORTING|EXPORTING|CHANGING|RETURNING|RAISING|EXCEPTIONS)\b`)
	reABAPEventParamKeyword  = regexp.MustCompile(`(?i)\bEXPORTING\b`)
	declKeywordByNodeType    = map[string]string{
		"methods_declaration": "METHODS", "class_methods_declaration": "CLASS-METHODS",
		"events_declaration": "EVENTS", "class_events_declaration": "CLASS-EVENTS",
	}
	abapTSParserPool sync.Pool

	globalDeclCache      = newTTLCache[declCacheValue](classOverviewEnrichCacheTTL, classOverviewEnrichCacheMaxEntries)
	globalHierarchyCache = newTTLCache[[]map[string]any](classOverviewEnrichCacheTTL, classOverviewEnrichCacheMaxEntries)
)

type classOverviewEnrichOptions struct {
	allowTableEnrich, useCache, populateCache bool
	timeout                                   time.Duration
}

func viewEnrichCacheKey(e *Engine, p views.Profile, ns, name string) string {
	return fmt.Sprintf("%p|%s|%s|%s|%s|%s|%s",
		e, strings.TrimSpace(p.ID), strings.TrimSpace(p.BaseURL),
		strings.ToUpper(strings.TrimSpace(p.System)), strings.TrimSpace(p.Client), ns, strings.ToUpper(strings.TrimSpace(name)))
}

type ttlEntry[V any] struct {
	val       V
	expiresAt time.Time
}
type ttlFlight[V any] struct {
	done chan struct{}
	val  V
	ok   bool
}
type ttlCache[V any] struct {
	mu      sync.Mutex
	ttl     time.Duration
	maxSize int
	now     func() time.Time
	entries map[string]ttlEntry[V]
	flights map[string]*ttlFlight[V]
}

func newTTLCache[V any](ttl time.Duration, maxSize int) *ttlCache[V] {
	return &ttlCache[V]{ttl: ttl, maxSize: maxSize, now: time.Now, entries: map[string]ttlEntry[V]{}, flights: map[string]*ttlFlight[V]{}}
}
func (c *ttlCache[V]) currentTime() time.Time {
	if c.now != nil {
		return c.now()
	}
	return time.Now()
}
func (c *ttlCache[V]) clear() {
	if c != nil {
		c.mu.Lock()
		clear(c.entries)
		c.mu.Unlock()
	}
}
func (c *ttlCache[V]) get(key string) (val V, ok bool) {
	if c == nil {
		return val, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if ent, exists := c.entries[key]; exists {
		if c.currentTime().Before(ent.expiresAt) {
			return ent.val, true
		}
		delete(c.entries, key)
	}
	return val, false
}
func (c *ttlCache[V]) set(key string, val V) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.currentTime()
	if len(c.entries) >= c.maxSize && !hasKey(c.entries, key) {
		var oldestKey string
		var oldestExp time.Time
		for k, v := range c.entries {
			if !now.Before(v.expiresAt) {
				delete(c.entries, k)
			} else if oldestKey == "" || v.expiresAt.Before(oldestExp) {
				oldestKey, oldestExp = k, v.expiresAt
			}
		}
		if len(c.entries) >= c.maxSize && oldestKey != "" {
			delete(c.entries, oldestKey)
		}
	}
	c.entries[key] = ttlEntry[V]{val: val, expiresAt: now.Add(c.ttl)}
}
func (c *ttlCache[V]) getOrFetch(ctx context.Context, key string, useCache, populateCache bool, clone func(V) V, fetch func() (V, bool, bool)) (val V, ok bool) {
	dup := func(v V) V {
		if clone != nil {
			return clone(v)
		}
		return v
	}
	if !useCache {
		val, ok, complete := fetch()
		if populateCache && ok && complete {
			c.set(key, dup(val))
		}
		return val, ok
	}
	if cached, hit := c.get(key); hit {
		return dup(cached), true
	}
	c.mu.Lock()
	if flight, exists := c.flights[key]; exists {
		c.mu.Unlock()
		select {
		case <-flight.done:
			if flight.ok {
				return dup(flight.val), true
			}
		case <-ctx.Done():
		}
		return val, false
	}
	flight := &ttlFlight[V]{done: make(chan struct{})}
	c.flights[key] = flight
	c.mu.Unlock()

	val, ok, complete := fetch()
	flight.val, flight.ok = val, ok
	if populateCache && ok && complete {
		c.set(key, dup(val))
	}
	c.mu.Lock()
	delete(c.flights, key)
	c.mu.Unlock()
	close(flight.done)
	return val, ok
}
func cloneHierarchyItems(items []map[string]any) []map[string]any {
	if items == nil {
		return nil
	}
	out := make([]map[string]any, len(items))
	for i, item := range items {
		out[i] = maps.Clone(item)
	}
	return out
}
func acquireEnrichSem(ctx context.Context, sem chan struct{}) bool {
	if sem == nil {
		return ctx.Err() == nil
	}
	select {
	case sem <- struct{}{}:
		return true
	case <-ctx.Done():
		return false
	}
}
func releaseEnrichSem(sem chan struct{}) {
	if sem != nil {
		<-sem
	}
}
func parseABAPTree(src []byte) (*gotreesitter.Tree, *gotreesitter.Language, func()) {
	lang, err := abapoutline.LoadLanguage()
	if err != nil {
		return nil, nil, func() {}
	}
	parser, _ := abapTSParserPool.Get().(*gotreesitter.Parser)
	if parser == nil {
		parser = gotreesitter.NewParser(lang)
	}
	tree, err := parser.Parse(src)
	if err != nil || tree == nil {
		abapTSParserPool.Put(parser)
		return nil, nil, func() {}
	}
	return tree, lang, func() { tree.Release(); abapTSParserPool.Put(parser) }
}
func tsNodeText(src []byte, n *gotreesitter.Node) string {
	if n != nil && n.StartByte() < uint32(len(src)) && n.EndByte() <= uint32(len(src)) && n.StartByte() <= n.EndByte() {
		return string(src[n.StartByte():n.EndByte()])
	}
	return ""
}
func findFirstTSNode(n *gotreesitter.Node, lang *gotreesitter.Language, wantType string) *gotreesitter.Node {
	if n == nil || n.Type(lang) == wantType {
		return n
	}
	for i := 0; i < n.ChildCount(); i++ {
		if found := findFirstTSNode(n.Child(i), lang, wantType); found != nil {
			return found
		}
	}
	return nil
}
func tsUpperIdent(src []byte, n *gotreesitter.Node, lang *gotreesitter.Language) string {
	return strings.ToUpper(strings.TrimPrefix(strings.TrimSpace(tsNodeText(src, findFirstTSNode(n, lang, "identifier"))), "!"))
}
func collapseABAPSpaces(raw string) string {
	return strings.TrimSpace(reABAPStringOrSpaces.ReplaceAllStringFunc(raw, func(m string) string {
		if m[0] == '\'' || m[0] == '`' {
			return m
		}
		return " "
	}))
}

type declCacheValue struct {
	ownDecls  *parsedClassDeclarations
	intfDecls map[string]*parsedClassDeclarations
}
type parsedClassDeclarations struct{ methods, events map[string]string }

func putPreferredDecl(dst *map[string]string, key, decl string, hasParams func(string) bool) {
	if *dst == nil {
		*dst = map[string]string{}
	}
	if existing, ok := (*dst)[key]; !ok || (!hasParams(existing) && hasParams(decl)) {
		(*dst)[key] = decl
	}
}
func (p *parsedClassDeclarations) merge(other *parsedClassDeclarations) {
	if other == nil {
		return
	}
	for k, v := range other.methods {
		putPreferredDecl(&p.methods, k, v, hasABAPMethodParams)
	}
	for k, v := range other.events {
		putPreferredDecl(&p.events, k, v, hasABAPEventParams)
	}
}
func cleanABAPDeclLines(decl string) string {
	var cleaned []string
	for line := range strings.SplitSeq(decl, "\n") {
		if c := stripABAPInlineComment(line); c != "" {
			cleaned = append(cleaned, c)
		}
	}
	return strings.TrimSpace(strings.Join(cleaned, " "))
}
func hasABAPMethodParams(decl string) bool {
	cleaned := cleanABAPDeclLines(decl)
	if cleaned == "" || !reABAPMethodParamKeyword.MatchString(reABAPStringOrSpaces.ReplaceAllString(cleaned, " ")) {
		return false
	}
	return len(parseABAPMethodDeclarationParams(decl)) > 0
}
func hasABAPEventParams(decl string) bool {
	cleaned := cleanABAPDeclLines(decl)
	if cleaned == "" || !reABAPEventParamKeyword.MatchString(reABAPStringOrSpaces.ReplaceAllString(cleaned, " ")) {
		return false
	}
	tree, lang, release := parseABAPTree([]byte("CLASS _ DEFINITION.\nPUBLIC SECTION.\n" + strings.TrimSuffix(cleaned, ".") + ".\nENDCLASS."))
	if tree == nil {
		return false
	}
	defer release()
	return findFirstTSNode(findFirstTSNode(tree.RootNode(), lang, "event_spec"), lang, "exporting") != nil
}
func extractABAPClassDeclarationsFor(lines []string, targetName string) *parsedClassDeclarations {
	out := &parsedClassDeclarations{methods: map[string]string{}, events: map[string]string{}}
	cleaned := make([]string, 0, len(lines))
	for _, line := range lines {
		if c := stripABAPInlineComment(line); c != "" {
			cleaned = append(cleaned, c)
		}
	}
	if len(cleaned) == 0 {
		return out
	}
	body, targetUpper := strings.Join(cleaned, "\n"), strings.ToUpper(strings.TrimSpace(targetName))
	if !reABAPClassOrIntfHeader.MatchString(body) {
		sec := ""
		if !reABAPSectionHeader.MatchString(body) {
			sec = "PUBLIC SECTION.\n"
		}
		body = "CLASS " + firstNonEmptyStr(targetUpper, "_WRAP") + " DEFINITION.\n" + sec + body + "\nENDCLASS."
	}
	src := []byte(body)
	tree, lang, release := parseABAPTree(src)
	if tree == nil {
		return out
	}
	defer release()
	var walk func(n *gotreesitter.Node)
	walk = func(n *gotreesitter.Node) {
		if n == nil {
			return
		}
		typ := n.Type(lang)
		if typ == "class_implementation" {
			return
		}
		if typ == "class_declaration" && targetUpper != "" {
			if cls := strings.ToUpper(strings.TrimPrefix(strings.TrimSpace(tsNodeText(src, n.ChildByFieldName("name", lang))), "!")); cls != "" && cls != targetUpper {
				return
			}
		}
		if kw, ok := declKeywordByNodeType[typ]; ok {
			isEvent := typ == "events_declaration" || typ == "class_events_declaration"
			for i := 0; i < n.ChildCount(); i++ {
				ch := n.Child(i)
				st := ch.Type(lang)
				if st != "method_spec" && st != "constructor_spec" && st != "class_constructor_spec" && st != "event_spec" {
					continue
				}
				raw := collapseABAPSpaces(strings.TrimRight(strings.TrimSpace(tsNodeText(src, ch)), ".,"))
				if raw == "" {
					continue
				}
				if i > 0 && n.Child(i-1).Type(lang) == "ERROR" && strings.TrimSpace(tsNodeText(src, n.Child(i-1))) == "!" {
					raw = "!" + raw
				}
				name := firstNonEmptyStr(map[string]string{"constructor_spec": "CONSTRUCTOR", "class_constructor_spec": "CLASS_CONSTRUCTOR"}[st], strings.TrimSpace(tsNodeText(src, ch.ChildByFieldName("name", lang))), strings.Fields(raw)[0])
				if key := strings.ToUpper(strings.TrimPrefix(name, "!")); key != "" {
					if isEvent {
						putPreferredDecl(&out.events, key, kw+" "+raw+".", hasABAPEventParams)
					} else {
						putPreferredDecl(&out.methods, key, kw+" "+raw+".", hasABAPMethodParams)
					}
				}
			}
			return
		}
		for i := 0; i < n.ChildCount(); i++ {
			walk(n.Child(i))
		}
	}
	walk(tree.RootNode())
	return out
}

type classOverviewMemberNeed struct {
	index                      int
	name, intfName, short, sec string
}

func collectMemberNeeds(items []any, isEvent bool) []classOverviewMemberNeed {
	var needs []classOverviewMemberNeed
	for i, raw := range items {
		m, _ := raw.(map[string]any)
		name, decl := strings.ToUpper(strings.TrimSpace(strFromMap(m, "name"))), strFromMap(m, "declaration")
		if m == nil || name == "" || boolFromMap(m, "redefinition") || (isEvent && hasABAPEventParams(decl)) || (!isEvent && hasABAPMethodParams(decl)) {
			continue
		}
		intfName, short := strings.ToUpper(strings.TrimSpace(strFromMap(m, "interfaceName"))), name
		if prefix, s, ok := strings.Cut(name, "~"); ok && prefix != "" && s != "" {
			intfName, short = firstNonEmptyStr(intfName, prefix), s
		}
		sec := ""
		if vis := normalizeComponentVisibility(strFromMap(m, "exposure")); vis == "PUBLIC" || vis == "PROTECTED" || vis == "PRIVATE" {
			sec = strings.ToLower(vis)
		}
		needs = append(needs, classOverviewMemberNeed{index: i, name: name, intfName: intfName, short: short, sec: sec})
	}
	return needs
}
func (e *Engine) enrichClassOverviewDeclarations(ctx context.Context, profile views.Profile, name string, res map[string]any) map[string]any {
	enrichCtx, cancel := context.WithTimeout(ctx, classOverviewEnrichTimeout)
	defer cancel()
	return e.enrichClassOverviewDeclarationsWithOpts(enrichCtx, profile, name, res, make(chan struct{}, maxClassOverviewEnrichConcurrency), false, true)
}
func (e *Engine) enrichClassOverviewDeclarationsWithOpts(ctx context.Context, profile views.Profile, name string, res map[string]any, sem chan struct{}, useCache, populateCache bool) map[string]any {
	if res == nil || e == nil || e.sapBridge == nil {
		return res
	}
	objType := map[string]string{"CLAS": "CLAS", "CLASS": "CLAS", "INTF": "INTF", "INTERFACE": "INTF"}[strings.ToUpper(strings.TrimSpace(strFromMap(res, "objectType")))]
	rawMethods, _ := res["methods"].([]any)
	rawEvents, _ := res["events"].([]any)
	methodNeeds, eventNeeds := collectMemberNeeds(rawMethods, false), collectMemberNeeds(rawEvents, true)
	if objType == "" || (len(methodNeeds) == 0 && len(eventNeeds) == 0) {
		return res
	}
	val, _ := globalDeclCache.getOrFetch(ctx, viewEnrichCacheKey(e, profile, "decl:"+objType, name), useCache, populateCache, nil, func() (declCacheValue, bool, bool) {
		v, complete := e.fetchClassOverviewDeclarations(ctx, profile, name, objType == "CLAS", objType == "INTF", methodNeeds, eventNeeds, sem)
		return v, v.ownDecls != nil && complete, complete
	})
	if val.ownDecls == nil {
		return res
	}
	apply := func(rawItems []any, needs []classOverviewMemberNeed, isEvent bool) ([]any, bool) {
		var copied []any
		pick := func(d *parsedClassDeclarations, k string) string {
			if d == nil {
				return ""
			}
			if isEvent {
				return d.events[k]
			}
			return d.methods[k]
		}
		for _, n := range needs {
			origMap, _ := rawItems[n.index].(map[string]any)
			if origMap == nil {
				continue
			}
			origDecl := strFromMap(origMap, "declaration")
			cand := firstNonEmptyStr(pick(val.ownDecls, n.name), pick(val.intfDecls[n.intfName], n.short))
			if cand == "" || cand == origDecl {
				continue
			}
			if !((isEvent && hasABAPEventParams(cand)) || (!isEvent && hasABAPMethodParams(cand))) && origDecl != "" &&
				len(strings.Fields(strings.TrimRight(cand, " ."))) <= len(strings.Fields(strings.TrimRight(origDecl, " ."))) {
				continue
			}
			if copied == nil {
				copied = slices.Clone(rawItems)
			}
			itemCopy := maps.Clone(origMap)
			itemCopy["declaration"] = cand
			copied[n.index] = itemCopy
		}
		return copied, copied != nil
	}
	newMethods, mChanged := apply(rawMethods, methodNeeds, false)
	newEvents, eChanged := apply(rawEvents, eventNeeds, true)
	if !mChanged && !eChanged {
		return res
	}
	out := maps.Clone(res)
	if mChanged {
		out["methods"] = newMethods
	}
	if eChanged {
		out["events"] = newEvents
	}
	return out
}
func (e *Engine) fetchClassOverviewDeclarations(
	enrichCtx context.Context, profile views.Profile, name string,
	isClass, isInterface bool, methodNeeds, eventNeeds []classOverviewMemberNeed, sem chan struct{},
) (declCacheValue, bool) {
	ownDecls, intfDecls := &parsedClassDeclarations{}, map[string]*parsedClassDeclarations{}
	intfSet, sectionSet, needOwn, needFullClass := map[string]struct{}{}, map[string]struct{}{}, false, false
	for _, needs := range [][]classOverviewMemberNeed{methodNeeds, eventNeeds} {
		for _, n := range needs {
			if n.intfName != "" {
				if sapTableNameRe.MatchString(n.intfName) && !(isInterface && n.intfName == name) {
					intfSet[n.intfName] = struct{}{}
				}
				continue
			}
			needOwn = true
			if isClass && n.sec != "" {
				sectionSet[n.sec] = struct{}{}
			} else if isClass {
				needFullClass = true
			}
		}
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	var sectionFail, anyFail bool
	readInto := func(args map[string]any, filter string, isSec bool, store func(*parsedClassDeclarations)) bool {
		if !acquireEnrichSem(enrichCtx, sem) {
			mu.Lock()
			anyFail, sectionFail = true, sectionFail || isSec
			mu.Unlock()
			return false
		}
		defer releaseEnrichSem(sem)
		srcRes, err := e.sapBridge.ReadTool(enrichCtx, profile, "sap_read_source", args)
		if e.onEnrichReadDone != nil {
			e.onEnrichReadDone("sap_read_source", args)
		}
		lines := stringSliceFromAny(srcRes["lines"])
		if err != nil || (isSec && len(lines) == 0) {
			mu.Lock()
			sectionFail, anyFail = sectionFail || isSec, anyFail || !isSec
			mu.Unlock()
			return false
		}
		parsed := extractABAPClassDeclarationsFor(lines, filter)
		mu.Lock()
		store(parsed)
		mu.Unlock()
		return true
	}
	spawnRead := func(args map[string]any, filter string, isSec bool, store func(*parsedClassDeclarations)) {
		goRun(&wg, func() { readInto(args, filter, isSec, store) })
	}
	if isInterface && needOwn {
		spawnRead(map[string]any{"type": "INTERFACE", "name": name}, "", false, ownDecls.merge)
	}
	if isClass && needOwn {
		if !needFullClass && len(sectionSet) > 0 {
			for _, sec := range slices.Sorted(maps.Keys(sectionSet)) {
				spawnRead(map[string]any{"type": "CLASS", "name": name, "section": sec}, name, true, ownDecls.merge)
			}
		} else if needFullClass {
			spawnRead(map[string]any{"type": "CLASS", "name": name}, name, false, ownDecls.merge)
		}
	}
	intfs := slices.Sorted(maps.Keys(intfSet))
	for _, intf := range intfs[:min(len(intfs), maxClassOverviewInterfaces)] {
		spawnRead(map[string]any{"type": "INTERFACE", "name": intf}, "", false, func(d *parsedClassDeclarations) { intfDecls[intf] = d })
	}
	wg.Wait()
	if isClass && sectionFail && enrichCtx.Err() == nil {
		if readInto(map[string]any{"type": "CLASS", "name": name}, name, false, ownDecls.merge) {
			sectionFail = false
		}
	}
	return declCacheValue{ownDecls: ownDecls, intfDecls: intfDecls}, !anyFail && !(isClass && sectionFail)
}
func (e *Engine) enrichClassHierarchyWithOpts(ctx context.Context, profile views.Profile, objType, name, relType string, sem chan struct{}, useCache, populateCache bool) ([]map[string]any, bool) {
	normType := "CLAS"
	if objType == "INTF" || objType == "INTERFACE" {
		normType = "INTF"
	}
	return globalHierarchyCache.getOrFetch(ctx, viewEnrichCacheKey(e, profile, "hier:"+normType, name), useCache, populateCache, cloneHierarchyItems, func() ([]map[string]any, bool, bool) {
		return e.fetchClassHierarchy(ctx, profile, name, relType, sem)
	})
}
func (e *Engine) fetchClassHierarchy(enrichCtx context.Context, profile views.Profile, name, relType string, sem chan struct{}) ([]map[string]any, bool, bool) {
	if !acquireEnrichSem(enrichCtx, sem) {
		return nil, false, false
	}
	relRes, relErr := e.sapBridge.ReadTool(enrichCtx, profile, "sap_table_data", map[string]any{
		"table": "SEOMETAREL", "fields": []string{"CLSNAME"},
		"where": fmt.Sprintf("REFCLSNAME = '%s' AND RELTYPE = '%s' AND VERSION = '1'", name, relType), "maxRows": 200,
	})
	releaseEnrichSem(sem)
	rawRows, ok := relRes["rows"].([]any)
	if relErr != nil || !ok {
		return nil, false, false
	}
	seen := make(map[string]struct{}, len(rawRows))
	for _, row := range extractMapRowsOrEmpty(rawRows) {
		if cls := strings.ToUpper(strings.TrimSpace(strFromMap(row, "CLSNAME"))); cls != "" && cls != name && sapTableNameRe.MatchString(cls) {
			seen[cls] = struct{}{}
		}
	}
	clsNames := slices.Sorted(maps.Keys(seen))
	batches := slices.Collect(slices.Chunk(clsNames, 25))
	batchRows, batchOK := make([][]map[string]any, len(batches)), make([]bool, len(batches))
	var wg sync.WaitGroup
	for bIdx, chunk := range batches {
		goRun(&wg, func() {
			if !acquireEnrichSem(enrichCtx, sem) {
				return
			}
			defer releaseEnrichSem(sem)
			args := map[string]any{
				"table": "SEOCLASSTX", "fields": []string{"CLSNAME", "LANGU", "DESCRIPT"},
				"where": "LANGU IN ('R', 'E') AND CLSNAME IN ('" + strings.Join(chunk, "', '") + "')", "maxRows": 100,
			}
			txRes, err := e.sapBridge.ReadTool(enrichCtx, profile, "sap_table_data", args)
			if e.onEnrichReadDone != nil {
				e.onEnrichReadDone("sap_table_data", args)
			}
			if err == nil {
				if rows, ok := extractMapRows(txRes, "rows"); ok {
					batchRows[bIdx], batchOK[bIdx] = rows, true
				}
			}
		})
	}
	wg.Wait()
	allBatchesOK, descriptions, preferredLang := true, make(map[string]string, len(clsNames)), make(map[string]string, len(clsNames))
	for i, rows := range batchRows {
		if !batchOK[i] {
			allBatchesOK = false
			continue
		}
		for _, row := range rows {
			cls, lang, desc := strings.ToUpper(strings.TrimSpace(strFromMap(row, "CLSNAME"))), strings.ToUpper(strings.TrimSpace(strFromMap(row, "LANGU"))), strings.TrimSpace(strFromMap(row, "DESCRIPT"))
			if cls != "" && desc != "" && (lang == "R" || lang == "E") && preferredLang[cls] != "R" {
				preferredLang[cls], descriptions[cls] = lang, desc
			}
		}
	}
	items := make([]map[string]any, 0, len(clsNames))
	for _, cls := range clsNames {
		var desc any
		if d := descriptions[cls]; d != "" {
			desc = d
		}
		items = append(items, map[string]any{"name": cls, "description": desc})
	}
	return items, true, allBatchesOK
}

var reMethodDeclHead = regexp.MustCompile(`(?i)^\s*(?:CLASS-METHODS|METHODS)\s*:?\s+!?\S+`)

func normalizeComponentVisibility(raw string) string {
	v := strings.ToUpper(strings.TrimSpace(raw))
	if norm, ok := map[string]string{"2": "PUBLIC", "PUBLIC": "PUBLIC", "1": "PROTECTED", "PROTECTED": "PROTECTED", "0": "PRIVATE", "PRIVATE": "PRIVATE"}[v]; ok {
		return norm
	}
	return v
}

type parsedMethodParam struct{ Name, Direction, TypeName string }

func parseABAPMethodDeclarationParams(decl string) []parsedMethodParam {
	stmt := cleanABAPDeclLines(decl)
	if stmt == "" {
		return nil
	}
	if loc := reMethodDeclHead.FindStringIndex(stmt); loc != nil {
		stmt = "METHODS _m" + stmt[loc[1]:]
	} else {
		stmt = "METHODS _m " + stmt
	}
	src := []byte("CLASS _ DEFINITION.\nPUBLIC SECTION.\n" + strings.TrimSuffix(stmt, ".") + ".\nENDCLASS.")
	tree, lang, release := parseABAPTree(src)
	if tree == nil {
		return nil
	}
	defer release()
	spec := findFirstTSNode(tree.RootNode(), lang, "method_spec")
	if spec == nil {
		return nil
	}
	extractParam := func(n *gotreesitter.Node, dir string) (parsedMethodParam, bool) {
		var name, typeName string
		for i := 0; i < n.ChildCount(); i++ {
			switch ch := n.Child(i); ch.Type(lang) {
			case "implicit_reference", "explicit_value", "explicit_reference":
				name = tsUpperIdent(src, ch, lang)
			case "referred_type", "reference_type", "table_type", "range_type", "type_line_of", "builtin_type_spec", "like_type":
				typeName = extractABAPTypeSpec(src, ch, lang)
			}
		}
		return parsedMethodParam{Name: name, Direction: dir, TypeName: typeName}, name != ""
	}
	var out []parsedMethodParam
	section := ""
	for i := 0; i < spec.ChildCount(); i++ {
		ch := spec.Child(i)
		switch typ := ch.Type(lang); typ {
		case "importing", "exporting", "changing", "returning", "raising":
			section = strings.ToUpper(typ)
		case "exceptions", "raising_list":
			if !ch.IsNamed() {
				section = "EXCEPTIONS"
				continue
			}
			for j := 0; j < ch.ChildCount(); j++ {
				if id := tsUpperIdent(src, ch.Child(j), lang); id != "" {
					tName := ""
					if typ == "raising_list" {
						tName = id
					}
					out = append(out, parsedMethodParam{Name: id, Direction: "EXCEPTION", TypeName: tName})
				}
			}
		case "parameters":
			for j := 0; section != "" && j < ch.ChildCount(); j++ {
				if pNode := ch.Child(j); pNode.Type(lang) == "parameter" {
					if p, ok := extractParam(pNode, section); ok {
						out = append(out, p)
					}
				}
			}
		case "return_value":
			if p, ok := extractParam(ch, "RETURNING"); ok {
				out = append(out, p)
			}
		}
	}
	return out
}
func extractABAPTypeSpec(src []byte, n *gotreesitter.Node, lang *gotreesitter.Language) string {
	var parts []string
	var walk func(cur *gotreesitter.Node)
	walk = func(cur *gotreesitter.Node) {
		if cur == nil {
			return
		}
		switch cur.Type(lang) {
		case "type", "like", "with_key_spec", "type_length_spec", "type_decimals_spec", "initial_size_spec":
			return
		}
		if cur.ChildCount() == 0 {
			if tok := strings.ToUpper(strings.TrimSpace(tsNodeText(src, cur))); tok != "" {
				parts = append(parts, tok)
			}
			return
		}
		for i := 0; i < cur.ChildCount(); i++ {
			walk(cur.Child(i))
		}
	}
	walk(n)
	return strings.Join(parts, " ")
}
