package views

import (
	"context"
	"errors"
	"regexp"
	"sort"
	"strings"
	"unicode"

	"sap-ade-sidecar/internal/domain/abap"
)

func NormalizeWhereUsedHits(root map[string]any) map[string]any {
	rawHits, ok := sliceField(root, "hits")
	if !ok || len(rawHits) == 0 {
		return root
	}
	changed, nextHits := false, make([]any, len(rawHits))
	for i, raw := range rawHits {
		hit, ok := raw.(map[string]any)
		if !ok || hit == nil {
			nextHits[i] = raw
			continue
		}
		origType, origName, origInclude := strVal(hit, "objectType"), strVal(hit, "objectName"), strVal(hit, "include")
		candName := firstNonEmptyStr(origName, origInclude, strVal(hit, "name"))
		if candName == "" {
			nextHits[i] = hit
			continue
		}
		norm := abap.NormalizeObjectTarget(origType, candName, origInclude)
		nextType, nextName, nextInclude := firstNonEmptyStr(norm.ObjectType, origType), norm.ObjectName, origInclude
		if strings.TrimSpace(origInclude) == "" && norm.Include != "" {
			nextInclude = norm.Include
		}
		if nextName == origName && nextType == origType && nextInclude == origInclude {
			nextHits[i] = hit
			continue
		}
		cp := shallowCopyMap(hit, 2)
		cp["objectName"] = nextName
		if nextType != origType {
			cp["objectType"] = nextType
		}
		if nextInclude != origInclude {
			cp["include"] = nextInclude
		}
		nextHits[i], changed = cp, true
	}
	if !changed {
		return root
	}
	out := shallowCopyMap(root, 0)
	out["hits"] = nextHits
	return out
}

const maxRepositoryPreviewBytes = 48 * 1024

var (
	repoExpandableTypes = map[string]bool{"DEVC": true, "FUGR": true}
	repoPackageNameRe   = regexp.MustCompile(`^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]+$`)
	repoDdicTypes       = []string{"TABL", "VIEW", "DTEL", "DOMA", "TTYP", "ENQU", "SHLP"}
	repoMethodNameRe    = regexp.MustCompile(`^(?:(?:\/[A-Za-z0-9_]+\/)?[A-Za-z_][A-Za-z0-9_]{0,29}~)?[A-Za-z_][A-Za-z0-9_]{0,29}$`)
	repoTypeCodeRe      = regexp.MustCompile(`^[A-Z0-9]{4}$`)
)

func ValidMethodName(value string) bool {
	return len(value) > 0 && len(value) <= 61 && repoMethodNameRe.MatchString(value)
}
func RepositoryTarget(objType, name string) (SourceTarget, bool) {
	return ParseSourceTarget(objType, name)
}

type SourceReadSpec struct {
	Target                     SourceTarget
	Method                     string
	Args                       map[string]any
	ExpectedType, ExpectedName string
}

func BuildSourceReadRequest(objType, name string, method *string) (*SourceReadSpec, error) {
	target, ok := RepositoryTarget(objType, name)
	if !ok {
		return nil, errors.New("Для этого вида объекта просмотр исходника недоступен.")
	}
	args, expType, expName, normMethod := map[string]any{"type": target.Type, "name": target.Name}, target.Type, target.Name, ""
	if method != nil {
		if !ValidMethodName(*method) {
			return nil, errors.New("Укажите корректное имя метода SAP длиной до 61 символа.")
		}
		if target.Type != "CLASS" {
			return nil, errors.New("Просмотр исходника метода доступен только для классов SAP.")
		}
		normMethod = strings.ToUpper(*method)
		args["method"], expType, expName = normMethod, "METHOD", target.Name+"."+normMethod
	}
	if target.Type == "FUNCTION" {
		args["state"] = "ACTIVE"
	}
	return &SourceReadSpec{target, normMethod, args, expType, expName}, nil
}

func AssertSourceReply(reply map[string]any, spec *SourceReadSpec) ([]string, error) {
	lines, ok := parseStringSlice(reply["lines"])
	if !ok {
		return nil, errors.New("SAP вернул неожиданный исходник.")
	}
	for _, chk := range [][2]string{{"type", spec.ExpectedType}, {"name", spec.ExpectedName}} {
		if v, present := reply[chk[0]]; present && v != nil {
			if s, ok := v.(string); !ok || s != chk[1] {
				return nil, errors.New("SAP вернул неожиданный исходник.")
			}
		}
	}
	if fn := mapVal(reply, "function"); fn != nil {
		if st, present := fn["state"]; present && st != nil {
			if s, ok := st.(string); !ok || s != "ACTIVE" {
				return nil, errors.New("SAP вернул неожиданный исходник.")
			}
		}
	}
	return lines, nil
}

