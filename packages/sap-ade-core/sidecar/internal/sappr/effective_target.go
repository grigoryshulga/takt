package sappr

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
)

type EffectiveTargetOrigin string

const (
	EffectiveTargetOriginNone   EffectiveTargetOrigin = ""
	EffectiveTargetOriginSynced EffectiveTargetOrigin = "synced_target"
	EffectiveTargetOriginInline EffectiveTargetOrigin = "inline_args"
	EffectiveTargetOriginHead   EffectiveTargetOrigin = "head_after_files"
)

type (
	EffectiveTarget struct {
		Path, Method, BlobSHA, Source string
		Origin                        EffectiveTargetOrigin
		Lines                         []string
		Found                         bool
	}
	EffectiveTargetRequest struct {
		PR                *SapPullRequest
		Head              *SapPrCommit
		SyncedTargetFiles map[string]string
		Path, Method      string
		InlineArgs        map[string]any
		ReadBlob          func(context.Context, string) ([]byte, error)
	}
)

func ResolveEffectiveTarget(ctx context.Context, req EffectiveTargetRequest) (EffectiveTarget, error) {
	normPath, method := normalizePRPath(req.Path), strings.ToUpper(strings.TrimSpace(req.Method))
	if method == "" && req.InlineArgs != nil {
		if t := CanonicalObjectType(strFromAnyMap(req.InlineArgs, "type")); t == "" || t == "CLASS" {
			method = stepMethodFromRaw(nil, req.InlineArgs)
		}
	}
	synced, head := req.SyncedTargetFiles, req.Head
	if synced == nil && req.PR != nil {
		synced = req.PR.SyncedTargetFiles
	}
	if head == nil && req.PR != nil {
		head = req.PR.HeadCommit()
	}
	var target EffectiveTarget
	var err error
	resolved := false
	if sha, ok := lookupFileSHAWithPresence(synced, normPath); normPath != "" && ok {
		if target, err = readEffectiveBlob(ctx, normPath, sha, EffectiveTargetOriginSynced, req.ReadBlob); err != nil {
			return EffectiveTarget{}, err
		}
		resolved = true
	}
	if !resolved && req.InlineArgs != nil {
		src, hasSrc := req.InlineArgs["source"].(string)
		lines, hasLines := extractTargetStringSlice(req.InlineArgs["lines"])
		if hasSrc && src != "" {
			norm := normalizeTargetCRLF(src)
			target, resolved = EffectiveTarget{Path: normPath, Origin: EffectiveTargetOriginInline, Source: norm, Lines: splitEffectiveSourceLines(norm), Found: true}, true
		} else if hasLines && len(lines) > 0 {
			norm := normalizeTargetCRLF(strings.Join(lines, "\n"))
			target, resolved = EffectiveTarget{Path: normPath, Origin: EffectiveTargetOriginInline, Source: norm, Lines: splitEffectiveSourceLines(norm), Found: true}, true
		} else if hasSrc || hasLines {
			target, resolved = EffectiveTarget{Path: normPath, Origin: EffectiveTargetOriginInline, Lines: []string{}, Found: true}, true
		}
	}
	if !resolved && head != nil && normPath != "" {
		if sha, ok := lookupFileSHAWithPresence(head.AfterFiles, normPath); ok {
			if target, err = readEffectiveBlob(ctx, normPath, sha, EffectiveTargetOriginHead, req.ReadBlob); err != nil {
				return EffectiveTarget{}, err
			}
			resolved = true
		}
	}
	if !resolved {
		return EffectiveTarget{Path: normPath, Method: method}, nil
	}
	if method != "" {
		parsed, err := abap.ClassMethods(target.Lines)
		if err != nil {
			return EffectiveTarget{}, NewDomainError(ErrCodeMergeIncomplete, fmt.Sprintf("failed to parse class methods for %s.%s: %v", normPath, method, err), map[string]any{"path": normPath, "method": method})
		}
		if abap.IsClassMainSource(target.Lines) || target.Origin == EffectiveTargetOriginSynced || target.Origin == EffectiveTargetOriginHead || len(parsed.MethodOrder) > 0 {
			if block, ok := parsed.Methods[method]; !ok || len(block) == 0 {
				return EffectiveTarget{}, NewDomainError(ErrCodeMergeIncomplete, fmt.Sprintf("method %s not found in class source %s", method, normPath), map[string]any{"path": normPath, "method": method})
			} else {
				target.Lines, target.Source = block, abap.SourceText(block)
			}
		}
		target.Method = method
	}
	return target, nil
}

