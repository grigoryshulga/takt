package gitworktree

import (
	"cmp"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
)

const localChangesPageSize = 20

var (
	abapClassPartRe = regexp.MustCompile(`(?i)^([a-z0-9_#]+)\.clas\.(locals_def|locals_imp|macros|testclasses)\.abap$`)
	abapMainRe      = regexp.MustCompile(`(?i)^([a-z0-9_#]+)\.(clas|intf|prog)\.abap$`)
	abapFuncRe      = regexp.MustCompile(`(?i)^[a-z0-9_#]+\.fugr\.([a-z0-9_#]+)\.abap$`)
	localDiffSides  = map[string][2]string{
		"base": {"Git-база SAP", "Диск"}, "working": {"HEAD", "Диск"},
		"published": {"Последняя загрузка SAP", "Диск"}, "staged": {"HEAD", "Индекс"}, "unstaged": {"Индекс", "Диск"},
	}
)

type (
	WorkspaceBinding struct {
		Profile    *canonical.Route    `json:"profile,omitempty"`
		Detached   bool                `json:"detached,omitempty"`
		ForkCommit string              `json:"forkCommit,omitempty"`
		Baselines  map[string]Baseline `json:"baselines,omitempty"`
	}
	WorkspaceRef struct {
		ID          string `json:"id"`
		Kind        string `json:"kind,omitempty"`
		Path        string `json:"path"`
		HostID      string `json:"hostId,omitempty"`
		Name        string `json:"name,omitempty"`
		DisplayName string `json:"displayName,omitempty"`
		Branch      string `json:"branch,omitempty"`
	}
	PublicationCheckpoint struct {
		Object    string `json:"object"`
		Kind      string `json:"kind"`
		Hash      string `json:"hash"`
		Active    bool   `json:"active"`
		Pending   bool   `json:"pending"`
		Ambiguous bool   `json:"ambiguous"`
	}
	CollectChangesOptions struct {
		Checkpoints     map[string]PublicationCheckpoint
		MethodSnapshot  func(context.Context, PublicationCheckpoint) (any, error)
		Cache           *LocalCache
		CacheKey, Stamp string
		Force           bool
	}
	ObjectGitChange struct {
		State string `json:"state"`
		Kind  string `json:"kind"`
	}
	ObjectGitChangesResult struct {
		Objects          map[string]ObjectGitChange `json:"objects"`
		UncommittedCount int                        `json:"uncommittedCount"`
		NewFileCount     *int                       `json:"newFileCount,omitempty"`
	}
	LocalChangeEntry struct {
		Path            string `json:"path"`
		Object          string `json:"object,omitempty"`
		BaseTransport   string `json:"baseTransport,omitempty"`
		BaseSHA         string `json:"baseSha,omitempty"`
		SourceUpload    bool   `json:"sourceUpload"`
		Publication     string `json:"publication,omitempty"`
		SapDraft        *bool  `json:"sapDraft,omitempty"`
		CanPrepare      bool   `json:"canPrepare"`
		Label           string `json:"label"`
		Side            string `json:"side"`
		Status          string `json:"status"`
		Added           *int   `json:"added"`
		Deleted         *int   `json:"deleted"`
		RecoverableDiff bool   `json:"recoverableDiff,omitempty"`
		Staged          bool   `json:"staged"`
		Unstaged        bool   `json:"unstaged"`
	}
	LocalChangePageSlice struct {
		Files    []LocalChangeEntry `json:"files"`
		Offset   int                `json:"offset"`
		PageSize int                `json:"pageSize"`
		Total    int                `json:"total"`
	}
	ListLocalChangesOptions struct {
		Offset, OtherOffset, CommittedOffset *int
		IncludeOther, IncludeCommitted       bool
		FilterObject                         string
		SelectionAll                         bool
		SelectedPaths                        []string
		NamespaceProfile                     *abap.NamespaceProfile
		Collect                              *CollectChangesOptions
	}
	LocalChangesResult struct {
		LocalChangePageSlice
		Other            *LocalChangePageSlice `json:"other,omitempty"`
		Committed        *LocalChangePageSlice `json:"committed,omitempty"`
		Candidates       []LocalChangeEntry    `json:"candidates"`
		HasUncommitted   bool                  `json:"hasUncommitted"`
		UncommittedCount int                   `json:"uncommittedCount"`
	}
	parsedAbapFile struct{ objType, name, part string }
	pubMeta        struct {
		PublicationCheckpoint
		disk            []byte
		current, before []string
		matches         bool
	}
	objChangeRec struct {
		before, head, after, conflicted bool
		dirty                           [][2]string
		committed                       []string
	}
	worktreeSnap struct {
		objects     map[string]*objChangeRec
		flagsByPath map[string]string
		byPath      map[string]*PathBaseline
		paths       map[string]string
		pubs        map[string]*pubMeta
		uncommitted int
		repo        *LocalGit
	}
)

