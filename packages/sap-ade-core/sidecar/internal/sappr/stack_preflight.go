package sappr

import (
	"maps"
	"slices"
	"strings"
)

const classPartKeyMarker = ":part:"

type UnmergedAncestorPreflightScope struct {
	Ancestors      []*SapPullRequest
	TouchedObjects map[string]struct{}
}

func (s UnmergedAncestorPreflightScope) PrimaryUnmergedParent() *SapPullRequest {
	if len(s.Ancestors) == 0 {
		return nil
	}
	return s.Ancestors[0]
}
func (s UnmergedAncestorPreflightScope) TouchesObjectKey(rawKey string) bool {
	if len(s.TouchedObjects) == 0 {
		return false
	}
	bk, pk := NormalizePreflightObjectKey(rawKey)
	_, okB := s.TouchedObjects[bk]
	_, okP := s.TouchedObjects[pk]
	return (bk != "" && okB) || (pk != "" && okP)
}
func (s UnmergedAncestorPreflightScope) TouchesStep(st MergeStep) bool {
	return len(s.TouchedObjects) > 0 && slices.ContainsFunc(StepPreflightObjectKeys(st), func(k string) bool { _, ok := s.TouchedObjects[k]; return ok })
}

func CollectUnmergedAncestorPreflightScope(pr *SapPullRequest, lookup func(string) (*SapPullRequest, bool)) UnmergedAncestorPreflightScope {
	var scope UnmergedAncestorPreflightScope
	if pr == nil || strings.TrimSpace(pr.DependsOn) == "" || lookup == nil {
		return scope
	}
	vis := map[string]bool{strings.TrimSpace(pr.ID): true}
	for cur, depth := pr, 0; depth < MaxStackDepth; depth++ {
		nextID := strings.TrimSpace(cur.DependsOn)
		if nextID == "" || vis[nextID] {
			break
		}
		vis[nextID] = true
		anc, ok := lookup(nextID)
		if !ok || anc == nil {
			break
		}
		if anc.State != StateMerged {
			scope.Ancestors = append(scope.Ancestors, anc)
			if scope.TouchedObjects == nil {
				scope.TouchedObjects = map[string]struct{}{}
			}
			collectAncestorTouchedObjects(anc, scope.TouchedObjects)
		}
		cur = anc
	}
	return scope
}

func NormalizePreflightObjectKey(raw string) (baseKey, partKey string) {
	lower := strings.ToLower(strings.TrimSpace(raw))
	if lower == "" {
		return "", ""
	}
	head, part := lower, ""
	if idx := strings.Index(lower, classPartKeyMarker); idx >= 0 {
		head, part = strings.TrimSpace(lower[:idx]), strings.TrimSpace(lower[idx+len(classPartKeyMarker):])
	}
	if l, r, ok := strings.Cut(head, ":"); ok && l != "" && r != "" {
		baseKey = CanonicalObjectKey(l, r)
	}
	if baseKey != "" && part != "" {
		partKey = baseKey + classPartKeyMarker + part
	}
	return baseKey, partKey
}

func StepPreflightObjectKeys(st MergeStep) []string {
	baseKey, part := CanonicalObjectKey(st.ObjectType, st.ObjectName), ""
	if st.ObjectKey != "" {
		bk, pk := NormalizePreflightObjectKey(st.ObjectKey)
		baseKey = firstNonEmpty(baseKey, bk)
		if _, after, ok := strings.Cut(pk, classPartKeyMarker); ok {
			part = after
		}
	}
	if st.Path != "" {
		if cls, p, ok := parseClassPartSuffix(st.Path); ok {
			baseKey, part = firstNonEmpty(baseKey, CanonicalObjectKey("CLASS", cls)), firstNonEmpty(part, strings.ToLower(strings.TrimSpace(p)))
		} else if baseKey == "" {
			if info := inferObjectFromPRPath(st.Path); info.objKey != "" {
				baseKey, part = info.objKey, firstNonEmpty(part, info.part)
			}
		}
	}
	if len(st.Raw) > 0 {
		if op, am := parseStepOpAndArgs(st.Raw); op == "sap_write_class_part" {
			part = firstNonEmpty(part, strings.ToLower(strFromAnyMap(am, "part")))
			if baseKey == "" {
				if n := strFromAnyMap(am, "name"); n != "" {
					baseKey = CanonicalObjectKey("CLASS", n)
				}
			}
		}
	}
	if baseKey == "" {
		return nil
	}
	if part != "" {
		return []string{baseKey, baseKey + classPartKeyMarker + part}
	}
	return []string{baseKey}
}

func collectAncestorTouchedObjects(anc *SapPullRequest, dst map[string]struct{}) {
	if anc == nil || dst == nil {
		return
	}
	if steps := ExtractMergeSteps(anc); len(steps) > 0 {
		for _, st := range steps {
			for _, k := range StepPreflightObjectKeys(st) {
				dst[k] = struct{}{}
			}
		}
		return
	}
	for _, c := range effectivePRCommits(anc) {
		for _, ref := range c.TouchedObjects {
			bk, pk := NormalizePreflightObjectKey(ref.ObjectKey)
			if k := firstNonEmpty(CanonicalObjectKey(ref.ObjectType, ref.ObjectName), bk); k != "" {
				dst[k] = struct{}{}
			}
			if pk != "" {
				dst[pk] = struct{}{}
			}
			for _, p := range ref.Paths {
				if cls, part, ok := parseClassPartSuffix(p); ok {
					if ck := CanonicalObjectKey("CLASS", cls); ck != "" {
						dst[ck], dst[ck+classPartKeyMarker+strings.ToLower(strings.TrimSpace(part))] = struct{}{}, struct{}{}
					}
				} else if info := inferObjectFromPRPath(p); info.objKey != "" {
					dst[info.objKey] = struct{}{}
				}
			}
		}
	}
}
func SortedPreflightObjectKeys(set map[string]struct{}) []string {
	if len(set) == 0 {
		return nil
	}
	return slices.Sorted(maps.Keys(set))
}
