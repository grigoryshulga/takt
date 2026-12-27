package plan

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/publishorder"
	"sap-ade-sidecar/internal/operations/spec"
	"sap-ade-sidecar/internal/views"
)

const (
	classPartETagMarker   = ":part:"
	classMethodETagMarker = ":method:"
)

type (
	CompileInput struct {
		PrID, CommitOID, ContentHash, EffectiveTargetDigest, ProfileID string
		TargetEnv                                                      spec.Environment
		Transport                                                      TransportPolicy
		BaseETags                                                      map[string]string
		Steps                                                          []StepInput
		Catalog                                                        *spec.Catalog
	}
	StepInput struct {
		Operation, ObjectType, ObjectName, Path, ExpectedBaseETag string
		Arguments                                                 map[string]any
		DependsOn                                                 []string
		DependsOnIndices                                          []int
	}
	preparedStep struct {
		origIndex                                                                  int
		operation, objectType, objectName, objectKey, path, expectedBaseETag, args string
		opSpec                                                                     spec.OperationSpec
		argsCopy                                                                   map[string]any
		publishStep                                                                publishorder.Step
		tier                                                                       publishorder.StepTier
		explicitDependsOn                                                          []string
		explicitDepIndices                                                         []int
	}
	ObjectRefInput struct {
		ObjectType, ObjectName, ObjectKey string
		Methods, Paths                    []string
	}
	CommitInput struct {
		OID, ParentOID, ContentHash string
		BeforeFiles, AfterFiles     map[string]string
		TouchedObjects              []ObjectRefInput
		Steps                       []json.RawMessage
		ReplaceSteps                bool
	}
	PRInput struct {
		ID, ProfileID, BaseEnv, HeadCommitOID, DependsOn            string
		RequestedTransport, ResolvedTransport, TransportDescription string
		BaseBaseline, SyncedTargetFiles, StepBaseETags              map[string]string
		Commits                                                     []CommitInput
	}
	RawStep struct {
		Index                                                 int
		ObjectKey, ObjectType, ObjectName, Path, ExpectedETag string
		Raw                                                   json.RawMessage
	}
	CompletenessIssue struct {
		ObjectKey string `json:"objectKey,omitempty"`
		Path      string `json:"path,omitempty"`
		Status    string `json:"status,omitempty"`
		Reason    string `json:"reason"`
		Message   string `json:"message"`
	}
	ObjectPathInfo struct{ ObjectType, ObjectName, ObjectKey, Part string }
	plannedRawStep struct {
		step          RawStep
		opName, dedup string
		argMap        map[string]any
		nonFile       bool
	}
	prPlanAgg struct {
		steps               []RawStep
		head                *CommitInput
		dropped             bool
		commits             []CommitInput
		baseNorm, afterNorm map[string]string
		p2o                 map[string]ObjectPathInfo
		o2p                 map[string][]string
		prunedNF            map[string]string
	}
)

var (
	classPartRanks = map[string]int{"macros": 0, "locals_def": 1, "locals_imp": 2, "testclasses": 3}
	prPathSuffixes = []struct{ suf, typ string }{
		{".clas.abap", "CLASS"}, {".prog.abap", "REPORT"}, {".intf.abap", "INTERFACE"}, {".fugr.abap", "FUGR"},
		{".func.abap", "FUNCTION"}, {".ddls.asddls", "DDLS"}, {".tabl.xml", "TABL"}, {".msag.xml", "MSAG"},
		{".msag.json", "MSAG"}, {".enho.xml", "ENHO"}, {".devc.json", "DEVC"},
	}
	opDefaultObjType = map[string]string{
		"sap_write_class_part": "CLASS", "sap_write_class_method": "CLASS", "sap_write_class_blocks": "CLASS",
		"sap_write_class_texts": "CLASS", "sap_create_class_component": "CLASS", "sap_delete_class_component": "CLASS",
		"sap_move_method_visibility": "CLASS", "sap_create_interface_component": "INTERFACE", "sap_patch_structure": "STRUCTURE",
	}
	simpleObjDedupPrefixes = map[string]string{
		"sap_write_ddic": "write_ddic|", "sap_delete_object": "delete_obj|", "sap_delete_ddic": "delete_ddic|",
		"sap_create_package": "create_pkg|", "sap_create_function_group": "create_fugr|", "sap_create_function_module": "create_fm|",
		"sap_move_object_package": "move_pkg|", "sap_record_object": "record_obj|", "sap_activate": "activate|",
		"sap_revert_source": "revert_src|", "sap_write_class_texts": "write_cls_texts|", "sap_patch_structure": "patch_struct|",
	}
	defaultOpByType = map[string]string{
		"DEVC": "sap_create_package", "FUGR": "sap_create_function_group",
		"DOMA": "sap_write_ddic", "DTEL": "sap_write_ddic", "STRUCTURE": "sap_write_ddic", "TABL": "sap_write_ddic",
		"VIEW": "sap_write_ddic", "TTYP": "sap_write_ddic", "ENQU": "sap_write_ddic", "SHLP": "sap_write_ddic",
		"MSAG": "sap_write_ddic", "ENHO": "sap_write_ddic", "INTERFACE": "sap_write_source", "CLASS": "sap_write_source",
		"INCLUDE": "sap_write_source", "REPORT": "sap_write_source", "FUNCTION": "sap_write_source",
	}
)