func baselinesOf(saved *WorkspaceBinding) map[string]Baseline {
	if saved != nil {
		return saved.Baselines
	}
	return nil
}
func isPublished(pub *pubMeta, flags string) bool {
	return pub != nil && pub.matches && !pub.Pending && !IsConflict(flags)
}
func parseAbapFilename(relPath string) *parsedAbapFile {
	base := filepath.Base(filepath.FromSlash(relPath))
	if m := abapClassPartRe.FindStringSubmatch(base); m != nil {
		return &parsedAbapFile{"CLASS", decodeAbapName(m[1]), strings.ToLower(m[2])}
	}
	if m := abapFuncRe.FindStringSubmatch(base); m != nil {
		return &parsedAbapFile{"FUNCTION", decodeAbapName(m[1]), ""}
	}
	if m := abapMainRe.FindStringSubmatch(base); m != nil {
		return &parsedAbapFile{map[string]string{"clas": "CLASS", "intf": "INTERFACE", "prog": "PROG"}[strings.ToLower(m[2])], decodeAbapName(m[1]), ""}
	}
	return nil
}
func inferredObjects(p string) []string {
	parsed := parseAbapFilename(p)
	if parsed == nil {
		return nil
	}
	if parsed.objType == "PROG" {
		return []string{"REPORT:" + parsed.name, "INCLUDE:" + parsed.name}
	}
	return []string{parsed.objType + ":" + parsed.name}
}
func SourceFileTarget(relPath, key string) *Target {
	if m := abap.SourceObject.FindStringSubmatch(key); m != nil {
		t, n, base := m[1], m[2], strings.ToLower(filepath.Base(filepath.FromSlash(relPath)))
		if (t == "FUNCTION" && strings.HasSuffix(base, ".fugr."+abap.AbapFileName(n)+".abap")) ||
			(t != "FUNCTION" && base == abap.AbapFileName(n)+"."+cmp.Or(map[string]string{"INTERFACE": "intf", "CLASS": "clas"}[t], "prog")+".abap") {
			return &Target{t, n}
		}
	}
	return nil
}
func publicationLines(data []byte) []string {
	if s, err := Text(data); data != nil && err == nil {
		return canonical.NormalizeLines(s)
	}
	return nil
}
func snapshotLines(raw json.RawMessage) []string {
	var arr []string
	if json.Unmarshal(raw, &arr) == nil && arr != nil {
		return arr
	}
	var obj struct {
		Main []string `json:"main"`
	}
	if json.Unmarshal(raw, &obj) == nil && obj.Main != nil {
		return obj.Main
	}
	return nil
}
func readPubMeta(ctx context.Context, repo *LocalGit, cps map[string]PublicationCheckpoint, baselines map[string]*PathBaseline, cfg *Config) (map[string]*pubMeta, error) {
	return runChecked(func() (map[string]*pubMeta, error) {
		store, out := PublicationSnapshots(repo, cfg), map[string]*pubMeta{}
		for p, cp := range cps {
			abortIf(ctx.Err())
			if bl := baselines[p]; !((bl != nil && bl.Key == cp.Object) || (bl == nil && cp.Object != "" && slices.Contains(inferredObjects(p), cp.Object))) {
				continue
			}
			disk, err := repo.Disk(ctx, p)
			if err != nil {
				abortIf(ctx.Err())
				continue
			}
			cur := publicationLines(disk)
			pm := &pubMeta{PublicationCheckpoint: cp, disk: disk, current: cur}
			if !cp.Ambiguous {
				if raw, _ := store.Read(ctx, cp.Hash); len(raw) > 0 {
					pm.before = snapshotLines(raw)
				} else if cur != nil && cp.Kind != "method" {
					if d, err := Digest(cur); err == nil && d == cp.Hash {
						_, _ = store.Save(ctx, cur)
						pm.before = cur
					}
				}
				if dc, e2 := Digest(cur); cur != nil && e2 == nil {
					if db, e1 := Digest(pm.before); pm.before != nil && e1 == nil {
						pm.matches = db == dc
					} else if pm.before == nil && cp.Kind == "source" {
						pm.matches = dc == cp.Hash
					}
				}
			}
			out[p] = pm
		}
		return out, nil
	})
}

