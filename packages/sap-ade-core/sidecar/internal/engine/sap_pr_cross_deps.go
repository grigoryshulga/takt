package engine

import (
	"cmp"
	"context"
	"errors"
	"regexp"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/gitworktree"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/sappr"
)

var (
	reABAPDeclHeader = regexp.MustCompile(`(?im)^\s*(?:CLASS|INTERFACE|FORM)\s+((?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+)\b`)
	reABAPTypesStmt  = regexp.MustCompile(`(?im)\b(?:TYPES|CONSTANTS|DATA|CLASS-DATA|METHODS|CLASS-METHODS|EVENTS|ALIASES)\s*:\s*([^.]+)\.`)
	reABAPTypesOne   = regexp.MustCompile(`(?im)\b(?:TYPES|CONSTANTS|DATA|CLASS-DATA|METHODS|CLASS-METHODS|EVENTS|ALIASES)\s+((?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+)\b`)
	reABAPChainItem  = regexp.MustCompile(`(?i)^\s*(?:BEGIN\s+OF\s+)?((?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+)\b`)

	reUnknownSymPatterns = []*regexp.Regexp{
		regexp.MustCompile(`(?i)(?:Тип|Поле)\s+"([^"]+)"\s+(?:является\s+)?неизвестн\p{L}*`),
		regexp.MustCompile(`(?i)(?:Метод|Класс|Интерфейс|Объект|Константа|Таблица|Структура|Элемент\s+данных|Домен|Компонент|Функциональный\s+модуль)\s+"([^"]+)"\s+(?:не\s+существует|неизвестн\p{L}*|не\s+найден\p{L}*|не\s+объявлен\p{L}*|отсутствует)`),
		regexp.MustCompile(`(?i)(?:Неизвестн\p{L}*|Не\s+найден\p{L}*)\s+(?:тип|поле|объект|класс|интерфейс|метод|компонент|константа|таблица|структура)\s+"([^"]+)"`),
		regexp.MustCompile(`(?i)Ссылка\s+на\s+неизвестн\p{L}*\s+"([^"]+)"`),
		regexp.MustCompile(`(?i)(?:Тип|Поле)\s+((?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+(?:(?:=>|~|->)[A-Za-z0-9_$]+)*)\s+(?:является\s+)?неизвестн\p{L}*`),
		regexp.MustCompile(`(?i)(?:Класс|Интерфейс)\s+((?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+)\s+(?:не\s+существует|неизвестн\p{L}*)`),
		regexp.MustCompile(`(?i)(?:The\s+)?(?:type|field)\s+"([^"]+)"\s+(?:is\s+)?unknown`),
		regexp.MustCompile(`(?i)(?:Method|Class/Interface|Class|Interface|Object|Constant|Table|Structure|Data\s+element|Domain|Component|Function\s+module)\s+"([^"]+)"\s+(?:does\s+not\s+exist|is\s+unknown|not\s+found|is\s+not\s+declared|is\s+missing)`),
		regexp.MustCompile(`(?i)does\s+not\s+have\s+a\s+component\s+called\s+"([^"]+)"`),
		regexp.MustCompile(`(?i)Unknown\s+(?:type|field|object|class|interface|method|component|data\s+object)\s+"([^"]+)"`),
		regexp.MustCompile(`(?i)"([^"]+)"\s+is\s+unknown`),
		regexp.MustCompile(`(?i)(?:The\s+)?(?:type|field)\s+((?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+(?:(?:=>|~|->)[A-Za-z0-9_$]+)*)\s+(?:is\s+)?unknown`),
		regexp.MustCompile(`(?i)(?:Class/Interface|Class|Interface)\s+((?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+)\s+(?:does\s+not\s+exist|is\s+unknown)`),
	}
	abapDeclKeywords = map[string]bool{"BEGIN": true, "END": true, "INCLUDE": true, "TYPE": true, "LIKE": true, "VALUE": true, "OF": true}
)

func (e *Engine) prBlobReader() func(context.Context, string) ([]byte, error) {
	if e != nil && e.prMgr != nil {
		return e.prMgr.ReadBlob
	}
	return nil
}