func readEffectiveBlob(ctx context.Context, normPath, sha string, origin EffectiveTargetOrigin, readBlob func(context.Context, string) ([]byte, error)) (EffectiveTarget, error) {
	lbl := "head snapshot"
	if origin == EffectiveTargetOriginSynced {
		lbl = "synced target"
	}
	if sha == "" || readBlob == nil {
		return EffectiveTarget{}, NewDomainError(ErrCodeBlobNotFound, fmt.Sprintf("%s blob unavailable for %s", lbl, normPath), map[string]any{"path": normPath, "sha": sha, "origin": string(origin)})
	}
	data, err := readBlob(ctx, sha)
	if err != nil {
		return EffectiveTarget{}, fmt.Errorf("failed to read %s blob %s (%s): %w", lbl, normPath, sha, err)
	}
	norm := normalizeTargetCRLF(string(data))
	return EffectiveTarget{normPath, "", sha, norm, origin, splitEffectiveSourceLines(norm), true}, nil
}

func lookupFileSHAWithPresence(files map[string]string, rawPath string) (string, bool) {
	if len(files) == 0 {
		return "", false
	}
	if sha, ok := files[rawPath]; ok {
		return strings.TrimSpace(sha), true
	}
	if want := normalizePRPath(rawPath); want != "" {
		if sha, ok := files[want]; ok {
			return strings.TrimSpace(sha), true
		}
		for k, sha := range files {
			if normalizePRPath(k) == want {
				return strings.TrimSpace(sha), true
			}
		}
	}
	return "", false
}
func normalizeTargetCRLF(src string) string { return strings.ReplaceAll(src, "\r\n", "\n") }
func splitEffectiveSourceLines(norm string) []string {
	if t := strings.TrimSuffix(norm, "\n"); t != "" {
		return strings.Split(t, "\n")
	}
	return []string{}
}
func extractTargetStringSlice(v any) ([]string, bool) {
	switch s := v.(type) {
	case []string:
		return slices.Clone(s), s != nil
	case []any:
		if s == nil {
			return nil, false
		}
		out := make([]string, len(s))
		for i, item := range s {
			str, ok := item.(string)
			if !ok {
				return nil, false
			}
			out[i] = str
		}
		return out, true
	}
	return nil, false
}
func decodeCanonicalJSONValue(raw json.RawMessage) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var parsed, trailing any
	if err := dec.Decode(&parsed); err != nil {
		return nil, err
	} else if dec.Decode(&trailing) != io.EOF {
		return nil, fmt.Errorf("unexpected trailing JSON token")
	}
	return parsed, nil
}