func collectWorktreeSnap(ctx context.Context, workspacePath, workspaceID string, saved *WorkspaceBinding, opts *CollectChangesOptions, cfg *Config) (*worktreeSnap, error) {
	compute := func(c context.Context) (any, error) {
		return runChecked(func() (any, error) {
			repo, baselines, forkCommit := must(OpenLocalGit(c, workspacePath)), baselinesOf(saved), ""
			if saved != nil {
				forkCommit = saved.ForkCommit
			}
			byPath := BaselinesByPath(baselines)
			var flagsByPath map[string]string
			var listed *GitResult
			var branchBase string
			abortIf(runParallel(
				func() (e error) { flagsByPath, e = WorktreeStatus(c, repo); return },
				func() (e error) {
					listed, e = repo.Git(c, []string{"ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ":(icase)*.abap"})
					return
				},
				func() (e error) { branchBase, e = BranchCreation(c, repo, forkCommit); return },
			))
			currentPaths, allPaths := map[string]bool{}, map[string]struct{}{}
			for _, p := range splitNull(listed.Stdout) {
				if !IsInternalSapAdePath(p) {
					currentPaths[p], allPaths[p] = true, struct{}{}
				}
			}
			branchChanges := must(committedChanges(c, repo, branchBase, []string{":(icase)*.abap"}))
			branchChanges.CompleteForAbap = true
			for p := range byPath {
				allPaths[p] = struct{}{}
			}
			for p := range flagsByPath {
				allPaths[p] = struct{}{}
			}
			for p := range branchChanges.Files {
				allPaths[p] = struct{}{}
			}
			compared, pathsByBase, objectsByPath := map[string]*CommittedChangesMap{branchBase: branchChanges}, map[string][]string{}, map[string][]string{}
			for p := range allPaths {
				if !ValidPath(p) || IsInternalSapAdePath(p) {
					continue
				}
				var keys []string
				if link, has := byPath[p]; has {
					if link != nil {
						keys = []string{link.Key}
					}
				} else {
					pDir := filepath.ToSlash(filepath.Dir(filepath.FromSlash(p)))
					for _, cand := range inferredObjects(p) {
						if bl, ok := baselines[cand]; !ok || len(bl.Paths) == 0 || slices.ContainsFunc(bl.Paths, func(bf string) bool {
							return ValidPath(bf) && filepath.ToSlash(filepath.Dir(filepath.FromSlash(bf))) == pDir
						}) {
							keys = append(keys, cand)
						}
					}
				}
				if len(keys) > 0 {
					objectsByPath[p] = keys
					for _, k := range keys {
						if base := baselines[k].SHA; Sha.MatchString(base) && base != branchBase {
							pathsByBase[base] = append(pathsByBase[base], Literal(p))
						}
					}
				}
			}
			for base, lits := range pathsByBase {
				compared[base] = must(committedChanges(c, repo, base, lits))
			}
			objects := map[string]*objChangeRec{}
			for p, keys := range objectsByPath {
				flags, headHas, diskHas := flagsByPath[p], currentPaths[p], currentPaths[p]
				if flags != "" {
					headHas, diskHas = flags != "??" && flags[0] != 'A', flags[1] != 'D' && (flags[0] != 'D' || flags[1] == '?')
				}
				for _, k := range keys {
					comm := ""
					if cm := compared[cmp.Or(baselines[k].SHA, branchBase)]; cm != nil {
						comm = cm.Files[p]
					}
					if objects[k] == nil {
						objects[k] = &objChangeRec{}
					}
					obj := objects[k]
					obj.before, obj.head, obj.after, obj.conflicted = obj.before || (headHas && comm != "A") || comm == "D", obj.head || headHas, obj.after || diskHas, obj.conflicted || (flags != "" && IsConflict(flags))
					if flags != "" {
						obj.dirty = append(obj.dirty, [2]string{p, flags})
					}
					if comm != "" {
						obj.committed = append(obj.committed, p)
					}
				}
			}
			var cps map[string]PublicationCheckpoint
			if opts != nil {
				cps = opts.Checkpoints
			}
			var paths map[string]string
			var pubs map[string]*pubMeta
			abortIf(runParallel(
				func() (e error) { paths, e = changedPaths(c, repo, byPath, flagsByPath, compared); return },
				func() (e error) { pubs, e = readPubMeta(c, repo, cps, byPath, cfg); return },
			))
			for p := range pubs {
				if _, ok := paths[p]; !ok {
					paths[p] = "  "
				}
			}
			uncommitted := 0
			for p, f := range paths {
				if f != "  " && !isPublished(pubs[p], f) {
					uncommitted++
				}
			}
			return &worktreeSnap{objects, flagsByPath, byPath, paths, pubs, uncommitted, repo}, nil
		})
	}
	if opts == nil || opts.Cache == nil {
		v, err := compute(ctx)
		if err != nil {
			return nil, err
		}
		return v.(*worktreeSnap), nil
	}
	v, err := opts.Cache.GetOrLoad(ctx, "worktreeSnapshot", workspaceID, opts.CacheKey, CacheLoadOptions{Stamp: opts.Stamp, Force: opts.Force}, compute)
	if err != nil {
		return nil, err
	}
	return v.(*worktreeSnap), nil
}

func partitionLocalEntries(snap *worktreeSnap, filterObject string, hasOther bool) (upload, other, committed [][2]string) {
	var entries [][2]string
	for p, f := range snap.paths {
		if ValidPath(p) && !IsInternalSapAdePath(p) && (filterObject == "" || (snap.byPath[p] != nil && snap.byPath[p].Key == filterObject) || (snap.pubs[p] != nil && snap.pubs[p].Object == filterObject)) {
			entries = append(entries, [2]string{p, f})
		}
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i][0] < entries[j][0] })
	for _, e := range entries {
		if isPublished(snap.pubs[e[0]], e[1]) {
			committed = append(committed, e)
			continue
		}
		objKey := ""
		if bl := snap.byPath[e[0]]; bl != nil {
			objKey = bl.Key
		} else if pub := snap.pubs[e[0]]; pub != nil {
			objKey = pub.Object
		}
		if hasOther && SourceFileTarget(e[0], objKey) == nil {
			other = append(other, e)
		} else {
			upload = append(upload, e)
		}
	}
	return
}