func trimUpper(s string) string { return strings.ToUpper(strings.TrimSpace(s)) }
func trimLower(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func Compile(in CompileInput) (PublicationPlan, error) {
	cat := cmp.Or(in.Catalog, spec.Registry())
	prof, env, dig := strings.TrimSpace(in.ProfileID), spec.Environment(trimUpper(string(in.TargetEnv))), strings.TrimSpace(in.EffectiveTargetDigest)
	switch {
	case prof == "" || (dig != "" && !canonical.IsValidHex64(dig)):
		return PublicationPlan{}, newPlanError(ErrCodeInvalidInput, "invalid profileId or effectiveTargetDigest", nil)
	case !env.IsValid():
		return PublicationPlan{}, newPlanError(ErrCodeInvalidTargetEnv, fmt.Sprintf("invalid targetEnv %q", in.TargetEnv), nil)
	case env == spec.EnvDevData || env == spec.EnvPRD:
		return PublicationPlan{}, newPlanError(ErrCodeTargetEnvForbidden, fmt.Sprintf("mutations forbidden on %s", env), nil)
	case len(in.Steps) == 0:
		return PublicationPlan{}, newPlanError(ErrCodeEmptySteps, "at least one step required", nil)
	case len(in.Steps) > publishorder.MaxSteps:
		return PublicationPlan{}, newPlanError(ErrCodeTooManySteps, fmt.Sprintf("exceeds %d steps", publishorder.MaxSteps), nil)
	}
	tp, err := normalizeTransportPolicy(in.Transport)
	if err != nil {
		return PublicationPlan{}, err
	}
	baseETags, err := normalizeBaseETags(in.BaseETags)
	if err != nil {
		return PublicationPlan{}, err
	}
	prepared := make([]*preparedStep, len(in.Steps))
	for i, raw := range in.Steps {
		if prepared[i], err = prepareStep(i, raw, cat, env, tp, baseETags, len(in.Steps)); err != nil {
			return PublicationPlan{}, err
		}
	}
	ordered, depEdges, cycleWarnings, err := orderPreparedSteps(prepared)
	if err != nil {
		return PublicationPlan{}, err
	}
	origToComp, compiled := make([]int, len(ordered)), make([]CompiledStep, len(ordered))
	for ci, ps := range ordered {
		origToComp[ps.origIndex] = ci
	}
	for ci, ps := range ordered {
		var deps []int
		for up := range depEdges[ps.origIndex] {
			if uci := origToComp[up]; uci < ci {
				deps = append(deps, uci)
			}
		}
		slices.Sort(deps)
		unvReason, _ := ps.opSpec.UnverifiableDiagnosticReason()
		cs := CompiledStep{canonicalStepWire{ci, ps.operation, ps.opSpec.PolicyCategory, ps.opSpec.CTSPolicy, ps.opSpec.Verifiability == spec.VerifiabilityVerifiable, ps.opSpec.Verifiability, unvReason, ps.objectKey, ps.objectType, ps.objectName, ps.path, ps.expectedBaseETag, slices.Compact(deps), json.RawMessage(ps.args), ""}, ps.origIndex}
		if cs.w.StepDigest, err = computeStepDigest(cs); err != nil {
			return PublicationPlan{}, newPlanError(ErrCodeInvalidArguments, err.Error(), nil, err)
		}
		compiled[ci] = cs
	}
	p := PublicationPlan{canonicalPlanWire{"", PlanSchemaVersion, strings.TrimSpace(in.PrID), strings.TrimSpace(in.CommitOID), strings.TrimSpace(in.ContentHash), dig, prof, env, tp, baseETags, cycleWarnings, nil}, compiled}
	if p.w.PlanID, err = computePlanID(p); err != nil {
		return PublicationPlan{}, newPlanError(ErrCodeInvalidInput, err.Error(), nil, err)
	}
	return p, p.VerifyIntegrityWithCatalog(cat)
}

func normalizeTransportPolicy(raw TransportPolicy) (TransportPolicy, error) {
	tp := TransportPolicy{TransportMode(trimLower(string(raw.Mode))), trimUpper(raw.RequestedTransport), trimUpper(raw.ResolvedTransport), strings.TrimSpace(raw.TransportDescription), raw.AllowLocalTmp}
	if tp.Mode == "" {
		switch {
		case tp.RequestedTransport == NewTransportSentinel:
			tp.Mode = TransportModeCreateNew
		case tp.RequestedTransport == InheritParentTransportSentinel:
			tp.Mode = TransportModeInheritParent
		case tp.ResolvedTransport != "" || tp.RequestedTransport != "":
			tp.Mode = TransportModeExplicit
		case tp.AllowLocalTmp:
			tp.Mode = TransportModeLocalOnly
		default:
			return TransportPolicy{}, newPlanError(ErrCodeInvalidTransport, "transport policy required", nil)
		}
	}
	if err := validateTransportPolicyIntegrity(tp); err != nil {
		return TransportPolicy{}, err
	}
	tp.RequestedTransport = cmp.Or(tp.RequestedTransport, map[TransportMode]string{TransportModeCreateNew: NewTransportSentinel, TransportModeInheritParent: InheritParentTransportSentinel}[tp.Mode])
	return tp, nil
}
func validateTransportPolicyIntegrity(tp TransportPolicy) error {
	bad := !tp.Mode.IsValid() || (tp.ResolvedTransport != "" && tp.Mode != TransportModeLocalOnly && !canonical.IsValidTransport(tp.ResolvedTransport))
	switch tp.Mode {
	case TransportModeExplicit:
		bad = bad || (tp.RequestedTransport == "" && tp.ResolvedTransport == "") || tp.RequestedTransport == NewTransportSentinel || tp.RequestedTransport == InheritParentTransportSentinel ||
			(tp.RequestedTransport != "" && !canonical.IsValidTransport(tp.RequestedTransport)) || (tp.RequestedTransport != "" && tp.ResolvedTransport != "" && tp.RequestedTransport != tp.ResolvedTransport)
	case TransportModeCreateNew:
		bad = bad || (tp.RequestedTransport != "" && tp.RequestedTransport != NewTransportSentinel)
	case TransportModeInheritParent:
		bad = bad || (tp.RequestedTransport != "" && tp.RequestedTransport != InheritParentTransportSentinel)
	case TransportModeLocalOnly:
		bad = bad || tp.RequestedTransport != "" || tp.ResolvedTransport != ""
	}
	if bad {
		return newPlanError(ErrCodeInvalidTransport, "invalid transport policy", nil)
	}
	return nil
}

func NormalizePRPath(raw string) string {
	if t := strings.TrimSpace(raw); t != "" {
		if c := path.Clean(strings.ReplaceAll(t, "\\", "/")); c != "." {
			return c
		}
	}
	return ""
}
func normalizeBaseETags(in map[string]string) (map[string]string, error) {
	out := make(map[string]string, len(in))
	for _, rk := range slices.Sorted(maps.Keys(in)) {
		if nk := normalizeETagKey(rk); nk != "" {
			v := strings.TrimSpace(in[rk])
			if prev, dup := out[nk]; dup && prev != v {
				return nil, newPlanError(ErrCodeConflictingBaseETag, fmt.Sprintf("conflicting base ETag key %q", nk), nil)
			}
			out[nk] = v
		}
	}
	return out, nil
}
func normalizeETagKey(rawKey string) string {
	t := strings.TrimSpace(rawKey)
	if t == "" {
		return ""
	}
	head, suf := t, ""
	if idx := strings.Index(strings.ToLower(t), classPartETagMarker); idx >= 0 {
		if p := trimLower(t[idx+len(classPartETagMarker):]); p != "" {
			head, suf = strings.TrimSpace(t[:idx]), classPartETagMarker+p
		}
	} else if idx := strings.Index(strings.ToLower(t), classMethodETagMarker); idx >= 0 {
		if m := trimUpper(t[idx+len(classMethodETagMarker):]); m != "" {
			head, suf = strings.TrimSpace(t[:idx]), classMethodETagMarker+m
		}
	}
	if l, r, ok := strings.Cut(head, ":"); ok && len(strings.TrimSpace(l)) >= 2 && !strings.ContainsAny(l, "/\\") {
		if ct, cn := publishorder.CanonicalType(strings.TrimSpace(l)), trimUpper(r); ct != "" && cn != "" {
			return ct + ":" + cn + suf
		}
	}
	return NormalizePRPath(t)
}

func prepareStep(idx int, raw StepInput, cat *spec.Catalog, env spec.Environment, tp TransportPolicy, baseETags map[string]string, total int) (*preparedStep, error) {
	opName := trimLower(raw.Operation)
	opSpec, ok := cat.Lookup(opName)
	switch {
	case opName == "" || !ok:
		return nil, newPlanError(ErrCodeUnknownOperation, fmt.Sprintf("step %d unknown op %q", idx, raw.Operation), nil)
	case !opSpec.MutatesSAP || !opSpec.HasSurface(spec.SurfacePRStep):
		return nil, newPlanError(ErrCodeOperationNotAllowed, fmt.Sprintf("step %d op %q not allowed", idx, opSpec.Name), nil)
	case !opSpec.SupportsEnv(env):
		return nil, newPlanError(ErrCodeTargetEnvForbidden, fmt.Sprintf("step %d op %q forbidden on %s", idx, opSpec.Name, env), nil)
	case tp.Mode == TransportModeLocalOnly && (opSpec.CTSPolicy == spec.CTSE071Required || opSpec.CTSPolicy == spec.CTSE070Transport):
		return nil, newPlanError(ErrCodeTransportRequired, fmt.Sprintf("step %d requires CTS transport", idx), nil)
	}
	argsJSON, err := "{}", error(nil)
	if len(raw.Arguments) > 0 {
		argsJSON, err = canonical.CanonicalJSON(raw.Arguments)
	}
	var argsCopy map[string]any
	if err == nil {
		argsCopy, err = decodeCanonicalObject(argsJSON)
	}
	if err != nil {
		return nil, newPlanError(ErrCodeInvalidArguments, err.Error(), nil, err)
	}
	objType, objName := resolveObjectIdentity(opSpec.Name, raw.ObjectType, raw.ObjectName, argsCopy, true)
	if objType == "" || objName == "" {
		return nil, newPlanError(ErrCodeInvalidStep, fmt.Sprintf("step %d missing object identity", idx), nil)
	}
	objKey, normPath, expETag := objType+":"+objName, NormalizePRPath(firstNonEmpty(raw.Path, argString(argsCopy, "path"))), firstNonEmpty(raw.ExpectedBaseETag, argString(argsCopy, "expectedEtag"))
	if expETag == "" && len(baseETags) > 0 {
		if isClassMethodOp(opSpec.Name, argsCopy) {
			if m := trimUpper(argString(argsCopy, "method")); m != "" {
				expETag = baseETags[objKey+classMethodETagMarker+m]
			}
		} else {
			key := objKey
			if opSpec.Name == "sap_write_class_part" {
				if p := strings.ToLower(argString(argsCopy, "part")); p != "" {
					key = objKey + classPartETagMarker + p
				} else {
					key = ""
				}
			}
			expETag = cmp.Or(baseETags[normPath], baseETags[key])
		}
	}
	expIdx, expDep := make([]int, 0, len(raw.DependsOnIndices)), make([]string, 0, len(raw.DependsOn))
	for _, di := range raw.DependsOnIndices {
		if di < 0 || di >= total {
			return nil, newPlanError(ErrCodeInvalidDependency, "dependsOnIndex out of range", nil)
		}
		if di == idx {
			return nil, newPlanError(ErrCodeDependencyCycle, "self-dependency", nil)
		}
		expIdx = append(expIdx, di)
	}
	slices.Sort(expIdx)
	for _, d := range raw.DependsOn {
		if t := strings.TrimSpace(d); t != "" {
			expDep = append(expDep, t)
		}
	}
	pubStep := publishorder.Step{Name: opSpec.Name, Args: argsCopy, DependsOn: expDep, Summary: &publishorder.StepSummary{Target: &publishorder.Target{Type: objType, Name: objName}, PackageName: argString(argsCopy, "packageName"), SuperPackage: firstNonEmptyArg(argsCopy, "superPackage", "parentPackage", "parent")}}
	tier, err := publishorder.ClassifyStep(pubStep)
	if err != nil {
		if objType != "DDLS" {
			return nil, newPlanError(ErrCodeInvalidStep, err.Error(), nil, err)
		}
		tier = publishorder.StepTier{Tier: 3, SubTier: "3c", TierLabel: "CDS View (DDLS)", TierRank: 3, SubTierRank: 5, Type: "DDLS", WireType: "DDLS"}
	}
	return &preparedStep{idx, opSpec.Name, objType, objName, objKey, normPath, expETag, argsJSON, opSpec, argsCopy, pubStep, tier, expDep, slices.Compact(expIdx)}, nil
}

func resolveObjectIdentity(opName, rawType, rawName string, args map[string]any, forCompile bool) (string, string) {
	t, n := firstNonEmpty(rawType, firstNonEmptyArg(args, "objectType", "type")), firstNonEmpty(rawName, firstNonEmptyArg(args, "objectName", "name"))
	def := func(dt, dn string) { t, n = cmp.Or(t, dt), cmp.Or(n, dn) }
	switch opName {
	case "sap_create_package":
		def("DEVC", firstNonEmptyArg(args, "packageName", "package"))
	case "sap_create_function_group":
		def("FUGR", argString(args, "functionGroup"))
	case "sap_create_function_module":
		def("FUNCTION", argString(args, "functionName"))
	default:
		t = cmp.Or(t, opDefaultObjType[opName])
	}
	if forCompile {
		switch opName {
		case "sap_create_transport":
			def("TRKORR", publishorder.NewTransportTargetName)
		case "sap_create_transport_task":
			def("TRKORR", cmp.Or(argString(args, "transport"), "$TRANSPORT_TASK"))
		case "sap_update_transport_description":
			def("TRKORR", cmp.Or(argString(args, "transport"), "$TRANSPORT_DESCRIPTION"))
		case "sap_revert_source", "sap_delete_editor_buffer":
			def("FUNCTION", "")
		case "sap_install_bridge":
			def("FUGR", cmp.Or(argString(args, "functionGroup"), "$SAP_BRIDGE"))
		}
		return publishorder.CanonicalType(t), trimUpper(n)
	}
	return CanonicalObjectType(t), trimUpper(n)
}

func isClassMethodOp(op string, args map[string]any) bool {
	return op == "sap_write_class_method" || (op == "sap_write_source" && argString(args, "method") != "")
}
func isSecondaryOp(op string) bool {
	return slices.Contains([]string{"sap_write_class_part", "sap_write_class_texts", "sap_create_class_component", "sap_create_interface_component", "sap_move_method_visibility", "sap_delete_class_component"}, op)
}
func isPostWriteOp(op string) bool {
	return op == "sap_activate" || op == "sap_record_object" || op == "sap_move_object_package"
}
func isPrimaryOp(op string, args map[string]any) bool {
	return !isSecondaryOp(op) && !isPostWriteOp(op) && !isClassMethodOp(op, args)
}
func argString(args map[string]any, key string) string {
	s, _ := args[key].(string)
	return strings.TrimSpace(s)
}
func firstNonEmptyArg(args map[string]any, keys ...string) string {
	for _, k := range keys {
		if v := argString(args, k); v != "" {
			return v
		}
	}
	return ""
}
func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

func comparePrepared(a, b *preparedStep) int {
	if d := cmp.Or(a.tier.TierRank-b.tier.TierRank, a.tier.SubTierRank-b.tier.SubTierRank, strings.Compare(a.tier.Type, b.tier.Type), strings.Compare(a.objectName, b.objectName)); d != 0 {
		return d
	}
	if a.operation == "sap_write_class_part" && b.operation == "sap_write_class_part" {
		lp, rp := strings.ToLower(argString(a.argsCopy, "part")), strings.ToLower(argString(b.argsCopy, "part"))
		if lo, lok := classPartRanks[lp]; lok {
			if ro, rok := classPartRanks[rp]; rok && lo != ro {
				return lo - ro
			}
		}
		if lp != rp {
			return strings.Compare(lp, rp)
		}
	}
	return a.origIndex - b.origIndex
}

func tarjanSCC(nodes []int, neighbors func(int) []int, cmpFn func(int, int) int) [][]int {
	nextID, disc, low, onStack := 0, map[int]int{}, map[int]int{}, map[int]bool{}
	var stack []int
	var comps [][]int
	var dfs func(int)
	dfs = func(v int) {
		disc[v], low[v], onStack[v], nextID, stack = nextID, nextID, true, nextID+1, append(stack, v)
		for _, w := range neighbors(v) {
			if _, vis := disc[w]; !vis {
				dfs(w)
				low[v] = min(low[v], low[w])
			} else if onStack[w] {
				low[v] = min(low[v], disc[w])
			}
		}
		if low[v] == disc[v] {
			var comp []int
			for {
				w := stack[len(stack)-1]
				stack, onStack[w], comp = stack[:len(stack)-1], false, append(comp, w)
				if w == v {
					break
				}
			}
			if len(comp) >= 2 {
				slices.SortFunc(comp, cmpFn)
				comps = append(comps, comp)
			}
		}
	}
	for _, v := range nodes {
		if _, vis := disc[v]; !vis {
			dfs(v)
		}
	}
	slices.SortFunc(comps, func(a, b []int) int { return cmpFn(a[0], b[0]) })
	return comps
}

func orderPreparedSteps(steps []*preparedStep) ([]*preparedStep, []map[int]bool, [][]string, error) {
	n := len(steps)
	expIn, expOut, combIn, combOut := make([]map[int]bool, n), make([]map[int]bool, n), make([]map[int]bool, n), make([]map[int]bool, n)
	for i := range n {
		expIn[i], expOut[i], combIn[i], combOut[i] = map[int]bool{}, map[int]bool{}, map[int]bool{}, map[int]bool{}
	}
	addExp := func(u, v int) {
		if u != v {
			expIn[v][u], expOut[u][v], combIn[v][u], combOut[u][v] = true, true, true, true
		}
	}
	for i, s := range steps {
		for _, di := range s.explicitDepIndices {
			addExp(di, i)
		}
		self := publishorder.Target{Type: s.objectType, Name: s.objectName}
		for _, tok := range s.explicitDependsOn {
			mSelf := publishorder.ExplicitDependsOnMatches(tok, self)
			if mSelf && !isSecondaryOp(s.operation) {
				return nil, nil, nil, newPlanError(ErrCodeDependencyCycle, fmt.Sprintf("step %d self-depends via %q", i, tok), nil)
			}
			for j, c := range steps {
				if j != i && (!mSelf || isPrimaryOp(c.operation, c.argsCopy)) && publishorder.ExplicitDependsOnMatches(tok, publishorder.Target{Type: c.objectType, Name: c.objectName}) {
					addExp(j, i)
				}
			}
		}
	}
	reaches := make([]map[int]bool, n)
	for i, s := range steps {
		seen := map[int]bool{}
		var dfs func(int) bool
		dfs = func(u int) bool {
			for nxt := range expOut[u] {
				if nxt == i || (!seen[nxt] && func() bool { seen[nxt] = true; return dfs(nxt) }()) {
					return true
				}
			}
			return false
		}
		if dfs(i) {
			return nil, nil, nil, newPlanError(ErrCodeDependencyCycle, fmt.Sprintf("explicit dependency cycle involving %s", s.objectKey), nil)
		}
		reaches[i] = seen
	}
	cycleWarnings, seenWarn := [][]string{}, map[string]bool{}
	addWarn := func(keys []string) {
		cp := slices.Clone(keys)
		slices.Sort(cp)
		if k := strings.Join(cp, "|"); len(cp) > 0 && !seenWarn[k] {
			seenWarn[k], cycleWarnings = true, append(cycleWarnings, cp)
		}
	}
	addImp := func(u, v int) {
		if u != v {
			if reaches[v][u] {
				addWarn([]string{steps[u].objectKey, steps[v].objectKey})
			} else {
				combIn[v][u], combOut[u][v] = true, true
			}
		}
	}
	var trSteps, taskSteps []int
	primName, byKey, introSteps, refsBy := map[string][]int{}, map[string][]int{}, map[string][]int{}, make([]map[string]struct{}, n)
	for i, s := range steps {
		byKey[s.objectKey] = append(byKey[s.objectKey], i)
		if s.operation == "sap_create_transport" {
			trSteps = append(trSteps, i)
		} else if s.operation == "sap_create_transport_task" {
			taskSteps = append(taskSteps, i)
		}
		if isPrimaryOp(s.operation, s.argsCopy) {
			primName[s.objectName] = append(primName[s.objectName], i)
		}
		for sym := range publishorder.ExtractIntroducedSymbols(s.publishStep) {
			introSteps[sym] = append(introSteps[sym], i)
		}
		refsBy[i] = publishorder.ExtractReferences(s.publishStep)
	}
	for i, s := range steps {
		if s.operation != "sap_create_transport" {
			for _, u := range trSteps {
				addImp(u, i)
			}
			if s.operation != "sap_create_transport_task" && s.operation != "sap_update_transport_description" {
				for _, u := range taskSteps {
					addImp(u, i)
				}
			}
		}
		if sup := strings.ToUpper(firstNonEmptyArg(s.argsCopy, "superPackage", "parentPackage", "parent")); s.objectType == "DEVC" && sup != "" {
			if s.operation == "sap_create_package" && sup == s.objectName {
				addWarn([]string{s.objectKey})
			} else if s.operation == "sap_create_package" || (s.operation == "sap_delete_object" && sup != s.objectName) {
				for _, j := range byKey["DEVC:"+sup] {
					if steps[j].operation == s.operation {
						if s.operation == "sap_create_package" {
							addImp(j, i)
						} else {
							addImp(i, j)
						}
					}
				}
			}
		}
		if isSecondaryOp(s.operation) || isPostWriteOp(s.operation) {
			for _, j := range byKey[s.objectKey] {
				if c := steps[j]; j != i && ((isSecondaryOp(s.operation) && isPrimaryOp(c.operation, c.argsCopy)) || (isPostWriteOp(s.operation) && (c.tier.TierRank < s.tier.TierRank || (c.tier.TierRank == s.tier.TierRank && c.tier.SubTierRank < s.tier.SubTierRank)))) {
					addImp(j, i)
				}
			}
		}
		isDel := s.tier.TierRank == publishorder.DeleteTier
		for ref := range refsBy[i] {
			if !isDel {
				for _, j := range introSteps[ref] {
					if steps[j].tier.TierRank <= s.tier.TierRank {
						addImp(j, i)
					}
				}
			}
			if cands := primName[ref]; len(cands) == 1 && cands[0] != i {
				if u := cands[0]; isDel && steps[u].tier.TierRank == publishorder.DeleteTier && s.tier.SubTierRank == steps[u].tier.SubTierRank {
					addImp(i, u)
				} else if steps[u].tier.TierRank <= s.tier.TierRank && (!isDel || steps[u].tier.TierRank < publishorder.DeleteTier) {
					addImp(u, i)
				}
			}
		}
	}
	alive, sorted := slices.Repeat([]bool{true}, n), make([]*preparedStep, 0, n)
	anyAlive := func(m map[int]bool, pred func(int) bool) bool {
		for u := range m {
			if alive[u] && (pred == nil || pred(u)) {
				return true
			}
		}
		return false
	}
	isNonDel := func(u int) bool { return steps[u].tier.TierRank < publishorder.DeleteTier }
	cmpIdx := func(a, b int) int { return comparePrepared(steps[a], steps[b]) }
	firstExpReady := func(xs []int) int { return slices.IndexFunc(xs, func(m int) bool { return !anyAlive(expIn[m], nil) }) }
	for len(sorted) < n {
		hasNonDel := slices.ContainsFunc(steps, func(s *preparedStep) bool { return alive[s.origIndex] && isNonDel(s.origIndex) })
		var ready, rem []int
		for i, a := range alive {
			if a {
				rem = append(rem, i)
				if !anyAlive(combIn[i], nil) && (!hasNonDel || isNonDel(i) || anyAlive(expOut[i], isNonDel)) {
					ready = append(ready, i)
				}
			}
		}
		chosen := -1
		if len(ready) > 0 {
			slices.SortFunc(ready, cmpIdx)
			chosen = ready[0]
		} else {
			slices.SortFunc(rem, cmpIdx)
			comps := tarjanSCC(rem, func(v int) []int {
				var out []int
				for d := range combOut[v] {
					if alive[d] {
						out = append(out, d)
					}
				}
				slices.SortFunc(out, cmpIdx)
				return out
			}, cmpIdx)
			var chosenComp []int
			for _, comp := range comps {
				if idx := firstExpReady(comp); idx >= 0 {
					if chosen < 0 {
						chosenComp, chosen = comp, comp[idx]
					}
					if !slices.ContainsFunc(comp, func(m int) bool { return anyAlive(combIn[m], func(u int) bool { return !slices.Contains(comp, u) }) }) {
						chosenComp, chosen = comp, comp[idx]
						break
					}
				}
			}
			if chosen >= 0 {
				wk := make([]string, len(chosenComp))
				for i, m := range chosenComp {
					wk[i] = steps[m].objectKey
				}
				addWarn(wk)
			} else if idx := firstExpReady(rem); idx >= 0 {
				chosen = rem[idx]
			}
		}
		alive[chosen], sorted = false, append(sorted, steps[chosen])
	}
	return sorted, combIn, cycleWarnings, nil
}

// --- PR Commit Aggregation, Step Parsing, Completeness & Compilation ---

func CanonicalObjectType(raw string) string {
	ct := views.CanonicalObjectType(raw)
	return cmp.Or(map[string]string{"CLAS": "CLASS", "PROG": "REPORT", "INTF": "INTERFACE", "INCL": "INCLUDE", "FUNC": "FUNCTION"}[ct], ct)
}
func CanonicalObjectKey(t, n string) string {
	if ct, cn := CanonicalObjectType(t), trimUpper(n); ct != "" && cn != "" {
		return ct + ":" + cn
	}
	return ""
}
func cleanPathIdent(base, suf string) string {
	return trimUpper(strings.ReplaceAll(strings.TrimSuffix(base, suf), "#", "/"))
}
func ParseClassPartSuffix(relPath string) (string, string, bool) {
	base := strings.ToLower(filepath.Base(relPath))
	for _, p := range []string{"locals_def", "locals_imp", "testclasses", "macros"} {
		if suf := ".clas." + p + ".abap"; strings.HasSuffix(base, suf) {
			if name := cleanPathIdent(base, suf); name != "" {
				return name, p, true
			}
		}
	}
	return "", "", false
}
func InferObjectFromPath(relPath string) ObjectPathInfo {
	norm := NormalizePRPath(relPath)
	if norm == "" {
		return ObjectPathInfo{}
	}
	if cls, part, ok := ParseClassPartSuffix(norm); ok {
		return ObjectPathInfo{"CLASS", cls, CanonicalObjectKey("CLASS", cls), part}
	}
	base := strings.ToLower(filepath.Base(norm))
	for _, s := range prPathSuffixes {
		if strings.HasSuffix(base, s.suf) {
			if name := cleanPathIdent(base, s.suf); name != "" {
				t := CanonicalObjectType(s.typ)
				return ObjectPathInfo{t, name, CanonicalObjectKey(t, name), ""}
			}
		}
	}
	return ObjectPathInfo{}
}

func EffectiveCommitIndices(commits []CommitInput, headOID string) []int {
	if len(commits) == 0 {
		return nil
	}
	headIdx := len(commits) - 1
	for i := headIdx; headOID != "" && i >= 0; i-- {
		if commits[i].OID == headOID {
			headIdx = i
			break
		}
	}
	byOID := make(map[string]int, headIdx+1)
	for i := 0; i <= headIdx; i++ {
		if oid := strings.TrimSpace(commits[i].OID); oid != "" {
			byOID[oid] = i
		}
	}
	var ordered []int
	if _, ok := byOID[strings.TrimSpace(commits[headIdx].ParentOID)]; headIdx > 0 && ok {
		for cur, vis := headIdx, make([]bool, headIdx+1); cur >= 0 && !vis[cur]; {
			vis[cur], ordered = true, append(ordered, cur)
			nxt, ok := byOID[strings.TrimSpace(commits[cur].ParentOID)]
			if !ok {
				break
			}
			cur = nxt
		}
		slices.Reverse(ordered)
	} else {
		for i := 0; i <= headIdx; i++ {
			ordered = append(ordered, i)
		}
	}
	for i := len(ordered) - 1; i >= 0; i-- {
		if commits[ordered[i]].ReplaceSteps {
			return ordered[i:]
		}
	}
	return ordered
}

func rawJSONMap(raw json.RawMessage) map[string]any {
	var m map[string]any
	if len(raw) > 0 && json.Unmarshal(raw, &m) == nil {
		return m
	}
	return nil
}
func rawArgsEntry(m map[string]any) (string, map[string]any) {
	if a, ok := m["arguments"].(map[string]any); ok {
		return "arguments", a
	}
	a, _ := m["args"].(map[string]any)
	return "args", a
}
func ParseStepOpAndArgs(raw json.RawMessage) (string, map[string]any) {
	m := rawJSONMap(raw)
	if m == nil {
		return "", nil
	}
	op := ""
	for _, k := range []string{"tool", "operation", "name"} {
		if n := argString(m, k); n != "" && (k != "name" || strings.HasPrefix(strings.ToLower(n), "sap_")) {
			op = n
			break
		}
	}
	_, a := rawArgsEntry(m)
	return op, a
}
func StepFieldFromRaw(raw json.RawMessage, argMap map[string]any, key string) string {
	return strings.ToUpper(cmp.Or(argString(argMap, key), argString(rawJSONMap(raw), key)))
}
func isFullSourceStep(op string, raw json.RawMessage, am map[string]any) bool {
	return (op == "" || op == "sap_write_source") && StepFieldFromRaw(raw, am, "method") == "" && StepFieldFromRaw(raw, am, "section") == ""
}
func StepMethod(st RawStep) string {
	op, am := ParseStepOpAndArgs(st.Raw)
	if (op != "" && op != "sap_write_source") || (CanonicalObjectType(st.ObjectType) != "" && CanonicalObjectType(st.ObjectType) != "CLASS") || (CanonicalObjectType(argString(am, "type")) != "" && CanonicalObjectType(argString(am, "type")) != "CLASS") {
		return ""
	}
	return StepFieldFromRaw(st.Raw, am, "method")
}
func IsClassMethodStep(st RawStep) bool {
	op, am := ParseStepOpAndArgs(st.Raw)
	return op == "sap_write_class_method" || ((op == "" || op == "sap_write_source") && StepFieldFromRaw(st.Raw, am, "method") != "")
}
func IsClassPartStep(st RawStep) bool {
	if _, _, ok := ParseClassPartSuffix(st.Path); ok {
		return true
	}
	op, am := ParseStepOpAndArgs(st.Raw)
	return op == "sap_write_class_part" && argString(am, "part") != ""
}
func StepClassPartETagKey(st RawStep) string {
	cls, part, _ := ParseClassPartSuffix(st.Path)
	if part == "" && len(st.Raw) > 0 {
		if op, am := ParseStepOpAndArgs(st.Raw); op == "sap_write_class_part" {
			part, cls = strings.ToLower(argString(am, "part")), cmp.Or(cls, strings.ToUpper(argString(am, "name")))
		}
	}
	if part == "" {
		return ""
	}
	if cls == "" {
		bk := strings.TrimSpace(st.ObjectKey)
		if idx := strings.Index(strings.ToLower(bk), classPartETagMarker); idx >= 0 {
			bk = strings.TrimSpace(bk[:idx])
		}
		if c, ok := strings.CutPrefix(bk, "CLASS:"); ok {
			cls = c
		} else {
			cls = trimUpper(st.ObjectName)
		}
	}
	if cls == "" {
		return ""
	}
	return CanonicalObjectKey("CLASS", cls) + classPartETagMarker + part
}
func StepClassMethodETagKey(st RawStep) string {
	method := StepMethod(st)
	if method == "" {
		return ""
	}
	cls := ""
	bk := strings.TrimSpace(st.ObjectKey)
	if idx := strings.Index(strings.ToLower(bk), classMethodETagMarker); idx >= 0 {
		bk = strings.TrimSpace(bk[:idx])
	}
	if c, ok := strings.CutPrefix(bk, "CLASS:"); ok {
		cls = c
	} else {
		cls = trimUpper(st.ObjectName)
	}
	if cls == "" {
		return ""
	}
	return CanonicalObjectKey("CLASS", cls) + classMethodETagMarker + method
}

func ParseRawStepChecked(raw json.RawMessage, index int) (RawStep, error) {
	var p struct {
		ObjectType, ObjectName, Type, Name, Path, ExpectedETag string
		Arguments, Args                                        map[string]any
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return RawStep{Index: index, Raw: raw}, fmt.Errorf("step %d empty JSON", index)
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return RawStep{Index: index, Raw: raw}, fmt.Errorf("step %d invalid JSON: %w", index, err)
	}
	ot, on, am := firstNonEmpty(p.ObjectType, p.Type), p.ObjectName, p.Arguments
	if on == "" && !strings.HasPrefix(trimLower(p.Name), "sap_") {
		on = p.Name
	}
	if am == nil {
		am = p.Args
	}
	op, _ := ParseStepOpAndArgs(raw)
	ot, on = resolveObjectIdentity(op, ot, on, am, false)
	return RawStep{index, CanonicalObjectKey(ot, on), ot, on, NormalizePRPath(firstNonEmpty(p.Path, argString(am, "path"))), firstNonEmpty(p.ExpectedETag, argString(am, "expectedEtag")), raw}, nil
}

func StepDedupKey(st RawStep, op string, am map[string]any, ci, si int) string {
	if pfx, ok := simpleObjDedupPrefixes[op]; ok && st.ObjectKey != "" {
		return pfx + st.ObjectKey
	}
	np, ok := NormalizePRPath(st.Path), st.ObjectKey
	switch op {
	case "sap_write_class_part":
		if p := strings.ToLower(argString(am, "part")); ok != "" && p != "" {
			return "class_part|" + ok + "|" + p
		}
		if np != "" {
			return "class_part_path|" + np
		}
	case "", "sap_write_source":
		if ok != "" {
			if m := StepFieldFromRaw(st.Raw, am, "method"); m != "" {
				return "write_method|" + ok + "|" + m
			}
			if sec := StepFieldFromRaw(st.Raw, am, "section"); sec != "" {
				return "write_section|" + ok + "|" + sec
			}
			return "write_source|" + ok
		}
		if np != "" {
			return "write_path|" + np
		}
	case "sap_write_class_method":
		if m := strings.ToUpper(argString(am, "method")); ok != "" && m != "" {
			return "write_cls_method|" + ok + "|" + m
		}
	case "sap_create_class_component", "sap_create_interface_component", "sap_delete_class_component", "sap_move_method_visibility":
		if c := strings.ToUpper(firstNonEmptyArg(am, "component", "method")); ok != "" && c != "" {
			return op + "|" + ok + "|" + c
		}
	case "sap_create_transport", "sap_install_bridge":
		return strings.TrimPrefix(op, "sap_")
	case "sap_create_transport_task", "sap_update_transport_description":
		return op + "|" + strings.ToUpper(argString(am, "transport"))
	case "sap_delete_editor_buffer":
		if k := firstNonEmpty(ok, strings.ToUpper(argString(am, "name"))); k != "" {
			return "delete_buf|" + k
		}
	}
	return fmt.Sprintf("op|%d|%d|%s|%s", ci, si, op, ok)
}

func DefaultOpForType(objType string) string {
	return defaultOpByType[publishorder.CanonicalType(objType)]
}
func StepTierRank(op, objType string) (int, int) {
	if tier, err := publishorder.ClassifyStep(publishorder.Step{Name: op, Summary: &publishorder.StepSummary{Target: &publishorder.Target{Type: objType, Name: "Z"}}}); err == nil {
		return tier.Tier, tier.SubTierRank
	}
	if publishorder.IsDeleteOp(op) {
		return publishorder.DeleteTier, publishorder.SubTierRank("9i")
	}
	if info, ok := publishorder.TierFor(objType); ok {
		return info.Tier, publishorder.SubTierRank(info.SubTier)
	}
	return 8, 99
}
func LookupStepETag(st RawStep, etags map[string]string) string {
	if len(etags) == 0 {
		return ""
	}
	if IsClassMethodStep(st) {
		if mk := StepClassMethodETagKey(st); mk != "" {
			return strings.TrimSpace(etags[mk])
		}
		return ""
	}
	if v := strings.TrimSpace(etags[NormalizePRPath(st.Path)]); v != "" {
		return v
	}
	if IsClassPartStep(st) {
		return strings.TrimSpace(etags[StepClassPartETagKey(st)])
	}
	return firstNonEmpty(etags[st.ObjectKey], etags[CanonicalObjectKey(st.ObjectType, st.ObjectName)])
}
func ApplyStepBaseETags(st *RawStep, etags, baseNorm map[string]string) {
	if st == nil || etags == nil {
		return
	}
	if IsClassMethodStep(*st) {
		st.ExpectedETag = cmp.Or(LookupStepETag(*st, etags), st.ExpectedETag)
		return
	}
	if _, inBase := baseNorm[NormalizePRPath(st.Path)]; strings.EqualFold(st.ExpectedETag, "new") && !inBase {
		return
	}
	st.ExpectedETag = cmp.Or(LookupStepETag(*st, etags), st.ExpectedETag)
}
func normalizePRFileMap(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]string, len(in))
	for k, v := range in {
		if p := NormalizePRPath(k); p != "" {
			out[p] = v
		}
	}
	return out
}

