package engine

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/gitworktree"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/sappr"
)

func (b *engineMCPBackend) loadPrAgentContext(ctx context.Context, scope *agentmcp.Scope, requireProfile bool) (*ResolvedContext, error) {
	if scope == nil || strings.TrimSpace(scope.WorktreeRoot) == "" {
		return nil, sappr.NewScopeMissingError(sappr.ErrCodeScopeMissing, "workspace", "Open the MCP server for one registered local Git worktree.", nil)
	}
	ws, err := b.engine.agentWorkspaceForPath(ctx, scope.WorktreeRoot)
	if err != nil {
		return nil, err
	}
	tid := strings.TrimSpace(scope.ThreadID)
	var rec *ThreadBindingRecord
	if tid != "" {
		if rec, err = b.engine.loadThreadBinding(ctx, tid); err != nil {
			return nil, err
		}
	}
	var profID, savedFP string
	var saved WorkspaceBinding
	if rec != nil {
		if !rec.Detached {
			profID, savedFP = strings.TrimSpace(rec.ProfileID), strings.TrimSpace(rec.RouteFingerprint)
		}
	} else if legacy, lerr := b.engine.loadBinding(ctx, ws.ID); lerr != nil {
		return nil, lerr
	} else if legacy != nil && !legacy.Detached {
		saved, profID = *legacy, strings.TrimSpace(legacy.Profile.ID)
		if strings.TrimSpace(legacy.Profile.BaseURL) != "" {
			savedFP = bindingRouteFingerprint(legacy.Profile.System, legacy.Profile.Client, legacy.Profile.BaseURL)
		}
	}
	if profID == "" {
		return nil, sappr.NewScopeMissingError(sappr.ErrCodeScopeMissing, "binding", msgThreadProfileNotBound, map[string]any{"threadId": tid, "workspaceId": ws.ID})
	}
	det := map[string]any{"threadId": tid, "workspaceId": ws.ID, "profileId": profID}
	cfg, norm, _, err := b.engine.loadValidatedProfile(ctx, profID, savedFP, det, map[string]any{"threadId": tid, "profileId": profID}, det)
	if err != nil {
		return nil, err
	}
	if rec != nil {
		saved = rec.toWorkspaceBinding(cfg)
	}
	rc := &ResolvedContext{Workspace: ws, Saved: saved, ThreadID: tid}
	if !requireProfile {
		return rc, nil
	}
	resolvedProfile, err := b.engine.settingsMgr.CredentialsFor(ctx, norm, false)
	if err != nil {
		return nil, err
	}
	rc.Profile, rc.TimeoutMs = &resolvedProfile, b.engine.settingsMgr.TimeoutMs(cfg)
	return rc, nil
}

func prMatchesAgentScope(pr *sappr.SapPullRequest, workspaceID, profileID, threadID string) bool {
	if pr == nil {
		return false
	}
	ws, prof, owner, tid := strings.TrimSpace(workspaceID), strings.TrimSpace(profileID), strings.TrimSpace(pr.OwnerThreadID), strings.TrimSpace(threadID)
	return (ws == "" || strings.TrimSpace(pr.WorkspaceID) == ws) && (prof == "" || strings.TrimSpace(pr.ProfileID) == prof) && (owner == "" || (tid != "" && owner == tid))
}

func readGitBaselineBytes(ctx context.Context, repo *gitworktree.LocalGit, clean string, metaByPath map[string]prCommitPathMeta) []byte {
	if repo == nil {
		return nil
	}
	var pb *gitworktree.PathBaseline
	if pm, ok := metaByPath[clean]; ok {
		pb = &gitworktree.PathBaseline{Key: pm.key, SHA: pm.baseline.SHA, Transport: pm.baseline.Transport, PackageName: pm.baseline.PackageName}
	}
	if beforeBytes, _, err := gitworktree.FilePair(ctx, repo, clean, "worktree", pb); err == nil && len(beforeBytes) > 0 {
		return beforeBytes
	}
	return nil
}

func (b *engineMCPBackend) toolPrCommit(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	rc, err := b.loadPrAgentContext(ctx, scope, true)
	if err != nil {
		return nil, err
	}
	if b.engine.prMgr == nil {
		return nil, errors.New("SAP PR subsystem is not initialized")
	}
	if rc.Profile == nil || !policy.IsValidEnvironment(string(rc.Profile.PrimaryEnv())) {
		pid := ""
		if rc.Profile != nil {
			pid = rc.Profile.ID
		}
		return nil, policy.NewLandscapeEnvUnknownError(pid, "sap_pr_commit")
	}
	if err := b.engine.assertWriteAllowedForEnv(rc.Profile, "", "sap_pr_commit"); err != nil {
		return nil, err
	}
	badState := func(msg string, det map[string]any) error {
		return sappr.NewDomainError(sappr.ErrCodeInvalidState, msg, det)
	}
	reqTransport, createTransport := strFromMap(args, "transport"), boolFromMap(args, "createTransport")
	if reqTransport != "" && createTransport {
		return nil, badState("Pass either transport or createTransport, not both.", map[string]any{"transport": reqTransport, "createTransport": true})
	}
	if reqTransport == "" && createTransport {
		reqTransport = sappr.NewTransportSentinel
	}
	var isDraftPtr *bool
	if v, ok := args["isDraft"].(bool); ok {
		isDraftPtr = &v
	}
	prID, prNumber, createNew := strFromMap(args, "prId"), intFromAny(args["prNumber"]), boolFromMap(args, "createNew")
	if createNew && (strings.TrimSpace(prID) != "" || prNumber > 0) {
		return nil, badState("Pass either prNumber/prId or createNew, not both.", map[string]any{"createNew": true, "prId": prID, "prNumber": prNumber})
	}
	_, hasDep := args["dependsOn"]
	_, hasDepNum := args["dependsOnNumber"]
	dependsOnStr, dependsOnNum := strFromMap(args, "dependsOn"), intFromAny(args["dependsOnNumber"])
	if rawDep := args["dependsOn"]; rawDep != nil && dependsOnStr == "" {
		if n := intFromAny(rawDep); n > 0 {
			if dependsOnNum > 0 && dependsOnNum != n {
				return nil, badState(fmt.Sprintf("Conflicting dependsOn (%d) and dependsOnNumber (%d).", n, dependsOnNum), map[string]any{"dependsOn": n, "dependsOnNumber": dependsOnNum})
			}
			dependsOnNum = n
		}
	}
	req := sappr.CommitRequest{
		WorkspaceID: rc.Workspace.ID, OwnerThreadID: strings.TrimSpace(scope.ThreadID), WorktreePath: rc.Workspace.Path,
		Branch: rc.Workspace.Branch, ProfileID: rc.Saved.Profile.ID, BaseEnv: string(rc.Profile.PrimaryEnv()), PrID: prID, PrNumber: prNumber,
		CreateNew: createNew, DependsOn: dependsOnStr, DependsOnNumber: dependsOnNum, DependsOnSet: hasDep || hasDepNum,
		Title: cmp.Or(strFromMap(args, "title"), strFromMap(args, "prTitle")), Body: cmp.Or(strFromMap(args, "body"), strFromMap(args, "prBody")),
		CommitTitle: strFromMap(args, "commitTitle"), CommitBody: strFromMap(args, "commitBody"), Message: strFromMap(args, "message"),
		RequestedTransport: reqTransport, TransportDescription: strFromMap(args, "transportDescription"), IsDraft: isDraftPtr,
		ReplaceSteps: boolFromMap(args, "replaceSteps"), Author: sappr.SapPrActor{Kind: "agent", ID: "agent", Name: "Агент"},
	}

	var parsedSteps []validatedPrStep
	if rawStepsAny := args["steps"]; rawStepsAny != nil {
		rawSteps, ok := rawStepsAny.([]any)
		if !ok {
			return nil, fmt.Errorf("invalid steps: expected an array of step objects")
		}
		if len(rawSteps) < 1 || len(rawSteps) > agentmcp.PRCommitMaxSteps {
			return nil, badState(fmt.Sprintf("sap_pr_commit accepts between 1 and %d steps (got %d).", agentmcp.PRCommitMaxSteps, len(rawSteps)), map[string]any{"stepCount": len(rawSteps), "maxSteps": agentmcp.PRCommitMaxSteps})
		}
		previewTR := reqTransport
		if previewTR == "" || operations.IsNewTransportSentinel(previewTR) || previewTR == sappr.InheritParentTransport {
			previewTR = "DEVK900000"
		}
		if parsedSteps, err = validateAndParsePrCommitSteps(ctx, rc.Workspace.Path, rawSteps, previewTR); err != nil {
			return nil, err
		}
		req.Steps = make([]json.RawMessage, 0, len(parsedSteps))
		for _, ps := range parsedSteps {
			raw, mErr := json.Marshal(ps.rawMap)
			if mErr != nil {
				return nil, fmt.Errorf("invalid step JSON: %w", mErr)
			}
			req.Steps = append(req.Steps, raw)
		}
	}

	paths := stringSliceFromAny(args["paths"])
	if req.ReplaceSteps && len(req.Steps) == 0 && len(paths) == 0 {
		return nil, badState("replaceSteps: true requires at least one step in steps[] or file path in paths[]", map[string]any{"replaceSteps": true})
	}
	if len(paths) > 0 && rc.Workspace.Path == "" {
		return nil, fmt.Errorf("cannot resolve paths[] without a workspace worktree path")
	}
	targetPR, implicitScopeErr, err := b.resolvePrCommitTarget(ctx, scope, rc, req)
	if err != nil {
		return nil, err
	}
	var repo *gitworktree.LocalGit
	if rc.Workspace.Path != "" {
		repo, _ = gitworktree.OpenLocalGit(ctx, rc.Workspace.Path)
	}
	metaByPath := map[string]prCommitPathMeta{}
	for k, bl := range rc.Saved.Baselines {
		for _, p := range bl.Paths {
			metaByPath[filepath.ToSlash(filepath.Clean(p))] = prCommitPathMeta{key: k, baseline: bl}
		}
	}
	files, baseFiles, stepETags := map[string][]byte{}, map[string][]byte{}, map[string]string{}
	touchedMap, fullScopeMap := map[string]*sappr.SapPrObjectRef{}, map[string]bool{}
	var diskPaths map[string]bool
	if len(paths) > 0 {
		if diskPaths, err = b.collectCommitPaths(ctx, rc, repo, targetPR, &req, paths, parsedSteps, metaByPath, files, baseFiles, stepETags, touchedMap, fullScopeMap); err != nil {
			return nil, err
		}
	}
	if len(parsedSteps) > 0 {
		extractStepsIntoCommit(ctx, parsedSteps, rc.Saved.Baselines, metaByPath, repo, files, baseFiles, stepETags, touchedMap, fullScopeMap, diskPaths)
	}
	if err := verifyCommitPathsCoveredBySteps(diskPaths, metaByPath, req.Steps); err != nil {
		return nil, err
	}
	if len(files) > 0 {
		req.Files = files
	}
	if len(baseFiles) > 0 {
		req.BaseFiles = baseFiles
	}
	if len(stepETags) > 0 {
		req.StepBaseETags = stepETags
	}
	for _, k := range slices.Sorted(maps.Keys(touchedMap)) {
		req.TouchedObjects = append(req.TouchedObjects, *touchedMap[k])
	}
	if boolFromMap(args, "dryRun") {
		touched := req.TouchedObjects
		if touched == nil {
			touched = []sappr.SapPrObjectRef{}
		}
		return map[string]any{"dryRun": true, "created": false, "fileCount": len(req.Files), "stepCount": len(req.Steps), "touchedObjects": touched}, nil
	}
	if implicitScopeErr != nil {
		return nil, implicitScopeErr
	}
	res, err := b.engine.PrepareAndCommitPR(ctx, req)
	if err != nil {
		return nil, err
	}
	return b.buildCompactCommitOutput(ctx, res, scope), nil
}

