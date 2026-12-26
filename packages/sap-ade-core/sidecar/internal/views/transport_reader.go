package views

import (
	"context"
	"errors"
	"math"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/store"
)

const (
	TransportPageSize = 60
	PackagePageSize   = 15
)

var packageKeyRe = regexp.MustCompile(`^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]+$`)

type (
	TransportObject struct {
		Type        string   `json:"type"`
		Name        string   `json:"name"`
		Comparable  bool     `json:"comparable"`
		PackageName *string  `json:"packageName,omitempty"`
		Transports  []string `json:"transports,omitempty"`
	}
	TransportHeader struct {
		Text   string `json:"text"`
		Status string `json:"status"`
	}
	FlatTransportData struct {
		Header  TransportHeader   `json:"header"`
		Objects []TransportObject `json:"objects"`
	}
	PackageTransportData struct {
		Objects             []TransportObject `json:"objects"`
		Parents             map[string]string `json:"parents"`
		Incomplete          bool              `json:"incomplete"`
		HierarchyIncomplete bool              `json:"hierarchyIncomplete"`
		Text                string            `json:"text"`
		Status              string            `json:"status"`
	}
	TransportPageResult struct {
		Number   string            `json:"number"`
		Text     string            `json:"text"`
		Status   string            `json:"status"`
		Objects  []TransportObject `json:"objects"`
		Offset   int               `json:"offset"`
		Total    int               `json:"total"`
		PageSize int               `json:"pageSize"`
	}
	PackageGroupSummary struct {
		Name  *string `json:"name"`
		Total int     `json:"total"`
	}
	PackageContents struct {
		Name    *string           `json:"name"`
		Offset  int               `json:"offset"`
		Total   int               `json:"total"`
		Objects []TransportObject `json:"objects"`
	}
	PackagePageResult struct {
		Total               int                   `json:"total"`
		Incomplete          bool                  `json:"incomplete"`
		HierarchyIncomplete bool                  `json:"hierarchyIncomplete"`
		PageSize            int                   `json:"pageSize"`
		GroupOffset         int                   `json:"groupOffset"`
		GroupTotal          int                   `json:"groupTotal"`
		Groups              []PackageGroupSummary `json:"groups"`
		Contents            *PackageContents      `json:"contents"`
	}
	TransportPackagesResult struct {
		Number string `json:"number"`
		Text   string `json:"text"`
		Status string `json:"status"`
		PackagePageResult
	}
	TransportSummary struct {
		Number string `json:"number"`
		Text   string `json:"text"`
		Status string `json:"status"`
		Total  int    `json:"total"`
	}
	TransportFailure struct {
		Number  string `json:"number"`
		Message string `json:"message"`
	}
	WorkspacePackagesResult struct {
		PackagePageResult
		Version    int                `json:"version"`
		Generation string             `json:"generation"`
		Failures   []TransportFailure `json:"failures"`
		Stale      []string           `json:"stale"`
		Summaries  []TransportSummary `json:"summaries"`
	}
	FlatPageInput struct {
		Number  string
		Offset  int
		Refresh bool
	}
	PackagePageInput struct {
		PackageName         *string
		Unassigned          bool
		GroupOffset, Offset int
	}
	TransportPackagesInput struct {
		Number  string
		Refresh bool
		Page    PackagePageInput
	}
	RefreshPackageTransportInput struct {
		Number string
		Force  bool
	}
	BoundContextLoader  func(ctx context.Context, workspaceID, transportNumber string, withCredentials bool) (*BoundContext, error)
	TransportReaderDeps struct {
		Storage          store.KVStore
		LoadBoundContext BoundContextLoader
		RequireFocus     FocusChecker
		ReadSap          SapReadFunc
	}
	pkgNodeKey struct {
		kind uint8
		name string
	}
	packageInventory struct {
		total                           int
		groups                          map[pkgNodeKey][]TransportObject
		children                        map[pkgNodeKey][]pkgNodeKey
		placed                          map[pkgNodeKey]bool
		incomplete, hierarchyIncomplete bool
	}
	singleTransportState struct {
		workspaceID, number, text, status string
		inventory                         *packageInventory
	}
	TransportReader struct {
		loadBoundContext BoundContextLoader
		requireFocus     FocusChecker
		readSap          SapReadFunc
		packages         *PackageCache[*PackageTransportData]
		flat             *PackageCache[*FlatTransportData]
		generation       string
		mu               sync.Mutex
		packageVersion   int
		singleTransport  *singleTransportState
	}
)