func (e *Engine) resolvePRTarget(ctx context.Context, head *sappr.SapPrCommit, synced map[string]string, path string, args map[string]any) (sappr.EffectiveTarget, error) {
	return sappr.ResolveEffectiveTarget(ctx, sappr.EffectiveTargetRequest{Head: head, SyncedTargetFiles: synced, Path: path, InlineArgs: args, ReadBlob: e.prBlobReader()})
}

func collectSortedPRPaths(head *sappr.SapPrCommit, synced map[string]string, filter func(string) bool) []string {
	seen, out := make(map[string]struct{}, len(synced)), make([]string, 0, len(synced))
	add := func(m map[string]string) {
		for raw := range m {
			if np := normalizeStepPath(raw); np != "" {
				if _, dup := seen[np]; !dup && (filter == nil || filter(np)) {
					seen[np], out = struct{}{}, append(out, np)
				}
			}
		}
	}
	add(synced)
	if head != nil {
		add(head.AfterFiles)
	}
	slices.Sort(out)
	return out
}

func (e *Engine) buildSamePRSymbolIndex(ctx context.Context, head *sappr.SapPrCommit, synced map[string]string, steps []sappr.MergeStep) (map[string]struct{}, error) {
	symbols := make(map[string]struct{}, len(steps)*4)
	add := func(s string) {
		if s = strings.ToUpper(strings.TrimSpace(s)); s != "" {
			symbols[s] = struct{}{}
		}
	}
	addFields := func(raw any) {
		for _, it := range extractMapRowsOrEmpty(raw) {
			add(strFromMap(it, "name"))
			add(strFromMap(it, "FIELDNAME"))
			add(strFromMap(it, "fieldname"))
		}
	}
	for _, st := range steps {
		add(st.ObjectName)
		opName, args := parseMergeStepRaw(st)
		if args != nil {
			for _, k := range []string{"packageName", "package", "functionGroup", "functionName", "name", "objectName", "component", "method"} {
				add(strFromMap(args, k))
			}
			if tables, ok := args["tables"].(map[string]any); ok {
				for _, rows := range tables {
					addFields(rows)
				}
			}
			for _, opMap := range extractMapRowsOrEmpty(args["operations"]) {
				add(strFromMap(opMap, "name"))
				if comp, ok := opMap["component"].(map[string]any); ok {
					add(strFromMap(comp, "name"))
				}
			}
			if spec, ok := args["spec"].(map[string]any); ok {
				addFields(spec["fields"])
			}
			for _, fk := range []string{"addFields", "updateFields", "components"} {
				addFields(args[fk])
			}
			if opName == "sap_write_class_blocks" {
				for _, mm := range extractMapRowsOrEmpty(args["methods"]) {
					add(strFromMap(mm, "method"))
				}
			}
		}
		if _, isSource := abap.NormalizeSourceType(st.ObjectType); !isSource {
			continue
		}
		src, err := e.extractAnyStepSourceText(ctx, head, synced, st, args)
		if err != nil {
			return nil, err
		}
		if src != "" {
			extractABAPDeclaredSymbols(src, add)
		}
	}
	return symbols, nil
}

func (e *Engine) extractAnyStepSourceText(ctx context.Context, head *sappr.SapPrCommit, synced map[string]string, st sappr.MergeStep, args map[string]any) (string, error) {
	var b strings.Builder
	target, err := e.resolvePRTarget(ctx, head, synced, st.Path, args)
	if err != nil {
		return "", err
	}
	if target.Found && target.Source != "" {
		b.WriteString(target.Source + "\n")
	}
	inlineParts, resolvedParts := normalizeClassPartsArg(args), map[string]bool{}
	if st.ObjectName != "" {
		needle := strings.ToLower(st.ObjectName) + ".clas."
		for _, p := range collectSortedPRPaths(head, synced, func(np string) bool { return isClassPartFilePath(np) && strings.Contains(strings.ToLower(np), needle) }) {
			cp, _ := gitworktree.ParseClassPartPath(p)
			partTarget, pErr := e.resolvePRTarget(ctx, head, synced, p, nil)
			if pErr != nil {
				return "", pErr
			}
			if partTarget.Found {
				resolvedParts[strings.ToLower(strings.TrimSpace(cp.Part))] = true
				if partTarget.Source != "" {
					b.WriteString("\n" + partTarget.Source)
				}
			}
		}
	}
	var keys []string
	for k := range inlineParts {
		if !resolvedParts[k] {
			keys = append(keys, k)
		}
	}
	slices.Sort(keys)
	for _, k := range keys {
		b.WriteString("\n" + strings.Join(inlineParts[k], "\n"))
	}
	return b.String(), nil
}

