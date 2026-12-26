package gitworktree

import (
	"cmp"
	"context"
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/store"
)

const (
	maxCollisionSiblings        = 20
	collisionSiblingConcurrency = 4
)

var radarRemotePathRe = regexp.MustCompile(`^[\\/]{2}`)

type (
	CollisionItem struct {
		ObjectType         string   `json:"objectType"`
		ObjectName         string   `json:"objectName"`
		Methods            []string `json:"methods,omitempty"`
		SiblingWorkspaceID string   `json:"siblingWorkspaceId"`
		SiblingName        string   `json:"siblingName"`
		SiblingBranch      string   `json:"siblingBranch,omitempty"`
		Paths              []string `json:"paths"`
	}
	CollisionResult struct {
		Collisions       []CollisionItem `json:"collisions"`
		ScannedWorktrees int             `json:"scannedWorktrees"`
	}
	CollisionInput struct {
		Workspace WorkspaceRef
		Saved     *WorkspaceBinding
	}
	CollisionOptions struct {
		ListWorkspaces         func(ctx context.Context) ([]WorkspaceRef, error)
		Storage                store.KVStore
		PublicationCheckpoints func(ctx context.Context, ws WorkspaceRef, saved *WorkspaceBinding) (map[string]PublicationCheckpoint, error)
		LocalCache             *LocalCache
		Force                  bool
		Config                 *Config
	}
	editedTargetEntry struct {
		objType, name                string
		paths, methods               []string
		methodsKnown, declared, part bool
	}
)

func analyzeClassChange(ctx context.Context, repo *LocalGit, relPath string, bl *PathBaseline, pubMain []string) ([]string, bool, bool) {
	disk, err := repo.Disk(ctx, relPath)
	diskTxt, terr := Text(disk)
	if err != nil || disk == nil || terr != nil {
		return nil, false, false
	}
	before := pubMain
	if before == nil {
		if bl == nil || bl.SHA == "" {
			return nil, false, false
		}
		b, err := repo.Blob(ctx, bl.SHA, relPath)
		txt, terr := Text(b)
		if err != nil || b == nil || terr != nil {
			return nil, false, false
		}
		before = canonical.NormalizeLines(txt)
	}
	loc, e1 := abap.ClassMethods(canonical.NormalizeLines(diskTxt))
	gitM, e2 := abap.ClassMethods(before)
	if e1 != nil || e2 != nil {
		return nil, false, false
	}
	seen, methods := map[string]bool{}, []string(nil)
	for _, m := range []map[string][]string{loc.Methods, gitM.Methods} {
		for k := range m {
			if !seen[k] {
				seen[k] = true
				if lm, ok := loc.Methods[k]; !ok || !slices.Equal(lm, gitM.Methods[k]) {
					methods = append(methods, k)
				}
			}
		}
	}
	sort.Strings(methods)
	return methods, !slices.Equal(loc.Outside, gitM.Outside), true
}

func computeEditedTargets(ctx context.Context, ws WorkspaceRef, saved *WorkspaceBinding, opts CollisionOptions, cfg *Config) (map[string]*editedTargetEntry, error) {
	load := func(c context.Context) (any, error) {
		return runChecked(func() (any, error) {
			repo, byPath := must(OpenLocalGit(c, ws.Path, OpenGitOptions{Isolated: true, NoLazyFetch: true})), BaselinesByPath(baselinesOf(saved))
			var status map[string]string
			var pubs map[string]*pubMeta
			abortIf(runParallel(
				func() (e error) { status, e = changedPaths(c, repo, byPath, nil, nil); return },
				func() error {
					if opts.PublicationCheckpoints != nil {
						if cps, err := opts.PublicationCheckpoints(c, ws, saved); err == nil && len(cps) > 0 {
							pubs, _ = readPubMeta(c, repo, cps, byPath, cfg)
						}
					}
					return nil
				},
			))
			targets := map[string]*editedTargetEntry{}
			for _, p := range slices.Sorted(maps.Keys(status)) {
				abortIf(c.Err())
				pm, parsed := pubs[p], parseAbapFilename(p)
				if (pm != nil && pm.matches && !pm.Pending && !pm.Ambiguous) || parsed == nil || !ValidPath(p) || IsInternalSapAdePath(p) || !strings.HasSuffix(strings.ToLower(p), ".abap") {
					continue
				}
				link, objType := byPath[p], parsed.objType
				if objType == "PROG" {
					objType = map[bool]string{true: "INCLUDE", false: "REPORT"}[link != nil && strings.HasPrefix(link.Key, "INCLUDE:")]
				}
				key := objType + ":" + parsed.name
				if link != nil && link.Key != key {
					continue
				}
				e := targets[key]
				if e == nil {
					e = &editedTargetEntry{objType: objType, name: parsed.name}
					targets[key] = e
				}
				e.paths, e.part = append(e.paths, p), e.part || parsed.part != ""
				if parsed.objType == "CLASS" && parsed.part == "" && !e.methodsKnown && e.methods == nil {
					var pubMain []string
					if pm != nil {
						pubMain = pm.before
					}
					if m, decl, ok := analyzeClassChange(c, repo, p, link, pubMain); ok {
						e.methods, e.methodsKnown, e.declared = m, true, e.declared || decl
					}
				}
			}
			for _, e := range targets {
				if e.part {
					e.methods, e.methodsKnown = nil, false
				}
			}
			return targets, nil
		})
	}
	if opts.LocalCache == nil {
		v, err := load(ctx)
		if err != nil {
			return nil, err
		}
		return v.(map[string]*editedTargetEntry), nil
	}
	var prof, bl any
	var tracked []string
	if saved != nil {
		prof, bl, tracked = saved.Profile, saved.Baselines, slices.Sorted(maps.Keys(BaselinesByPath(saved.Baselines)))
	}
	dg, _ := Digest([]any{prof, bl})
	v, err := opts.LocalCache.GetOrLoad(ctx, "editedTargets", ws.ID, dg, CacheLoadOptions{Stamp: opts.LocalCache.WorktreeStamp(ws.Path, dg, tracked), Force: opts.Force}, load)
	if err != nil {
		return nil, err
	}
	return v.(map[string]*editedTargetEntry), nil
}