func (b *engineMCPBackend) resolvePrCommitTarget(ctx context.Context, scope *agentmcp.Scope, rc *ResolvedContext, req sappr.CommitRequest) (*sappr.SapPullRequest, error, error) {
	if strings.TrimSpace(req.PrID) != "" || req.PrNumber > 0 {
		resolved, err := b.engine.ResolvePRInScope(ctx, PRScopeRequest{
			Locator:    prLocatorInput{PrID: req.PrID, Number: req.PrNumber, ProfileID: rc.Saved.Profile.ID, WorkspaceID: rc.Workspace.ID},
			AgentScope: scope, BoundContext: rc, Mode: PRScopeWrite,
		})
		if err != nil {
			return nil, nil, err
		}
		if resolved.PR != nil && resolved.PR.State == sappr.StateClosed {
			return nil, nil, sappr.NewDomainError("PR_CLOSED_CREATE_NEW", fmt.Sprintf("SAP PR #%d is closed. Call sap_pr_commit with createNew: true to open a new SAP Pull Request.", resolved.PR.Number),
				map[string]any{"sourceCode": sappr.ErrCodeInvalidState, "prId": resolved.PR.ID, "prNumber": resolved.PR.Number, "state": resolved.PR.State})
		}
		return resolved.PR, nil, nil
	}
	if req.CreateNew || strings.TrimSpace(req.DependsOn) != "" || req.DependsOnNumber > 0 {
		return nil, nil, nil
	}
	openPRs, lErr := b.engine.prMgr.ListOpenByWorkspace(ctx, req.WorkspaceID)
	if lErr != nil {
		return nil, lErr, nil
	}
	if len(openPRs) == 1 {
		if resolved, rErr := b.engine.ResolvePRInScope(ctx, PRScopeRequest{PR: openPRs[0], AgentScope: scope, BoundContext: rc, Mode: PRScopeWrite}); rErr != nil {
			return nil, rErr, nil
		} else if resolved != nil {
			return resolved.PR, nil, nil
		}
	}
	return nil, nil, nil
}

