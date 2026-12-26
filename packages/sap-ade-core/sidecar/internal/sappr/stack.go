package sappr

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
)

const MaxStackDepth = 10

func ValidateDependency(prs map[string]*SapPullRequest, childID, childProfile, parentID string) error {
	pID, cID := strings.TrimSpace(parentID), strings.TrimSpace(childID)
	if pID == "" {
		return nil
	}
	if cID != "" && cID == pID {
		return NewDomainError(ErrCodeDependencyCycle, "pull request cannot depend on itself", map[string]any{"prId": cID})
	}
	parent := prs[pID]
	if parent == nil {
		return NewDomainError(ErrCodeParentNotFound, fmt.Sprintf("parent pull request %q not found", pID), map[string]any{"parentPrId": pID})
	}
	if cp := strings.TrimSpace(childProfile); cp != "" && parent.ProfileID != cp {
		return NewDomainError(ErrCodeCrossProfileDependency, fmt.Sprintf("parent PR#%d belongs to profile %q, expected %q", parent.Number, parent.ProfileID, childProfile), map[string]any{"parentPrId": parent.ID, "parentProfileId": parent.ProfileID, "childProfileId": childProfile})
	}
	if parent.State == StateClosed {
		return NewDomainError(ErrCodeParentClosed, fmt.Sprintf("parent PR#%d is closed and cannot be depended on", parent.Number), map[string]any{"parentPrId": parent.ID, "parentPrNumber": parent.Number})
	}
	vis, anc := map[string]bool{}, 0
	if cID != "" {
		vis[cID] = true
	}
	for cur := parent; cur != nil; cur = prs[cur.DependsOn] {
		if vis[cur.ID] {
			return NewDomainError(ErrCodeDependencyCycle, "dependency cycle detected in PR stack", map[string]any{"prId": cID, "parentPrId": pID, "cycleAt": cur.ID})
		}
		vis[cur.ID], anc = true, anc+1
		if cur.DependsOn == "" {
			break
		}
	}
	desc := 0
	if cID != "" {
		children := map[string][]string{}
		for _, pr := range prs {
			if pr != nil && pr.DependsOn != "" {
				children[pr.DependsOn] = append(children[pr.DependsOn], pr.ID)
			}
		}
		type nd struct {
			id string
			d  int
		}
		seen, q := map[string]bool{cID: true}, []nd{{cID, 0}}
		for len(q) > 0 {
			cur := q[0]
			q, desc = q[1:], max(desc, cur.d)
			for _, cid := range children[cur.id] {
				if !seen[cid] {
					seen[cid], q = true, append(q, nd{cid, cur.d + 1})
				}
			}
		}
	}
	if anc+1+desc > MaxStackDepth {
		return NewDomainError(ErrCodeDependencyCycle, fmt.Sprintf("PR stack depth exceeds maximum limit of %d", MaxStackDepth), map[string]any{"maxDepth": MaxStackDepth, "prId": cID})
	}
	return nil
}

func AreRelatedInStack(prs map[string]*SapPullRequest, prA, prB string) bool {
	a, b := strings.TrimSpace(prA), strings.TrimSpace(prB)
	return a != "" && b != "" && (a == b || isAncestor(prs, a, b) || isAncestor(prs, b, a))
}
func isAncestor(prs map[string]*SapPullRequest, ancID, startID string) bool {
	vis := map[string]bool{}
	for cur := prs[startID]; cur != nil && cur.DependsOn != ""; cur = prs[cur.DependsOn] {
		if vis[cur.ID] {
			return false
		}
		if vis[cur.ID] = true; cur.DependsOn == ancID {
			return true
		}
	}
	return false
}