func buildPRObjectPathIndex(pr PRInput, commits []CommitInput) (map[string]ObjectPathInfo, map[string][]string, map[string]bool) {
	p2o, o2p, seenPair, seenAny := map[string]ObjectPathInfo{}, map[string][]string{}, map[string]bool{}, map[string]bool{}
	add := func(rp, rt, rn string, markSeen bool) {
		p := NormalizePRPath(rp)
		if p == "" {
			return
		}
		if markSeen {
			seenAny[p] = true
		}
		info := InferObjectFromPath(p)
		if t, n := CanonicalObjectType(rt), trimUpper(rn); t != "" && n != "" {
			info.ObjectType, info.ObjectName, info.ObjectKey = t, n, CanonicalObjectKey(t, n)
		}
		if info.ObjectKey != "" {
			p2o[p] = info
			if pair := info.ObjectKey + "|" + p; !seenPair[pair] {
				seenPair[pair], o2p[info.ObjectKey] = true, append(o2p[info.ObjectKey], p)
			}
		}
	}
	for p := range pr.BaseBaseline {
		add(p, "", "", false)
	}
	for i, c := range commits {
		for idx, files := range []map[string]string{c.BeforeFiles, c.AfterFiles} {
			for p := range files {
				if idx != 0 || i != 0 || !c.ReplaceSteps {
					add(p, "", "", true)
				}
			}
		}
		for _, o := range c.TouchedObjects {
			for _, p := range o.Paths {
				add(p, o.ObjectType, o.ObjectName, false)
			}
		}
	}
	return p2o, o2p, seenAny
}