func (b *engineMCPBackend) collectCommitPaths(
	ctx context.Context, rc *ResolvedContext, repo *gitworktree.LocalGit, targetPR *sappr.SapPullRequest,
	req *sappr.CommitRequest, paths []string, parsedSteps []validatedPrStep, metaByPath map[string]prCommitPathMeta,
	files, baseFiles map[string][]byte, stepETags map[string]string,
	touchedMap map[string]*sappr.SapPrObjectRef, fullScopeMap map[string]bool,
) (map[string]bool, error) {
	explicitCov, generated, diskPaths, seen := newPrStepCoverage(parsedSteps), map[string]bool{}, map[string]bool{}, map[string]bool{}
	var autoMain, autoPart []json.RawMessage
	addAuto := func(dst *[]json.RawMessage, step any, label string) error {
		raw, err := json.Marshal(step)
		if err != nil {
			return fmt.Errorf("marshal auto-generated %s: %w", label, err)
		}
		*dst = append(*dst, raw)
		return nil
	}
	for _, rel := range paths {
		clean := cleanRelativeCommitPath(rel)
		if clean == "" {
			return nil, fmt.Errorf("invalid relative path: %q", rel)
		}
		if seen[clean] {
			continue
		}
		seen[clean] = true
		read, rErr := gitworktree.ReadRelativeFile(ctx, rc.Workspace.Path, clean)
		if rErr != nil {
			if os.IsNotExist(rErr) {
				req.DeletedPaths = append(req.DeletedPaths, clean)
				continue
			}
			return nil, fmt.Errorf("read %s: %w", clean, rErr)
		}
		files[clean], diskPaths[clean] = read.Bytes, true
		if before := readGitBaselineBytes(ctx, repo, clean, metaByPath); len(before) > 0 {
			baseFiles[clean] = before
		}
		pm, hasPM := metaByPath[clean]
		if cp, isPart := gitworktree.ParseClassPartPath(clean); isPart {
			clsName, part := strings.ToUpper(cp.ClassName), strings.ToLower(strings.TrimSpace(cp.Part))
			objKey := sappr.CanonicalObjectKey("CLASS", clsName)
			covered := explicitCov.coversPart(clean, objKey, part)
			partETag := pm.baseline.PartEtag(part)
			if !covered && hasPM && partETag != "" {
				stepETags[clean] = partETag
				stepETags[objKey+":part:"+part] = partETag
			}
			addTouchedObjectRefWithMethods(touchedMap, fullScopeMap, "CLASS", clsName, clean, pm.baseline.PackageName, nil)
			if key := objKey + "|" + part; !covered && !generated[key] {
				if explicitCov.deletes(clean, objKey) {
					return nil, fmt.Errorf("cannot combine existing class part %q in paths[] with delete step for %s in steps[]", clean, objKey)
				}
				if !hasPM {
					return nil, fmt.Errorf("cannot auto-generate step for new class part %q without checkout baseline: use steps[] with sap_write_class_part, packageName/class creation, and expectedEtag: \"new\"", clean)
				}
				partArgs := map[string]any{"name": clsName, "part": part}
				setIfNonEmpty(partArgs, "expectedEtag", partETag)
				if err := addAuto(&autoPart, map[string]any{"tool": "sap_write_class_part", "args": partArgs, "path": clean}, fmt.Sprintf("class part step for %q", clean)); err != nil {
					return nil, err
				}
				generated[key] = true
			}
			continue
		}
		objType, objName := inferAbapObjectFromPath(clean, pm.key)
		objKey := sappr.CanonicalObjectKey(objType, objName)
		covered := explicitCov.coversFile(clean, objKey)
		if objType == "" || objName == "" {
			if !covered {
				return nil, fmt.Errorf("cannot auto-generate write step for %q: unable to infer SAP object type/name from path or checkout baseline; provide an explicit step in steps[]", clean)
			}
			continue
		}
		if !covered && hasPM && pm.baseline.Etag != "" {
			stepETags[objKey], stepETags[clean] = pm.baseline.Etag, pm.baseline.Etag
		}
		changedMethods := b.detectAutoChangedClassMethods(ctx, targetPR, objType, objKey, clean, pm, hasPM, req.ReplaceSteps, baseFiles[clean], read.Bytes)
		addTouchedObjectRefWithMethods(touchedMap, fullScopeMap, objType, objName, clean, pm.baseline.PackageName, changedMethods)
		if !covered && !generated[objKey] {
			if explicitCov.deletes(clean, objKey) {
				return nil, fmt.Errorf("cannot combine existing file %q in paths[] with delete step for %s in steps[]", clean, objKey)
			}
			if lower := strings.ToLower(filepath.Base(clean)); strings.HasSuffix(lower, ".xml") || strings.HasSuffix(lower, ".ddls.asddls") || strings.HasSuffix(lower, ".json") {
				return nil, fmt.Errorf("cannot auto-generate sap_write_source step for %q: use steps[] with the appropriate DDIC/object tool (e.g. sap_write_ddic)", clean)
			}
			if !hasPM {
				return nil, fmt.Errorf("cannot auto-generate step for new file %q without checkout baseline: use steps[] with packageName and expectedEtag: \"new\"", clean)
			}
			if len(changedMethods) > 0 {
				for _, m := range changedMethods {
					if err := addAuto(&autoMain, map[string]any{"operation": "sap_write_source", "objectType": objType, "objectName": objName, "method": m, "path": clean, "args": map[string]any{"type": objType, "name": objName, "method": m}}, fmt.Sprintf("method write step for %q (%s)", clean, m)); err != nil {
						return nil, err
					}
				}
			} else {
				stepObj := map[string]any{"operation": "sap_write_source", "objectType": objType, "objectName": objName, "path": clean}
				setIfNonEmpty(stepObj, "expectedEtag", pm.baseline.Etag)
				if err := addAuto(&autoMain, stepObj, fmt.Sprintf("write step for %q", clean)); err != nil {
					return nil, err
				}
			}
			generated[objKey] = true
		}
	}
	if len(autoMain) > 0 || len(autoPart) > 0 {
		insertIdx := len(req.Steps)
		if idx := slices.IndexFunc(parsedSteps, func(ps validatedPrStep) bool { return ps.tool == "sap_write_class_part" }); idx >= 0 {
			insertIdx = idx
		}
		merged := make([]json.RawMessage, 0, len(req.Steps)+len(autoMain)+len(autoPart))
		req.Steps = append(append(append(append(merged, req.Steps[:insertIdx]...), autoMain...), req.Steps[insertIdx:]...), autoPart...)
	}
	return diskPaths, nil
}

func (b *engineMCPBackend) detectAutoChangedClassMethods(ctx context.Context, targetPR *sappr.SapPullRequest, objType, objKey, clean string, pm prCommitPathMeta, hasPM, replaceSteps bool, beforeBytes, afterBytes []byte) []string {
	if objType != "CLASS" || !strings.HasSuffix(strings.ToLower(filepath.Base(clean)), ".clas.abap") || !hasPM || strings.EqualFold(strings.TrimSpace(pm.baseline.PackageName), "$TMP") || (!replaceSteps && prHasPriorFullClassSourceStep(targetPR, objKey)) {
		return nil
	}
	if targetPR != nil {
		if sha := targetPR.BaseBaseline[clean]; sha != "" {
			if prBase, err := b.engine.prMgr.ReadBlob(ctx, sha); err == nil && len(prBase) > 0 {
				beforeBytes = prBase
			}
		}
	}
	if len(beforeBytes) == 0 {
		return nil
	}
	methods, _ := abap.DetectChangedClassMethods(canonical.NormalizeLines(string(beforeBytes)), canonical.NormalizeLines(string(afterBytes)))
	return methods
}

func (b *engineMCPBackend) buildCompactCommitOutput(ctx context.Context, res *sappr.CommitResult, scope *agentmcp.Scope) map[string]any {
	wirePR := b.engine.toSapPullRequestRecordWithParent(ctx, res.PR)
	var wc sapPrCommitWire
	if res.Commit != nil {
		wc = toSapPrCommitWire(*res.Commit, len(res.PR.Commits))
	}
	compactPR := map[string]any{
		"id": wirePR.ID, "number": wirePR.Number, "repository": wirePR.Repository, "workspaceId": wirePR.WorkspaceID,
		"baseEnv": wirePR.BaseEnv, "profileId": wirePR.ProfileID, "dependsOnPrId": wirePR.DependsOnPrID,
		"title": wirePR.Title, "state": wirePR.State, "isDraft": wirePR.IsDraft, "headCommitOid": wirePR.HeadCommitOID,
		"commitCount": len(wirePR.Commits), "checkCount": len(wirePR.Checks), "commentCount": len(wirePR.Comments),
		"reviewThreadCount": len(wirePR.ReviewThreads), "additions": wirePR.Additions, "deletions": wirePR.Deletions,
		"changedFiles": wirePR.ChangedFiles, "createdAt": wirePR.CreatedAt, "updatedAt": wirePR.UpdatedAt,
	}
	for _, kv := range [][2]string{
		{"ownerThreadId", wirePR.OwnerThreadID}, {"branch", wirePR.Branch}, {"transport", wirePR.Transport},
		{"resolvedTransport", wirePR.ResolvedTransport}, {"reviewDecision", wirePR.ReviewDecision},
		{"mergedAt", wirePR.MergedAt}, {"closedAt", wirePR.ClosedAt},
	} {
		setIfNonEmpty(compactPR, kv[0], kv[1])
	}
	if wirePR.DependsOnNumber > 0 {
		compactPR["dependsOnNumber"] = wirePR.DependsOnNumber
	}
	compactCommit := map[string]any{"oid": wc.OID, "seq": wc.Seq, "title": wc.Title, "timestamp": wc.Timestamp, "additions": wc.Additions, "deletions": wc.Deletions, "changedFiles": wc.ChangedFiles}
	setIfNonEmpty(compactCommit, "contentHash", wc.ContentHash)
	setIfNonEmpty(compactCommit, "parentOid", wc.ParentOID)
	if wc.Author != nil {
		compactCommit["author"] = wc.Author
	}
	if len(wc.TouchedObjects) > 0 {
		compactCommit["touchedObjects"] = wc.TouchedObjects
	}
	if wc.ReplaceSteps {
		compactCommit["replaceSteps"] = true
	}
	out := map[string]any{
		"created": res.Created, "prId": res.PR.ID, "prNumber": res.PR.Number, "profileId": res.PR.ProfileID, "baseEnv": res.PR.BaseEnv,
		"sapUri":         fmt.Sprintf("sap://pr/%s/%d", url.PathEscape(res.PR.ProfileID), res.PR.Number),
		"linkedToThread": scope != nil && strings.TrimSpace(scope.ThreadID) != "" && strings.TrimSpace(res.PR.OwnerThreadID) == strings.TrimSpace(scope.ThreadID),
		"state":          wirePR.State, "isDraft": wirePR.IsDraft, "title": wirePR.Title, "additions": wirePR.Additions,
		"deletions": wirePR.Deletions, "changedFiles": wirePR.ChangedFiles, "commitCount": len(wirePR.Commits),
		"checkCount": len(wirePR.Checks), "commentCount": len(wirePR.Comments), "reviewThreadCount": len(wirePR.ReviewThreads),
		"pullRequest": compactPR, "commit": compactCommit,
	}
	setIfNonEmpty(out, "transport", cmp.Or(wirePR.ResolvedTransport, wirePR.Transport))
	return out
}

