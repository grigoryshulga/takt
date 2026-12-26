package dataengine

import (
	"context"
	"math"
	"regexp"
	"slices"
	"strings"
)

const (
	defaultBenchmarkRuns    = 3
	maxBenchmarkRuns        = 5
	defaultBenchmarkMaxRows = 100
	maxBenchmarkMaxRows     = 500
	minBenchmarkVariants    = 2
	maxBenchmarkVariants    = 5
)

var benchmarkIDRe = regexp.MustCompile(`^bm_[a-f0-9]{16}$`)

func (e *Engine) Benchmark(ctx context.Context, reader TableReader, env, workspaceID, cacheScope string, req BenchmarkRequest) (*BenchmarkResult, error) {
	return runChecked(func() (*BenchmarkResult, error) {
		normEnv := NormalizeEnv(env)
		failIf(normEnv == "UNKNOWN", CodeLandscapeEnvUnknown, "sap_query_benchmark is forbidden for unknown environment (%q); only DEV and TEST are permitted", env)
		failIf(normEnv == "PRD", CodeBenchmarkPRDForbidden, "sap_query_benchmark is strictly forbidden on PRD; only DEV and TEST are permitted")
		table := upperTrim(req.Table)
		failIf(table == "", CodeInvalidArguments, "table name is required")
		failIf(len(req.Variants) < minBenchmarkVariants || len(req.Variants) > maxBenchmarkVariants, CodeInvalidArguments, "variants must contain between %d and %d entries", minBenchmarkVariants, maxBenchmarkVariants)
		maxRows, runs := posOr(req.MaxRows, defaultBenchmarkMaxRows), posOr(req.Runs, defaultBenchmarkRuns)
		failIf(maxRows > maxBenchmarkMaxRows, CodeInvalidArguments, "maxRows must be between 1 and %d", maxBenchmarkMaxRows)
		failIf(runs > maxBenchmarkRuns, CodeInvalidArguments, "runs must be between 1 and %d", maxBenchmarkRuns)
		id := must(generateRandomID("bm_"))
		meta, metaWarnings, err := e.analyzer.LoadMetadata(ctx, reader, cacheScope, table, req.RefreshIndexMetadata)
		abortIf(err)
		abortIf(checkDeepFields(table, meta.Definition.Fields))
		fieldByName, allPKDefs := buildFieldMap(meta.Definition.Fields), extractPKFields(meta.Definition.Fields, false)
		type preparedVariant struct {
			input      BenchmarkVariantInput
			rfcPackets [][]string
			cov        *IndexCoverage
		}
		prepared, seenNames := make([]preparedVariant, len(req.Variants)), map[string]bool{}
		for i, v := range req.Variants {
			name := strings.TrimSpace(v.Name)
			failIf(name == "", CodeInvalidArguments, "variant[%d].name is required", i)
			failIf(seenNames[strings.ToLower(name)], CodeInvalidArguments, "duplicate benchmark variant name %q", name)
			seenNames[strings.ToLower(name)] = true
			where := normalizeWhereWhitespace(strings.TrimSpace(v.Where))
			if where != "" {
				abortIf(ValidateWhereOptions(where))
			}
			selectedDefs := must(selectBenchmarkFields(table, v.Fields, fieldByName, allPKDefs, meta.Definition.Fields))
			failIf(len(selectedDefs) == 0, CodeFieldTooWide, "variant %q resolved to no selectable fields within 512 bytes", name)
			rfcPkts := must(planRFCPackets(table, selectedDefs, allPKDefs))
			cov := AnalyzeCoverage(meta, where)
			if len(metaWarnings) > 0 {
				cov.Warnings = append(slices.Clone(metaWarnings), cov.Warnings...)
			}
			fieldNames := make([]string, len(selectedDefs))
			for fi, f := range selectedDefs {
				fieldNames[fi] = f.FieldName
			}
			prepared[i] = preparedVariant{BenchmarkVariantInput{name, where, fieldNames}, rfcPkts, cov}
		}
		results := make([]BenchmarkVariantResult, len(prepared))
		for i, pv := range prepared {
			timings, lastRowCount, totalRFC := make([]float64, 0, runs), 0, 0
			for range runs {
				t0 := e.now()
				for pi, pktFields := range pv.rfcPackets {
					totalRFC++
					if dataRes := must(reader.ReadTableData(ctx, TableDataRequest{table, pv.input.Where, pktFields, maxRows})); pi == 0 && dataRes != nil {
						lastRowCount = len(dataRes.Rows)
					}
				}
				timings = append(timings, max(0.0, float64(e.now().Sub(t0).Microseconds())/1000.0))
			}
			p50, p95, minMs, maxMs, avgMs := computeLatencyStats(timings)
			results[i] = BenchmarkVariantResult{pv.input.Name, pv.input.Where, pv.input.Fields, p50, p95, minMs, maxMs, avgMs, lastRowCount, totalRFC, 1.0, pv.cov}
		}
		baselineP50, winnerIdx := results[0].P50Ms, 0
		for i := 1; i < len(results); i++ {
			if results[i].P50Ms > 0 && baselineP50 > 0 {
				results[i].Speedup = round2(baselineP50 / results[i].P50Ms)
			} else if baselineP50 > 0 && results[i].P50Ms == 0 {
				results[i].Speedup = round2(baselineP50)
			}
			if isFasterBenchmarkVariant(results[i], results[winnerIdx]) {
				winnerIdx = i
			}
		}
		return &BenchmarkResult{id, table, normEnv, runs, maxRows, results[winnerIdx].Name, results, slices.Clone(meta.Indexes)}, nil
	})
}