func resolveRawStepPath(st RawStep, op string, am map[string]any, o2p map[string][]string) string {
	if p := NormalizePRPath(st.Path); p != "" {
		return p
	}
	paths := o2p[st.ObjectKey]
	if st.ObjectKey == "" || len(paths) == 0 {
		return ""
	}
	var match func(string) bool
	switch op {
	case "sap_write_class_part":
		if part := strings.ToLower(argString(am, "part")); part != "" {
			match = func(p string) bool { return strings.HasSuffix(strings.ToLower(p), ".clas."+part+".abap") }
		}
	case "", "sap_write_source":
		match = func(p string) bool { _, _, ok := ParseClassPartSuffix(p); return !ok }
	default:
		if len(paths) == 1 {
			return paths[0]
		}
	}
	if match != nil {
		if i := slices.IndexFunc(paths, match); i >= 0 {
			return paths[i]
		}
	}
	return ""
}

func ExtractCommitRawSteps(c CommitInput) ([]RawStep, error) {
	if len(c.Steps) > 0 {
		out := make([]RawStep, len(c.Steps))
		for i, raw := range c.Steps {
			st, err := ParseRawStepChecked(raw, i)
			if err != nil {
				return nil, fmt.Errorf("commit %s: %w", c.OID, err)
			}
			out[i] = st
		}
		return out, nil
	}
	out := make([]RawStep, 0, len(c.TouchedObjects))
	for _, o := range c.TouchedObjects {
		ct, name := CanonicalObjectType(o.ObjectType), trimUpper(o.ObjectName)
		key := CanonicalObjectKey(ct, name)
		if len(o.Paths) == 0 {
			out = append(out, RawStep{len(out), key, ct, name, "", "", nil})
		}
		for _, rp := range o.Paths {
			p := NormalizePRPath(rp)
			var raw json.RawMessage
			if _, part, isPart := ParseClassPartSuffix(p); isPart && ct == "CLASS" {
				raw, _ = json.Marshal(map[string]any{"tool": "sap_write_class_part", "args": map[string]any{"name": name, "part": part}, "path": p})
			}
			out = append(out, RawStep{len(out), key, ct, name, p, "", raw})
		}
	}
	return out, nil
}