func inferAbapObjectFromPath(relPath, baselineKey string) (string, string) {
	if t, n, ok := strings.Cut(baselineKey, ":"); ok && strings.TrimSpace(t) != "" && strings.TrimSpace(n) != "" {
		return sappr.CanonicalObjectType(strings.TrimSpace(t)), strings.ToUpper(strings.TrimSpace(n))
	}
	base := strings.ToLower(filepath.Base(relPath))
	for _, s := range [][2]string{
		{".clas.abap", "CLASS"}, {".clas.locals_def.abap", "CLASS"}, {".clas.locals_imp.abap", "CLASS"},
		{".clas.macros.abap", "CLASS"}, {".clas.testclasses.abap", "CLASS"}, {".prog.abap", "REPORT"},
		{".incl.abap", "INCLUDE"}, {".intf.abap", "INTERFACE"}, {".fugr.abap", "FUNCTION_GROUP"},
		{".func.abap", "FUNCTION"}, {".ddls.asddls", "DDLS"}, {".tabl.xml", "TABLE"},
		{".msag.xml", "MSAG"}, {".msag.json", "MSAG"}, {".enho.xml", "ENHO"}, {".devc.json", "DEVC"},
	} {
		if strings.HasSuffix(base, s[0]) {
			return s[1], strings.ToUpper(strings.TrimSpace(strings.ReplaceAll(strings.TrimSuffix(base, s[0]), "#", "/")))
		}
	}
	if _, rest, ok := strings.Cut(base, ".fugr."); ok && strings.HasSuffix(base, ".abap") {
		if trimmed := strings.ToUpper(strings.TrimSpace(strings.ReplaceAll(strings.TrimSuffix(rest, ".abap"), "#", "/"))); trimmed != "" {
			return "FUNCTION", trimmed
		}
	}
	return "", ""
}

type prStepCoverage struct {
	written, deleted map[string]bool
}

func newPrStepCoverage(steps []validatedPrStep) *prStepCoverage {
	cov := &prStepCoverage{written: map[string]bool{}, deleted: map[string]bool{}}
	for _, ps := range steps {
		cov.addStep(ps.tool, ps.rawMap, ps.args)
	}
	return cov
}

func cleanRelativeCommitPath(raw string) string {
	if trimmed := strings.TrimSpace(raw); trimmed != "" {
		if clean := filepath.ToSlash(filepath.Clean(trimmed)); clean != "" && clean != "." && !strings.HasPrefix(clean, "..") && !filepath.IsAbs(clean) {
			return clean
		}
	}
	return ""
}

func (c *prStepCoverage) addStep(tool string, rawMap, stepArgs map[string]any) {
	ps := validatedPrStep{tool: strings.TrimSpace(tool), rawMap: rawMap, args: stepArgs}
	objType, objName, _, relPath, _, part := extractPrStepMetadata(ps)
	objKey, cleanPath := sappr.CanonicalObjectKey(objType, objName), cleanRelativeCommitPath(relPath)
	isPartPath := isClassPartFilePath(cleanPath)
	mark := func(m map[string]bool, condPath bool) {
		if objKey != "" {
			m["o:"+objKey] = true
		}
		if cleanPath != "" && condPath {
			m["p:"+cleanPath] = true
		}
	}
	switch ps.tool {
	case "sap_delete_object", "sap_delete_ddic":
		mark(c.deleted, true)
	case "sap_write_class_part":
		if objKey != "" && part != "" {
			c.written["cp:"+objKey+"|"+part] = true
		}
		if cleanPath != "" && isPartPath {
			c.written["pp:"+cleanPath] = true
		}
	case "sap_write_class_blocks":
		if objKey == "" {
			return
		}
		if len(extractMapRowsOrEmpty(stepArgs["sections"])) > 0 || len(extractMapRowsOrEmpty(stepArgs["methods"])) > 0 {
			mark(c.written, !isPartPath)
		}
		for _, pm := range extractMapRowsOrEmpty(stepArgs["parts"]) {
			if p := strings.ToLower(strings.TrimSpace(strFromMap(pm, "part"))); p != "" {
				c.written["cp:"+objKey+"|"+p] = true
			}
		}
	case "sap_write_source", "sap_write_ddic", "sap_patch_structure", "sap_create_package", "sap_create_function_group", "sap_create_function_module":
		mark(c.written, !isPartPath)
	}
}

func (c *prStepCoverage) coversPart(cleanPath, objKey, part string) bool {
	return (objKey != "" && part != "" && c.written["cp:"+objKey+"|"+part]) || (cleanPath != "" && c.written["pp:"+cleanPath])
}
func (c *prStepCoverage) coversFile(cleanPath, objKey string) bool {
	return (objKey != "" && c.written["o:"+objKey]) || (cleanPath != "" && c.written["p:"+cleanPath])
}
func (c *prStepCoverage) deletes(cleanPath, objKey string) bool {
	return (objKey != "" && c.deleted["o:"+objKey]) || (cleanPath != "" && c.deleted["p:"+cleanPath])
}

func verifyCommitPathsCoveredBySteps(diskPaths map[string]bool, metaByPath map[string]prCommitPathMeta, steps []json.RawMessage) error {
	if len(diskPaths) == 0 {
		return nil
	}
	cov := newPrStepCoverage(nil)
	for i, raw := range steps {
		var rawMap map[string]any
		if err := json.Unmarshal(raw, &rawMap); err != nil || rawMap == nil {
			return sappr.NewDomainError(sappr.ErrCodeMergeIncomplete, fmt.Sprintf("cannot create PR commit: step[%d] has invalid JSON payload", i), map[string]any{"stepIndex": i})
		}
		stepArgs, _ := rawMap["args"].(map[string]any)
		if stepArgs == nil {
			stepArgs, _ = rawMap["arguments"].(map[string]any)
		}
		cov.addStep(cmp.Or(strFromMap(rawMap, "tool"), strFromMap(rawMap, "operation")), rawMap, stepArgs)
	}
	var uncovered, uncoveredPaths []string
	for _, clean := range slices.Sorted(maps.Keys(diskPaths)) {
		if !diskPaths[clean] {
			continue
		}
		if cp, isPart := gitworktree.ParseClassPartPath(clean); isPart {
			objKey, part := sappr.CanonicalObjectKey("CLASS", strings.ToUpper(cp.ClassName)), strings.ToLower(strings.TrimSpace(cp.Part))
			if !cov.coversPart(clean, objKey, part) {
				uncovered, uncoveredPaths = append(uncovered, fmt.Sprintf("%s|%s (%s)", objKey, part, clean)), append(uncoveredPaths, clean)
			}
		} else if objKey := sappr.CanonicalObjectKey(inferAbapObjectFromPath(clean, metaByPath[clean].key)); !cov.coversFile(clean, objKey) {
			label := clean
			if objKey != "" {
				label = fmt.Sprintf("%s (%s)", objKey, clean)
			}
			uncovered, uncoveredPaths = append(uncovered, label), append(uncoveredPaths, clean)
		}
	}
	if len(uncovered) > 0 {
		return sappr.NewDomainError(sappr.ErrCodeMergeIncomplete, fmt.Sprintf("cannot create PR commit: %d file(s) from paths[] have no write step in steps[]: %s", len(uncovered), strings.Join(uncovered, ", ")), map[string]any{"uncoveredPaths": uncoveredPaths})
	}
	return nil
}

