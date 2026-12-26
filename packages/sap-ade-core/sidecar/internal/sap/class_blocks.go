package sap

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strings"

	"sap-ade-sidecar/internal/domain/abap"
)

const classBlocksEndpointTemplate = "/api/ide/source/CLASS/{name}/blocks"

var (
	classPartKeys     = map[string]string{"locals_def": "CINC CCDEF", "locals_imp": "CINC CCIMP", "macros": "CINC CCMAC", "testclasses": "CINC CCAU"}
	sectionKeys       = map[string]string{"public": "CPUB", "protected": "CPRO", "private": "CPRI"}
	sectionCTSMap     = map[string][]string{"PUBLIC": {"CLSD", "CPUB"}, "2": {"CLSD", "CPUB"}, "PROTECTED": {"CPRO"}, "1": {"CPRO"}, "PRIVATE": {"CPRI"}, "0": {"CPRI"}}
	blockMethodHeader = regexp.MustCompile(`(?i)^METHOD[ \t]+([A-Z_/][A-Z0-9_~/]*)[ \t]*\.`)
)

type (
	classBlock struct {
		Section      string   `json:"section,omitempty"`
		Method       string   `json:"method,omitempty"`
		Part         string   `json:"part,omitempty"`
		Lines        []string `json:"lines"`
		ExpectedETag *string  `json:"expectedEtag"`
	}
	classBlocksPlan struct {
		target    Target
		transport selectedTransport
		status    *objectStatus
		body      Object
		blocks    []classBlock
		ctsKeys   []string
		previews  []Object
		changed   bool
	}
)

func (b classBlock) key() string {
	return cmp.Or(sectionKeys[b.Section], condStr(b.Method != "", "METH "+b.Method, ""), classPartKeys[b.Part])
}
func sectionCTSKeys(visibility string) []string { return sectionCTSMap[upperTrim(visibility)] }
func (b classBlock) ctsKeys() []string {
	if b.Section != "" {
		return sectionCTSKeys(b.Section)
	}
	if key := b.key(); key != "" {
		return []string{key}
	}
	return nil
}
func uniqueSortedStrings(items []string) []string {
	seen, out := make(map[string]bool, len(items)), make([]string, 0, len(items))
	for _, raw := range items {
		if k := ctsPartKey(raw); k != "" && !seen[k] {
			seen[k], out = true, append(out, k)
		}
	}
	if len(out) == 0 {
		return nil
	}
	sort.Strings(out)
	return out
}
func ctsScopeMetadata(occupancy Object, selectedParent string, keys []string) (string, []string, []Object) {
	parts := uniqueSortedStrings(keys)
	if len(parts) == 0 {
		return "whole", nil, nil
	}
	parent, seen := upperTrim(selectedParent), map[[3]string]bool{}
	var foreign []Object
	for _, raw := range list(occupancy, "entries") {
		entry, ok := raw.(Object)
		if !ok || !boolean(entry, "modifiable") {
			continue
		}
		partKey, trkorr := ctsPartKey(entry["part"]), upperTrim(str(entry, "trkorr"))
		if strings.HasPrefix(partKey, "REPT") || (parent != "" && trkorr == parent) || classCTSPartOverlaps(entry, parts) {
			continue
		}
		owner := strings.TrimSpace(str(entry, "owner"))
		if dk := [3]string{trkorr, owner, partKey}; !seen[dk] {
			seen[dk], foreign = true, append(foreign, Object{"trkorr": trkorr, "owner": owner, "part": partKey})
		}
	}
	sort.Slice(foreign, func(i, j int) bool {
		return cmp.Or(cmp.Compare(str(foreign[i], "trkorr"), str(foreign[j], "trkorr")), cmp.Compare(str(foreign[i], "part"), str(foreign[j], "part")), cmp.Compare(str(foreign[i], "owner"), str(foreign[j], "owner"))) < 0
	})
	return "granular", parts, foreign
}
func ctsPartKey(part any) string {
	value, _ := part.(string)
	return strings.ToUpper(strings.Join(strings.Fields(value), " "))
}
func classCTSPartOverlaps(entry Object, keys []string) bool {
	part := ctsPartKey(entry["part"])
	return len(keys) == 0 || part == "" || slices.Contains(keys, part)
}
func (b classBlock) request() Object {
	p := Object{"lines": b.Lines, "etag": b.ExpectedETag}
	setNonEmpty(p, "section", b.Section)
	setNonEmpty(p, "method", b.Method)
	setNonEmpty(p, "part", b.Part)
	return p
}