func inheritRawCreationArgs(prev, curr plannedRawStep, baseNorm map[string]string) plannedRawStep {
	curr.step.Path = firstNonEmpty(curr.step.Path, prev.step.Path)
	if np := NormalizePRPath(curr.step.Path); prev.step.ExpectedETag == "new" && np != "" && baseNorm[np] == "" {
		curr.step.ExpectedETag = "new"
	} else {
		curr.step.ExpectedETag = cmp.Or(curr.step.ExpectedETag, prev.step.ExpectedETag)
	}
	if curr.step.ExpectedETag == "new" && prev.argMap != nil {
		if parsed := rawJSONMap(curr.step.Raw); parsed != nil {
			ak, da := rawArgsEntry(parsed)
			changed := false
			for _, f := range []string{"packageName", "description"} {
				if da != nil && argString(da, f) == "" && argString(prev.argMap, f) != "" {
					da[f], changed = argString(prev.argMap, f), true
				}
			}
			if changed {
				parsed[ak] = da
				if raw, err := json.Marshal(parsed); err == nil {
					curr.step.Raw, curr.argMap = raw, da
				}
			}
		}
	}
	return curr
}

func isSupersededByDelete(e plannedRawStep, delOp, delKey string) bool {
	if delKey == "" || e.step.ObjectKey != delKey {
		return false
	}
	if delOp == "sap_delete_ddic" {
		return slices.Contains([]string{"sap_write_ddic", "sap_patch_structure", "sap_move_object_package", "sap_record_object", "sap_activate"}, e.opName)
	}
	return delOp == "sap_delete_object" && slices.Contains([]string{"", "sap_write_source", "sap_write_class_part", "sap_write_class_method", "sap_write_class_blocks", "sap_write_class_texts", "sap_create_class_component", "sap_create_interface_component", "sap_delete_class_component", "sap_move_method_visibility", "sap_create_package", "sap_create_function_module", "sap_create_function_group", "sap_move_object_package", "sap_record_object", "sap_activate", "sap_revert_source"}, e.opName)
}
func isNonFileStep(st RawStep, op string, baseNorm, afterNorm map[string]string, seenAny map[string]bool, o2p map[string][]string) bool {
	if slices.Contains([]string{"", "sap_write_source", "sap_write_class_part", "sap_write_class_method", "sap_write_class_blocks", "sap_write_ddic"}, op) {
		return false
	}
	if !publishorder.IsDeleteOp(op) {
		return true
	}
	isSnap := func(p string) bool {
		_, ib := baseNorm[p]
		_, ia := afterNorm[p]
		return p != "" && ((ib && !ia) || (!ib && !ia && seenAny[p]))
	}
	return !isSnap(NormalizePRPath(st.Path)) && !slices.ContainsFunc(o2p[st.ObjectKey], isSnap)
}