type validatedPrStep struct {
	tool         string
	rawMap, args map[string]any
}

func validateAndParsePrCommitSteps(ctx context.Context, worktreeRoot string, rawSteps []any, previewTransport string) ([]validatedPrStep, error) {
	out := make([]validatedPrStep, 0, len(rawSteps))
	for i, item := range rawSteps {
		stepMap, ok := item.(map[string]any)
		if !ok || stepMap == nil {
			return nil, fmt.Errorf("invalid steps[%d]: must be a JSON object", i)
		}
		stepTool := strings.TrimSpace(cmp.Or(strFromMap(stepMap, "tool"), strFromMap(stepMap, "operation")))
		if stepTool == "" {
			if rawName := strings.TrimSpace(strFromMap(stepMap, "name")); rawName != "" {
				return nil, fmt.Errorf("invalid steps[%d]: use \"tool\" (not \"name\") to specify the SAP operation (got name=%q)", i, rawName)
			}
			return nil, fmt.Errorf("invalid steps[%d]: missing required non-empty \"tool\" field", i)
		}
		if _, known := operations.Mutations[stepTool]; !known {
			return nil, fmt.Errorf("invalid steps[%d]: unknown SAP operation %q in \"tool\" field", i, stepTool)
		}
		var stepArgs map[string]any
		for _, k := range []string{"args", "arguments"} {
			if rawArgs, exists := stepMap[k]; exists {
				if m, ok := rawArgs.(map[string]any); ok && m != nil {
					stepArgs = m
					break
				}
				return nil, fmt.Errorf("invalid steps[%d]: %q must be a JSON object", i, k)
			}
		}
		if stepArgs == nil {
			return nil, fmt.Errorf("invalid steps[%d]: missing required \"args\" (or \"arguments\") object for %q", i, stepTool)
		}
		resolvedMap, resolvedArgs := cloneMapNonNil(stepMap), cloneMapNonNil(stepArgs)
		if rawSF, hasSF := stepMap["sourceFile"]; hasSF {
			sf, ok := rawSF.(string)
			if !ok || strings.TrimSpace(sf) == "" {
				return nil, fmt.Errorf("invalid steps[%d] (%s): \"sourceFile\" must be a non-empty worktree-relative path", i, stepTool)
			}
			if err := resolvePrStepSourceFile(ctx, worktreeRoot, i, stepTool, strings.TrimSpace(sf), resolvedArgs); err != nil {
				return nil, err
			}
		}
		resolvedMap["args"] = resolvedArgs
		delete(resolvedMap, "arguments")
		previewArgs := cloneMapNonNil(resolvedArgs)
		if previewTransport != "" && sap.ToolAcceptsProperty(stepTool, "transport") {
			if rawTR, hasTR := previewArgs["transport"]; !hasTR {
				if strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(previewArgs, "packageName"), strFromMap(previewArgs, "targetPackage")))) != "$TMP" {
					previewArgs["transport"] = previewTransport
				}
			} else if trStr, ok := rawTR.(string); ok {
				if trTrim := strings.TrimSpace(trStr); operations.IsNewTransportSentinel(trTrim) || trTrim == sappr.InheritParentTransport {
					previewArgs["transport"] = previewTransport
				}
			}
		}
		if err := sap.ValidateToolInput(stepTool, previewArgs); err != nil {
			return nil, fmt.Errorf("invalid steps[%d] (%s): %w", i, stepTool, err)
		}
		out = append(out, validatedPrStep{tool: stepTool, rawMap: resolvedMap, args: resolvedArgs})
	}
	return out, nil
}

func resolvePrStepSourceFile(ctx context.Context, worktreeRoot string, stepIndex int, stepTool, relPath string, stepArgs map[string]any) error {
	stepErr := func(format string, a ...any) error {
		return fmt.Errorf("invalid steps[%d] (%s): "+format, append([]any{stepIndex, stepTool}, a...)...)
	}
	acceptsSource, acceptsLines := sap.ToolAcceptsProperty(stepTool, "source"), sap.ToolAcceptsProperty(stepTool, "lines")
	if !acceptsSource && !acceptsLines {
		return stepErr("\"sourceFile\" is only supported for tools accepting \"source\" or \"lines\"")
	}
	if _, exists := stepArgs["source"]; acceptsSource && exists {
		return stepErr("cannot specify both \"sourceFile\" and \"args.source\"")
	}
	if _, exists := stepArgs["lines"]; acceptsLines && exists {
		return stepErr("cannot specify both \"sourceFile\" and \"args.lines\"")
	}
	if strings.TrimSpace(worktreeRoot) == "" {
		return stepErr("cannot resolve \"sourceFile\" without a workspace worktree path")
	}
	if !gitworktree.ValidRelativePath(relPath) {
		return stepErr("invalid worktree-relative \"sourceFile\" path %q", relPath)
	}
	first, _, _ := strings.Cut(relPath, "/")
	if lowerFirst := strings.ToLower(first); lowerFirst == ".git" {
		return stepErr("\"sourceFile\" cannot read from Git internals: %q", relPath)
	} else if !abap.IsSapAdeWorkPath(relPath) && slices.ContainsFunc(abap.DefaultHiddenWorktreePrefixes, func(p string) bool { return strings.HasPrefix(lowerFirst, p) }) {
		return stepErr("\"sourceFile\" cannot read from internal plugin directory: %q (use normal worktree paths or .sap-ade/work/...)", relPath)
	}
	read, err := gitworktree.ReadRelativeFile(ctx, worktreeRoot, relPath, gitworktree.ReadFileOptions{MaxBytes: gitworktree.DefaultMaxFileBytes})
	if err != nil {
		return stepErr("read sourceFile %q: %w", relPath, err)
	}
	text, err := gitworktree.Text(read.Bytes)
	if err != nil {
		return stepErr("sourceFile %q: %w", relPath, err)
	}
	text = strings.ReplaceAll(strings.ReplaceAll(strings.TrimPrefix(text, "\uFEFF"), "\r\n", "\n"), "\r", "\n")
	if text == "" {
		return stepErr("sourceFile %q is empty", relPath)
	}
	if acceptsSource {
		stepArgs["source"] = text
		return nil
	}
	lines := canonical.NormalizeLines(text)
	if len(lines) == 0 {
		return stepErr("sourceFile %q is empty", relPath)
	}
	stepArgs["lines"] = mapSlice(lines, func(l string) any { return l })
	return nil
}