func ObjectChanges(ctx context.Context, workspacePath, workspaceID string, saved *WorkspaceBinding, opts *CollectChangesOptions, cfg *Config) (*ObjectGitChangesResult, error) {
	return runChecked(func() (*ObjectGitChangesResult, error) {
		snap := must(collectWorktreeSnap(ctx, workspacePath, workspaceID, saved, opts, cfg))
		changed, uncommitted := map[string]ObjectGitChange{}, 0
		for key, obj := range snap.objects {
			dirty := slices.ContainsFunc(obj.dirty, func(df [2]string) bool { return !isPublished(snap.pubs[df[0]], df[1]) })
			comm := slices.ContainsFunc(obj.committed, func(p string) bool { return !isPublished(snap.pubs[p], snap.flagsByPath[p]) })
			if !dirty && !comm {
				continue
			}
			before, kind := map[bool]bool{true: obj.head, false: obj.before}[dirty], "deleted"
			if obj.conflicted || before == obj.after {
				kind = "modified"
			} else if obj.after {
				kind = "added"
			}
			changed[key] = ObjectGitChange{map[bool]string{true: "uncommitted", false: "committed"}[dirty], kind}
		}
		for p, f := range snap.flagsByPath {
			if !isPublished(snap.pubs[p], f) {
				uncommitted++
			}
		}
		res := &ObjectGitChangesResult{Objects: changed, UncommittedCount: uncommitted}
		if opts != nil {
			u, _, _ := partitionLocalEntries(snap, "", true)
			n := len(u)
			res.NewFileCount = &n
		}
		return res, nil
	})
}