func aggregatePRPlan(pr PRInput) (prPlanAgg, error) {
	idxs := EffectiveCommitIndices(pr.Commits, pr.HeadCommitOID)
	if len(idxs) == 0 {
		return prPlanAgg{}, newPlanError(ErrCodeEmptySteps, "pull request has no commits", nil)
	}
	commits := make([]CommitInput, len(idxs))
	for i, idx := range idxs {
		commits[i] = pr.Commits[idx]
	}
	head := &commits[len(commits)-1]
	baseNorm, afterNorm := normalizePRFileMap(pr.BaseBaseline), normalizePRFileMap(head.AfterFiles)
	p2o, o2p, seenAny := buildPRObjectPathIndex(pr, commits)
	agg := prPlanAgg{head: head, commits: commits, baseNorm: baseNorm, afterNorm: afterNorm, p2o: p2o, o2p: o2p}
	stepPaths := func(st RawStep) []string {
		if st.Path != "" {
			return []string{st.Path}
		}
		return o2p[st.ObjectKey]
	}
	var planned []plannedRawStep
	var prevAfter map[string]string
	fileBacked, prunedNF := map[string]bool{}, map[string]string{}
	for ci := range commits {
		cAfter := normalizePRFileMap(commits[ci].AfterFiles)
		maps.DeleteFunc(prunedNF, func(p, sha string) bool { return cAfter[p] != sha })
		cSteps, err := ExtractCommitRawSteps(commits[ci])
		if err != nil {
			return agg, newPlanError(ErrCodeInvalidStep, err.Error(), nil, err)
		}
		parsed, hasNF := make([]plannedRawStep, 0, len(cSteps)), false
		for si, st := range cSteps {
			op, am := ParseStepOpAndArgs(st.Raw)
			st.Path = firstNonEmpty(st.Path, resolveRawStepPath(st, op, am, o2p))
			nf := isNonFileStep(st, op, baseNorm, afterNorm, seenAny, o2p)
			hasNF, parsed = hasNF || nf, append(parsed, plannedRawStep{st, op, StepDedupKey(st, op, am, ci, si), am, nf})
		}
		if ci > 0 && len(commits[ci].Steps) > 0 {
			hasFileDiff := false
			if !hasNF {
				prev := normalizePRFileMap(commits[ci].BeforeFiles)
				if len(prev) == 0 {
					prev = prevAfter
				}
				if len(prev) > 0 || len(cAfter) > 0 {
					hasFileDiff = !maps.Equal(prev, cAfter)
				} else {
					hasFileDiff = slices.ContainsFunc(parsed, func(e plannedRawStep) bool {
						idx := slices.IndexFunc(planned, func(p plannedRawStep) bool { return !p.nonFile && p.dedup == e.dedup })
						return !e.nonFile && (idx < 0 || !bytes.Equal(bytes.TrimSpace(planned[idx].step.Raw), bytes.TrimSpace(e.step.Raw)))
					})
				}
			}
			if hasNF || !hasFileDiff {
				snap := cAfter
				if len(snap) == 0 {
					snap = prevAfter
				}
				planned = slices.DeleteFunc(planned, func(e plannedRawStep) bool {
					if !e.nonFile {
						return false
					}
					for _, rp := range stepPaths(e.step) {
						if p := NormalizePRPath(rp); p != "" && !fileBacked[p] && snap[p] != "" {
							prunedNF[p] = snap[p]
						}
					}
					return true
				})
			}
		}
		prevAfter = cAfter
		for _, curr := range parsed {
			st, op, am, key := curr.step, curr.opName, curr.argMap, curr.dedup
			if !curr.nonFile {
				if p := NormalizePRPath(st.Path); p != "" {
					fileBacked[p] = true
					delete(prunedNF, p)
				}
			} else if !publishorder.IsDeleteOp(op) {
				for _, opP := range stepPaths(st) {
					delete(prunedNF, NormalizePRPath(opP))
				}
			}
			switch {
			case publishorder.IsDeleteOp(op) && st.ObjectKey != "":
				planned = slices.DeleteFunc(planned, func(e plannedRawStep) bool { return isSupersededByDelete(e, op, st.ObjectKey) })
			case isFullSourceStep(op, st.Raw, am) && st.ObjectKey != "":
				ok := st.ObjectKey
				planned = slices.DeleteFunc(planned, func(e plannedRawStep) bool {
					return e.dedup == "delete_obj|"+ok || strings.HasPrefix(e.dedup, "write_method|"+ok+"|") || strings.HasPrefix(e.dedup, "write_section|"+ok+"|") || strings.HasPrefix(e.dedup, "write_cls_method|"+ok+"|") || (e.opName == "sap_write_class_blocks" && e.step.ObjectKey == ok)
				})
			case (op == "" || op == "sap_write_source") && st.ObjectKey != "" && StepFieldFromRaw(st.Raw, am, "method") != "" && slices.ContainsFunc(planned, func(e plannedRawStep) bool { return e.dedup == "write_source|"+st.ObjectKey }):
				continue
			case op == "sap_write_ddic" && st.ObjectKey != "":
				planned = slices.DeleteFunc(planned, func(e plannedRawStep) bool { return e.dedup == "delete_ddic|"+st.ObjectKey })
			}
			if idx := slices.IndexFunc(planned, func(e plannedRawStep) bool { return e.dedup == key }); idx >= 0 {
				planned[idx] = inheritRawCreationArgs(planned[idx], curr, baseNorm)
			} else {
				planned = append(planned, curr)
			}
		}
	}
	allowedMeth, fullCls := map[string]map[string]bool{}, map[string]bool{}
	for _, ref := range head.TouchedObjects {
		if k := firstNonEmpty(ref.ObjectKey, CanonicalObjectKey(ref.ObjectType, ref.ObjectName)); k != "" {
			if len(ref.Methods) == 0 {
				fullCls[k] = true
				delete(allowedMeth, k)
			} else if !fullCls[k] {
				if allowedMeth[k] == nil {
					allowedMeth[k] = map[string]bool{}
				}
				for _, m := range ref.Methods {
					if up := trimUpper(m); up != "" {
						allowedMeth[k][up] = true
					}
				}
			}
		}
	}
	out := make([]RawStep, 0, len(planned))
	for _, e := range planned {
		st, p := e.step, NormalizePRPath(e.step.Path)
		fullFile := isFullSourceStep(e.opName, st.Raw, e.argMap) || slices.Contains([]string{"sap_write_class_part", "sap_write_ddic", "sap_create_package", "sap_create_function_group"}, e.opName) || publishorder.IsDeleteOp(e.opName)
		if p != "" && (fullFile || IsClassMethodStep(st)) {
			bSHA, ib := baseNorm[p]
			aSHA, ia := afterNorm[p]
			if (ib && ia && bSHA == aSHA) || (fullFile && !ib && !ia && seenAny[p]) || (!fullFile && ib && !ia && (len(afterNorm) > 0 || seenAny[p])) {
				agg.dropped = true
				continue
			}
			if fullFile && ib && !ia && !publishorder.IsDeleteOp(e.opName) && (len(afterNorm) > 0 || seenAny[p]) {
				continue
			}
			if !fullFile && ib && ia && st.ObjectKey != "" && allowedMeth[st.ObjectKey] != nil {
				if m := StepFieldFromRaw(st.Raw, e.argMap, "method"); m != "" && !allowedMeth[st.ObjectKey][m] {
					agg.dropped = true
					continue
				}
			}
		} else if p == "" && publishorder.IsDeleteOp(e.opName) && st.ObjectKey != "" {
			if paths := o2p[st.ObjectKey]; len(paths) > 0 && !slices.ContainsFunc(paths, func(opP string) bool { _, ib := baseNorm[opP]; return ib || afterNorm[opP] != "" || !seenAny[opP] }) {
				agg.dropped = true
				continue
			}
		}
		if strings.TrimSpace(pr.DependsOn) != "" && strings.EqualFold(st.ExpectedETag, "new") && !IsClassMethodStep(st) {
			if v := LookupStepETag(st, pr.StepBaseETags); v != "" && !strings.EqualFold(v, "new") && strings.Trim(strings.Trim(v, `"`), "0") != "" {
				st.ExpectedETag = v
			}
		}
		ApplyStepBaseETags(&st, pr.StepBaseETags, baseNorm)
		st.Index, out = len(out), append(out, st)
	}
	agg.steps, agg.prunedNF = out, prunedNF
	return agg, nil
}
func AggregatePRSteps(pr PRInput) ([]RawStep, *CommitInput, bool, error) {
	agg, err := aggregatePRPlan(pr)
	return agg.steps, agg.head, agg.dropped, err
}