func extractPrStepMetadata(ps validatedPrStep) (objType, objName, pkgName, relPath, expectedEtag, part string) {
	objType = cmp.Or(strFromMap(ps.args, "type"), strFromMap(ps.args, "objectType"), strFromMap(ps.rawMap, "objectType"), strFromMap(ps.rawMap, "type"))
	pkgName = cmp.Or(strFromMap(ps.args, "package"), strFromMap(ps.args, "packageName"), strFromMap(ps.args, "devclass"))
	objName = cmp.Or(strFromMap(ps.args, "name"), strFromMap(ps.args, "objectName"), strFromMap(ps.rawMap, "objectName"))
	relPath = cmp.Or(strFromMap(ps.args, "path"), strFromMap(ps.rawMap, "path"))
	expectedEtag = cmp.Or(strFromMap(ps.args, "expectedEtag"), strFromMap(ps.rawMap, "expectedEtag"))
	part = strings.ToLower(strings.TrimSpace(strFromMap(ps.args, "part")))
	switch ps.tool {
	case "sap_create_package":
		objType, objName = cmp.Or(objType, "DEVC"), cmp.Or(objName, pkgName)
	case "sap_write_class_blocks":
		objType = cmp.Or(objType, "CLASS")
	default:
		if lt := operations.LifecycleTarget(ps.tool, ps.args); lt != nil {
			objType, objName = cmp.Or(objType, strFromMap(lt, "type")), cmp.Or(objName, strFromMap(lt, "name"))
		}
	}
	if objType != "" {
		objType = sappr.CanonicalObjectType(objType)
	}
	return objType, strings.ToUpper(strings.TrimSpace(objName)), strings.ToUpper(strings.TrimSpace(pkgName)), relPath, expectedEtag, part
}

func resolveBaselinePathForStep(baselines map[string]BindingBaseline, objType, objName, part string) string {
	if len(baselines) == 0 || objType == "" || objName == "" {
		return ""
	}
	objKey := sappr.CanonicalObjectKey(objType, objName)
	bl, ok := baselines[objKey]
	if !ok {
		for k, v := range baselines {
			if strings.EqualFold(k, objKey) {
				bl, ok = v, true
				break
			}
		}
	}
	if !ok || len(bl.Paths) == 0 {
		return ""
	}
	for _, p := range bl.Paths {
		cp := filepath.ToSlash(filepath.Clean(strings.TrimSpace(p)))
		if (part != "" && strings.HasSuffix(strings.ToLower(cp), ".clas."+part+".abap")) || (part == "" && !isClassPartFilePath(cp)) {
			return cp
		}
	}
	if part != "" {
		return ""
	}
	return filepath.ToSlash(filepath.Clean(strings.TrimSpace(bl.Paths[0])))
}

func isClassPartFilePath(p string) bool { _, ok := gitworktree.ParseClassPartPath(p); return ok }

func synthesizeStepDiffPath(objType, objName, part string) string {
	if objType == "" || objName == "" {
		return ""
	}
	safeName := strings.ToLower(strings.ReplaceAll(objName, "/", "#"))
	if objType == "CLASS" && (part == "locals_def" || part == "locals_imp" || part == "testclasses") {
		return "src/" + safeName + ".clas." + part + ".abap"
	}
	if ext, ok := map[string]string{
		"CLASS": ".clas.abap", "INTERFACE": ".intf.abap", "PROGRAM": ".prog.abap", "FUNCTION_GROUP": ".fugr.abap",
		"FUNCTION_MODULE": ".func.abap", "DDLS": ".ddls.asddls", "TABLE": ".tabl.xml", "DEVC": ".devc.json", "PACKAGE": ".devc.json",
	}[objType]; ok {
		return "src/" + safeName + ext
	}
	return "src/" + safeName + "." + strings.ToLower(objType) + ".json"
}

func extractPrStepContent(ps validatedPrStep, objType, objName string) ([]byte, bool) {
	if src, ok := ps.args["source"].(string); ok {
		return []byte(strings.ReplaceAll(src, "\r\n", "\n")), true
	}
	if lines := stringSliceFromAny(ps.args["lines"]); lines != nil {
		return []byte(strings.Join(lines, "\n")), true
	}
	if objType == "" || objName == "" {
		return nil, false
	}
	switch ps.tool {
	case "sap_write_source", "sap_write_class_part", "sap_delete_ddic", "sap_delete_object",
		"sap_create_transport", "sap_create_transport_task", "sap_update_transport_description":
		return nil, false
	}
	if b, err := json.MarshalIndent(ps.args, "", "  "); err == nil {
		return append(b, '\n'), false
	}
	return nil, false
}

type prCommitPathMeta struct {
	key      string
	baseline BindingBaseline
}

func prHasPriorFullClassSourceStep(pr *sappr.SapPullRequest, objKey string) bool {
	if pr == nil || objKey == "" {
		return false
	}
	for _, c := range sappr.EffectivePRCommits(pr) {
		for _, raw := range c.Steps {
			opName, args := parseMergeStepRaw(sappr.MergeStep{Raw: raw})
			if opName != "" && opName != "sap_write_source" {
				continue
			}
			var top struct{ ObjectType, ObjectName, Type, Name, Method string }
			_ = json.Unmarshal(raw, &top)
			t := cmp.Or(strFromMap(args, "type"), strFromMap(args, "objectType"), top.ObjectType, top.Type)
			n := cmp.Or(strFromMap(args, "name"), strFromMap(args, "objectName"), top.ObjectName, top.Name)
			if sappr.CanonicalObjectKey(t, n) == objKey && strings.TrimSpace(strFromMap(args, "method")) == "" && strings.TrimSpace(top.Method) == "" {
				return true
			}
		}
	}
	return false
}

func extractStepsIntoCommit(
	ctx context.Context, parsedSteps []validatedPrStep, baselines map[string]BindingBaseline,
	metaByPath map[string]prCommitPathMeta, repo *gitworktree.LocalGit,
	files, baseFiles map[string][]byte, stepETags map[string]string,
	touchedMap map[string]*sappr.SapPrObjectRef, fullScopeMap, diskPaths map[string]bool,
) {
	stepHasSource := map[string]bool{}
	for _, ps := range parsedSteps {
		objType, objName, pkgName, relPath, expectedEtag, part := extractPrStepMetadata(ps)
		diffPath := cmp.Or(cleanRelativeCommitPath(relPath), resolveBaselinePathForStep(baselines, objType, objName, part), synthesizeStepDiffPath(objType, objName, part))
		if objType != "" && objName != "" {
			objKey := sappr.CanonicalObjectKey(objType, objName)
			effectivePkg := cmp.Or(pkgName, strings.ToUpper(strings.TrimSpace(baselines[objKey].PackageName)))
			stepMethod := strings.ToUpper(strings.TrimSpace(strFromMap(ps.args, "method")))
			isMethodWrite := ps.tool == "sap_write_source" && objType == "CLASS" && stepMethod != "" && strings.TrimSpace(strFromMap(ps.args, "section")) == ""
			if !isMethodWrite && expectedEtag != "" && !strings.EqualFold(expectedEtag, "new") {
				if ps.tool != "sap_write_class_part" && stepETags[objKey] == "" {
					stepETags[objKey] = expectedEtag
				}
				if diffPath != "" && stepETags[diffPath] == "" {
					stepETags[diffPath] = expectedEtag
				}
			}
			var methods []string
			if isMethodWrite && !strings.EqualFold(effectivePkg, "$TMP") {
				methods = []string{stepMethod}
			}
			addTouchedObjectRefWithMethods(touchedMap, fullScopeMap, objType, objName, diffPath, effectivePkg, methods)
		}
		if diffPath == "" || diskPaths[diffPath] {
			continue
		}
		contentBytes, isSource := extractPrStepContent(ps, objType, objName)
		if len(contentBytes) == 0 || (len(files[diffPath]) > 0 && !isSource && stepHasSource[diffPath]) {
			continue
		}
		files[diffPath] = contentBytes
		if isSource {
			stepHasSource[diffPath] = true
		}
		if !strings.EqualFold(expectedEtag, "new") && len(baseFiles[diffPath]) == 0 {
			if before := readGitBaselineBytes(ctx, repo, diffPath, metaByPath); len(before) > 0 {
				baseFiles[diffPath] = before
			}
		}
	}
}