func extractABAPDeclaredSymbols(src string, add func(string)) {
	for _, m := range reABAPDeclHeader.FindAllStringSubmatch(src, -1) {
		add(m[1])
	}
	for _, m := range reABAPTypesOne.FindAllStringSubmatch(src, -1) {
		if !abapDeclKeywords[strings.ToUpper(strings.TrimSpace(m[1]))] {
			add(m[1])
		}
	}
	for _, m := range reABAPTypesStmt.FindAllStringSubmatch(src, -1) {
		for clause := range strings.SplitSeq(m[1], ",") {
			for ln := range strings.SplitSeq(clause, "\n") {
				if trimmed := strings.TrimSpace(ln); trimmed != "" && !strings.HasPrefix(trimmed, "*") && !strings.HasPrefix(trimmed, `"`) {
					if cm := reABAPChainItem.FindStringSubmatch(trimmed); len(cm) > 1 && !abapDeclKeywords[strings.ToUpper(strings.TrimSpace(cm[1]))] {
						add(cm[1])
					}
					break
				}
			}
		}
	}
}

func extractRawSyntaxErrorItems(resp map[string]any) []any {
	for _, key := range []string{"errors", "messages", "findings"} {
		switch items := resp[key].(type) {
		case []any:
			if len(items) > 0 {
				return items
			}
		case []map[string]any:
			if len(items) > 0 {
				return mapSlice(items, func(it map[string]any) any { return it })
			}
		case []string:
			if len(items) > 0 {
				return mapSlice(items, func(it string) any { return it })
			}
		}
	}
	return nil
}

func parseSyntaxErrorItem(item any) (string, bool) {
	switch v := item.(type) {
	case string:
		return strings.TrimSpace(v), true
	case map[string]any:
		switch strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(v, "severity"), strFromMap(v, "type")))) {
		case "W", "WARNING", "WARN", "I", "INFO", "S", "SUCCESS":
			return "", false
		}
		return strings.TrimSpace(cmp.Or(strFromMap(v, "message"), strFromMap(v, "text"), strFromMap(v, "msg"), strFromMap(v, "description"))), true
	}
	return "", true
}

func matchUnknownSymbolInPR(msg string, prSymbols map[string]struct{}) string {
	for _, re := range reUnknownSymPatterns {
		for _, m := range re.FindAllStringSubmatch(msg, -1) {
			if len(m) < 2 {
				continue
			}
			raw := strings.ToUpper(strings.Trim(strings.TrimSpace(m[1]), `"'.,:;()`))
			if raw == "" {
				continue
			}
			if _, ok := prSymbols[raw]; ok {
				return raw
			}
			for _, sep := range []string{"=>", "~", "->"} {
				if qual, _, ok := strings.Cut(raw, sep); ok && qual != "" {
					if _, found := prSymbols[strings.TrimSpace(qual)]; found {
						return raw
					}
				}
			}
		}
	}
	return ""
}

func isInspectNotFoundError(err error) bool {
	if err == nil {
		return false
	}
	if isSAPNotFoundError(err) {
		return true
	}
	var se *operations.SAPError
	if errors.As(err, &se) && se != nil && (se.ObjectAbsent || se.Status == 404 || failure.IsNotFoundCode(strFromMap(se.Details, "rfcKey")) || failure.IsNotFoundCode(strFromMap(se.Details, "backendCode"))) {
		return true
	}
	f, ok := failure.As(err)
	return ok && f != nil && (failure.IsNotFoundCode(f.Code) || boolFromMap(f.Details, "sapObjectAbsent") || failure.IsNotFoundCode(strFromMap(f.Details, "rfcKey")))
}

func normalizeABAPSourceLines(src string) []string {
	if strings.IndexByte(src, '\r') >= 0 {
		src = strings.ReplaceAll(strings.ReplaceAll(src, "\r\n", "\n"), "\r", "\n")
	}
	if strings.TrimSpace(src) == "" || strings.IndexByte(src, 0) >= 0 {
		return nil
	}
	return strings.Split(strings.TrimSuffix(src, "\n"), "\n")
}