func WorktreeExistsOnDisk(path string) bool {
	trimmed := strings.TrimSpace(path)
	if info, err := os.Stat(trimmed); trimmed == "" || err != nil || !info.IsDir() {
		return false
	}
	if gi, err := os.Stat(filepath.Join(trimmed, ".git")); err == nil && !gi.IsDir() {
		raw, err := os.ReadFile(filepath.Join(trimmed, ".git"))
		if err != nil {
			return false
		}
		if m := gitDirLineRe.FindSubmatch(raw); m != nil {
			gInfo, err := os.Stat(resolveRelativePath(trimmed, string(m[1])))
			return err == nil && gInfo.IsDir()
		}
	}
	return true
}
func isLocalWorktree(ws WorkspaceRef) bool {
	return ws.Path != "" && !radarRemotePathRe.MatchString(ws.Path) && canonical.IsLocal(ws.HostID, ws.Path)
}

func ScanCollisions(ctx context.Context, input CollisionInput, opts CollisionOptions) (*CollisionResult, error) {
	empty, cur, saved := &CollisionResult{Collisions: []CollisionItem{}}, input.Workspace, input.Saved
	if !isLocalWorktree(cur) || saved == nil || saved.Profile == nil || opts.ListWorkspaces == nil || opts.Storage == nil {
		return empty, nil
	}
	alive := func(ws WorkspaceRef) bool {
		if WorktreeExistsOnDisk(ws.Path) {
			return true
		}
		if opts.LocalCache != nil {
			opts.LocalCache.Invalidate(ws.ID, ws.Path)
		}
		return false
	}
	cfg := effectiveConfig(opts.Config)
	if !alive(cur) {
		return empty, nil
	}
	current, err := computeEditedTargets(ctx, cur, saved, opts, cfg)
	if err != nil || len(current) == 0 {
		return empty, ctx.Err()
	}
	workspaces, err := opts.ListWorkspaces(ctx)
	if err != nil {
		return empty, ctx.Err()
	}
	curDest, curDestErr := canonical.DestinationDigest(saved.Profile.System, saved.Profile.Client, saved.Profile.BaseURL)
	type sibEntry struct {
		ws      WorkspaceRef
		saved   *WorkspaceBinding
		targets map[string]*editedTargetEntry
	}
	var siblings []sibEntry
	for _, ws := range workspaces {
		if ws.ID == "" || ws.ID == cur.ID || ws.Kind != "worktree" || !isLocalWorktree(ws) || !alive(ws) {
			continue
		}
		raw, found, err := opts.Storage.Get(ctx, canonical.StorageKey(ws.ID))
		if err != nil && ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var b WorkspaceBinding
		if err != nil || !found || len(raw) == 0 || json.Unmarshal(raw, &b) != nil || b.Detached || b.Profile == nil || curDestErr != nil {
			continue
		}
		if d, derr := canonical.DestinationDigest(b.Profile.System, b.Profile.Client, b.Profile.BaseURL); derr == nil && d == curDest {
			siblings = append(siblings, sibEntry{ws: ws, saved: &b})
			if len(siblings) >= maxCollisionSiblings {
				break
			}
		}
	}
	if len(siblings) == 0 {
		return empty, nil
	}
	sem, wg := make(chan struct{}, collisionSiblingConcurrency), sync.WaitGroup{}
	for i := range siblings {
		wg.Add(1)
		sem <- struct{}{}
		go func(s *sibEntry) {
			defer func() { <-sem; wg.Done() }()
			if ctx.Err() == nil {
				s.targets, _ = computeEditedTargets(ctx, s.ws, s.saved, opts, cfg)
			}
		}(&siblings[i])
	}
	wg.Wait()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	collisions := []CollisionItem{}
	for key, mine := range current {
		objType, objName, _ := strings.Cut(key, ":")
		for _, sib := range siblings {
			theirs, ok := sib.targets[key]
			if !ok {
				continue
			}
			var methods []string
			if mine.methodsKnown && theirs.methodsKnown {
				for _, m := range mine.methods {
					if slices.Contains(theirs.methods, m) {
						methods = append(methods, m)
					}
				}
				if len(methods) == 0 && !(mine.declared || theirs.declared) {
					continue
				}
			}
			collisions = append(collisions, CollisionItem{objType, objName, methods, sib.ws.ID, cmp.Or(sib.ws.Name, sib.ws.DisplayName, filepath.Base(sib.ws.Path)), sib.ws.Branch, uniqueStrings(slices.Concat(mine.paths, theirs.paths))})
		}
	}
	sort.Slice(collisions, func(i, j int) bool {
		return cmp.Or(cmp.Compare(collisions[i].ObjectName, collisions[j].ObjectName), cmp.Compare(collisions[i].SiblingName, collisions[j].SiblingName)) < 0
	})
	return &CollisionResult{collisions, len(siblings)}, nil
}