func addTouchedObjectRefWithMethods(touchedMap map[string]*sappr.SapPrObjectRef, fullScopeMap map[string]bool, objType, objName, path, pkgName string, methods []string) {
	if objType == "" || objName == "" {
		return
	}
	objKey, normMethods := sappr.CanonicalObjectKey(objType, objName), normalizeMethodSlice(methods)
	to, exists := touchedMap[objKey]
	if !exists {
		var paths []string
		if path != "" {
			paths = []string{path}
		}
		if len(normMethods) == 0 {
			fullScopeMap[objKey] = true
		}
		touchedMap[objKey] = &sappr.SapPrObjectRef{ObjectType: objType, ObjectName: objName, Methods: normMethods, Paths: paths, Package: strings.ToUpper(strings.TrimSpace(pkgName))}
		return
	}
	if path != "" && !slices.Contains(to.Paths, path) {
		to.Paths = append(to.Paths, path)
	}
	to.Package = cmp.Or(to.Package, strings.ToUpper(strings.TrimSpace(pkgName)))
	if len(normMethods) == 0 || fullScopeMap[objKey] {
		fullScopeMap[objKey], to.Methods = true, nil
		return
	}
	to.Methods = normalizeMethodSlice(append(to.Methods, normMethods...))
}

func (b *engineMCPBackend) toolPrStatus(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	rc, err := b.loadPrAgentContext(ctx, scope, false)
	if err != nil {
		return nil, err
	}
	if b.engine.prMgr == nil {
		return nil, errors.New("SAP PR subsystem is not initialized")
	}
	if prID, prNum := strFromMap(args, "prId"), intFromAny(args["prNumber"]); prID != "" || prNum > 0 {
		resolved, err := b.engine.ResolvePRInScope(ctx, PRScopeRequest{
			Locator:    prLocatorInput{PrID: prID, Number: prNum, ProfileID: rc.Saved.Profile.ID, WorkspaceID: rc.Workspace.ID},
			AgentScope: scope, BoundContext: rc, Mode: PRScopeRead,
		})
		if err != nil {
			return nil, err
		}
		stack, membership, _ := b.engine.prMgr.ComputeStack(ctx, resolved.PR.ID)
		nextAction, statusErrors := b.buildPrStatusSummary(ctx, rc, resolved.PR)
		return map[string]any{"pullRequest": b.engine.toSapPullRequestRecordWithParent(ctx, resolved.PR), "stack": stack, "membership": membership, "count": 1, "nextAction": nextAction, "errors": statusErrors}, nil
	}
	filter := sappr.ListFilter{WorkspaceID: rc.Workspace.ID, ProfileID: rc.Saved.Profile.ID}
	switch sf := strings.ToLower(strings.TrimSpace(strFromMap(args, "state"))); sf {
	case "", "open":
		filter.ActiveOnly = true
	case "all":
	default:
		filter.State = sappr.PrState(sf)
	}
	prs, err := b.engine.prMgr.List(ctx, filter)
	if err != nil {
		return nil, err
	}
	threadID := ""
	if scope != nil {
		threadID = strings.TrimSpace(scope.ThreadID)
	}
	matchedPRs, out := make([]*sappr.SapPullRequest, 0, len(prs)), make([]sapPullRequestRecordWire, 0, len(prs))
	for _, pr := range prs {
		if pr != nil && prMatchesAgentScope(pr, rc.Workspace.ID, rc.Saved.Profile.ID, threadID) {
			matchedPRs, out = append(matchedPRs, pr), append(out, b.engine.toSapPullRequestRecordWithParent(ctx, pr))
		}
	}
	res := map[string]any{"openPrs": out, "pullRequests": out, "count": len(out)}
	var nextAction string
	var statusErrors []map[string]any
	switch len(matchedPRs) {
	case 0:
		nextAction, statusErrors = b.buildPrStatusSummary(ctx, rc, nil)
		res["pullRequest"] = nil
	case 1:
		nextAction, statusErrors = b.buildPrStatusSummary(ctx, rc, matchedPRs[0])
		res["pullRequest"] = out[0]
	default:
		_, statusErrors = b.buildPrStatusSummary(ctx, rc, nil)
		nextAction = "Pass prNumber or prId to select a specific SAP PR."
	}
	res["nextAction"], res["errors"] = nextAction, statusErrors
	if b.engine.settingsMgr != nil {
		if loaded, sErr := b.engine.settingsMgr.Load(ctx); sErr == nil && loaded != nil {
			res["prWritingStyle"] = loaded.PrWritingStyle
		}
	}
	return res, nil
}

func (b *engineMCPBackend) resolveBoundContourEnv(ctx context.Context, rc *ResolvedContext) policy.Environment {
	if rc == nil {
		return ""
	}
	if rc.Profile != nil {
		return rc.Profile.PrimaryEnv()
	}
	if b.engine.settingsMgr != nil && strings.TrimSpace(rc.Saved.Profile.ID) != "" {
		if cfg, err := b.engine.settingsMgr.Load(ctx); err == nil && cfg != nil {
			if prof, ok := cfg.Profiles[strings.TrimSpace(rc.Saved.Profile.ID)]; ok {
				return normalizeLandscapeProfile(prof).PrimaryEnv()
			}
		}
	}
	return ""
}

func (b *engineMCPBackend) buildPrStatusSummary(ctx context.Context, rc *ResolvedContext, pr *sappr.SapPullRequest) (string, []map[string]any) {
	statusErrors, seenErrMsg := []map[string]any{}, map[string]struct{}{}
	addErr := func(code, sourceCode, message, action string) {
		msg := strings.TrimSpace(message)
		if msg == "" {
			return
		}
		if _, dup := seenErrMsg[code+"|"+msg]; dup {
			return
		}
		seenErrMsg[code+"|"+msg] = struct{}{}
		entry := map[string]any{"code": code, "message": msg}
		setIfNonEmpty(entry, "sourceCode", sourceCode)
		setIfNonEmpty(entry, "action", action)
		statusErrors = append(statusErrors, entry)
	}
	const selectDevAction = "Select a DEV profile before submitting SAP changes."
	const recoverAction = "Ask the developer to inspect the stopped merge and reconcile or resume it in the native SAP PR panel."
	ro, isReadOnlyEnv := map[policy.Environment][2]string{
		policy.EnvTEST: {ErrCodeTestReadOnly, msgTestReadOnly}, policy.EnvPRD: {ErrCodePrdReadOnly, msgPrdReadOnly},
		policy.EnvDevData: {policy.CodeLandscapeWriteForbidden, "В DEV_DATA разрешено только чтение. Выберите DEV для записи."},
	}[b.resolveBoundContourEnv(ctx, rc)]
	if isReadOnlyEnv {
		addErr(ro[0], policy.CodeLandscapeWriteForbidden, ro[1], selectDevAction)
	}
	hasBlockingCheck, hasOpenThreads := false, false
	if pr != nil {
		if pr.State == sappr.StateClosed {
			addErr("PR_CLOSED_CREATE_NEW", "", fmt.Sprintf("SAP PR #%d is closed.", pr.Number), "Call sap_pr_commit with createNew: true to open a new SAP Pull Request.")
		}
		for _, ch := range pr.Checks {
			if st := strings.ToLower(strings.TrimSpace(ch.Status)); !ch.Blocking || (st != "failure" && st != "action_required" && st != "action-required") {
				continue
			}
			hasBlockingCheck = true
			code, sourceCode := cmp.Or(strings.TrimSpace(ch.Reason), "PR_CHECK_FAILED"), ""
			if strings.Contains(strings.ToLower(strings.TrimSpace(ch.Kind)), "atc") {
				sourceCode, code = strings.TrimSpace(ch.Reason), "ATC_BLOCKS_MERGE"
			}
			addErr(code, sourceCode, cmp.Or(strings.TrimSpace(ch.Summary), "A required SAP PR check failed."), "Inspect the failed check and commit the fix to this SAP PR.")
		}
		hasOpenThreads = slices.ContainsFunc(pr.ReviewThreads, func(th sappr.SapPrReviewThread) bool { return !th.Resolved })
		if pr.State == sappr.StateNeedsAttention {
			if pr.LastMergeJob != nil {
				addErr(cmp.Or(strings.TrimSpace(pr.LastMergeJob.ErrorCode), "PR_JOB_FAILED"), "", pr.LastMergeJob.ErrorMessage, recoverAction)
			}
			if block := sappr.ActiveRecoveryBlock(pr); block != nil {
				addErr(cmp.Or(strings.TrimSpace(block.ErrorCode), string(block.Reason), "PR_NEEDS_ATTENTION"), "", block.Summary, recoverAction)
			}
			if b.engine.jobRunner != nil && rc != nil {
				if jobList, err := b.engine.jobRunner.List(ctx, jobs.ListFilter{WorkspaceID: rc.Workspace.ID, PrID: pr.ID}); err == nil {
					for _, j := range jobList {
						if j.State == jobs.StateFailed {
							addErr(cmp.Or(strings.TrimSpace(j.ErrorCode), "PR_JOB_FAILED"), "", j.ErrorMessage, recoverAction)
						}
					}
				}
			}
		}
	}
	switch {
	case pr == nil && isReadOnlyEnv:
		return selectDevAction, statusErrors
	case pr == nil:
		return "Use sap_pr_commit to open an SAP PR when changes are ready.", statusErrors
	case pr.State == sappr.StateClosed:
		return "This SAP PR is closed. Call sap_pr_commit with createNew: true to open a new SAP Pull Request.", statusErrors
	case pr.State == sappr.StateMerged:
		return "The SAP PR has merged.", statusErrors
	case pr.State == sappr.StateMerging || pr.State == sappr.StateReconciling:
		return "Wait for the running SAP job to finish.", statusErrors
	case pr.State == sappr.StateNeedsAttention || pr.State == sappr.StateCheckpointPending:
		return recoverAction, statusErrors
	case isReadOnlyEnv:
		return selectDevAction, statusErrors
	case hasBlockingCheck:
		return "Inspect the failed check and commit the fix to this SAP PR.", statusErrors
	case hasOpenThreads:
		return fmt.Sprintf("Reply to open review thread(s) and commit fixes to PR #%d.", pr.Number), statusErrors
	case pr.IsDraft:
		return "Add changes with sap_pr_commit or mark the draft ready for review when ready.", statusErrors
	default:
		return "Ask the developer to review and merge in the native SAP PR panel.", statusErrors
	}
}