func (w *Workflow) ReadClassPart(ctx context.Context, in Input) (any, error) {
	t, err := normalize(in.Target)
	if err != nil {
		return nil, err
	}
	if t.Type != "CLASS" || classPartKeys[in.Part] == "" {
		return nil, problem("INVALID_TARGET", "Choose a valid class-pool part")
	}
	res, err := w.readClassBlock(ctx, t, classBlock{Part: in.Part})
	var e *ToolError
	if errors.As(err, &e) && e.Code == "HTTP_404" {
		if !e.objectAbsent {
			return nil, problem("GATEWAY_404", "The gateway returned HTTP 404 without confirming class-pool part absence. Check that it exposes the class-part route", Object{"status": http.StatusNotFound, "mutationMayHaveOccurred": false})
		}
		if e.Details == nil {
			e.Details = Object{}
		}
		e.Details["exists"] = false
		return nil, err
	}
	if err == nil && res != nil {
		res["exists"] = true
	}
	return res, err
}
func (w *Workflow) readClassBlock(ctx context.Context, t Target, block classBlock) (Object, error) {
	return runChecked(func() (Object, error) {
		var res Object
		if block.Part != "" {
			res = must(w.API.validated(ctx, "GET", must(sourcePath(t))+"/part/"+url.PathEscape(block.Part), nil, nil, false, classPartResponse))
			failIf(str(res, "name") != t.Name || str(res, "type") != "CLASS" || str(res, "part") != block.Part, "INVALID_RESPONSE", "Class-pool part response belongs to another target")
		} else {
			t.Method, t.Section = block.Method, block.Section
			res = must(w.API.Source(ctx, t, ""))
			failIf(block.Method != "" && (str(res, "type") != "METHOD" || str(res, "name") != t.Name+"."+block.Method), "INVALID_RESPONSE", "Method response belongs to another target")
			failIf(block.Section != "" && (str(res, "name") != t.Name || !strings.EqualFold(str(res, "section"), block.Section)), "INVALID_RESPONSE", "Section response belongs to another target")
		}
		failIf(!etagPattern.MatchString(str(res, "etag")), "INVALID_RESPONSE", "Backend did not provide a valid ETag for the class block")
		return res, nil
	})
}
func validateClassBlock(b classBlock) error {
	d := Object{"block": b.key()}
	switch {
	case b.ExpectedETag == nil && b.Part == "" || b.ExpectedETag != nil && !etagPattern.MatchString(*b.ExpectedETag):
		return problem("INVALID_ETAG", "Use each block's quoted ETag. Use null only for a class-pool part without code", d)
	case len(b.Lines) == 0:
		return problem("INVALID_SOURCE", "Every class block requires a nonempty array of lines", d)
	case slices.ContainsFunc(b.Lines, func(l string) bool { return strings.ContainsAny(l, "\r\n\x00") }):
		return problem("INVALID_SOURCE", "Each line must be free of line breaks and NUL", d)
	case b.Method != "" && !validMethodBlock(b):
		return problem("INVALID_SOURCE", "Supply the matching METHOD and ENDMETHOD wrapper", d)
	}
	return nil
}
func validMethodBlock(b classBlock) bool {
	first := slices.IndexFunc(b.Lines, func(l string) bool { return strings.TrimSpace(l) != "" })
	if first < 0 || !validMethodName(b.Method) {
		return false
	}
	hdr := blockMethodHeader.FindStringSubmatch(strings.TrimSpace(b.Lines[first]))
	_, bare, qual := strings.Cut(b.Method, "~")
	return hdr != nil && (strings.EqualFold(hdr[1], b.Method) || (qual && strings.EqualFold(hdr[1], bare))) && slices.ContainsFunc(b.Lines[first+1:], func(l string) bool { return strings.HasPrefix(upperTrim(l), "ENDMETHOD.") })
}

