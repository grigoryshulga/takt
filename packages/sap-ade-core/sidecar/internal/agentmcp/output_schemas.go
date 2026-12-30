package agentmcp

import (
	"fmt"
	"slices"
	"strings"
)

const (
	TruncationReasonStructuredContentLimit = "structured_content_limit_exceeded"
	TruncationReasonFrameSizeLimit         = "frame_size_limit"
)

type TruncatedStructuredContent struct {
	StructuredContentTruncated bool           `json:"structuredContentTruncated"`
	Reason                     string         `json:"reason"`
	Tool                       string         `json:"tool,omitempty"`
	PayloadBytes               int            `json:"payloadBytes"`
	LimitBytes                 int            `json:"limitBytes"`
	Metadata                   map[string]any `json:"metadata,omitempty"`
	Preview                    string         `json:"preview"`
	Hint                       string         `json:"hint"`
}

type schemaObj = map[string]any

func sType(t string) schemaObj         { return schemaObj{"type": t} }
func sEnum(values ...string) schemaObj { return schemaObj{"type": "string", "enum": values} }
func sArray(items schemaObj) schemaObj { return schemaObj{"type": "array", "items": items} }
func sNullArray(items schemaObj) schemaObj {
	return schemaObj{"type": []string{"array", "null"}, "items": items}
}
func sMapOf(v schemaObj) schemaObj                    { return schemaObj{"type": "object", "additionalProperties": v} }
func sArr(spec string, ex ...schemaObj) schemaObj     { return sArray(sDef(spec, ex...)) }
func sNullArr(spec string, ex ...schemaObj) schemaObj { return sNullArray(sDef(spec, ex...)) }
func sWrap(spec string, ex ...schemaObj) schemaObj    { return wrapToolOutputSchema(sDef(spec, ex...)) }
func sCombine(kind string, branches ...schemaObj) schemaObj {
	a, _ := toAnySlice(branches)
	return schemaObj{"type": "object", kind: a}
}
func sDef(spec string, extra ...schemaObj) schemaObj {
	props, req := schemaObj{}, []string(nil)
	for _, tok := range strings.Fields(spec) {
		np, tp, has := strings.Cut(tok, ":")
		name, need := strings.CutSuffix(np, "!")
		props[name] = schemaShorthand(pick(has, tp, "s"))
		if need {
			req = append(req, name)
		}
	}
	for _, m := range extra {
		for _, k := range sortedKeys(m) {
			name, need := strings.CutSuffix(k, "!")
			props[name] = m[k]
			if need {
				req = append(req, name)
			}
		}
	}
	out := schemaObj{"type": "object", "properties": props}
	if len(req) > 0 {
		out["required"] = req
	}
	return out
}
func sStrictDef(spec string, extra ...schemaObj) schemaObj {
	out := sDef(spec, extra...)
	out["additionalProperties"] = false
	return out
}

var schemaShorthands = map[string]schemaObj{
	"s": {"type": "string"}, "s?": {"type": []string{"string", "null"}}, "b": {"type": "boolean"}, "b?": {"type": []string{"boolean", "null"}},
	"i": {"type": "integer"}, "i?": {"type": []string{"integer", "null"}}, "i0": {"type": "integer", "minimum": 0}, "i1": {"type": "integer", "minimum": 1}, "i2": {"type": "integer", "minimum": 2},
	"i0?": {"type": []string{"integer", "null"}, "minimum": 0}, "n": {"type": "number"}, "n0": {"type": "number", "minimum": 0},
	"a": {}, "o": {"type": "object", "additionalProperties": true}, "o?": {"type": []string{"object", "null"}, "additionalProperties": true},
	"O": {"type": "object"}, "O?": {"type": []string{"object", "null"}}, "os?": {"type": []string{"object", "string", "null"}},
	"true": {"type": "boolean", "const": true}, "false": {"type": "boolean", "const": false},
	"[s]": {"type": "array", "items": schemaObj{"type": "string"}}, "[s]?": {"type": []string{"array", "null"}, "items": schemaObj{"type": "string"}},
	"[o]": {"type": "array", "items": schemaObj{"type": "object", "additionalProperties": true}}, "[o]?": {"type": []string{"array", "null"}, "items": schemaObj{"type": "object", "additionalProperties": true}}, "[O]": {"type": "array", "items": schemaObj{"type": "object"}}, "[a]": {"type": "array", "items": schemaObj{}},
	"{s?}": {"type": "object", "additionalProperties": schemaObj{"type": []string{"string", "null"}}}, "{o}": {"type": "object", "additionalProperties": schemaObj{"type": "object", "additionalProperties": true}},
	"{[s]}": {"type": "object", "additionalProperties": schemaObj{"type": "array", "items": schemaObj{"type": "string"}}},
	"env":   {"type": "string", "enum": []string{"DEV", "DEV_DATA", "SAND", "TEST", "PRD"}}, "env3": {"type": "string", "enum": []string{"DEV", "TEST", "PRD"}}, "envU": {"type": "string", "enum": []string{"DEV", "DEV_DATA", "SAND", "TEST", "PRD", "UNKNOWN"}},
}