func (b *engineMCPBackend) toolPrUpdate(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	rc, err := b.loadPrAgentContext(ctx, scope, false)
	if err != nil {
		return nil, err
	}
	if b.engine.prMgr == nil {
		return nil, errors.New("SAP PR subsystem is not initialized")
	}
	resolved, err := b.engine.ResolvePRInScope(ctx, PRScopeRequest{
		Locator:    prLocatorInput{PrID: strFromMap(args, "prId"), Number: intFromAny(args["prNumber"]), ProfileID: rc.Saved.Profile.ID, WorkspaceID: rc.Workspace.ID},
		AgentScope: scope, BoundContext: rc, Mode: PRScopeWrite,
	})
	if err != nil {
		return nil, err
	}
	pr := resolved.PR
	hasMeta := slices.ContainsFunc([]string{"title", "body", "isDraft", "transport", "transportDescription", "dependsOn", "dependsOnNumber"}, func(k string) bool { _, ok := args[k]; return ok })
	buildResp := func(updated *sappr.SapPullRequest, closed bool) map[string]any {
		rec := b.engine.toSapPullRequestRecordWithParent(ctx, updated)
		return map[string]any{"prId": updated.ID, "prNumber": updated.Number, "state": rec.State, "isDraft": rec.IsDraft, "closed": closed, "sapUri": fmt.Sprintf("sap://pr/%s/%d", url.PathEscape(updated.ProfileID), updated.Number), "pullRequest": rec}
	}
	state, reason := strings.ToLower(strings.TrimSpace(strFromMap(args, "state"))), strings.TrimSpace(strFromMap(args, "reason"))
	if state != "" {
		if state != string(sappr.StateClosed) {
			return nil, sappr.NewDomainError(sappr.ErrCodeInvalidState, fmt.Sprintf("unsupported state %q for sap_pr_update: only \"closed\" is permitted (human developers merge PRs in the native UI)", state), map[string]any{"prId": pr.ID, "state": state})
		}
		if hasMeta {
			return nil, sappr.NewDomainError(sappr.ErrCodeInvalidState, "cannot combine state=\"closed\" with metadata update fields in sap_pr_update", map[string]any{"prId": pr.ID, "state": state})
		}
		updated, err := b.engine.closePRWithReason(ctx, pr.ID, sappr.SapPrActor{Kind: "agent", ID: "agent", Name: "Агент"}, reason, true)
		if err != nil {
			return nil, err
		}
		return buildResp(updated, true), nil
	}
	if reason != "" {
		return nil, sappr.NewDomainError(sappr.ErrCodeInvalidState, "reason is only allowed when closing a SAP PR with state=\"closed\"", map[string]any{"prId": pr.ID})
	}
	if !hasMeta {
		return nil, sappr.NewDomainError(sappr.ErrCodeInvalidState, "specify at least one field to update (title, body, isDraft, dependsOn, dependsOnNumber, transport, transportDescription) or state=\"closed\"", map[string]any{"prId": pr.ID})
	}
	var patch sappr.UpdatePatch
	setOptStr := func(key string, dst **string, allowNull bool) {
		if raw, ok := args[key]; ok {
			if raw == nil && allowNull {
				empty := ""
				*dst = &empty
			} else if v, ok := raw.(string); ok {
				*dst = &v
			}
		}
	}
	setOptStr("title", &patch.Title, false)
	setOptStr("body", &patch.Body, false)
	setOptStr("transport", &patch.RequestedTransport, true)
	setOptStr("transportDescription", &patch.TransportDescription, false)
	setOptStr("dependsOn", &patch.DependsOn, true)
	if v, ok := args["isDraft"].(bool); ok {
		patch.IsDraft = &v
	}
	if rawDepNum := args["dependsOnNumber"]; rawDepNum != nil {
		num := intFromAny(rawDepNum)
		patch.DependsOnNumber = &num
	}
	updated, err := b.engine.prMgr.Update(ctx, pr.ID, patch)
	if err != nil {
		return nil, err
	}
	b.engine.emitPrChanged(updated)
	if (patch.DependsOn != nil || patch.DependsOnNumber != nil || patch.RequestedTransport != nil) && b.engine.jobRunner != nil {
		if _, checkErr := b.engine.StartPrChecks(resolved.Ctx, updated.ID, nil); checkErr != nil && !errors.Is(checkErr, context.Canceled) {
			return nil, checkErr
		}
	}
	return buildResp(updated, false), nil
}

func (b *engineMCPBackend) enrichTaskContextWithSapPr(ctx context.Context, wsID string, snap map[string]any) {
	if snap == nil {
		return
	}
	if b.engine.prMgr != nil && strings.TrimSpace(wsID) != "" {
		if openPRs, err := b.engine.prMgr.ListOpenByWorkspace(ctx, wsID); err == nil {
			wirePRs, stacks, seenRoots := make([]sapPullRequestRecordWire, 0, len(openPRs)), []*sappr.PullRequestStack{}, map[string]bool{}
			for _, pr := range openPRs {
				if pr == nil {
					continue
				}
				wirePRs = append(wirePRs, toSapPullRequestRecord(pr))
				if st, mem, sErr := b.engine.prMgr.ComputeStack(ctx, pr.ID); sErr == nil && st != nil && mem != nil && !seenRoots[mem.RootPrID] {
					seenRoots[mem.RootPrID], stacks = true, append(stacks, st)
				}
			}
			snap["openPrs"] = wirePRs
			if len(stacks) > 0 {
				snap["prStacks"] = stacks
			}
		}
	}
	if b.engine.settingsMgr != nil {
		if loaded, err := b.engine.settingsMgr.Load(ctx); err == nil && loaded != nil {
			snap["prWritingStyle"] = loaded.PrWritingStyle
		}
	}
}
