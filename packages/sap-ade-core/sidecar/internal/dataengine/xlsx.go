package dataengine

import (
	"archive/zip"
	"bytes"
	"cmp"
	"database/sql"
	"encoding/xml"
	"fmt"
	"math"
	"strconv"
	"strings"
)

const (
	xlsxMimeType        = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
	xlsxContentTypesXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`
	xlsxRootRelsXML     = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
	xlsxWorkbookRelsXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
	xlsxStylesXML       = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`
)

func exportRowsToXLSX(sheetTitle string, columns []ColumnSchema, headerNames []string, rows *sql.Rows, maxBytes int) ([]byte, int, bool, error) {
	colNames := make([]string, len(columns))
	for i, c := range columns {
		if colNames[i] = c.Name; i < len(headerNames) && headerNames[i] != "" {
			colNames[i] = headerNames[i]
		}
	}
	maxRaw, scanDest, scanPtrs := max(maxBytes*16, 64*1024), make([]any, len(columns)), make([]any, len(columns))
	for i := range scanDest {
		scanPtrs[i] = &scanDest[i]
	}
	var collected [][]any
	approxRaw, truncated := 0, false
	for rows.Next() {
		if err := rows.Scan(scanPtrs...); err != nil {
			return nil, 0, false, fmt.Errorf("scan export xlsx row: %w", err)
		}
		vals, rowEst := make([]any, len(columns)), 32+28*len(columns)
		for i := range columns {
			vals[i] = normalizeSQLiteScanValue(scanDest[i])
			if s, ok := vals[i].(string); ok {
				rowEst += len(s) + 12
			}
		}
		if approxRaw+rowEst > maxRaw && len(collected) > 0 {
			truncated = true
			break
		}
		collected, approxRaw = append(collected, vals), approxRaw+rowEst
	}
	if err := rows.Err(); err != nil {
		return nil, 0, false, fmt.Errorf("iterate export xlsx rows: %w", err)
	}
	built, err := buildXLSXArchive(sheetTitle, colNames, collected)
	if err != nil || len(built) <= maxBytes {
		return built, len(collected), truncated, err
	}
	lo, hi, bestCount, bestBytes := 0, len(collected), 0, []byte(nil)
	for lo <= hi {
		mid := lo + (hi-lo)/2
		cand, bErr := buildXLSXArchive(sheetTitle, colNames, collected[:mid])
		if bErr != nil {
			return nil, 0, false, bErr
		}
		if len(cand) <= maxBytes {
			bestBytes, bestCount, lo = cand, mid, mid+1
		} else {
			hi = mid - 1
		}
	}
	if bestBytes == nil {
		bestBytes = []byte{}
	}
	return bestBytes, bestCount, true, nil
}

func buildXLSXArchive(sheetTitle string, colNames []string, dataRows [][]any) ([]byte, error) {
	var out, wb, sb bytes.Buffer
	zw := zip.NewWriter(&out)
	wb.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="`)
	_ = xml.EscapeText(&wb, []byte(sanitizeSheetName(sheetTitle)))
	wb.WriteString(`" sheetId="1" r:id="rId1"/></sheets></workbook>`)
	writeStr := func(ref, styleAttr, text string) {
		fmt.Fprintf(&sb, `<c r="%s"%s t="inlineStr"><is><t xml:space="preserve">`, ref, styleAttr)
		_ = xml.EscapeText(&sb, []byte(sanitizeXMLString(text)))
		sb.WriteString(`</t></is></c>`)
	}
	sb.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">`)
	for cIdx, name := range colNames {
		writeStr(colIndexToExcelName(cIdx)+"1", ` s="1"`, name)
	}
	sb.WriteString(`</row>`)
	for rIdx, row := range dataRows {
		rowNum := strconv.Itoa(rIdx + 2)
		fmt.Fprintf(&sb, `<row r="%s">`, rowNum)
		for cIdx := range colNames {
			if cIdx >= len(row) || row[cIdx] == nil {
				continue
			}
			ref := colIndexToExcelName(cIdx) + rowNum
			switch v := row[cIdx].(type) {
			case int64:
				fmt.Fprintf(&sb, `<c r="%s"><v>%d</v></c>`, ref, v)
			case float64:
				if math.IsNaN(v) || math.IsInf(v, 0) {
					writeStr(ref, "", strconv.FormatFloat(v, 'g', -1, 64))
				} else {
					fmt.Fprintf(&sb, `<c r="%s"><v>%s</v></c>`, ref, strconv.FormatFloat(v, 'g', 15, 64))
				}
			case bool:
				fmt.Fprintf(&sb, `<c r="%s" t="b"><v>%d</v></c>`, ref, map[bool]int{true: 1}[v])
			default:
				writeStr(ref, "", asString(v))
			}
		}
		sb.WriteString(`</row>`)
	}
	sb.WriteString(`</sheetData></worksheet>`)
	for _, e := range [6]struct {
		name string
		body []byte
	}{{"[Content_Types].xml", []byte(xlsxContentTypesXML)}, {"_rels/.rels", []byte(xlsxRootRelsXML)}, {"xl/workbook.xml", wb.Bytes()}, {"xl/_rels/workbook.xml.rels", []byte(xlsxWorkbookRelsXML)}, {"xl/styles.xml", []byte(xlsxStylesXML)}, {"xl/worksheets/sheet1.xml", sb.Bytes()}} {
		w, err := zw.Create(e.name)
		if err != nil {
			return nil, err
		}
		if _, err := w.Write(e.body); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func sanitizeSheetName(raw string) string {
	cleaned := cmp.Or(strings.Trim(strings.NewReplacer(":", "_", "\\", "_", "/", "_", "?", "_", "*", "_", "[", "_", "]", "_").Replace(strings.TrimSpace(sanitizeXMLString(raw))), "' "), "Data")
	if runes := []rune(cleaned); len(runes) > 31 {
		return string(runes[:31])
	}
	return cleaned
}
func sanitizeXMLString(s string) string {
	return strings.Map(func(r rune) rune {
		if r == 0x09 || r == 0x0A || r == 0x0D || (r >= 0x20 && r <= 0xD7FF) || (r >= 0xE000 && r <= 0xFFFD) || (r >= 0x10000 && r <= 0x10FFFF) {
			return r
		}
		return -1
	}, s)
}
func colIndexToExcelName(idx int) string {
	var chars [8]byte
	pos := len(chars)
	for n := idx + 1; n > 0; n /= 26 {
		n--
		pos--
		chars[pos] = byte('A' + (n % 26))
	}
	return string(chars[pos:])
}
