package sappr

import (
	"slices"
	"strings"
)

type textHunk struct {
	baseStart, baseEnd int
	repl               []string
}

func normDiffLine(s string) string { return strings.TrimRight(s, " \t\r") }
func LinesEqualNormalized(a, b []string) bool {
	return len(a) == len(b) && slices.EqualFunc(a, b, func(x, y string) bool { return normDiffLine(x) == normDiffLine(y) })
}
func SplitTextLines(text string) []string {
	if text == "" {
		return nil
	}
	if norm := strings.TrimSuffix(strings.ReplaceAll(text, "\r\n", "\n"), "\n"); norm == "" {
		return []string{""}
	} else {
		return strings.Split(norm, "\n")
	}
}

func computeEditHunks(base, next []string) []textHunk {
	pfx, bEnd, nEnd := 0, len(base), len(next)
	for pfx < bEnd && pfx < nEnd && normDiffLine(base[pfx]) == normDiffLine(next[pfx]) {
		pfx++
	}
	for bEnd > pfx && nEnd > pfx && normDiffLine(base[bEnd-1]) == normDiffLine(next[nEnd-1]) {
		bEnd, nEnd = bEnd-1, nEnd-1
	}
	if pfx == bEnd && pfx == nEnd {
		return nil
	}
	b, n := base[pfx:bEnd], next[pfx:nEnd]
	m, k := len(b), len(n)
	if m*k > 1_000_000 {
		return []textHunk{{pfx, bEnd, slices.Clone(n)}}
	}
	dp := make([][]int, m+1)
	for i := range dp {
		dp[i] = make([]int, k+1)
	}
	for i := m - 1; i >= 0; i-- {
		for bi, j := normDiffLine(b[i]), k-1; j >= 0; j-- {
			if bi == normDiffLine(n[j]) {
				dp[i][j] = dp[i+1][j+1] + 1
			} else {
				dp[i][j] = max(dp[i+1][j], dp[i][j+1])
			}
		}
	}
	var matches [][2]int
	for i, j := 0, 0; i < m && j < k; {
		if normDiffLine(b[i]) == normDiffLine(n[j]) {
			matches, i, j = append(matches, [2]int{i, j}), i+1, j+1
		} else if dp[i+1][j] >= dp[i][j+1] {
			i++
		} else {
			j++
		}
	}
	matches = append(matches, [2]int{m, k})
	var hunks []textHunk
	pb, pn := 0, 0
	for _, mp := range matches {
		if mp[0] != pb || mp[1] != pn {
			hunks = append(hunks, textHunk{pfx + pb, pfx + mp[0], slices.Clone(n[pn:mp[1]])})
		}
		pb, pn = mp[0]+1, mp[1]+1
	}
	return hunks
}

func hunksOverlapOrTouch(a, b textHunk) bool {
	if a.baseStart == a.baseEnd && b.baseStart == b.baseEnd {
		return a.baseStart == b.baseStart
	}
	if a.baseStart == a.baseEnd {
		return a.baseStart >= b.baseStart && a.baseStart <= b.baseEnd
	}
	if b.baseStart == b.baseEnd {
		return b.baseStart >= a.baseStart && b.baseStart <= a.baseEnd
	}
	return a.baseStart <= b.baseEnd && b.baseStart <= a.baseEnd
}

func MergeLines3Way(base, current, ours []string) ([]string, bool) {
	if LinesEqualNormalized(current, ours) || LinesEqualNormalized(base, current) {
		return slices.Clone(ours), false
	}
	if len(base) == 0 {
		return nil, true
	}
	sapH, prH := computeEditHunks(base, current), computeEditHunks(base, ours)
	if len(sapH) == 0 {
		return slices.Clone(ours), false
	}
	if len(prH) == 0 {
		return slices.Clone(current), false
	}
	var out []string
	cur, si, pi := 0, 0, 0
	emit := func(h textHunk) { out, cur = append(append(out, base[cur:h.baseStart]...), h.repl...), h.baseEnd }
	for si < len(sapH) || pi < len(prH) {
		if si >= len(sapH) {
			emit(prH[pi])
			pi++
		} else if pi >= len(prH) {
			emit(sapH[si])
			si++
		} else if sh, ph := sapH[si], prH[pi]; hunksOverlapOrTouch(sh, ph) {
			if sh.baseStart == ph.baseStart && sh.baseEnd == ph.baseEnd && LinesEqualNormalized(sh.repl, ph.repl) {
				emit(sh)
				si, pi = si+1, pi+1
			} else {
				return nil, true
			}
		} else if sh.baseEnd < ph.baseStart || (sh.baseEnd == ph.baseStart && sh.baseStart < ph.baseStart) {
			emit(sh)
			si++
		} else {
			emit(ph)
			pi++
		}
	}
	return append(out, base[cur:]...), false
}
