package publishorder

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	TitleMax       = 80
	DescriptionMax = 300
)

var (
	validStatuses   = map[string]bool{"added": true, "modified": true, "deleted": true}
	leadingEqLineRe = regexp.MustCompile(`^=+\n`)
	headerOnlyRe    = regexp.MustCompile(`^(?:diff --git |index |--- |\+\+\+ |={3,}$)`)
	hunkHeaderRe    = regexp.MustCompile(`^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: .*)?$`)
)

type (
	Label struct {
		Title       string `json:"title,omitempty"`
		Description string `json:"description,omitempty"`
	}
	LabelInput struct{ Title, Description any }
	DiffStats  struct {
		Added   int    `json:"added"`
		Deleted int    `json:"deleted"`
		Status  string `json:"status"`
	}
	PreviewBlock struct {
		Diff string `json:"diff,omitempty"`
	}
	DiffPreview struct {
		Diff         string         `json:"diff,omitempty"`
		Blocks       []PreviewBlock `json:"blocks,omitempty"`
		Creation     bool           `json:"creation,omitempty"`
		ExpectedEtag string         `json:"expectedEtag,omitempty"`
	}
)

func cleanText(value any, field string, maxLen int, guard func(string) bool) (string, error) {
	if value == nil {
		return "", nil
	}
	raw, ok := value.(string)
	if !ok {
		return "", fmt.Errorf("The proposal %s must be text.", field)
	}
	text := strings.Join(strings.FieldsFunc(raw, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }), " ")
	switch {
	case text == "":
		return "", nil
	case utf8.RuneCountInString(text) > maxLen:
		return "", fmt.Errorf("The proposal %s may contain at most %d characters.", field, maxLen)
	case guard != nil && (guard(raw) || guard(text)):
		return "", fmt.Errorf("Remove SAP credentials from the proposal %s.", field)
	}
	return text, nil
}
func ProposalLabel(input LabelInput, guard func(string) bool) (Label, error) {
	title, err := cleanText(input.Title, "title", TitleMax, guard)
	if err != nil {
		return Label{}, err
	}
	desc, err := cleanText(input.Description, "description", DescriptionMax, guard)
	return Label{title, desc}, err
}
func StoredLabel(value map[string]any) Label {
	pick := func(k string, maxLen int) string {
		if raw, ok := value[k].(string); ok && strings.TrimSpace(raw) != "" && utf8.RuneCountInString(raw) <= maxLen {
			return raw
		}
		return ""
	}
	return Label{pick("title", TitleMax), pick("description", DescriptionMax)}
}
func OperationHunks(patch string) ([]string, bool) {
	norm := leadingEqLineRe.ReplaceAllString(strings.ReplaceAll(patch, "\r\n", "\n"), "")
	if norm == "" {
		return []string{}, true
	}
	lines := strings.Split(strings.TrimSuffix(norm, "\n"), "\n")
	firstHunk := slices.IndexFunc(lines, func(l string) bool { return strings.HasPrefix(l, "@@ ") })
	if firstHunk < 0 {
		if slices.ContainsFunc(lines, func(l string) bool { return !headerOnlyRe.MatchString(l) }) {
			return nil, false
		}
		return []string{}, true
	}
	hunks, oldL, newL, changes, hasHunk := lines[firstHunk:], 0, 0, 0, false
	parseCnt := func(s string) (int, bool) {
		if s == "" {
			return 1, true
		}
		n, err := strconv.Atoi(s)
		return n, err == nil
	}
	for _, line := range hunks {
		if m := hunkHeaderRe.FindStringSubmatch(line); m != nil && oldL == 0 && newL == 0 {
			var ok1, ok2 bool
			if oldL, ok1 = parseCnt(m[1]); !ok1 {
				return nil, false
			}
			if newL, ok2 = parseCnt(m[2]); !ok2 {
				return nil, false
			}
			hasHunk = true
		} else if hasHunk && len(line) > 0 && (line[0] == ' ' || line[0] == '+' || line[0] == '-') {
			if line[0] != '+' {
				oldL--
			}
			if line[0] != '-' {
				newL--
			}
			if line[0] != ' ' {
				changes++
			}
			if oldL < 0 || newL < 0 {
				return nil, false
			}
		} else if !(hasHunk && line == `\ No newline at end of file`) {
			return nil, false
		}
	}
	if hasHunk && changes > 0 && oldL == 0 && newL == 0 {
		return hunks, true
	}
	return nil, false
}
func DiffStatsFor(name string, preview *DiffPreview) DiffStats {
	var patches []string
	if preview != nil {
		if len(preview.Blocks) > 0 {
			for _, b := range preview.Blocks {
				patches = append(patches, b.Diff)
			}
		} else {
			patches = append(patches, preview.Diff)
		}
	}
	added, deleted := 0, 0
	for _, patch := range patches {
		if hunks, ok := OperationHunks(patch); ok {
			for _, l := range hunks {
				if strings.HasPrefix(l, "+") {
					added++
				} else if strings.HasPrefix(l, "-") {
					deleted++
				}
			}
		}
	}
	status := "modified"
	if strings.HasPrefix(name, "sap_delete_") {
		status = "deleted"
	} else if strings.HasPrefix(name, "sap_create_") || (preview != nil && (preview.Creation || preview.ExpectedEtag == "new")) {
		status = "added"
	}
	return DiffStats{added, deleted, status}
}
func CleanDiffStats(value *DiffStats) (*DiffStats, bool) {
	if value == nil || value.Added < 0 || value.Deleted < 0 || !validStatuses[value.Status] {
		return nil, false
	}
	return &DiffStats{value.Added, value.Deleted, value.Status}, true
}
