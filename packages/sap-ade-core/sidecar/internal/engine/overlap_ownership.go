package engine

import (
	"cmp"
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/gitworktree"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
)

const (
	OverlapSeverityWarning = "warning"
	OverlapSeverityError   = "error"
)

type OverlapCollisionItem struct {
	ObjectType         string   `json:"objectType"`
	ObjectName         string   `json:"objectName"`
	ObjectKey          string   `json:"objectKey"`
	Methods            []string `json:"methods,omitempty"`
	SiblingWorkspaceID string   `json:"siblingWorkspaceId"`
	SiblingName        string   `json:"siblingName"`
	SiblingBranch      string   `json:"siblingBranch,omitempty"`
	Paths              []string `json:"paths"`
	Severity           string   `json:"severity"`
	OwnerThreadID      string   `json:"ownerThreadId,omitempty"`
	OwnerWorkspaceID   string   `json:"ownerWorkspaceId,omitempty"`
	OwnerWorktreePath  string   `json:"ownerWorktreePath,omitempty"`
	OwnerBatchID       string   `json:"ownerBatchId,omitempty"`
	OwnerDisplayRef    string   `json:"ownerDisplayRef,omitempty"`
	OwnerBranch        string   `json:"ownerBranch,omitempty"`
	OwnerName          string   `json:"ownerName,omitempty"`
}

type OverlapCollisionResult struct {
	Collisions       []OverlapCollisionItem `json:"collisions"`
	ScannedWorktrees int                    `json:"scannedWorktrees"`
}

type OverlapOwnershipChangedEvent struct {
	Transition        string   `json:"transition"`
	Severity          string   `json:"severity"`
	Reason            string   `json:"reason"`
	WorkspaceID       string   `json:"workspaceId"`
	TargetThreadID    string   `json:"targetThreadId,omitempty"`
	ObjectKey         string   `json:"objectKey"`
	ObjectType        string   `json:"objectType"`
	ObjectName        string   `json:"objectName"`
	Methods           []string `json:"methods,omitempty"`
	OwnerWorkspaceID  string   `json:"ownerWorkspaceId,omitempty"`
	OwnerThreadID     string   `json:"ownerThreadId,omitempty"`
	OwnerWorktreePath string   `json:"ownerWorktreePath,omitempty"`
	OwnerBatchID      string   `json:"ownerBatchId,omitempty"`
	OwnerDisplayRef   string   `json:"ownerDisplayRef,omitempty"`
	OwnerBranch       string   `json:"ownerBranch,omitempty"`
	OwnerName         string   `json:"ownerName,omitempty"`
	AgentSignal       string   `json:"agentSignal"`
}

type resolvedOverlapClaim struct {
	ObjectKey, ObjectType, ObjectName, WorkspaceID, ThreadID, WorktreePath, BatchID, DisplayRef, Branch, Name string
	Methods                                                                                                   []string
	CreatedTime                                                                                               time.Time
	HasCreatedAt                                                                                              bool
}

func (e *Engine) rememberWorkspaceThread(workspaceID, threadID string) {
	wsID, thID := strings.TrimSpace(workspaceID), strings.TrimSpace(threadID)
	if wsID == "" || thID == "" {
		return
	}
	e.threadMu.Lock()
	if e.workspaceThreadIDs == nil {
		e.workspaceThreadIDs = map[string]string{}
	}
	e.workspaceThreadIDs[wsID] = thID
	e.threadMu.Unlock()
}
func (e *Engine) workspaceThreadID(workspaceID string) string {
	wsID := strings.TrimSpace(workspaceID)
	if wsID == "" {
		return ""
	}
	e.threadMu.RLock()
	defer e.threadMu.RUnlock()
	return e.workspaceThreadIDs[wsID]
}
func (e *Engine) forgetWorkspaceThread(workspaceID string) {
	if wsID := strings.TrimSpace(workspaceID); wsID != "" {
		e.threadMu.Lock()
		delete(e.workspaceThreadIDs, wsID)
		e.threadMu.Unlock()
	}
}
func workspaceDisplayName(ws protocol.WorkspaceRef) string {
	if s := strings.TrimSpace(ws.Name); s != "" {
		return s
	}
	if s := strings.TrimSpace(ws.Path); s != "" {
		return filepath.Base(filepath.Clean(s))
	}
	return strings.TrimSpace(ws.ID)
}
func normalizeMethodSlice(methods []string) []string {
	out := uniqueStrings(methods, true, true)
	sort.Strings(out)
	return out
}
func claimsOverlapMethods(collisionMethods, claimMethods []string) bool {
	if len(collisionMethods) == 0 || len(claimMethods) == 0 {
		return true
	}
	return slices.ContainsFunc(collisionMethods, func(cm string) bool {
		up := strings.ToUpper(strings.TrimSpace(cm))
		return slices.ContainsFunc(claimMethods, func(m string) bool { return strings.EqualFold(strings.TrimSpace(m), up) })
	})
}
func parseClaimTime(raw string) (time.Time, bool) {
	if s := strings.TrimSpace(raw); s != "" {
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
			if ts, err := time.Parse(layout, s); err == nil {
				return ts, true
			}
		}
	}
	return time.Time{}, false
}
func compareResolvedClaims(a, b resolvedOverlapClaim) int {
	if a.HasCreatedAt != b.HasCreatedAt {
		if a.HasCreatedAt {
			return -1
		}
		return 1
	}
	if a.HasCreatedAt && !a.CreatedTime.Equal(b.CreatedTime) {
		if a.CreatedTime.Before(b.CreatedTime) {
			return -1
		}
		return 1
	}
	return cmp.Or(cmp.Compare(a.BatchID, b.BatchID), cmp.Compare(a.WorkspaceID, b.WorkspaceID))
}