var (
	pkgRootKey       = pkgNodeKey{kind: 0}
	pkgUnassignedKey = pkgNodeKey{kind: 1}
)

func pkgNamedKey(name string) pkgNodeKey { return pkgNodeKey{2, name} }
func (k pkgNodeKey) toPtr() *string {
	if k.kind != 2 {
		return nil
	}
	s := k.name
	return &s
}

func NewTransportReader(deps TransportReaderDeps) *TransportReader {
	return &TransportReader{loadBoundContext: deps.LoadBoundContext, requireFocus: deps.RequireFocus, readSap: deps.ReadSap, packages: NewPackageCache(PackageCacheOptions[*PackageTransportData]{}), flat: NewPackageCache(PackageCacheOptions[*FlatTransportData]{}), generation: uuid.NewString()}
}
func transportCacheScope(workspaceID string, profile Profile) string {
	return workspaceID + "\x00" + profile.ID + "\x00" + profile.System + "\x00" + profile.Client + "\x00" + profile.BaseURL
}
func pageStart(offset, total, size int) (int, error) {
	if offset < 0 || offset%size != 0 {
		return 0, errors.New("Некорректная страница транспорта.")
	}
	if total <= 0 {
		return 0, nil
	}
	return min(offset, int(math.Floor(float64(total-1)/float64(size)))*size), nil
}
func slicePage[T any](items []T, offset, size int) ([]T, int, error) {
	start, err := pageStart(offset, len(items), size)
	if err != nil {
		return nil, 0, err
	}
	return append([]T{}, items[start:min(start+size, len(items))]...), start, nil
}
func normalizePackageKey(name string) (string, bool) {
	v := strings.ToUpper(strings.TrimSpace(name))
	return v, v != "" && len(v) <= 30 && packageKeyRe.MatchString(v)
}
func sortPkgNodeKeys(keys []pkgNodeKey) {
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].kind != keys[j].kind {
			if keys[i].kind == 1 || keys[j].kind == 1 {
				return keys[j].kind == 1
			}
			return keys[i].kind < keys[j].kind
		}
		return keys[i].name < keys[j].name
	})
}
func sortTransportObjects(objs []TransportObject) {
	sort.Slice(objs, func(i, j int) bool {
		if objs[i].Name != objs[j].Name {
			return objs[i].Name < objs[j].Name
		}
		return objs[i].Type < objs[j].Type
	})
}
func packageInventoryFor(objects []TransportObject, relations map[string]string, incomplete, hierarchyIncomplete bool) *packageInventory {
	groups := make(map[pkgNodeKey][]TransportObject)
	for _, obj := range objects {
		key := pkgUnassignedKey
		if obj.PackageName != nil && *obj.PackageName != "" {
			key = pkgNamedKey(*obj.PackageName)
		}
		obj.PackageName = nil
		groups[key] = append(groups[key], obj)
	}
	parents := make(map[string]string)
	for name, val := range relations {
		if c, okC := normalizePackageKey(name); okC {
			if p, okP := normalizePackageKey(val); okP {
				parents[c] = p
			}
		}
	}
	children, placed, cyclic, groupKeys := make(map[pkgNodeKey][]pkgNodeKey), make(map[pkgNodeKey]bool), false, make([]pkgNodeKey, 0, len(groups))
	for k := range groups {
		groupKeys = append(groupKeys, k)
	}
	sortPkgNodeKeys(groupKeys)
	for _, pkg := range groupKeys {
		path := make(map[pkgNodeKey]bool)
		for cur := pkg; !placed[cur]; {
			path[cur] = true
			parent := pkgRootKey
			if cur.kind == 2 {
				if pName, ok := parents[cur.name]; ok {
					parent = pkgNamedKey(pName)
				}
			}
			if path[parent] {
				cyclic, parent = true, pkgRootKey
			}
			children[parent], placed[cur] = append(children[parent], cur), true
			if parent == pkgRootKey {
				break
			}
			cur = parent
		}
	}
	for k, list := range children {
		sortPkgNodeKeys(list)
		children[k] = list
	}
	return &packageInventory{len(objects), groups, children, placed, incomplete, cyclic || hierarchyIncomplete}
}
func buildPackagePage(inv *packageInventory, page PackagePageInput) (PackagePageResult, error) {
	nodeKey := pkgRootKey
	if page.Unassigned || (page.PackageName != nil && *page.PackageName == "") {
		nodeKey = pkgUnassignedKey
	} else if page.PackageName != nil {
		nodeKey = pkgNamedKey(*page.PackageName)
	}
	pkgs, objs := inv.children[nodeKey], inv.groups[nodeKey]
	pkgSlice, start, err := slicePage(pkgs, page.GroupOffset, PackagePageSize)
	if err != nil {
		return PackagePageResult{}, err
	}
	objSlice, objStart, err := slicePage(objs, page.Offset, PackagePageSize)
	if err != nil {
		return PackagePageResult{}, err
	}
	groups := make([]PackageGroupSummary, len(pkgSlice))
	for i, k := range pkgSlice {
		groups[i] = PackageGroupSummary{k.toPtr(), len(inv.groups[k])}
	}
	var contents *PackageContents
	if inv.placed[nodeKey] {
		contents = &PackageContents{nodeKey.toPtr(), objStart, len(objs), objSlice}
	}
	return PackagePageResult{inv.total, inv.incomplete, inv.hierarchyIncomplete, PackagePageSize, start, len(pkgs), groups, contents}, nil
}
func combineTransportPackages(snapshots []struct {
	number string
	data   *PackageTransportData
}, saved SavedBinding) *packageInventory {
	type combinedEntry struct {
		obj        TransportObject
		packages   map[string]struct{}
		transports []string
	}
	entries, parents, incomplete, hierarchyIncomplete := make(map[string]*combinedEntry), make(map[string]*string), false, false
	getOrCreate := func(key string, obj TransportObject) *combinedEntry {
		if e, ok := entries[key]; ok {
			return e
		}
		obj.PackageName = nil
		e := &combinedEntry{obj: obj, packages: make(map[string]struct{})}
		entries[key] = e
		return e
	}
	for _, snap := range snapshots {
		if snap.data == nil {
			continue
		}
		incomplete, hierarchyIncomplete = incomplete || snap.data.Incomplete, hierarchyIncomplete || snap.data.HierarchyIncomplete
		for name, parent := range snap.data.Parents {
			if prev, ok := parents[name]; ok {
				if prev == nil || *prev != parent {
					parents[name], hierarchyIncomplete = nil, true
				}
			} else {
				p := parent
				parents[name] = &p
			}
		}
		for _, obj := range snap.data.Objects {
			e := getOrCreate(strings.ToUpper(obj.Type)+"\x00"+strings.ToUpper(obj.Name), obj)
			if obj.PackageName != nil && *obj.PackageName != "" {
				e.packages[*obj.PackageName] = struct{}{}
			}
			if len(e.transports) == 0 || e.transports[len(e.transports)-1] != snap.number {
				e.transports = append(e.transports, snap.number)
			}
		}
	}
	for _, key := range sortedMapKeys(saved.Baselines) {
		if b := saved.Baselines[key]; b.Repository {
			if typ, name, ok := strings.Cut(key, ":"); ok {
				if target, ok := ParseSourceTarget(typ, name); ok {
					e := getOrCreate(target.Type+"\x00"+target.Name, TransportObject{Type: target.Type, Name: target.Name, Comparable: true})
					if pkg, ok := normalizePackageKey(b.PackageName); ok && len(e.packages) == 0 {
						e.packages[pkg] = struct{}{}
					}
				}
			}
		}
	}
	objects := make([]TransportObject, 0, len(entries))
	for _, e := range entries {
		if len(e.packages) > 1 {
			incomplete = true
		}
		obj := e.obj
		obj.Transports = e.transports
		if len(e.packages) == 1 {
			for p := range e.packages {
				pkg := p
				obj.PackageName = &pkg
			}
		}
		objects = append(objects, obj)
	}
	sortTransportObjects(objects)
	parentStrings := make(map[string]string, len(parents))
	for k, v := range parents {
		if v != nil {
			parentStrings[k] = *v
		}
	}
	return packageInventoryFor(objects, parentStrings, incomplete, hierarchyIncomplete)
}
func (r *TransportReader) readTransport(ctx context.Context, profile Profile, number string, withPackages bool) (map[string]any, error) {
	args := map[string]any{"transport": number}
	if withPackages {
		args["withPackages"] = true
	}
	reply, err := r.readSap(ctx, profile, "sap_get_transport", args)
	if err != nil {
		return nil, err
	}
	hdr, okH := mapField(reply, "header")
	if _, okO := sliceField(reply, "objects"); !okH || strVal(hdr, "trkorr") != number || !okO {
		return nil, errors.New("Адаптер SAP вернул транспорт в неизвестном формате.")
	}
	return reply, nil
}
func parseTransportObjects(reply map[string]any, withPackages bool) []TransportObject {
	objects, packages, hasPkg := make(map[string]TransportObject), make(map[string]*string), make(map[string]bool)
	for _, raw := range sliceVal(reply, "objects") {
		row, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		rawType, okT := strField(row, "type")
		rawName, okN := strField(row, "name")
		if !okT || !okN {
			continue
		}
		objType, objName := rawType, rawName
		target, comparable := ParseSourceTarget(rawType, rawName)
		if comparable {
			objType, objName = target.Type, target.Name
		}
		key := objType + "\x00" + objName
		pkgName, okPkg := strField(row, "packageName")
		if !okPkg {
			pkgName, _ = strField(row, "devclass")
		}
		if pkg, valid := normalizePackageKey(pkgName); valid {
			if !hasPkg[key] {
				p := pkg
				packages[key], hasPkg[key] = &p, true
			} else if packages[key] != nil && *packages[key] != pkg {
				packages[key] = nil
			}
		}
		objects[key] = TransportObject{Type: objType, Name: objName, Comparable: comparable}
	}
	out := make([]TransportObject, 0, len(objects))
	for key, obj := range objects {
		if withPackages || hasPkg[key] {
			obj.PackageName = packages[key]
		}
		out = append(out, obj)
	}
	sortTransportObjects(out)
	return out
}
func (r *TransportReader) readPackageTransport(ctx context.Context, profile Profile, number string) (*PackageTransportData, error) {
	reply, err := r.readTransport(ctx, profile, number, true)
	if err != nil {
		return nil, err
	}
	incomplete, okInc := boolField(reply, "packageLookupIncomplete")
	if !okInc {
		return nil, errors.New("Для просмотра пакетов обновите встроенный адаптер SAP ADE (sap-ade-sidecar).")
	}
	hierVal, okHier := boolField(reply, "packageHierarchyIncomplete")
	parents := make(map[string]string)
	for k, v := range mapVal(reply, "packageParents") {
		if s, ok := v.(string); ok {
			parents[k] = s
		}
	}
	hdr := mapVal(reply, "header")
	return &PackageTransportData{parseTransportObjects(reply, true), parents, incomplete, !okHier || hierVal, strVal(hdr, "text"), strVal(hdr, "status")}, nil
}
func (r *TransportReader) loadCredProfile(ctx context.Context, workspaceID, number string) (Profile, error) {
	bound, err := r.loadBoundContext(ctx, workspaceID, number, true)
	if err != nil {
		return Profile{}, err
	}
	return bound.Profile, ctx.Err()
}
func (r *TransportReader) FlatPage(ctx context.Context, workspaceID string, input FlatPageInput) (*TransportPageResult, error) {
	if _, err := pageStart(input.Offset, 0, TransportPageSize); err != nil {
		return nil, err
	}
	bound, err := r.loadBoundContext(ctx, workspaceID, input.Number, false)
	if err != nil {
		return nil, err
	}
	scope := transportCacheScope(workspaceID, bound.Saved.Profile)
	makePage := func(text, status string, objs []TransportObject) (*TransportPageResult, error) {
		pageObjs, start, err := slicePage(objs, input.Offset, TransportPageSize)
		if err != nil {
			return nil, err
		}
		return &TransportPageResult{input.Number, text, status, pageObjs, start, len(objs), TransportPageSize}, nil
	}
	if packaged := r.packages.Read(scope, input.Number); !input.Refresh && packaged != nil && packaged.Fresh && packaged.Data != nil {
		return makePage(packaged.Data.Text, packaged.Data.Status, packaged.Data.Objects)
	}
	view, err := r.flat.Refresh(ctx, scope, input.Number, func(readCtx context.Context) (*FlatTransportData, error) {
		prof, err := r.loadCredProfile(readCtx, workspaceID, input.Number)
		if err != nil {
			return nil, err
		}
		reply, err := r.readTransport(readCtx, prof, input.Number, false)
		if err != nil {
			return nil, err
		}
		hdr := mapVal(reply, "header")
		return &FlatTransportData{TransportHeader{strVal(hdr, "text"), strVal(hdr, "status")}, parseTransportObjects(reply, false)}, nil
	}, input.Refresh)
	if err != nil {
		return nil, err
	}
	if view == nil || view.Data == nil || (input.Refresh && view.Failure != "") {
		msg := "Не удалось прочитать транспорт SAP."
		if view != nil && view.Failure != "" {
			msg = view.Failure
		}
		return nil, errors.New(msg)
	}
	if input.Refresh {
		r.mu.Lock()
		if r.singleTransport != nil && r.singleTransport.workspaceID == workspaceID && r.singleTransport.number == input.Number {
			r.singleTransport = nil
		}
		r.mu.Unlock()
		r.packages.MarkStale(scope, input.Number)
	}
	return makePage(view.Data.Header.Text, view.Data.Header.Status, view.Data.Objects)
}
func (r *TransportReader) TransportPackages(ctx context.Context, workspaceID string, bound *BoundContext, input TransportPackagesInput) (*TransportPackagesResult, error) {
	for _, off := range []int{input.Page.GroupOffset, input.Page.Offset} {
		if _, err := pageStart(off, 0, PackagePageSize); err != nil {
			return nil, err
		}
	}
	r.mu.Lock()
	cur := r.singleTransport
	if input.Refresh {
		r.singleTransport, cur = nil, nil
	}
	r.mu.Unlock()
	if cur == nil || cur.workspaceID != workspaceID || cur.number != input.Number {
		data, err := r.readPackageTransport(ctx, bound.Profile, input.Number)
		if err != nil {
			return nil, err
		}
		if err := checkFocus(ctx, r.requireFocus, workspaceID); err != nil {
			return nil, err
		}
		cur = &singleTransportState{workspaceID, input.Number, data.Text, data.Status, packageInventoryFor(data.Objects, data.Parents, data.Incomplete, data.HierarchyIncomplete)}
		r.mu.Lock()
		r.singleTransport = cur
		r.mu.Unlock()
	}
	page, err := buildPackagePage(cur.inventory, input.Page)
	if err != nil {
		return nil, err
	}
	return &TransportPackagesResult{input.Number, cur.text, cur.status, page}, nil
}
func (r *TransportReader) RefreshPackageTransport(ctx context.Context, workspaceID string, input RefreshPackageTransportInput) (*TransportSummary, error) {
	bound, err := r.loadBoundContext(ctx, workspaceID, input.Number, false)
	if err != nil {
		return nil, err
	}
	view, err := r.packages.Refresh(ctx, transportCacheScope(workspaceID, bound.Saved.Profile), input.Number, func(readCtx context.Context) (*PackageTransportData, error) {
		prof, err := r.loadCredProfile(readCtx, workspaceID, input.Number)
		if err != nil {
			return nil, err
		}
		res, err := r.readPackageTransport(readCtx, prof, input.Number)
		if err != nil {
			return nil, err
		}
		return res, checkFocus(readCtx, r.requireFocus, workspaceID)
	}, input.Force)
	if err != nil || view == nil || view.Data == nil {
		return nil, err
	}
	return &TransportSummary{input.Number, view.Data.Text, view.Data.Status, len(view.Data.Objects)}, nil
}
func (r *TransportReader) WorkspacePackages(ctx context.Context, workspaceID string, saved SavedBinding, page PackagePageInput) (*WorkspacePackagesResult, error) {
	scope := transportCacheScope(workspaceID, saved.Profile)
	snaps := make([]struct {
		number string
		data   *PackageTransportData
	}, len(saved.Transports))
	failures, stale, summaries := make([]TransportFailure, 0), make([]string, 0), make([]TransportSummary, 0)
	isRoot := page.PackageName == nil && !page.Unassigned
	for i, num := range saved.Transports {
		v := r.packages.Read(scope, num)
		snaps[i].number = num
		if v != nil {
			snaps[i].data = v.Data
			if v.Failure != "" {
				failures = append(failures, TransportFailure{num, v.Failure})
			}
			if isRoot && v.Data != nil {
				summaries = append(summaries, TransportSummary{num, v.Data.Text, v.Data.Status, len(v.Data.Objects)})
			}
		}
		if v == nil || v.RefreshDue {
			stale = append(stale, num)
		}
	}
	pkgPage, err := buildPackagePage(combineTransportPackages(snaps, saved), page)
	if err != nil {
		return nil, err
	}
	r.mu.Lock()
	r.packageVersion++
	ver := r.packageVersion
	r.mu.Unlock()
	return &WorkspacePackagesResult{pkgPage, ver, r.generation, failures, stale, summaries}, nil
}