func VerifyPRCompleteness(pr PRInput, steps []RawStep) []CompletenessIssue {
	agg, _ := aggregatePRPlan(pr)
	if len(agg.commits) == 0 {
		return nil
	}
	seen, changed := map[string]bool{}, []string(nil)
	for _, m := range []map[string]string{agg.baseNorm, agg.afterNorm} {
		for p := range m {
			if !seen[p] && agg.baseNorm[p] != agg.afterNorm[p] {
				seen[p], changed = true, append(changed, p)
			}
		}
	}
	if len(changed) == 0 || (len(agg.afterNorm) == 0 && !slices.ContainsFunc(agg.commits, func(c CommitInput) bool { return len(c.AfterFiles) > 0 || (!c.ReplaceSteps && len(c.BeforeFiles) > 0) })) {
		return nil
	}
	slices.Sort(changed)
	cov := map[string]bool{}
	for _, st := range steps {
		op, am := ParseStepOpAndArgs(st.Raw)
		isDel := publishorder.IsDeleteOp(op)
		if p := firstNonEmpty(NormalizePRPath(st.Path), resolveRawStepPath(st, op, am, agg.o2p)); p != "" {
			cov[map[bool]string{false: "P:", true: "DP:"}[isDel]+p] = true
		}
		if st.ObjectKey != "" {
			if isDel {
				cov["DO:"+st.ObjectKey] = true
			} else if op == "sap_write_class_part" {
				if pt := strings.ToLower(argString(am, "part")); pt != "" {
					cov["PT:"+st.ObjectKey+"|"+pt] = true
				}
			} else {
				cov["O:"+st.ObjectKey] = true
				if isFullSourceStep(op, st.Raw, am) {
					if rawParts, ok := am["classParts"].(map[string]any); ok {
						for pt := range rawParts {
							if normPt := strings.ToLower(strings.TrimSpace(pt)); normPt != "" {
								cov["PT:"+st.ObjectKey+"|"+normPt] = true
							}
						}
					}
				}
			}
		}
	}
	var issues []CompletenessIssue
	for _, p := range changed {
		bSHA, aSHA := agg.baseNorm[p], agg.afterNorm[p]
		if agg.prunedNF[p] != "" && aSHA == agg.prunedNF[p] {
			continue
		}
		status := "modified"
		if bSHA == "" && aSHA != "" {
			status = "added"
		} else if bSHA != "" && aSHA == "" {
			status = "deleted"
		}
		info := agg.p2o[p]
		if info.ObjectKey == "" {
			info = InferObjectFromPath(p)
		}
		lbl := p
		if info.ObjectKey != "" {
			lbl = fmt.Sprintf("%s (%s)", info.ObjectKey, p)
		}
		if status == "deleted" && !cov["DP:"+p] && (info.ObjectKey == "" || !cov["DO:"+info.ObjectKey]) {
			issues = append(issues, CompletenessIssue{info.ObjectKey, p, status, "missing_delete_step", fmt.Sprintf("%s: deleted in final diff but has no delete step in merge plan", lbl)})
		} else if status != "deleted" && !cov["P:"+p] && !(info.ObjectKey != "" && ((info.Part != "" && cov["PT:"+info.ObjectKey+"|"+info.Part]) || (info.Part == "" && cov["O:"+info.ObjectKey]))) {
			issues = append(issues, CompletenessIssue{info.ObjectKey, p, status, "missing_from_merge_plan", fmt.Sprintf("%s: present in final diff (%s) but missing from merge plan", lbl, status)})
		}
	}
	return issues
}