func (e *Engine) collectWorkspaceActiveClaims(ctx context.Context, ws protocol.WorkspaceRef) []resolvedOverlapClaim {
	pubStore := e.publicationStore()
	if pubStore == nil {
		return nil
	}
	prClaims, err := pubStore.ListActiveObjectClaims(ctx, ws.ID)
	if err != nil || len(prClaims) == 0 {
		return nil
	}
	wsName, thID := workspaceDisplayName(ws), e.workspaceThreadID(ws.ID)
	out := make([]resolvedOverlapClaim, 0, len(prClaims))
	for _, pc := range prClaims {
		canonType, objName := sappr.CanonicalObjectType(pc.ObjectType), strings.ToUpper(strings.TrimSpace(pc.ObjectName))
		if canonType == "" || objName == "" {
			continue
		}
		ts, hasTS := parseClaimTime(pc.CreatedAt)
		out = append(out, resolvedOverlapClaim{
			ObjectKey: canonType + ":" + objName, ObjectType: canonType, ObjectName: objName, Methods: normalizeMethodSlice(pc.Methods),
			WorkspaceID: ws.ID, ThreadID: thID, WorktreePath: ws.Path, BatchID: strings.TrimSpace(pc.PrID),
			DisplayRef: strings.TrimSpace(pc.DisplayRef), Branch: strings.TrimSpace(ws.Branch), Name: wsName, CreatedTime: ts, HasCreatedAt: hasTS,
		})
	}
	return out
}

func (e *Engine) collectRouteActiveClaims(ctx context.Context, route canonical.Route, allWorkspaces []protocol.WorkspaceRef) map[string][]resolvedOverlapClaim {
	byObj := map[string][]resolvedOverlapClaim{}
	for _, ws := range allWorkspaces {
		if strings.TrimSpace(ws.ID) == "" || strings.TrimSpace(ws.Path) == "" || !gitworktree.WorktreeExistsOnDisk(ws.Path) {
			continue
		}
		if saved, err := e.loadBinding(ctx, ws.ID); err == nil && saved != nil && !saved.Detached && strings.TrimSpace(saved.Profile.ID) != "" && sameRoute(route, routeOfBinding(saved.Profile)) {
			for _, c := range e.collectWorkspaceActiveClaims(ctx, ws) {
				byObj[c.ObjectKey] = append(byObj[c.ObjectKey], c)
			}
		}
	}
	for k := range byObj {
		sort.Slice(byObj[k], func(i, j int) bool { return compareResolvedClaims(byObj[k][i], byObj[k][j]) < 0 })
	}
	return byObj
}

func (e *Engine) scanRawCollisions(ctx context.Context, rc *ResolvedContext, prefetched []protocol.WorkspaceRef) (*gitworktree.CollisionResult, error) {
	if rc == nil {
		return &gitworktree.CollisionResult{Collisions: []gitworktree.CollisionItem{}}, nil
	}
	binding := rc.toGitBinding()
	return gitworktree.ScanCollisions(ctx, gitworktree.CollisionInput{
		Workspace: gitworktree.WorkspaceRef{ID: rc.Workspace.ID, Kind: "worktree", Path: rc.Workspace.Path, HostID: "local", Name: rc.Workspace.Name, Branch: rc.Workspace.Branch},
		Saved:     &binding,
	}, gitworktree.CollisionOptions{
		ListWorkspaces: func(lctx context.Context) ([]gitworktree.WorkspaceRef, error) {
			src := prefetched
			if src == nil && e.workspace != nil {
				res, err := e.workspace.ListWorkspaces(lctx)
				if err != nil {
					return nil, err
				}
				src = res.Workspaces
			}
			out := make([]gitworktree.WorkspaceRef, 0, len(src))
			for _, w := range src {
				if gitworktree.WorktreeExistsOnDisk(w.Path) {
					out = append(out, gitworktree.WorkspaceRef{ID: w.ID, Kind: "worktree", Path: w.Path, HostID: defaultHostID(w.HostId), Name: w.Name, Branch: w.Branch})
				}
			}
			return out, nil
		},
		Storage: e.kv, LocalCache: e.localCache, Config: e.gitWorktreeConfig(),
	})
}