func selectBenchmarkFields(table string, requested []string, byName map[string]FieldDef, pkDefs, allDefs []FieldDef) ([]FieldDef, error) {
	if len(requested) > 0 {
		return selectRequestedFields(table, requested, byName)
	}
	var out []FieldDef
	used := map[string]bool{}
	for _, list := range [][]FieldDef{pkDefs, allDefs} {
		for _, f := range list {
			if used[f.FieldName] || f.Length > maxRFCRowWidthBytes {
				continue
			}
			if len(out) >= maxRFCFieldsPerCall || RowWidthBytes(append(out, f)) > maxRFCRowWidthBytes {
				break
			}
			out, used[f.FieldName] = append(out, f), true
		}
	}
	return out, nil
}
func isFasterBenchmarkVariant(cand, cur BenchmarkVariantResult) bool {
	if cand.P50Ms != cur.P50Ms {
		return cand.P50Ms < cur.P50Ms
	}
	if cand.AvgMs != cur.AvgMs {
		return cand.AvgMs < cur.AvgMs
	}
	covRank := map[IndexCoverageStatus]int{CoveragePrimaryKey: 4, CoverageSecondaryIndex: 3, CoveragePartialIndex: 2, CoverageFullTableScan: 1}
	r := func(cov *IndexCoverage) int {
		if cov == nil {
			return 0
		}
		return max(covRank[cov.Status], 1)
	}
	return r(cand.IndexCoverage) > r(cur.IndexCoverage)
}
func computeLatencyStats(samples []float64) (p50, p95, minV, maxV, avgV float64) {
	if len(samples) == 0 {
		return
	}
	sorted := slices.Clone(samples)
	slices.Sort(sorted)
	n, sum := len(sorted), 0.0
	for _, v := range sorted {
		sum += v
	}
	p50 = sorted[n/2]
	if n%2 == 0 {
		p50 = (sorted[n/2-1] + sorted[n/2]) / 2.0
	}
	return round2(p50), round2(sorted[min(max(int(math.Ceil(0.95*float64(n)))-1, 0), n-1)]), round2(sorted[0]), round2(sorted[n-1]), round2(sum / float64(n))
}
func round2(v float64) float64 { return math.Round(v*100) / 100 }