func ResolvePRTransportPolicy(reqTR, resTR, desc string) TransportPolicy {
	reqTR, resTR, desc = trimUpper(reqTR), trimUpper(resTR), strings.TrimSpace(desc)
	if resTR != "" && canonical.IsValidTransport(resTR) {
		if reqTR == NewTransportSentinel {
			return TransportPolicy{TransportModeCreateNew, NewTransportSentinel, resTR, desc, false}
		}
		if reqTR == InheritParentTransportSentinel {
			return TransportPolicy{TransportModeInheritParent, InheritParentTransportSentinel, resTR, desc, false}
		}
		return TransportPolicy{TransportModeExplicit, resTR, resTR, desc, false}
	}
	if reqTR == InheritParentTransportSentinel {
		return TransportPolicy{TransportModeInheritParent, InheritParentTransportSentinel, "", desc, false}
	}
	if reqTR != "" && canonical.IsValidTransport(reqTR) {
		return TransportPolicy{TransportModeExplicit, reqTR, "", desc, false}
	}
	return TransportPolicy{TransportModeCreateNew, NewTransportSentinel, "", desc, false}
}

func CompileAndOrderRawSteps(pr *PRInput, steps []RawStep, head *CommitInput, syncedFiles map[string]string, readBlob func(string) ([]byte, error)) ([]RawStep, []int, *PublicationPlan, error) {
	if len(steps) == 0 {
		return steps, nil, nil, nil
	}
	blobs := make([]string, len(steps))
	if readBlob != nil && (head != nil || len(syncedFiles) > 0) {
		for i, st := range steps {
			if st.Path == "" {
				continue
			}
			sha, hasSynced := syncedFiles[st.Path]
			if hasSynced {
				if sha = strings.TrimSpace(sha); sha == "" {
					return steps, nil, nil, newPlanError(ErrCodeInvalidInput, fmt.Sprintf("empty synced target blob sha for %s", st.Path), nil)
				}
			} else if head != nil {
				sha = head.AfterFiles[st.Path]
			}
			if sha != "" {
				data, err := readBlob(sha)
				if err != nil {
					return steps, nil, nil, fmt.Errorf("failed to read blob %s for %s: %w", sha, st.Path, err)
				}
				blobs[i] = string(data)
			}
		}
	}
	var order []int
	var compiled *PublicationPlan
	cycleKeys, inputs, canCompile := map[string]bool{}, make([]StepInput, len(steps)), true
	for i, st := range steps {
		op, args := ParseStepOpAndArgs(st.Raw)
		if op == "" {
			if op = DefaultOpForType(st.ObjectType); st.ObjectType == "" || st.ObjectName == "" || op == "" {
				canCompile = false
				break
			}
		}
		ca := maps.Clone(args)
		if ca == nil {
			ca = map[string]any{}
		}
		if blobs[i] != "" {
			if _, ok := ca["source"]; !ok {
				ca["source"] = blobs[i]
			}
		}
		inputs[i] = StepInput{op, st.ObjectType, st.ObjectName, st.Path, st.ExpectedETag, ca, nil, nil}
	}
	if canCompile {
		env, profID, prID, cOID, cHash, tp := spec.EnvDEV, "default", "", "", "", TransportPolicy{Mode: TransportModeCreateNew}
		var baseETags map[string]string
		if pr != nil {
			prID, profID, baseETags = pr.ID, cmp.Or(strings.TrimSpace(pr.ProfileID), "default"), pr.StepBaseETags
			if strings.EqualFold(strings.TrimSpace(pr.BaseEnv), "TEST") {
				env = spec.EnvTEST
			}
			tp = ResolvePRTransportPolicy(pr.RequestedTransport, pr.ResolvedTransport, pr.TransportDescription)
		}
		if head != nil {
			cOID, cHash = head.OID, head.ContentHash
		}
		if c, err := Compile(CompileInput{prID, cOID, cHash, "", profID, env, tp, baseETags, inputs, nil}); err == nil && c.StepCount() == len(steps) {
			compiled = &c
			cSteps := c.Steps()
			order = make([]int, len(cSteps))
			for i, cs := range cSteps {
				order[i] = cs.SourceIndex()
			}
			for _, grp := range c.CycleWarnings() {
				for _, k := range grp {
					cycleKeys[k] = true
				}
				var slots, srcIdxs []int
				sameTier, refT, refS := len(grp) >= 2, 0, 0
				for pos, cs := range cSteps {
					if !sameTier || !slices.Contains(grp, cs.ObjectKey()) {
						continue
					}
					op, _ := ParseStepOpAndArgs(steps[order[pos]].Raw)
					if t, sub := StepTierRank(op, steps[order[pos]].ObjectType); len(slots) == 0 {
						refT, refS = t, sub
					} else if t != refT || sub != refS {
						sameTier = false
						break
					}
					slots, srcIdxs = append(slots, pos), append(srcIdxs, order[pos])
				}
				if sameTier && len(slots) >= 2 {
					slices.Sort(srcIdxs)
					for i, pos := range slots {
						order[pos] = srcIdxs[i]
					}
				}
			}
		}
	}
	if order == nil {
		if len(steps) <= 1 {
			return steps, nil, nil, nil
		}
		order, tr, sr := make([]int, len(steps)), make([]int, len(steps)), make([]int, len(steps))
		for i, st := range steps {
			op, _ := ParseStepOpAndArgs(st.Raw)
			order[i] = i
			tr[i], sr[i] = StepTierRank(op, st.ObjectType)
		}
		slices.SortFunc(order, func(a, b int) int { return cmp.Or(tr[a]-tr[b], sr[a]-sr[b], a-b) })
	}
	out, cands, srcMap, cycleIdx := make([]RawStep, len(steps)), make([]int, 0, len(steps)), make(map[int]string, len(steps)), []int(nil)
	for i, srcIdx := range order {
		st := steps[srcIdx]
		st.Index = i
		out[i] = st
		if _, ok := IsPrimaryCyclicWriteStep(st); ok {
			cands, srcMap[i] = append(cands, i), rawStepSourceText(st, blobs[srcIdx])
			if cycleKeys[st.ObjectKey] {
				cycleIdx = append(cycleIdx, i)
			}
		}
	}
	for _, c := range PartitionCycleIndicesSCC(out, cands, srcMap) {
		cycleIdx = append(cycleIdx, c...)
	}
	slices.Sort(cycleIdx)
	return out, slices.Compact(cycleIdx), compiled, nil
}

func rawStepSourceText(st RawStep, blob string) string {
	if blob != "" {
		return blob
	}
	_, args := ParseStepOpAndArgs(st.Raw)
	if src := argString(args, "source"); src != "" {
		return src
	}
	switch v := args["lines"].(type) {
	case []string:
		return strings.Join(v, "\n")
	case []any:
		lines := make([]string, 0, len(v))
		for _, item := range v {
			if s, ok := item.(string); ok {
				lines = append(lines, s)
			}
		}
		return strings.Join(lines, "\n")
	}
	return ""
}
func IsPrimaryCyclicWriteStep(st RawStep) (string, bool) {
	op, args := ParseStepOpAndArgs(st.Raw)
	ct := publishorder.CanonicalType(st.ObjectType)
	if publishorder.IsDeleteOp(op) || (op != "" && op != "sap_write_source") || StepMethod(st) != "" || argString(args, "method") != "" || argString(args, "section") != "" ||
		(ct != "INTERFACE" && ct != "CLASS") || len(strings.TrimSpace(st.ObjectName)) < 3 {
		return "", false
	}
	return ct, true
}
func PartitionCycleIndicesSCC(steps []RawStep, candidates []int, textByIdx map[int]string) [][]int {
	var nodes []int
	for _, idx := range candidates {
		if idx >= 0 && idx < len(steps) {
			nodes = append(nodes, idx)
		}
	}
	slices.Sort(nodes)
	if nodes = slices.Compact(nodes); len(nodes) < 2 {
		return nil
	}
	names, texts, adj := make(map[int]string, len(nodes)), make(map[int]string, len(nodes)), map[int][]int{}
	for _, idx := range nodes {
		names[idx], texts[idx] = trimUpper(steps[idx].ObjectName), strings.ToUpper(publishorder.StripAbapCommentsAndLiterals(textByIdx[idx]))
	}
	for _, u := range nodes {
		for _, v := range nodes {
			if texts[u] != "" && u != v && len(names[v]) >= 3 && names[v] != names[u] && containsSAPIdent(texts[u], names[v]) {
				adj[u] = append(adj[u], v)
			}
		}
	}
	return tarjanSCC(nodes, func(v int) []int { return adj[v] }, cmp.Compare[int])
}
func containsSAPIdent(text, ident string) bool {
	isID := func(b byte) bool { return (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '_' || b == '/' }
	for start := 0; ; {
		idx := strings.Index(text[start:], ident)
		if idx < 0 {
			return false
		}
		if pos, end := start+idx, start+idx+len(ident); (pos == 0 || !isID(text[pos-1])) && (end >= len(text) || !isID(text[end])) {
			return true
		} else {
			start = pos + 1
		}
	}
}