func (w *Workflow) preflightClassBlocks(ctx context.Context, in Input, withDiff bool) (*classBlocksPlan, error) {
	return runChecked(func() (*classBlocksPlan, error) {
		t, blocks := must(w.normalizeWritable(Target{Type: "CLASS", Name: in.Name})), slices.Concat(in.Sections, in.Methods, in.Parts)
		failIf(len(blocks) == 0, "INVALID_ARGUMENTS", "Supply at least one class block")
		keys, ctsKeys := map[string]bool{}, []string(nil)
		for i := range blocks {
			b := &blocks[i]
			failIf(b.Method != "" && !validMethodName(b.Method), "INVALID_ARGUMENTS", "Invalid class method name")
			b.Method = strings.ToUpper(b.Method)
			failIf(b.key() == "" || keys[b.key()], "INVALID_ARGUMENTS", "Class blocks must have distinct valid identifiers", Object{"block": b.key()})
			keys[b.key()], ctsKeys = true, append(ctsKeys, b.ctsKeys()...)
			abortIf(validateClassBlock(*b))
		}
		befores, blockErrs, steps := make([]Object, len(blocks)), make([]error, len(blocks)), make([]func(), len(blocks))
		for i, blk := range blocks {
			idx, b := i, blk
			steps[idx] = func() { befores[idx], blockErrs[idx] = w.readClassBlock(ctx, t, b) }
		}
		lo, pt := w.parallelPreflight(ctx, t, in.Transport, true, steps...)
		status := must(lo.validate())
		pkg := str(status.Occupancy, "packageName")
		failIf(pkg == "" || pkg == "$TMP", "CLASS_NOT_TRANSPORTABLE", "Batch writes require an existing transportable class")
		ctsKeys = uniqueSortedStrings(ctsKeys)
		selected := must(w.selectTransportPrefetched(ctx, in.Transport, status.Occupancy, false, requireExistingTask, classEdit{keys: ctsKeys, usesResolver: true, isClass: true}, pt))
		p := &classBlocksPlan{target: t, transport: selected, status: status, blocks: blocks, ctsKeys: ctsKeys, body: Object{"transport": selected.number, "sections": []Object{}, "methods": []Object{}, "parts": []Object{}}}
		for i, block := range blocks {
			before, err := befores[i], blockErrs[i]
			if err != nil && !(block.Part != "" && block.ExpectedETag == nil && sapObjectAbsent(err)) {
				abortIf(err)
			}
			if before != nil && (block.ExpectedETag == nil || str(before, "etag") != *block.ExpectedETag) {
				abortIf(staleETag(derefString(block.ExpectedETag), str(before, "etag"), Object{"block": block.key()}))
			}
			previous := lines(before)
			changed := !slices.Equal(previous, block.Lines)
			p.changed = p.changed || changed
			if withDiff {
				p.previews = append(p.previews, Object{"block": block.key(), "expectedEtag": block.ExpectedETag, "changed": changed, "diff": must(unifiedDiffLines(previous, block.Lines)), "beforeText": linesToText(previous), "afterText": linesToText(block.Lines)})
			}
			group := condStr(block.Section != "", "sections", condStr(block.Method != "", "methods", "parts"))
			p.body[group] = append(p.body[group].([]Object), block.request())
		}
		return p, nil
	})
}
func (w *Workflow) PreviewClassBlocks(ctx context.Context, in Input) (any, error) {
	p, err := w.preflightClassBlocks(ctx, in, true)
	if err != nil {
		return nil, err
	}
	ctsScope, ctsParts, foreignDisjoint := ctsScopeMetadata(p.status.Occupancy, p.transport.parent, p.ctsKeys)
	out := Object{"system": w.API.Config.System, "target": p.target, "transport": p.transport.number, "writeState": "ACTIVE", "changed": p.changed, "blocks": p.previews, "locks": p.status.Locks, "occupancy": p.status.Occupancy, "ctsScope": ctsScope, "syntax": Object{"status": "BACKEND_POST_WRITE_CHECK", "checkedSource": "NOT_CHECKED"}, "note": "The backend checks the class after writing all blocks and attempts to restore source on failure. CTS entries may remain."}
	setIf(out, len(ctsParts) > 0, "ctsParts", ctsParts)
	setIf(out, len(foreignDisjoint) > 0, "foreignDisjointParts", foreignDisjoint)
	return out, nil
}
func (w *Workflow) WriteClassBlocks(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		p := must(w.preflightClassBlocks(ctx, in, false))
		if !p.changed {
			w.API.wfLog.Debug(ctx, "workflow class blocks skipped: UNCHANGED", "name", p.target.Name)
			return Object{"status": "UNCHANGED", "mutationPerformed": false}, nil
		}
		return w.submitClassBlocks(ctx, p)
	})
}
func (w *Workflow) submitClassBlocks(ctx context.Context, p *classBlocksPlan) (any, error) {
	return runChecked(func() (any, error) {
		raw := mustAny("write", nil)(w.API.Request(ctx, "PUT", must(sourcePath(p.target))+"/blocks", p.body, nil, true))
		result, _ := raw.(Object)
		w.cache.InvalidateObject(w.API.Config.System, p.target)
		failPIf(str(result, "name") != p.target.Name || str(result, "status") != "CLASS_BLOCKS_WRITTEN" || obj(result, "parts") == nil, "write_response", raw, "INVALID_RESPONSE", "Backend did not confirm the class batch")
		if result["activation"] != nil {
			abortP("activation", result, checkActivation(result["activation"]))
		}
		check := obj(result, "check")
		if result["check"] != nil {
			abortP("repository_check", result, validateResponse(check, syntaxResponse))
			if !syntaxOK(check) || str(check, "checkedSource") != "REPOSITORY" {
				msg, details := formatSyntaxFailure(p.target, check, "SAP did not confirm the repository syntax check")
				details["check"] = check
				failPIf(true, "repository_check", result, "POST_WRITE_CHECK_FAILED", msg, details)
			}
		}
		activation, etag := obj(result, "activation"), str(result, "etag")
		for _, identity := range []any{activation["name"], check["program"]} {
			name, _ := identity.(string)
			failPIf(identity != nil && !strings.EqualFold(name, p.target.Name), "write_response", result, "INVALID_RESPONSE", "Batch verification evidence belongs to a different class")
		}
		failPIf(result["etag"] != nil && !etagPattern.MatchString(etag), "write_response", result, "INVALID_RESPONSE", "Backend returned an invalid full class ETag")
		consolidated := activation["name"] != nil && check["program"] != nil && str(activation, "status") == "ALREADY_ACTIVE" && etag != ""
		verifiedBlocks, verifyResults := make([]Object, len(p.blocks)), make([]VerificationResult, len(p.blocks))
		var steps []func()
		ctsRB := w.appendCTSReadback(ctx, &steps, p.target, p.transport, true, false)
		for i, block := range p.blocks {
			if partTag := str(obj(result, "parts"), block.Part); block.Part != "" && partTag != sourceETag(block.Lines) {
				exp := Object{"block": block.key(), "etag": sourceETag(block.Lines)}
				if partTag == "" {
					return nil, NewUnverifiableResult("block_readback", problem("INVALID_RESPONSE", "Backend did not acknowledge the submitted class-pool part", Object{"block": block.key()}), exp, Object{"block": block.key()}).ToError(result)
				}
				return nil, NewMismatchResult("block_readback", "INVALID_RESPONSE", "Backend did not acknowledge the submitted class-pool part", exp, Object{"block": block.key(), "etag": partTag}, Object{"block": block.key()}).ToError(result)
			}
			if !consolidated {
				idx, blk := i, block
				steps = append(steps, func() { verifiedBlocks[idx], verifyResults[idx] = w.verifyClassBlock(ctx, p.target, blk) })
			}
		}
		runParallel(steps...)
		readback := make([]Object, 0, len(p.blocks))
		for i, block := range p.blocks {
			if consolidated {
				v := Object{"block": block.key(), "readback": "BACKEND_VERIFIED"}
				setNonEmpty(v, "etag", str(obj(result, "parts"), block.Part))
				readback = append(readback, v)
			} else if !verifyResults[i].Verified() {
				return nil, verifyResults[i].ToError(result)
			} else {
				readback = append(readback, verifiedBlocks[i])
			}
		}
		occ, tvr := w.verifyAllLifecycleMembershipResult(ctx, p.target, p.transport, p.ctsKeys, ctsRB)
		if !tvr.Verified() {
			return nil, tvr.ToError(result)
		}
		vr := NewVerifiedResult("block_readback", Object{"target": p.target.Name, "blockCount": len(p.blocks)}, Object{"blocks": readback, "consolidated": consolidated, "transportVerified": true})
		resp := Object{"status": result["status"], "state": "ACTIVE", "mutationPerformed": true, "sourceVerified": vr.Verified(), "syntax": "BACKEND_CHECK_PASSED", "transportVerified": true, "blocks": readback, "occupancy": occ, "write": result, "verification": vr}
		for _, key := range []string{"check", "activation", "etag"} {
			setIf(resp, result[key] != nil, key, result[key])
		}
		return resp, nil
	})
}
func (w *Workflow) verifyClassBlock(ctx context.Context, t Target, b classBlock) (Object, VerificationResult) {
	expected, d := Object{"block": b.key(), "etag": sourceETag(b.Lines), "lineCount": len(b.Lines)}, Object{"block": b.key()}
	actual, err := w.readClassBlock(ctx, t, b)
	if err != nil {
		if b.Part != "" && !slices.ContainsFunc(b.Lines, abapCodeLine) && sapObjectAbsent(err) {
			v := Object{"block": b.key(), "etag": nil, "readback": "NO_CODE"}
			return v, NewVerifiedResult("block_readback", expected, v)
		}
		return nil, NewUnverifiableResult("block_readback", err, expected, d)
	}
	if actual == nil || actual["lines"] == nil {
		return nil, NewUnverifiableResult("block_readback", problem("INVALID_RESPONSE", "Class block readback did not include source lines", d), expected, d)
	}
	if actualLines := lines(actual); !slices.Equal(b.Lines, actualLines) {
		return nil, NewMismatchResult("block_readback", "READBACK_MISMATCH", "SAP returned different text for a written class block", expected, Object{"block": b.key(), "etag": actual["etag"], "lineCount": len(actualLines)}, Object{"block": b.key(), "actualEtag": actual["etag"]})
	}
	v := Object{"block": b.key(), "etag": actual["etag"], "readback": "MATCH"}
	return v, NewVerifiedResult("block_readback", expected, v)
}
func abapCodeLine(line string) bool {
	trimmed := strings.TrimSpace(line)
	return trimmed != "" && !strings.HasPrefix(line, "*") && !strings.HasPrefix(trimmed, "\"")
}
func (w *Workflow) SupportsClassBlocks(ctx context.Context, className string) (bool, error) {
	t, err := normalize(Target{Type: "CLASS", Name: className})
	if err != nil {
		return false, err
	}
	return w.supportsClassBlocks(ctx, t)
}
func (w *Workflow) supportsClassBlocks(ctx context.Context, t Target) (bool, error) {
	path, err := sourcePath(t)
	if err != nil {
		return false, err
	}
	state, _, err := w.probeEndpointSupport(ctx, http.MethodPut, classBlocksEndpointTemplate, path+"/blocks")
	if err != nil || state != endpointSupportUnknown {
		return state == endpointSupportYes, err
	}
	bridgeStatus, bridgeErr := w.API.cachedBridgeStatus(ctx)
	if ctx.Err() != nil {
		return false, notCancelled(ctx)
	}
	if bridgeErr == nil && bridgeStatus != nil {
		caps := obj(bridgeStatus, "capabilities")
		_, hasParamTexts := caps["parameterTexts"].(bool)
		_, hasClassCheck := caps["classCheck"].(bool)
		return hasParamTexts || hasClassCheck, nil
	}
	return false, nil
}
func (w *Workflow) prepareAtomicClassBlocks(ctx context.Context, p *plan) (*classBlocksPlan, []string, string, error) {
	if p.transport.number == "" || strings.EqualFold(strings.TrimSpace(str(p.status.Occupancy, "packageName")), "$TMP") {
		return nil, nil, "local_package", nil
	}
	decomposed, skipReason, ok := abap.DecomposeClassMainChanges(lines(p.current), p.lines)
	if !ok {
		return nil, nil, skipReason, nil
	}
	changedPartOrder := make([]string, 0, len(p.classPartOrder))
	for _, pn := range p.classPartOrder {
		if before := p.classPartsBefore[pn]; before == nil || !slices.Equal(lines(before), p.classParts[pn]) {
			changedPartOrder = append(changedPartOrder, pn)
		}
	}
	if len(changedPartOrder) == 0 {
		return nil, nil, "no_part_changes", nil
	}
	if supported, err := w.supportsClassBlocks(ctx, p.target); err != nil {
		return nil, nil, "", err
	} else if !supported {
		return nil, nil, "blocks_endpoint_unsupported", nil
	}
	nSec, nMeth := len(decomposed.SectionOrder), len(decomposed.MethodOrder)
	reads, errs, steps := make([]Object, nSec+nMeth), make([]error, nSec+nMeth), make([]func(), 0, nSec+nMeth)
	for i, sec := range decomposed.SectionOrder {
		idx, blk := i, classBlock{Section: sec}
		steps = append(steps, func() { reads[idx], errs[idx] = w.readClassBlock(ctx, p.target, blk) })
	}
	for i, meth := range decomposed.MethodOrder {
		idx, blk := nSec+i, classBlock{Method: meth}
		steps = append(steps, func() { reads[idx], errs[idx] = w.readClassBlock(ctx, p.target, blk) })
	}
	runParallel(steps...)
	if ctx.Err() != nil {
		return nil, nil, "", notCancelled(ctx)
	}
	buildAligned := func(kind string, order []string, offset int, align func([]string, string) ([]string, error)) ([]classBlock, string) {
		out := make([]classBlock, 0, len(order))
		for i, name := range order {
			if errs[offset+i] != nil {
				return nil, kind + "_read_failed"
			}
			aligned, err := align(lines(reads[offset+i]), name)
			if err != nil {
				return nil, kind + "_alignment_mismatch"
			}
			et := str(reads[offset+i], "etag")
			blk := classBlock{Lines: aligned, ExpectedETag: &et}
			if kind == "section" {
				blk.Section = name
			} else {
				blk.Method = name
			}
			if validateClassBlock(blk) != nil {
				return nil, kind + "_block_invalid"
			}
			out = append(out, blk)
		}
		return out, ""
	}
	sections, reason := buildAligned("section", decomposed.SectionOrder, 0, func(read []string, sec string) ([]string, error) {
		ch := decomposed.Sections[sec]
		return abap.SectionPayload(read, ch.Before, ch.After)
	})
	if reason != "" {
		return nil, nil, reason, nil
	}
	methods, reason := buildAligned("method", decomposed.MethodOrder, nSec, func(read []string, meth string) ([]string, error) {
		ch := decomposed.Methods[meth]
		return abap.MethodPayload(read, ch.Before, ch.After, meth)
	})
	if reason != "" {
		return nil, nil, reason, nil
	}
	parts := make([]classBlock, 0, len(changedPartOrder))
	for _, pn := range changedPartOrder {
		var etPtr *string
		if before := p.classPartsBefore[pn]; before != nil {
			etPtr = ptr(str(before, "etag"))
		}
		blk := classBlock{Part: pn, Lines: p.classParts[pn], ExpectedETag: etPtr}
		if validateClassBlock(blk) != nil {
			return nil, nil, "part_block_invalid", nil
		}
		parts = append(parts, blk)
	}
	var ctsKeys []string
	toPayloads := func(blks []classBlock) []Object {
		out := make([]Object, 0, len(blks))
		for _, b := range blks {
			ctsKeys, out = append(ctsKeys, b.ctsKeys()...), append(out, b.request())
		}
		return out
	}
	body := Object{"transport": p.transport.number, "sections": toPayloads(sections), "methods": toPayloads(methods), "parts": toPayloads(parts)}
	return &classBlocksPlan{target: p.target, transport: p.transport, status: p.status, blocks: slices.Concat(sections, methods, parts), ctsKeys: uniqueSortedStrings(ctsKeys), changed: true, body: body}, changedPartOrder, "", nil
}
func (w *Workflow) writeSourceAtomicBlocks(ctx context.Context, p *plan, bp *classBlocksPlan, changedPartOrder []string) (Object, error) {
	return runChecked(func() (Object, error) {
		w.API.wfLog.Debug(ctx, "workflow atomic class blocks write", "name", p.target.Name, "blocks", len(bp.blocks), "parts", changedPartOrder)
		rawBlocks, err := w.submitClassBlocks(ctx, bp)
		if err != nil {
			attachToolErrorDetails(err, Object{"atomicBlocks": true})
			return nil, err
		}
		blocksRes, _ := rawBlocks.(Object)
		writeObj := blocksRes["write"]
		actual, actualLines, normalized, rbErr := w.verifySourceReadback(ctx, p.target, "", p.lines, false, "")
		abortP("readback", writeObj, rbErr)
		if actual == nil || actualLines == nil {
			var actualETag any
			var gotLines []string
			if actual != nil {
				actualETag, gotLines = actual["etag"], lines(actual)
			}
			pErr := partial(problem("READBACK_MISMATCH", "Class blocks were written but full-class readback differs from the requested text", w.readbackMismatchDetails(obj(blocksRes, "write"), actualETag, p.lines, gotLines)), "readback", writeObj)
			if actual != nil {
				attachToolErrorDetails(pErr, Object{"atomicBlocks": true})
			}
			return nil, pErr
		}
		respParts, writtenClassParts := obj(obj(blocksRes, "write"), "parts"), make(Object, len(p.classPartOrder))
		for _, pn := range p.classPartOrder {
			if slices.Contains(changedPartOrder, pn) {
				entry := Object{"status": classPartStatus(pn), "part": pn, "etag": cmp.Or(str(respParts, pn), sourceETag(p.classParts[pn])), "sourceVerified": true}
				setIf(entry, blocksRes["activation"] != nil, "activation", blocksRes["activation"])
				writtenClassParts[pn] = entry
			} else {
				writtenClassParts[pn] = Object{"status": "UNCHANGED", "part": pn, "etag": str(p.classPartsBefore[pn], "etag"), "sourceVerified": true}
			}
		}
		check := blocksRes["check"]
		if check == nil {
			if actObj, ok := blocksRes["activation"].(Object); ok && slices.Contains([]string{"ACTIVATED", "ALREADY_ACTIVE"}, str(actObj, "status")) && len(list(actObj, "errors")) == 0 {
				check = syntheticActivationCheck(p.target.Name)
			} else {
				repoCheck := mustObj("repository_check", writeObj)(w.CheckSource(ctx, p.target, nil))
				failPIf(!syntaxOK(repoCheck), "repository_check", writeObj, "POST_WRITE_CHECK_FAILED", "Class blocks were written but repository syntax check failed", Object{"check": repoCheck})
				check = repoCheck
			}
		}
		out := Object{"status": blocksRes["status"], "mutationPerformed": true, "state": "ACTIVE", "sourceVerified": true, "etag": actual["etag"], "write": writeObj, "check": check, "transportVerified": true, "occupancy": blocksRes["occupancy"], "note": "Active SAP source has changed.", "atomicBlocks": true, "blocks": blocksRes["blocks"], "ctsParts": bp.ctsKeys, "classParts": writtenClassParts, "writtenClassParts": changedPartOrder}
		attachReadbackFields(out, actual, actualLines, normalized)
		setIf(out, blocksRes["activation"] != nil, "activation", blocksRes["activation"])
		return out, nil
	})
}
func isClassActivationRejection(err error) bool {
	var te *ToolError
	if err == nil || !errors.As(err, &te) || te == nil {
		return false
	}
	statusCode, _ := te.Details["status"].(int)
	return (te.Code == "HTTP_409" || statusCode == http.StatusConflict) && !strings.EqualFold(strings.TrimSpace(str(te.Details, "title")), "Version conflict")
}
func detectClassPartActivationConflict(err error, pendingParts []string) ([]string, bool) {
	if len(pendingParts) == 0 || !isClassActivationRejection(err) {
		return nil, false
	}
	var te *ToolError
	errors.As(err, &te)
	haystack := strings.ToLower(te.Message + " " + str(te.Details, "detail") + " " + str(te.Details, "title"))
	var referenced []string
	for _, m := range [][3]string{{"testclasses", "ccau", "testclasses"}, {"locals_def", "ccdef", "locals_def"}, {"locals_imp", "ccimp", "locals_imp"}, {"macros", "ccmac", "macros"}} {
		if strings.Contains(haystack, m[1]) || strings.Contains(haystack, m[2]) {
			referenced = append(referenced, m[0])
		}
	}
	return referenced, len(referenced) > 0
}
func allReferencedPartsPending(referenced, pending []string) bool {
	return len(referenced) > 0 && len(pending) > 0 && !slices.ContainsFunc(referenced, func(r string) bool { return !slices.Contains(pending, r) })
}
func preMainClassParts(order []string) (out []string) {
	for _, pn := range order {
		if pn == "macros" || pn == "locals_def" || pn == "locals_imp" {
			out = append(out, pn)
		}
	}
	return
}
func classPartHasABAPCode(src []string) bool { return slices.ContainsFunc(src, abapCodeLine) }
func isAutoBridgeAllowedSkipReason(reason string) bool {
	return reason == "method_set_changed" || reason == "blocks_endpoint_unsupported" || reason == "local_package"
}