type CatalogEntry struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	PackageName string `json:"packageName"`
	Description string `json:"description"`
}
type CatalogPage struct {
	Entries      []CatalogEntry `json:"entries"`
	LimitReached bool           `json:"limitReached"`
}
type DdicSearchResult struct {
	Items        []CatalogEntry `json:"items"`
	LimitReached bool           `json:"limitReached"`
}
type RepositorySourceResult struct {
	Code      string `json:"code"`
	Truncated bool   `json:"truncated"`
}
type RepositoryParent struct {
	Type string `json:"type"`
	Name string `json:"name"`
}
type RepositoryChildrenInput struct {
	WorkspaceID string            `json:"workspaceId"`
	Parent      *RepositoryParent `json:"parent,omitempty"`
}
type RepositorySearchInput struct {
	WorkspaceID string `json:"workspaceId"`
	Query       string `json:"query"`
	Type        string `json:"type,omitempty"`
	TypeGroup   string `json:"typeGroup,omitempty"`
}
type RepositorySourceInput struct {
	WorkspaceID string  `json:"workspaceId"`
	ObjectType  string  `json:"objectType"`
	ObjectName  string  `json:"objectName"`
	Method      *string `json:"method,omitempty"`
	Part        *string `json:"part,omitempty"`
}

type ContextLoader func(ctx context.Context, workspaceID string) (*BoundContext, error)
type RepositoryReaderDeps struct {
	LoadContext  ContextLoader
	RequireFocus FocusChecker
	ReadSap      SapReadFunc
}
type RepositoryReader struct {
	loadContext  ContextLoader
	requireFocus FocusChecker
	readSap      SapReadFunc
}

func NewRepositoryReader(deps RepositoryReaderDeps) *RepositoryReader {
	return &RepositoryReader{deps.LoadContext, deps.RequireFocus, deps.ReadSap}
}

func parseCatalog(reply map[string]any) (CatalogPage, error) {
	rawObjects, okO := sliceField(reply, "objects")
	limitReached, okL := boolField(reply, "limitReached")
	if !okO || !okL || len(rawObjects) > 1000 {
		return CatalogPage{}, errors.New("SAP вернул каталог объектов в неизвестном формате.")
	}
	const badEntry = "SAP вернул запись каталога в неизвестном формате."
	entriesMap, order := make(map[string]CatalogEntry), make([]string, 0, len(rawObjects))
	for _, raw := range rawObjects {
		row, ok := raw.(map[string]any)
		if !ok {
			return CatalogPage{}, errors.New(badEntry)
		}
		name, okN := strField(row, "name")
		objType, okT := strField(row, "type")
		devclass, okD := strField(row, "devclass")
		if !okN || !okT || !okD {
			return CatalogPage{}, errors.New(badEntry)
		}
		desc := ""
		if rawDesc, exists := row["description"]; exists && rawDesc != nil {
			s, ok := rawDesc.(string)
			if !ok {
				return CatalogPage{}, errors.New(badEntry)
			}
			desc = strings.TrimSpace(s)
		}
		cleanType, cleanName := strings.ToUpper(strings.TrimSpace(objType)), strings.TrimSpace(name)
		if cleanName == "" || cleanType == "" {
			continue
		}
		key := cleanType + "\x00" + cleanName
		if _, exists := entriesMap[key]; !exists {
			order = append(order, key)
		}
		entriesMap[key] = CatalogEntry{cleanName, cleanType, strings.TrimSpace(devclass), desc}
	}
	entries := make([]CatalogEntry, len(order))
	for i, k := range order {
		entries[i] = entriesMap[k]
	}
	return CatalogPage{entries, limitReached}, nil
}

func CombineDdicPages(pages []CatalogPage, limit int) DdicSearchResult {
	if limit <= 0 {
		limit = 200
	}
	merged, limitReached := make(map[string]CatalogEntry), false
	for _, page := range pages {
		limitReached = limitReached || page.LimitReached
		for _, e := range page.Entries {
			merged[e.Type+"\x00"+e.Name] = e
		}
	}
	items := make([]CatalogEntry, 0, len(merged))
	for _, e := range merged {
		items = append(items, e)
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].Name != items[j].Name {
			return items[i].Name < items[j].Name
		}
		return items[i].Type < items[j].Type
	})
	if len(items) > limit {
		limitReached, items = true, items[:limit]
	}
	return DdicSearchResult{items, limitReached}
}

func (r *RepositoryReader) read(ctx context.Context, workspaceID, tool string, args map[string]any) (map[string]any, error) {
	bound, err := r.loadContext(ctx, workspaceID)
	if err != nil {
		return nil, err
	}
	reply, err := r.readSap(ctx, bound.Profile, tool, args)
	if err != nil {
		return nil, err
	}
	return reply, checkFocus(ctx, r.requireFocus, workspaceID)
}