func ListLocalChanges(ctx context.Context, workspace WorkspaceRef, saved *WorkspaceBinding, opts *ListLocalChangesOptions, cfg *Config) (*LocalChangesResult, error) {
	return runChecked(func() (*LocalChangesResult, error) {
		var o ListLocalChangesOptions
		if opts != nil {
			o = *opts
		}
		snap := must(collectWorktreeSnap(ctx, workspace.Path, workspace.ID, saved, o.Collect, cfg))
		uploadEntries, otherEntries, committedEntries := partitionLocalEntries(snap, o.FilterObject, o.IncludeOther)
		tempDir := must(os.MkdirTemp("", effectiveConfig(cfg).DiffTempPrefix))
		defer os.RemoveAll(tempDir)
		repo := snap.repo
		if repo == nil {
			repo = must(OpenLocalGit(ctx, workspace.Path))
		}
		inspect := func(e [2]string) LocalChangeEntry {
			p, flags, bl, recent := e[0], e[1], snap.byPath[e[0]], snap.pubs[e[0]]
			side := map[bool]string{true: "published", false: map[bool]string{true: "base", false: "working"}[bl != nil]}[recent != nil && recent.Active]
			out := LocalChangeEntry{Path: p, Side: side, Label: localDiffSides[side][0] + " → диск", Status: "unavailable", Staged: HasStaged(flags), Unstaged: HasUnstaged(flags)}
			if bl != nil {
				out.Object, out.BaseTransport, out.BaseSHA = bl.Key, bl.Transport, bl.SHA
			} else if recent != nil {
				out.Object = recent.Object
			}
			if IsConflict(flags) {
				out.Staged, out.Unstaged = false, false
				return out
			}
			var change *ByteCompareResult
			var recoverable bool
			var err error
			if side == "published" && recent.before == nil {
				change, recoverable = &ByteCompareResult{Status: map[bool]string{true: "deleted", false: "modified"}[recent.disk == nil]}, recent.disk == nil || recent.current != nil
			} else {
				var before, after []byte
				if side == "published" {
					before, after = []byte(abap.SourceText(recent.before)), recent.disk
					if recent.current != nil {
						after = []byte(abap.SourceText(recent.current))
					}
				} else {
					before, after, err = FilePair(ctx, repo, p, side, bl)
				}
				if err == nil {
					change, err = runGitDiff(ctx, tempDir, p, before, after, false)
				}
			}
			if err != nil {
				out.Staged, out.Unstaged = false, false
				return out
			}
			srcTarget := SourceFileTarget(p, out.Object)
			out.SourceUpload = srcTarget != nil && abap.IsCustomerWriteName(srcTarget.Name, o.NamespaceProfile)
			canPrep := out.SourceUpload || (strings.HasPrefix(out.Object, "CLASS:") && abap.IsCustomerWriteName(out.Object[6:], o.NamespaceProfile) &&
				strings.ToLower(filepath.Base(filepath.FromSlash(p))) == abap.AbapFileName(out.Object[6:])+".clas.abap")
			out.CanPrepare, out.Status, out.Added, out.Deleted, out.RecoverableDiff = canPrep && change.Status == "modified" && (change.Added != nil || recoverable), change.Status, change.Added, change.Deleted, recoverable
			if recent != nil {
				draft := !recent.Active
				out.Publication, out.SapDraft = map[bool]string{true: "published", false: "edited"}[recent.matches && !recent.Pending], &draft
			}
			return out
		}
		buildPage := func(items [][2]string, start *int) LocalChangePageSlice {
			offset := 0
			if start != nil && *start >= 0 {
				b := min(*start, max(len(items)-1, 0))
				offset = b - b%localChangesPageSize
			}
			var slice [][2]string
			if start != nil && offset < len(items) {
				slice = items[offset:min(offset+localChangesPageSize, len(items))]
			}
			files := make([]LocalChangeEntry, len(slice))
			for i, item := range slice {
				files[i] = inspect(item)
			}
			return LocalChangePageSlice{files, offset, localChangesPageSize, len(items)}
		}
		zero := 0
		primary, otherPage, committedPage := buildPage(uploadEntries, cmp.Or(o.Offset, &zero)), (*LocalChangePageSlice)(nil), (*LocalChangePageSlice)(nil)
		if o.IncludeOther {
			p := buildPage(otherEntries, o.OtherOffset)
			otherPage = &p
		}
		if o.IncludeCommitted {
			p := buildPage(committedEntries, o.CommittedOffset)
			committedPage = &p
		}
		visible, candidates := map[string]LocalChangeEntry{}, []LocalChangeEntry{}
		for _, f := range primary.Files {
			visible[f.Path] = f
		}
		for _, e := range uploadEntries {
			if (!o.SelectionAll && !slices.Contains(o.SelectedPaths, e[0])) || snap.byPath[e[0]] == nil || SourceFileTarget(e[0], snap.byPath[e[0]].Key) == nil {
				continue
			}
			f, ok := visible[e[0]]
			if !ok {
				f = inspect(e)
			}
			if f.SourceUpload && f.CanPrepare {
				candidates = append(candidates, f)
			}
		}
		return &LocalChangesResult{primary, otherPage, committedPage, candidates, snap.uncommitted > 0, snap.uncommitted}, nil
	})
}