func ComputeEffectiveTargetDigest(ctx context.Context, pr *SapPullRequest, readBlob func(context.Context, string) ([]byte, error)) (string, error) {
	if pr == nil {
		return "", NewDomainError(ErrCodeNotFound, "pull request is nil", nil)
	}
	head := pr.HeadCommit()
	if head == nil {
		return "", NewDomainError(ErrCodeInvalidState, "pull request has no head commit", map[string]any{"prId": pr.ID})
	}
	effSHA, effOrig := make(map[string]string, len(head.AfterFiles)+len(pr.SyncedTargetFiles)), make(map[string]EffectiveTargetOrigin, len(head.AfterFiles)+len(pr.SyncedTargetFiles))
	for _, fm := range []struct {
		m map[string]string
		o EffectiveTargetOrigin
	}{{head.AfterFiles, EffectiveTargetOriginHead}, {pr.SyncedTargetFiles, EffectiveTargetOriginSynced}} {
		seen := make(map[string]string, len(fm.m))
		for _, k := range sortedStringKeys(fm.m) {
			if np := normalizePRPath(k); np != "" {
				sha := strings.TrimSpace(fm.m[k])
				if prev, dup := seen[np]; dup && prev != sha {
					return "", NewDomainError(ErrCodeInvalidState, fmt.Sprintf("conflicting duplicate paths for %s", np), map[string]any{"path": np, "origin": string(fm.o)})
				}
				seen[np], effSHA[np], effOrig[np] = sha, sha, fm.o
			}
		}
	}
	canonicalSteps := []any{}
	for _, c := range effectivePRCommits(pr) {
		for _, raw := range c.Steps {
			if len(raw) > 0 {
				if parsed, err := decodeCanonicalJSONValue(raw); err != nil {
					return "", fmt.Errorf("invalid step JSON in commit %s: %w", c.OID, err)
				} else {
					canonicalSteps = append(canonicalSteps, parsed)
				}
			}
		}
	}
	planSteps, _, _, pErr := aggregatePRMergeStepsDetailed(pr)
	methodOnlyPaths, stepMethodHashByPath := map[string][]string{}, map[string]map[string]string{}
	var stepTargets []map[string]any
	if pErr == nil {
		pathMethods, nonMethodPaths := map[string]map[string]bool{}, map[string]bool{}
		stepTargets = make([]map[string]any, 0, len(planSteps))
		for _, st := range planSteps {
			np, method := normalizePRPath(st.Path), StepMethod(st)
			op, am := parseStepOpAndArgs(st.Raw)
			if np != "" {
				if (op == "" || op == "sap_write_source") && method != "" {
					if pathMethods[np] == nil {
						pathMethods[np] = map[string]bool{}
					}
					pathMethods[np][method] = true
				} else {
					nonMethodPaths[np] = true
				}
			}
			entry := map[string]any{"index": st.Index, "operation": op, "objectKey": st.ObjectKey, "path": np}
			if method != "" {
				entry["method"] = method
			}
			if op == "" || op == "sap_write_source" || op == "sap_write_class_part" {
				t, tErr := ResolveEffectiveTarget(ctx, EffectiveTargetRequest{PR: pr, Head: head, Path: st.Path, Method: method, InlineArgs: am, ReadBlob: readBlob})
				if tErr != nil {
					return "", tErr
				}
				entry["hasTarget"] = t.Found
				if t.Found {
					srcHash := canonical.Hash(t.Source)
					entry["sourceHash"] = srcHash
					if method != "" {
						entry["methodSourceHash"] = srcHash
						if np != "" {
							if stepMethodHashByPath[np] == nil {
								stepMethodHashByPath[np] = map[string]string{}
							}
							stepMethodHashByPath[np][method] = srcHash
						}
					}
				}
			}
			stepTargets = append(stepTargets, entry)
		}
		for np, mset := range pathMethods {
			if !nonMethodPaths[np] && len(mset) > 0 {
				methodOnlyPaths[np] = sortedStringKeys(mset)
			}
		}
	}
	files := make(map[string]string, len(effSHA))
	for np, sha := range effSHA {
		target, err := readEffectiveBlob(ctx, np, sha, effOrig[np], readBlob)
		if err != nil {
			return "", err
		}
		if methods := methodOnlyPaths[np]; len(methods) > 0 {
			mh := make(map[string]string, len(methods))
			for _, m := range methods {
				if h, ok := stepMethodHashByPath[np][m]; ok {
					mh[m] = h
				} else if mt, err := ResolveEffectiveTarget(ctx, EffectiveTargetRequest{PR: pr, Head: head, Path: np, Method: m, ReadBlob: readBlob}); err != nil {
					return "", err
				} else {
					mh[m] = canonical.Hash(mt.Source)
				}
			}
			if files[np], err = canonical.Digest(mh); err != nil {
				return "", err
			}
		} else {
			files[np] = canonical.Hash(target.Source)
		}
	}
	payload := map[string]any{"version": 1, "profileId": strings.TrimSpace(pr.ProfileID), "baseEnv": strings.TrimSpace(pr.BaseEnv), "commitOid": head.OID, "contentHash": head.ContentHash, "files": files, "steps": canonicalSteps}
	if stepTargets != nil {
		payload["stepTargets"] = stepTargets
	}
	return canonical.Digest(payload)
}