func schemaShorthand(code string) schemaObj {
	if s, ok := schemaShorthands[code]; ok {
		return cloneSchemaMap(s)
	}
	if inner, ok := strings.CutPrefix(code, "e("); ok && strings.HasSuffix(inner, ")") {
		return sEnum(strings.Split(strings.TrimSuffix(inner, ")"), "|")...)
	}
	panic(fmt.Sprintf("agentmcp: unknown schema shorthand %q", code))
}
func cloneSchemaValue(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = cloneSchemaValue(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = cloneSchemaValue(val)
		}
		return out
	case []string:
		return slices.Clone(x)
	}
	return v
}
func cloneSchemaMap(m map[string]any) map[string]any {
	if m == nil {
		return nil
	}
	return cloneSchemaValue(m).(map[string]any)
}
func wrapToolOutputSchema(inline schemaObj) schemaObj {
	ib := cloneSchemaMap(inline)
	if _, has := ib["type"]; !has {
		ib["type"] = "object"
	}
	ib["not"] = schemaObj{"anyOf": []any{schemaObj{"required": []string{"spilled"}}, schemaObj{"required": []string{"structuredContentTruncated"}}}}
	spilled := sStrictDef("spilled!:true tool! id! filePath! sapUri sizeBytes!:i0 payloadBytes!:i0 format!:e(json|abap|txt) metadata!:o preview! hint!")
	trunc := sStrictDef("structuredContentTruncated!:true tool payloadBytes!:i0 limitBytes!:i1 metadata:o preview! hint!", schemaObj{"reason!": sEnum(TruncationReasonStructuredContentLimit, TruncationReasonFrameSizeLimit)})
	return sCombine("oneOf", ib, spilled, trunc)
}

const bugErrorCodesEnum = "e(not_configured|glab_not_installed|glab_not_authenticated|project_inaccessible|network_error|timeout|rate_limited)"