func sanitizeABAPStringLines(lines []string) []string {
	if len(lines) == 0 {
		return nil
	}
	return mapSlice(lines, func(l string) string { return strings.TrimRight(strings.ReplaceAll(l, "\r", ""), "\n") })
}

func normalizeClassPartsArg(args map[string]any) map[string][]string {
	rawParts, _ := args["classParts"].(map[string]any)
	parts := make(map[string][]string, len(rawParts))
	for k, v := range rawParts {
		if nk := strings.ToLower(strings.TrimSpace(k)); nk != "" {
			if lines := stringSliceFromAny(v); len(lines) > 0 {
				parts[nk] = sanitizeABAPStringLines(lines)
			}
		}
	}
	if len(parts) == 0 {
		return nil
	}
	return parts
}

func (e *Engine) resolveSamePRClassParts(ctx context.Context, head *sappr.SapPrCommit, synced map[string]string, steps []sappr.MergeStep) (map[string]map[string][]string, map[string]map[string]bool, error) {
	out, resolved := map[string]map[string][]string{}, map[string]map[string]bool{}
	setPart := func(className, part string, lines []string) {
		cls, p := strings.ToUpper(strings.TrimSpace(className)), strings.ToLower(strings.TrimSpace(part))
		if cls == "" || p == "" {
			return
		}
		if resolved[cls] == nil {
			resolved[cls] = map[string]bool{}
		}
		resolved[cls][p] = true
		if len(lines) == 0 {
			delete(out[cls], p)
			return
		}
		if out[cls] == nil {
			out[cls] = map[string][]string{}
		}
		out[cls][p] = lines
	}
	for _, st := range steps {
		opName, args := parseMergeStepRaw(st)
		part, name := strFromMap(args, "part"), cmp.Or(strFromMap(args, "name"), st.ObjectName)
		if opName != "sap_write_class_part" || strings.TrimSpace(name) == "" || strings.TrimSpace(part) == "" {
			continue
		}
		target, err := e.resolvePRTarget(ctx, head, synced, st.Path, args)
		if err != nil {
			return nil, nil, err
		}
		if target.Found {
			lines := normalizeABAPSourceLines(target.Source)
			if len(lines) == 0 && target.Origin == sappr.EffectiveTargetOriginInline && len(target.Lines) > 0 {
				lines = sanitizeABAPStringLines(target.Lines)
			}
			setPart(name, part, lines)
		}
	}
	for _, p := range collectSortedPRPaths(head, synced, isClassPartFilePath) {
		cp, _ := gitworktree.ParseClassPartPath(p)
		if resolved[strings.ToUpper(strings.TrimSpace(cp.ClassName))][strings.ToLower(strings.TrimSpace(cp.Part))] {
			continue
		}
		target, err := e.resolvePRTarget(ctx, head, synced, p, nil)
		if err != nil {
			return nil, nil, err
		}
		if target.Found {
			setPart(cp.ClassName, cp.Part, normalizeABAPSourceLines(target.Source))
		}
	}
	return out, resolved, nil
}

func mergeResolvedClassParts(inlineParts, resolvedParts map[string][]string, resolvedKeys map[string]bool) map[string][]string {
	merged := make(map[string][]string, len(inlineParts)+len(resolvedParts))
	for k, v := range inlineParts {
		if !resolvedKeys[k] {
			merged[k] = v
		}
	}
	for k, v := range resolvedParts {
		if len(v) > 0 {
			merged[k] = v
		}
	}
	if len(merged) == 0 {
		return nil
	}
	return merged
}

func extractExpectedSourceLinesForReconcile(ctx context.Context, mgr *sappr.Manager, pr *sappr.SapPullRequest, step sappr.MergeStep, stepArgs map[string]any) ([]string, bool, error) {
	var readBlob func(context.Context, string) ([]byte, error)
	if mgr != nil {
		readBlob = mgr.ReadBlob
	}
	target, err := sappr.ResolveEffectiveTarget(ctx, sappr.EffectiveTargetRequest{PR: pr, Path: step.Path, Method: sappr.StepMethod(step), InlineArgs: stepArgs, ReadBlob: readBlob})
	if err != nil || !target.Found {
		return nil, false, err
	}
	return target.Lines, true, nil
}
