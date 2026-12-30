package engine

import (
	"fmt"
	"slices"
	"testing"
)

func TestSelectDefaultSE16FieldsNarrowTableReturnsNil(t *testing.T) {
	def := map[string]any{
		"name": "T000",
		"fields": []any{
			map[string]any{"fieldname": "MANDT", "datatype": "CLNT", "leng": "3", "keyflag": "X"},
			map[string]any{"fieldname": "MTEXT", "datatype": "CHAR", "leng": "25", "keyflag": ""},
		},
	}
	if got := selectDefaultSE16Fields(def); got != nil {
		t.Fatalf("expected nil for narrow table, got %v", got)
	}
}

func TestSelectDefaultSE16FieldsWideTablePrioritizesKeysAndFitsBudget(t *testing.T) {
	fields := []any{
		map[string]any{"fieldname": "MANDT", "datatype": "CLNT", "leng": "3", "keyflag": "X"},
		map[string]any{"fieldname": "VBELN", "datatype": "CHAR", "leng": "10", "keyflag": "X"},
		map[string]any{"fieldname": ".INCLUDE", "datatype": "", "leng": "0", "keyflag": ""},
		map[string]any{"fieldname": "LONG_STR", "datatype": "STRG", "leng": "0", "keyflag": ""},
	}
	for i := 1; i <= 30; i++ {
		fields = append(fields, map[string]any{
			"fieldname": fmt.Sprintf("COL_%02d", i),
			"datatype":  "CHAR",
			"leng":      "30",
			"keyflag":   "",
		})
	}
	fields = append(fields, map[string]any{"fieldname": "LATE_KEY", "datatype": "CHAR", "leng": "10", "keyflag": "X"})

	got := selectDefaultSE16Fields(map[string]any{"name": "VBAK", "fields": fields})
	if len(got) == 0 {
		t.Fatalf("expected non-empty field subset for wide table")
	}
	if !slices.Contains(got, "MANDT") || !slices.Contains(got, "VBELN") || !slices.Contains(got, "LATE_KEY") {
		t.Fatalf("expected all key fields to be selected, got %v", got)
	}
	if slices.Contains(got, "LONG_STR") || slices.Contains(got, ".INCLUDE") {
		t.Fatalf("expected deep/include fields to be excluded, got %v", got)
	}
	if len(got) >= 20 {
		t.Fatalf("expected subset to fit within 480-byte budget, got %d fields: %v", len(got), got)
	}
}