func (e *Engine) applyOverlapOwnership(ctx context.Context, rc *ResolvedContext, raw *gitworktree.CollisionResult) *OverlapCollisionResult {
	res := &OverlapCollisionResult{Collisions: []OverlapCollisionItem{}}
	if raw != nil {
		res.ScannedWorktrees = raw.ScannedWorktrees
	}
	if rc == nil {
		return res
	}
	var allWS []protocol.WorkspaceRef
	if e.workspace != nil {
		if list, err := e.workspace.ListWorkspaces(ctx); err == nil {
			allWS = list.Workspaces
		}
	}
	claimsByObj := e.collectRouteActiveClaims(ctx, routeOfBinding(rc.Saved.Profile), allWS)
	if raw != nil {
		for _, item := range raw.Collisions {
			canonType, objName := sappr.CanonicalObjectType(item.ObjectType), strings.ToUpper(strings.TrimSpace(item.ObjectName))
			objKey := canonType + ":" + objName
			if canonType == "" || objName == "" {
				objKey = strings.ToUpper(strings.TrimSpace(item.ObjectType)) + ":" + objName
			}
			out := OverlapCollisionItem{
				ObjectType: item.ObjectType, ObjectName: item.ObjectName, ObjectKey: objKey, Methods: normalizeMethodSlice(item.Methods),
				SiblingWorkspaceID: item.SiblingWorkspaceID, SiblingName: item.SiblingName, SiblingBranch: item.SiblingBranch,
				Paths: item.Paths, Severity: OverlapSeverityWarning,
			}
			for i := range claimsByObj[objKey] {
				if claimsOverlapMethods(out.Methods, claimsByObj[objKey][i].Methods) {
					w := &claimsByObj[objKey][i]
					if w.WorkspaceID != rc.Workspace.ID {
						out.Severity, out.OwnerThreadID, out.OwnerWorkspaceID, out.OwnerWorktreePath = OverlapSeverityError, w.ThreadID, w.WorkspaceID, w.WorktreePath
						out.OwnerBatchID, out.OwnerDisplayRef, out.OwnerBranch, out.OwnerName = w.BatchID, w.DisplayRef, w.Branch, w.Name
					}
					break
				}
			}
			res.Collisions = append(res.Collisions, out)
		}
	}
	if pubStore := e.publicationStore(); pubStore != nil {
		if overlaps, err := pubStore.DetectIntraWorktreeOverlaps(ctx, rc.Workspace.ID); err == nil {
			wsID, wsName, wsBranch, thID := rc.Workspace.ID, workspaceDisplayName(rc.Workspace), strings.TrimSpace(rc.Workspace.Branch), e.workspaceThreadID(rc.Workspace.ID)
			for _, ov := range overlaps {
				objKey := sappr.CanonicalObjectKey(ov.ObjectType, ov.ObjectName)
				if objKey == "" {
					continue
				}
				var ownerBatchID, ownerDisplayRef string
				if ov.PrA != nil {
					ownerBatchID, ownerDisplayRef = ov.PrA.ID, fmt.Sprintf("PR#%d", ov.PrA.Number)
				}
				res.Collisions = append(res.Collisions, OverlapCollisionItem{
					ObjectType: sappr.CanonicalObjectType(ov.ObjectType), ObjectName: strings.ToUpper(strings.TrimSpace(ov.ObjectName)),
					ObjectKey: objKey, Methods: normalizeMethodSlice(ov.Methods),
					SiblingWorkspaceID: wsID, SiblingName: wsName, SiblingBranch: wsBranch, Paths: ov.Paths,
					Severity: OverlapSeverityWarning, OwnerThreadID: thID, OwnerWorkspaceID: wsID,
					OwnerWorktreePath: rc.Workspace.Path, OwnerBatchID: ownerBatchID, OwnerDisplayRef: ownerDisplayRef,
					OwnerBranch: wsBranch, OwnerName: wsName,
				})
			}
		}
	}
	return res
}

func (e *Engine) cleanupMissingWorktree(_ context.Context, workspaceID, workspacePath string) {
	wsID := strings.TrimSpace(workspaceID)
	if wsID == "" {
		return
	}
	if e.localCache != nil {
		e.localCache.Invalidate(wsID, workspacePath)
	}
	e.forgetWorkspaceThread(wsID)
}