func ComputeStackFromMap(prs map[string]*SapPullRequest, prID string) (*PullRequestStack, *PullRequestStackMembership, error) {
	target := prs[strings.TrimSpace(prID)]
	if target == nil {
		return nil, nil, NewDomainError(ErrCodeNotFound, fmt.Sprintf("pull request %q not found", prID), map[string]any{"prId": prID})
	}
	var ancs []*SapPullRequest
	vis := map[string]bool{}
	for cur := target; cur != nil; cur = prs[cur.DependsOn] {
		if vis[cur.ID] {
			return nil, nil, NewDomainError(ErrCodeDependencyCycle, "dependency cycle detected in PR stack", map[string]any{"prId": prID})
		}
		vis[cur.ID], ancs = true, append(ancs, cur)
		if cur.DependsOn == "" {
			break
		}
	}
	slices.Reverse(ancs)
	root, targetDepth := ancs[0], len(ancs)-1
	byParent := map[string][]*SapPullRequest{}
	for _, pr := range prs {
		if pr != nil && pr.DependsOn != "" {
			byParent[pr.DependsOn] = append(byParent[pr.DependsOn], pr)
		}
	}
	for _, list := range byParent {
		slices.SortFunc(list, func(a, b *SapPullRequest) int {
			return cmp.Or(cmp.Compare(a.Number, b.Number), cmp.Compare(a.ID, b.ID))
		})
	}
	layers := make([]StackLayer, len(ancs))
	for d, pr := range ancs {
		layers[d] = StackLayer{pr.ID, pr.Number, pr.Title, pr.State, d, pr.DependsOn, pr.ID == target.ID}
	}
	type qi struct {
		pr *SapPullRequest
		d  int
	}
	q, seen := []qi{{target, targetDepth}}, map[string]bool{target.ID: true}
	for len(q) > 0 {
		it := q[0]
		q = q[1:]
		for _, ch := range byParent[it.pr.ID] {
			if !seen[ch.ID] {
				seen[ch.ID], layers, q = true, append(layers, StackLayer{ch.ID, ch.Number, ch.Title, ch.State, it.d + 1, ch.DependsOn, false}), append(q, qi{ch, it.d + 1})
			}
		}
	}
	childIDs := make([]string, len(byParent[target.ID]))
	for i, c := range byParent[target.ID] {
		childIDs[i] = c.ID
	}
	var parentPR *SapPullRequest
	if target.DependsOn != "" {
		parentPR = prs[target.DependsOn]
	}
	mem := &PullRequestStackMembership{PrID: target.ID, RootPrID: root.ID, Depth: targetDepth, TotalInChain: len(layers), ParentPrID: target.DependsOn, ChildPrIDs: childIDs, BlockedByParent: IsMergeBlockedByStack(target, parentPR) != nil}
	if parentPR != nil {
		mem.ParentPrNumber, mem.ParentState = parentPR.Number, parentPR.State
	}
	return &PullRequestStack{firstNonEmpty(root.BaseEnv, BaseEnvDEV), layers}, mem, nil
}

func IsMergeBlockedByStack(pr, parent *SapPullRequest) error {
	if pr == nil || strings.TrimSpace(pr.DependsOn) == "" {
		return nil
	} else if parent == nil {
		return NewDomainError(ErrCodeParentNotFound, fmt.Sprintf("parent pull request %q not found", pr.DependsOn), map[string]any{"parentPrId": pr.DependsOn})
	} else if parent.State == StateClosed {
		return NewDomainError(ErrCodeParentClosed, fmt.Sprintf("parent PR#%d was closed; reparent or close this PR before merging", parent.Number), map[string]any{"parentPrId": parent.ID, "parentPrNumber": parent.Number})
	} else if parent.State != StateMerged {
		return NewDomainError(ErrCodeParentNotMerged, fmt.Sprintf("parent PR#%d must be merged before PR#%d can be merged", parent.Number, pr.Number), map[string]any{"parentPrId": parent.ID, "parentPrNumber": parent.Number, "parentState": parent.State})
	}
	return nil
}

func EvaluateStackDependencyCheck(pr, parent *SapPullRequest, now string) SapPrCheck {
	c := SapPrCheck{Kind: CheckKindStackDependency, UpdatedAt: now}
	if pr != nil {
		c.CommitOID = pr.HeadCommitOID
	}
	if pr == nil || strings.TrimSpace(pr.DependsOn) == "" {
		c.Status, c.Summary = CheckStatusSuccess, "No stack dependency"
		return c
	}
	if parent == nil {
		c.Status, c.Reason, c.Summary, c.Blocking, c.Details = CheckStatusFailure, "parent_not_found", fmt.Sprintf("Parent PR %s not found", pr.DependsOn), true, map[string]any{"parentPrId": pr.DependsOn}
		return c
	}
	c.Details = map[string]any{"parentPrId": parent.ID, "parentPrNumber": parent.Number, "parentState": parent.State}
	switch parent.State {
	case StateMerged:
		c.Status, c.Reason, c.Summary = CheckStatusSuccess, "parent_merged", fmt.Sprintf("Parent PR#%d is merged", parent.Number)
	case StateClosed:
		c.Status, c.Reason, c.Summary, c.Blocking = CheckStatusFailure, "parent_closed", fmt.Sprintf("Parent PR#%d was closed", parent.Number), true
	default:
		c.Status, c.Reason, c.Summary, c.Blocking = CheckStatusPending, "parent_not_merged", fmt.Sprintf("Waiting for parent PR#%d (%s) to merge", parent.Number, parent.State), true
	}
	return c
}