func (r *RepositoryReader) Children(ctx context.Context, input RepositoryChildrenInput) (CatalogPage, error) {
	args := map[string]any{}
	if input.Parent != nil {
		pType, pName := strings.ToUpper(strings.TrimSpace(input.Parent.Type)), strings.ToUpper(strings.TrimSpace(input.Parent.Name))
		if !repoExpandableTypes[pType] || pName == "" || len(pName) > 30 || !repoPackageNameRe.MatchString(pName) {
			return CatalogPage{}, errors.New("Выберите пакет или функциональную группу SAP.")
		}
		args["type"], args["name"] = pType, pName
	}
	reply, err := r.read(ctx, input.WorkspaceID, "sap_repository_children", args)
	if err != nil {
		return CatalogPage{}, err
	}
	page, err := parseCatalog(reply)
	if err != nil {
		return CatalogPage{}, err
	}
	rank := map[string]int{"DEVC": 0, "FUGR": 1}
	rankOf := func(t string) int {
		if v, ok := rank[t]; ok {
			return v
		}
		return 2
	}
	sort.Slice(page.Entries, func(i, j int) bool {
		if ri, rj := rankOf(page.Entries[i].Type), rankOf(page.Entries[j].Type); ri != rj {
			return ri < rj
		}
		if page.Entries[i].Name != page.Entries[j].Name {
			return page.Entries[i].Name < page.Entries[j].Name
		}
		return page.Entries[i].Type < page.Entries[j].Type
	})
	return page, nil
}

func (r *RepositoryReader) Search(ctx context.Context, input RepositorySearchInput) (any, error) {
	mask := strings.TrimSpace(input.Query)
	if mask == "" || len([]rune(mask)) > 60 || strings.IndexFunc(mask, func(rn rune) bool { return unicode.Is(unicode.Cc, rn) }) >= 0 ||
		(input.Type != "" && !repoTypeCodeRe.MatchString(input.Type)) || (input.TypeGroup != "" && input.TypeGroup != "DDIC") {
		return nil, errors.New("Введите имя или маску объекта SAP длиной до 60 символов.")
	}
	if input.TypeGroup == "DDIC" {
		if input.Type != "" {
			return nil, errors.New("Выберите один тип объекта или группу DDIC.")
		}
		bound, err := r.loadContext(ctx, input.WorkspaceID)
		if err != nil {
			return nil, err
		}
		pages := make([]CatalogPage, 0, len(repoDdicTypes))
		for _, ddicType := range repoDdicTypes {
			reply, err := r.readSap(ctx, bound.Profile, "sap_search_objects", map[string]any{"query": mask, "type": ddicType, "limit": 200})
			if err != nil {
				return nil, err
			}
			page, err := parseCatalog(reply)
			if err != nil {
				return nil, err
			}
			pages = append(pages, page)
		}
		merged := CombineDdicPages(pages, 200)
		if err := checkFocus(ctx, r.requireFocus, input.WorkspaceID); err != nil {
			return nil, err
		}
		current, err := r.loadContext(ctx, input.WorkspaceID)
		if err != nil {
			return nil, err
		}
		if current.Workspace.ID != bound.Workspace.ID || !SameRoute(current.Profile, bound.Profile) {
			return nil, errors.New("Привязка SAP изменилась во время поиска. Повторите поиск.")
		}
		return &merged, nil
	}
	args := map[string]any{"query": mask, "limit": 100}
	if input.Type != "" {
		args["type"] = input.Type
	}
	reply, err := r.read(ctx, input.WorkspaceID, "sap_search_objects", args)
	if err != nil {
		return nil, err
	}
	page, err := parseCatalog(reply)
	if err != nil {
		return nil, err
	}
	return &page, nil
}

func (r *RepositoryReader) Source(ctx context.Context, input RepositorySourceInput) (*RepositorySourceResult, error) {
	spec, err := BuildSourceReadRequest(input.ObjectType, input.ObjectName, input.Method)
	if err != nil {
		return nil, err
	}
	reply, err := r.read(ctx, input.WorkspaceID, "sap_read_source", spec.Args)
	if err != nil {
		return nil, err
	}
	lines, err := AssertSourceReply(reply, spec)
	if err != nil {
		return nil, err
	}
	bytesCount, included := 0, 0
	for _, line := range lines {
		if bytesCount += len(line) + 1; bytesCount > maxRepositoryPreviewBytes {
			break
		}
		included++
	}
	return &RepositorySourceResult{strings.Join(lines[:included], "\n"), included < len(lines)}, nil
}