func buildToolOutputSchemas() map[string]schemaObj {
	outlineComp, overviewMember, overviewIface := sDef("name! exposure! kind! declaration! target!:s?"), sDef("name! exposure:s? kind! static!:b redefinition!:b interfaceName:s? description:s? declaration:s?"), sDef("name! description:s?")
	envArr, baseline := sArray(sEnum("DEV", "DEV_DATA", "SAND", "TEST", "PRD")), sDef("sha! paths!:[s] etag hash transport system client repository:b packageName")
	binding, sliceItem, trObj := sStrictDef("threadId! version!:i1 profileId! source!:e(auto|manual) mode!:e(bound|mixed|unbound) mixed!:b diagnostic:e(missing|unverified|ambiguous)"), sDef("role! kind! name! owner visibility startLine!:i1 endLine!:i1 source"), sDef("pgmid! objectType! objectName! lockFlag!:b sapUri! taskTrkorr description navigable!:b")
	prCommitRes := sDef("created!:b prId! prNumber!:i1 profileId baseEnv:env3 sapUri linkedToThread:b state isDraft:b title transport additions:i0 deletions:i0 changedFiles:i0 commitCount:i0 checkCount:i0 commentCount:i0 reviewThreadCount:i0 pullRequest!:O commit!:O checkJobId")
	prCommitRes["not"] = schemaObj{"required": []string{"dryRun"}}
	trSearch := sDef("viewer! env!:env total!:i0 nextCursor!:s? truncated!:b degraded:b warnings:[s]", schemaObj{"items!": sArr("trkorr! description! owner! status! statusCode! type! requestType! requestTypeLabel! targetSystem createdAt changedAt isOwn!:b hasOwnTask!:b taskCount!:i0 objectCount!:i0")})
	trInspect := sDef("viewer! env!:env writable!:b trkorr! description! owner! status! statusCode! type! requestType! requestTypeLabel! targetSystem createdAt changedAt isOwn!:b objectCount!:i0 objectsTruncated!:b degraded:b warnings:[s] importHistory:O?", schemaObj{
		"tasks!": sArr("trkorr! owner! status! statusCode! description isOwn!:b objectCount!:i0", schemaObj{"objects!": sArray(trObj)}), "objects!": sArray(trObj),
		"route!": sArr("env!:env3 state!:e(ok|warning|error|pending) rc!:i? importedAt!:s? system! available!:b capabilityBlocked!:b note"),
	})
	atcVariants := sDef("env!:env system! client! defaultVariant! count!:i0", schemaObj{"variants!": sArr("name! description isDefault!:b owner global:b")})
	atcCheck := sDef("variant! env!:env system client", schemaObj{
		"summary!": sDef("p1!:i0 p2!:i0 p3!:i0 total!:i0"), "scope!": sDef("kind!:e(object|package|transport) objectType objectName package trkorr"),
		"findings!": sArr("priority!:e(P1|P2|P3) checkTitle! message! objectType! objectName! include line!:i0 column!:i0 sapUri! pragma pseudoComment suppressible!:b"),
	})
	schemas := map[string]schemaObj{
		"sap_task_context": sWrap("bound!:b warnings:[s] workspaceId! worktreeRoot! name! branch! defaultEnv:envU environments:{o} transports:[s] transportTasks:{[s]} pendingProposalsCount:i0 capabilities:o transportCreation:[o] openPrs:[o] prStacks:[o] prWritingStyle:o datagen:o env", schemaObj{
			"binding!": binding, "availableEnvs": envArr, "baselines": sMapOf(baseline), "agentRequests": sArray(sDef("id! kind! name! transport! title! description! state!")),
			"profiles!": sArray(sStrictDef("id! label! system duplicateLabel:b verified!:b", schemaObj{"availableEnvs!": envArr})),
			"profile":   sDef("id! label! system! client! defaultEnv:envU environments:{o}", schemaObj{"availableEnvs": envArr}), "policy": sDef("workspaceId env effectivePolicy:o"),
		}),
		"sap_bind_system": wrapToolOutputSchema(binding),
		"sap_search":      sWrap("count!:i0 limitReached!:b", schemaObj{"objects!": sArr("name! type! description! devclass!")}),
		"sap_read_source": wrapToolOutputSchema(sCombine("anyOf",
			sDef("type name state method symbol sliced:b contextNeighbors:i0 source section part group readback etag! lines!:[s] startLine:i1 totalLines:i0 nextLine:i? function:o locals:o", schemaObj{"slices": sArray(sliceItem)}),
			sDef("type! name! batch!:true etag sliced:b totalLines:i0 contextNeighbors:i0 source", schemaObj{"slices": sArray(sliceItem), "methods!": sArr("method! etag lines:[s] totalLines:i0 startLine:i1 endLine:i1 error")}),
		)),
		"sap_checkout": sWrap("object! status!:e(ready|blocked) created!:b message! diff!:o?", schemaObj{"baseline!": schemaObj{"anyOf": []any{baseline, sType("null")}}, "warnings": sArray(schemaObj{"anyOf": []any{sType("string"), sDef("code message", schemaObj{"lock!": sDef("transport! task! owner! text!")})}})}),
		"sap_check": wrapToolOutputSchema(sCombine("anyOf",
			sDef("parts:{[s]} syntaxError:b", schemaObj{"args!": sDef("type!:e(CLASS|INTERFACE|REPORT|INCLUDE|FUNCTION) name! transport expectedEtag! source description"), "record!": sDef("workspaceId type name path transport baselineSha! fileDigest! sourceHash! user packageName previousHash activeHash partsHash:s?", schemaObj{"route": sDef("baseUrl! system! client!")}), "syntaxCheck": sDef("subrc!:n status! checkedSource! errors!:[a] warnings:[a] crossObjectInterrupted:b crossObjectWarning inactiveDependencies:[s]")}),
			sDef("batch!:true totalCount!:i0 passedCount!:i0 failedCount!:i0 allPassed!:b", schemaObj{"results!": sArr("path! type name ok!:b syntaxError:b syntaxCheck:o crossObjectInterrupted:b crossObjectWarning inactiveDependencies:[s] error")}),
		)),
		"sap_bind_transport":   sWrap("number! bound!:b", schemaObj{"transport!": sDef("objects!:[o]? packageLookupIncomplete:b packageParents:{s?} packageHierarchyIncomplete:b", schemaObj{"header!": sDef("trkorr! status! strkorr!:s?")})}),
		"sap_operation_read":   wrapToolOutputSchema(schemaObj{"type": "object", "additionalProperties": true, "properties": schemaObj{"data": schemaObj{}}}),
		"sap_run_unit_tests":   sWrap("type!:e(CLASS|REPORT|FUNCTION_GROUP) name! passed!:b? testsFound!:b failureCount!:i0 details!:[s] warning!:s? message!:s? status!:i? runMode! executedMethods:i0? testClassesStatus:s? testClassesActive:b?"),
		"sap_table_definition": sWrap("name!", schemaObj{"fields!": sArr("position! fieldname! datatype! leng! decimals! description! domname! rollname! keyflag!")}),
		"sap_table_data":       sWrap("name! fields!:[s]", schemaObj{"rows!": sArray(sMapOf(sType("string")))}),
		"sap_where_used":       sWrap("objectName! maxResults!:i0 contextLines!:i0 crossReferenceMode! hitCount!:i0", schemaObj{"hits!": sArr("objectType! objectName! include! methodName classPart sourceKind! sourceLineCount!:i0 sourceReadError:s? snippetCount!:i0 evidenceStatus!", schemaObj{"snippets!": sNullArr("lineNumber!:i0 matchLine! snippetStartLine!:i0 snippetEndLine!:i0 snippet!")})}),
		"sap_definition":       sWrap("targetType! targetName! method!:s? line!:i?"),
		"sap_source_search":    sWrap("", schemaObj{"matches!": sArr("objectType! objectName! line!:i0 text!"), "skippedObjects!": sArr("objectType! objectName!")}),
		"sap_outline": sWrap("objectType! objectName! exists!:b status! message!:s? methodCount!:i? attributeCount!:i? eventCount!:i? typeCount!:i? interfaceCount!:i? aliasCount!:i? path engine parseMs:n0 totalLines:i0", schemaObj{
			"info!":    schemaObj{"anyOf": []any{sDef("objectType! objectName! exists!:b devclass! author! createdOn! functionGroup!:s?"), sType("null")}},
			"methods!": sNullArray(outlineComp), "attributes!": sNullArray(outlineComp), "events!": sNullArray(outlineComp), "types!": sNullArray(outlineComp), "interfaces!": sNullArray(outlineComp), "aliases!": sNullArray(outlineComp),
			"nodes": sArr("name! kind! visibility line!:i1 endLine!:i1 definitionLine:i1 definitionEndLine:i1 implementationLine:i1 implementationEndLine:i1 signature isLocal:b children:[o]"), "sections": sArr("kind! name! owner visibility line!:i1 endLine!:i1 isLocal:b"),
		}),
		"sap_class_overview": sWrap("name! objectType! exists:b hasTestClasses:b description:s? packageName:s? author:s? createdOn:s? category:s? exposure:s? final!:b abstract!:b superClass:s? inactive!:b", schemaObj{
			"subClasses": sNullArray(overviewIface), "implementingClasses": sNullArray(overviewIface), "interfaces!": sNullArray(overviewIface),
			"methods!": sNullArray(overviewMember), "attributes!": sNullArray(overviewMember), "events!": sNullArray(overviewMember), "types!": sNullArray(overviewMember), "aliases!": sNullArr("name! description:s? target:s?"), "parameters!": sNullArr("method! name! description!"),
		}),
		"sap_format":             sWrap("write!:b indentSize!:i2 keywordCase!:e(preserve|upper|lower) changedCount!:i0 writtenCount!:i0 diffTruncated!:b cancelled:b reason", schemaObj{"files!": sArr("path! changed!:b written!:b beforeDigest! afterDigest! linesChanged!:i0 totalLines!:i0 warnings!:[s]? diff error")}),
		"sap_read_message_class": sWrap("name! type! language!", schemaObj{"messages!": sArr("number! text!")}),
		"sap_context_pack":       sWrap("directory! objectCount!:i0 truncated!:b warnings!:[s]", schemaObj{"entries!": sArr("type! name! kind! relativePath! bytes!:i0 lineCount!:i0 summary!")}),
		"sap_transports":         wrapToolOutputSchema(sCombine("anyOf", trSearch, trInspect, schemaObj{"type": "object", "additionalProperties": true})),
		"sap_atc":                wrapToolOutputSchema(sCombine("anyOf", atcCheck, atcVariants)),
		"sap_report_bug": sWrap("ok!:b status!:e(disabled|pending_consent|submitted|rejected|deduplicated|rate_limited|failed) mode!:e(off|consent|auto) reportId fingerprint redactionsApplied:[s] redactionCount:i0 issueId:i0 issueIid:i0 issueUrl deduplicated:b retryAfterSeconds:i0 error errorCode:"+bugErrorCodesEnum+" message hint transportKind:e(glab|proxy|) transportConfigured:b transportHint transportErrorCode:"+bugErrorCodesEnum+" effectiveGitlabHost effectiveGitlabProject", schemaObj{
			"draft": sDef("title! summary! stepsToReproduce! expected! actual! severity!:e(low|medium|high|critical) component!:e(ui|sidecar|mcp|publish|ddic|other) errorDetails"), "metadata": sDef("taktVersion! sidecarVersion! os! environment:e(DEV|DEV_DATA|SAND|TEST|PRD|)"),
		}),
		"sap_pr_commit": wrapToolOutputSchema(sCombine("oneOf", sStrictDef("dryRun!:true created!:false fileCount!:i0 stepCount!:i0", schemaObj{"touchedObjects!": sArr("objectType! objectName! objectKey methods:[s] paths:[s] package")}), prCommitRes)),
		"sap_pr_update": sWrap("prId! prNumber!:i1 state! isDraft!:b closed!:b sapUri pullRequest!:O"),
		"sap_pr_status": sWrap("pullRequest:O? pullRequests:[O] openPrs:[O] stack:O? membership:O? count:i0 nextAction errors:[O] prWritingStyle:os?"),
	}
	for k, v := range buildDataEngineOutputSchemas() {
		schemas[k] = v
	}
	return schemas
}
func ToolOutputSchema(name string) (schemaObj, bool) {
	if e, ok := toolCatalogByKey[name]; ok && e.outputSchema != nil {
		return cloneSchemaMap(e.outputSchema), true
	}
	if IsPassthroughTool(name) && passthroughOutputSchema != nil {
		return cloneSchemaMap(passthroughOutputSchema), true
	}
	return nil, false
}
func ValidateToolOutput(name string, structured any) error {
	schema, ok := ToolOutputSchema(name)
	if !ok {
		return fmt.Errorf("unknown tool: %s", name)
	}
	return validateAgainstJSONSchema("out:"+name, schema, structured)
}
