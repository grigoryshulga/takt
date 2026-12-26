package views

import (
	"context"
	"errors"
	"regexp"
	"strings"
)

var (
	ddicHeaders     = map[string]string{"DOMA": "DD01V", "DTEL": "DD04V", "TTYP": "DD40V", "TABL": "DD02V", "VIEW": "DD25V", "ENQU": "DD25V", "SHLP": "DD30V"}
	ddicTypeAliases = map[string]string{"STRU": "STRUCTURE", "TABLE": "TABL", "TABLE_TYPE": "TTYP", "DATA_ELEMENT": "DTEL", "DOMAIN": "DOMA"}
	ttypRowKindMap  = map[string]string{"S": "STRU", "E": "DTEL", "L": "TTYP"}
	ttypRefTypeMap  = map[string]string{"S": "STRU", "E": "DTEL", "L": "TTYP", "C": "CLAS", "I": "INTF"}
	ddicNamePattern = regexp.MustCompile(`^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_]{1,30}$`)
	sapLanguageRe   = regexp.MustCompile(`^[A-Z0-9]$`)
	ddicProperties  = [][2]string{
		{"TABCLASS", "Вид таблицы"}, {"DATATYPE", "Тип данных"}, {"LENG", "Длина"}, {"DECIMALS", "Десятичные знаки"},
		{"DOMNAME", "Домен"}, {"ROWTYPE", "Тип строки"}, {"ACCESSMODE", "Категория таблицы"}, {"ENTITYTAB", "Таблица значений"},
		{"VIEWCLASS", "Вид ракурса"}, {"SELMETHOD", "Метод выбора"}, {"TABNAME", "Таблица"}, {"CONTFLAG", "Класс поставки"},
	}
	ddicSections = []struct {
		key, title string
		project    func(map[string]any) [3]string
	}{
		{"DD03P", "Поля", func(r map[string]any) [3]string {
			return [3]string{strVal(r, "FIELDNAME"), ddicType(r), strVal(r, "DDTEXT")}
		}},
		{"DD07V", "Допустимые значения", func(r map[string]any) [3]string {
			low, high, detail := strVal(r, "DOMVALUE_L"), strVal(r, "DOMVALUE_H"), ""
			if high != "" && high != low {
				detail = "до " + high
			}
			return [3]string{firstNonEmptyStr(low, "Пустое значение"), detail, strVal(r, "DDTEXT")}
		}},
		{"DD12V", "Индексы", func(r map[string]any) [3]string {
			return [3]string{strVal(r, "INDEXNAME"), map[bool]string{true: "Уникальный"}[strVal(r, "UNIQUEFLAG") == "X"], strVal(r, "DDTEXT")}
		}},
		{"DD17V", "Поля индексов", func(r map[string]any) [3]string { return [3]string{strVal(r, "FIELDNAME"), strVal(r, "INDEXNAME"), ""} }},
		{"DD26V", "Таблицы ракурса", func(r map[string]any) [3]string { return [3]string{strVal(r, "TABNAME"), "", ""} }},
		{"DD26E", "Таблицы блокировки", func(r map[string]any) [3]string { return [3]string{strVal(r, "TABNAME"), strVal(r, "ENQMODE"), ""} }},
		{"DD27P", "Поля", func(r map[string]any) [3]string {
			return [3]string{firstNonEmptyStr(strVal(r, "VIEWFIELD"), strVal(r, "FIELDNAME")), ddicType(r), strVal(r, "TABNAME")}
		}},
		{"DD32P", "Параметры поиска", func(r map[string]any) [3]string {
			return [3]string{strVal(r, "SHLPFIELD"), ddicType(r), strVal(r, "DDTEXT")}
		}},
		{"DD42V", "Поля ключа", func(r map[string]any) [3]string {
			return [3]string{firstNonEmptyStr(strVal(r, "KEYFIELD"), strVal(r, "FIELDNAME")), "", ""}
		}},
	}
)

type (
	ObjectDetailAttribute struct {
		Label string `json:"label"`
		Value string `json:"value"`
	}
	ObjectDetailEntry struct {
		Name        string `json:"name"`
		Detail      string `json:"detail"`
		Description string `json:"description"`
	}
	ObjectDetailSection struct {
		Title   string              `json:"title"`
		Entries []ObjectDetailEntry `json:"entries"`
		Total   int                 `json:"total"`
	}
	DdicLinkTarget struct {
		Type string `json:"type"`
		Name string `json:"name"`
	}
	DdicKeyFieldInfo struct {
		FieldName   string `json:"fieldName"`
		DataElement string `json:"dataElement,omitempty"`
		DataType    string `json:"dataType,omitempty"`
		Length      *int   `json:"length,omitempty"`
		Decimals    *int   `json:"decimals,omitempty"`
		Description string `json:"description,omitempty"`
	}
	DdicTableTypeInfo struct {
		AccessMode string             `json:"accessMode,omitempty"`
		RowType    string             `json:"rowType,omitempty"`
		RowKind    string             `json:"rowKind,omitempty"`
		RowTarget  *DdicLinkTarget    `json:"rowTarget,omitempty"`
		DataType   string             `json:"dataType,omitempty"`
		Length     *int               `json:"length,omitempty"`
		Decimals   *int               `json:"decimals,omitempty"`
		KeyDef     string             `json:"keyDef,omitempty"`
		KeyKind    string             `json:"keyKind,omitempty"`
		KeyFields  []DdicKeyFieldInfo `json:"keyFields"`
	}
	DdicComponent struct {
		Name        string          `json:"name"`
		IsKey       bool            `json:"isKey"`
		IsInclude   bool            `json:"isInclude"`
		Kind        string          `json:"kind,omitempty"`
		DataElement string          `json:"dataElement,omitempty"`
		TypeTarget  *DdicLinkTarget `json:"typeTarget,omitempty"`
		DomainName  string          `json:"domainName,omitempty"`
		DataType    string          `json:"dataType,omitempty"`
		Length      *int            `json:"length,omitempty"`
		Decimals    *int            `json:"decimals,omitempty"`
		Description string          `json:"description,omitempty"`
	}
	DdicFieldLabel struct {
		Kind   string `json:"kind"`
		Length *int   `json:"length,omitempty"`
		Text   string `json:"text"`
	}
	DdicDataElementInfo struct {
		DomainName   string           `json:"domainName,omitempty"`
		DataType     string           `json:"dataType,omitempty"`
		Length       *int             `json:"length,omitempty"`
		Decimals     *int             `json:"decimals,omitempty"`
		OutputLength *int             `json:"outputLength,omitempty"`
		SearchHelp   string           `json:"searchHelp,omitempty"`
		MemoryID     string           `json:"memoryId,omitempty"`
		RefKind      string           `json:"refKind,omitempty"`
		Labels       []DdicFieldLabel `json:"labels"`
	}
	DdicFixedValue struct {
		Low         string `json:"low"`
		High        string `json:"high,omitempty"`
		Description string `json:"description,omitempty"`
	}
	DdicDomainInfo struct {
		DataType       string           `json:"dataType,omitempty"`
		Length         *int             `json:"length,omitempty"`
		Decimals       *int             `json:"decimals,omitempty"`
		OutputLength   *int             `json:"outputLength,omitempty"`
		Lowercase      bool             `json:"lowercase"`
		SignFlag       bool             `json:"signFlag"`
		ConversionExit string           `json:"conversionExit,omitempty"`
		ValueTable     string           `json:"valueTable,omitempty"`
		FixedValues    []DdicFixedValue `json:"fixedValues"`
	}
	DdicDefinition struct {
		Kind                string               `json:"kind"`
		Active              *bool                `json:"active,omitempty"`
		TabClass            string               `json:"tabClass,omitempty"`
		DeliveryClass       string               `json:"deliveryClass,omitempty"`
		EnhancementCategory string               `json:"enhancementCategory,omitempty"`
		TableType           *DdicTableTypeInfo   `json:"tableType,omitempty"`
		Components          []DdicComponent      `json:"components,omitempty"`
		DataElement         *DdicDataElementInfo `json:"dataElement,omitempty"`
		Domain              *DdicDomainInfo      `json:"domain,omitempty"`
	}
	ObjectDetails struct {
		Name        string                  `json:"name"`
		Type        string                  `json:"type"`
		Language    string                  `json:"language,omitempty"`
		PackageName string                  `json:"packageName"`
		Description string                  `json:"description"`
		Attributes  []ObjectDetailAttribute `json:"attributes"`
		Sections    []ObjectDetailSection   `json:"sections"`
		Ddic        *DdicDefinition         `json:"ddic,omitempty"`
	}
	tableDefField struct {
		FieldName, DataType, Description, DomainName, DataElement string
		Length, Decimals                                          *int
		KeyFlag                                                   bool
	}
)

func rowTrimStr(row map[string]any, key string) string { return strings.TrimSpace(strVal(row, key)) }
func formatTypeLen(dt, leng string) string {
	if dt != "" && leng != "" {
		return dt + " " + leng
	}
	return firstNonEmptyStr(dt, leng)
}
func ddicType(r map[string]any) string {
	return firstNonEmptyStr(strVal(r, "ROLLNAME"), strVal(r, "DTEL"), formatTypeLen(strVal(r, "DATATYPE"), strVal(r, "LENG")), strVal(r, "DOMNAME"), strVal(r, "PRECFIELD"))
}
func copyIntPtr(p *int) *int {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}
func mergeDdicPositiveInt(dst **int, src *int) {
	if src != nil && (*dst == nil || (**dst == 0 && *src > 0)) {
		*dst = copyIntPtr(src)
	}
}
func mergeDdicTypeMeta(dataType *string, length, decimals **int, srcDT string, srcLen, srcDec *int) {
	origEmpty := *dataType == ""
	if origEmpty {
		*dataType = srcDT
	}
	mergeDdicPositiveInt(length, srcLen)
	if srcDec != nil && (*decimals == nil || (**decimals == 0 && (*srcDec > 0 || origEmpty))) {
		*decimals = copyIntPtr(srcDec)
	}
}
func parseDdicFlag(val any) bool {
	if b, ok := val.(bool); ok {
		return b
	}
	s, _ := val.(string)
	return strings.EqualFold(strings.TrimSpace(s), "X")
}
func linkTarget(typ, name string) *DdicLinkTarget {
	if typ == "" || name == "" {
		return nil
	}
	return &DdicLinkTarget{typ, name}
}
func buildDetailSections(definition map[string]any) []ObjectDetailSection {
	type groupSpec struct {
		title   string
		rows    []any
		project func(map[string]any) [3]string
	}
	var groups []groupSpec
	if strVal(definition, "type") == "STRUCTURE" {
		groups = []groupSpec{{"Компоненты", sliceVal(definition, "components"), func(r map[string]any) [3]string {
			typ := strVal(r, "type")
			return [3]string{firstNonEmptyStr(strVal(r, "name"), typ), firstNonEmptyStr(typ, formatTypeLen(strVal(r, "dataType"), strVal(r, "length")), strVal(r, "kind")), strVal(r, "description")}
		}}}
	} else {
		tables := mapVal(definition, "tables")
		groups = make([]groupSpec, len(ddicSections))
		for i, spec := range ddicSections {
			groups[i] = groupSpec{spec.title, sliceVal(tables, spec.key), spec.project}
		}
	}
	available, result := 1500, make([]ObjectDetailSection, 0)
	for _, g := range groups {
		entries := make([]ObjectDetailEntry, 0, len(g.rows))
		for _, raw := range g.rows {
			if row, ok := raw.(map[string]any); ok {
				p := g.project(row)
				if e := (ObjectDetailEntry{strings.TrimSpace(p[0]), strings.TrimSpace(p[1]), strings.TrimSpace(p[2])}); e.Name != "" || e.Detail != "" || e.Description != "" {
					entries = append(entries, e)
				}
			}
		}
		if len(entries) > 0 {
			shown := entries[:min(len(entries), available)]
			available -= len(shown)
			result = append(result, ObjectDetailSection{g.title, shown, len(entries)})
		}
	}
	return result
}
func buildDdicDefinition(definition map[string]any, targetType string, header map[string]any) *DdicDefinition {
	tables := mapVal(definition, "tables")
	switch targetType {
	case "TABL":
		ddic := &DdicDefinition{Kind: "TABL", TabClass: rowTrimStr(header, "TABCLASS"), DeliveryClass: rowTrimStr(header, "CONTFLAG"), EnhancementCategory: rowTrimStr(header, "EXCLASS")}
		for _, raw := range sliceVal(tables, "DD03P") {
			row, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			fn, roll, prec, ddtext := rowTrimStr(row, "FIELDNAME"), rowTrimStr(row, "ROLLNAME"), rowTrimStr(row, "PRECFIELD"), rowTrimStr(row, "DDTEXT")
			if up := strings.ToUpper(fn); up == ".INCLUDE" || up == ".APPEND" || strings.HasPrefix(up, ".INCLU") {
				ddic.Components = append(ddic.Components, DdicComponent{Name: fn, IsInclude: true, Kind: "include", TypeTarget: linkTarget("STRU", firstNonEmptyStr(prec, roll)), Description: ddtext})
				continue
			}
			target := linkTarget("DTEL", roll)
			if ct := strings.ToUpper(rowTrimStr(row, "COMPTYPE")); ct == "S" || ct == "L" {
				target = linkTarget(map[string]string{"S": "STRU", "L": "TTYP"}[ct], firstNonEmptyStr(roll, prec))
			}
			ddic.Components = append(ddic.Components, DdicComponent{Name: fn, IsKey: parseDdicFlag(row["KEYFLAG"]), DataElement: roll, TypeTarget: target, DomainName: rowTrimStr(row, "DOMNAME"), DataType: rowTrimStr(row, "DATATYPE"), Length: parseDdicInt(row["LENG"]), Decimals: parseDdicInt(row["DECIMALS"]), Description: ddtext})
		}
		return ddic
	case "STRUCTURE":
		ddic := &DdicDefinition{Kind: "STRU", TabClass: firstNonEmptyStr(rowTrimStr(definition, "tableClass"), "INTTAB"), EnhancementCategory: rowTrimStr(definition, "enhancementCategory")}
		if inactive, ok := boolField(definition, "inactiveVersion"); ok {
			active := !inactive
			ddic.Active = &active
		}
		kindTargets := map[string]string{"dataElement": "DTEL", "structure": "STRU", "include": "STRU", "tableType": "TTYP"}
		for _, raw := range sliceVal(definition, "components") {
			row, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			kind, typ := rowTrimStr(row, "kind"), rowTrimStr(row, "type")
			comp := DdicComponent{Name: rowTrimStr(row, "name"), Kind: kind, IsInclude: kind == "include", TypeTarget: linkTarget(kindTargets[kind], typ), DataType: rowTrimStr(row, "dataType"), Length: parseDdicInt(row["length"]), Decimals: parseDdicInt(row["decimals"]), Description: rowTrimStr(row, "description")}
			if kind == "dataElement" {
				comp.DataElement = typ
			}
			ddic.Components = append(ddic.Components, comp)
		}
		return ddic
	case "TTYP":
		rowType, rowKind := rowTrimStr(header, "ROWTYPE"), rowTrimStr(header, "ROWKIND")
		keyFields := make([]DdicKeyFieldInfo, 0)
		for _, raw := range sliceVal(tables, "DD42V") {
			if row, ok := raw.(map[string]any); ok {
				if fn := firstNonEmptyStr(rowTrimStr(row, "KEYFIELD"), rowTrimStr(row, "FIELDNAME")); fn != "" {
					keyFields = append(keyFields, DdicKeyFieldInfo{FieldName: fn})
				}
			}
		}
		var rowTarget *DdicLinkTarget
		if rowType != "" {
			if t := ttypRowKindMap[strings.ToUpper(rowKind)]; t != "" {
				rowTarget = &DdicLinkTarget{t, rowType}
			} else if strings.EqualFold(rowKind, "R") {
				rowTarget = linkTarget(ttypRefTypeMap[strings.ToUpper(rowTrimStr(header, "REFTYPE"))], rowType)
			}
		}
		return &DdicDefinition{Kind: "TTYP", TableType: &DdicTableTypeInfo{rowTrimStr(header, "ACCESSMODE"), rowType, rowKind, rowTarget, rowTrimStr(header, "DATATYPE"), parseDdicInt(header["LENG"]), parseDdicInt(header["DECIMALS"]), rowTrimStr(header, "KEYDEF"), rowTrimStr(header, "KEYKIND"), keyFields}}
	case "DTEL":
		labels := make([]DdicFieldLabel, 0, 4)
		for _, sp := range [][3]string{{"short", "SCRLEN1", "SCRTEXT_S"}, {"medium", "SCRLEN2", "SCRTEXT_M"}, {"long", "SCRLEN3", "SCRTEXT_L"}, {"heading", "HEADLEN", "REPTEXT"}} {
			if text := rowTrimStr(header, sp[2]); text != "" {
				labels = append(labels, DdicFieldLabel{sp[0], parseDdicInt(header[sp[1]]), text})
			}
		}
		return &DdicDefinition{Kind: "DTEL", DataElement: &DdicDataElementInfo{rowTrimStr(header, "DOMNAME"), rowTrimStr(header, "DATATYPE"), parseDdicInt(header["LENG"]), parseDdicInt(header["DECIMALS"]), parseDdicInt(header["OUTPUTLEN"]), rowTrimStr(header, "SHLPNAME"), rowTrimStr(header, "MEMORYID"), rowTrimStr(header, "REFKIND"), labels}}
	case "DOMA":
		fixedValues := make([]DdicFixedValue, 0)
		for _, raw := range sliceVal(tables, "DD07V") {
			if row, ok := raw.(map[string]any); ok {
				low, high, desc := rowTrimStr(row, "DOMVALUE_L"), rowTrimStr(row, "DOMVALUE_H"), rowTrimStr(row, "DDTEXT")
				if high == low {
					high = ""
				}
				if low != "" || high != "" || desc != "" {
					fixedValues = append(fixedValues, DdicFixedValue{low, high, desc})
				}
			}
		}
		return &DdicDefinition{Kind: "DOMA", Domain: &DdicDomainInfo{rowTrimStr(header, "DATATYPE"), parseDdicInt(header["LENG"]), parseDdicInt(header["DECIMALS"]), parseDdicInt(header["OUTPUTLEN"]), parseDdicFlag(header["LOWERCASE"]), parseDdicFlag(header["SIGNFLAG"]), rowTrimStr(header, "CONVEXIT"), rowTrimStr(header, "ENTITYTAB"), fixedValues}}
	}
	return nil
}
func readTableDefinitionFields(ctx context.Context, readSap SapReadFunc, profile Profile, targetName string) ([]tableDefField, map[string]tableDefField) {
	reply, err := readSap(ctx, profile, "sap_table_definition", map[string]any{"name": targetName})
	if err != nil || reply == nil {
		return nil, nil
	}
	if respName := rowTrimStr(reply, "name"); respName != "" && !strings.EqualFold(respName, targetName) {
		return nil, nil
	}
	rawFields := sliceVal(reply, "fields")
	if len(rawFields) == 0 {
		return nil, nil
	}
	ordered, byUpper := make([]tableDefField, 0, len(rawFields)), make(map[string]tableDefField, len(rawFields))
	for _, raw := range rawFields {
		row, ok := raw.(map[string]any)
		fn := rowTrimStr(row, "fieldname")
		if !ok || fn == "" {
			continue
		}
		f := tableDefField{fn, rowTrimStr(row, "datatype"), rowTrimStr(row, "description"), rowTrimStr(row, "domname"), rowTrimStr(row, "rollname"), parseDdicInt(row["leng"]), parseDdicInt(row["decimals"]), parseDdicFlag(row["keyflag"])}
		ordered = append(ordered, f)
		if key := strings.ToUpper(fn); byUpper[key].FieldName == "" {
			byUpper[key] = f
		}
	}
	return ordered, byUpper
}
func enrichDdicDetails(ctx context.Context, readSap SapReadFunc, profile Profile, details *ObjectDetails) {
	if details == nil || details.Ddic == nil {
		return
	}
	ddic := details.Ddic
	switch ddic.Kind {
	case "TABL", "STRU":
		needEnrich := ddic.Kind == "TABL" && len(ddic.Components) == 0
		for _, c := range ddic.Components {
			if !c.IsInclude && (c.DataType == "" || c.Description == "" || (ddic.Kind == "TABL" && (c.Length == nil || *c.Length == 0))) && (ddic.Kind == "TABL" || c.Name != "") {
				needEnrich = true
				break
			}
		}
		if !needEnrich {
			return
		}
		ordered, byUpper := readTableDefinitionFields(ctx, readSap, profile, details.Name)
		if len(ordered) == 0 {
			return
		}
		if ddic.Kind == "TABL" && len(ddic.Components) == 0 {
			for _, f := range ordered {
				ddic.Components = append(ddic.Components, DdicComponent{Name: f.FieldName, IsKey: f.KeyFlag, DataElement: f.DataElement, TypeTarget: linkTarget("DTEL", f.DataElement), DomainName: f.DomainName, DataType: f.DataType, Length: copyIntPtr(f.Length), Decimals: copyIntPtr(f.Decimals), Description: f.Description})
			}
			return
		}
		for i := range ddic.Components {
			c := &ddic.Components[i]
			if f, ok := byUpper[strings.ToUpper(c.Name)]; !c.IsInclude && c.Name != "" && ok {
				mergeDdicTypeMeta(&c.DataType, &c.Length, &c.Decimals, f.DataType, f.Length, f.Decimals)
				c.Description, c.DomainName, c.IsKey = firstNonEmptyStr(c.Description, f.Description), firstNonEmptyStr(c.DomainName, f.DomainName), c.IsKey || f.KeyFlag
				if c.DataElement == "" && f.DataElement != "" && (c.Kind == "" || c.Kind == "dataElement") {
					c.DataElement = f.DataElement
				}
				if c.TypeTarget == nil && c.DataElement != "" && c.Kind != "builtIn" {
					c.TypeTarget = &DdicLinkTarget{"DTEL", c.DataElement}
				}
			}
		}
	case "TTYP":
		tt := ddic.TableType
		if tt == nil || len(tt.KeyFields) == 0 || tt.RowType == "" || (strings.ToUpper(tt.RowKind) != "S" && tt.RowKind != "") {
			return
		}
		_, byUpper := readTableDefinitionFields(ctx, readSap, profile, tt.RowType)
		for i := range tt.KeyFields {
			if kf := &tt.KeyFields[i]; byUpper[strings.ToUpper(kf.FieldName)].FieldName != "" {
				f := byUpper[strings.ToUpper(kf.FieldName)]
				kf.DataElement, kf.Description = firstNonEmptyStr(kf.DataElement, f.DataElement), firstNonEmptyStr(kf.Description, f.Description)
				mergeDdicTypeMeta(&kf.DataType, &kf.Length, &kf.Decimals, f.DataType, f.Length, f.Decimals)
			}
		}
	case "DTEL":
		de := ddic.DataElement
		if de == nil || de.DomainName == "" || (de.DataType != "" && de.Length != nil && *de.Length != 0) {
			return
		}
		domReply, err := readSap(ctx, profile, "sap_read_ddic", map[string]any{"type": "DOMA", "name": de.DomainName})
		if err != nil || !strings.EqualFold(rowTrimStr(domReply, "type"), "DOMA") || !strings.EqualFold(rowTrimStr(domReply, "name"), de.DomainName) {
			return
		}
		if rows := sliceVal(mapVal(domReply, "tables"), "DD01V"); len(rows) > 0 {
			if dh, ok := rows[0].(map[string]any); ok {
				mergeDdicTypeMeta(&de.DataType, &de.Length, &de.Decimals, rowTrimStr(dh, "DATATYPE"), parseDdicInt(dh["LENG"]), parseDdicInt(dh["DECIMALS"]))
				mergeDdicPositiveInt(&de.OutputLength, parseDdicInt(dh["OUTPUTLEN"]))
			}
		}
	}
}
func ReadObjectDetails(ctx context.Context, readSap SapReadFunc, profile Profile, rawType, rawName, language string) (*ObjectDetails, error) {
	objType := strings.ToUpper(strings.TrimSpace(rawType))
	objType = firstNonEmptyStr(ddicTypeAliases[objType], objType)
	name := strings.ToUpper(strings.TrimSpace(rawName))
	if _, isHdr := ddicHeaders[objType]; !(objType == "STRUCTURE" || objType == "MSAG" || isHdr) || !ddicNamePattern.MatchString(name) || len(name) > 30 {
		return nil, errors.New("Для этого объекта просмотр определения пока недоступен.")
	}
	if objType == "MSAG" {
		if !sapLanguageRe.MatchString(language) || len(name) > 20 {
			return nil, errors.New("Введите однобуквенный или цифровой код языка SAP.")
		}
		reply, err := readSap(ctx, profile, "sap_read_message_class", map[string]any{"name": name, "language": language})
		if err != nil {
			return nil, err
		}
		rawMsgs, okMsgs := sliceField(reply, "messages")
		if strVal(reply, "name") != name || strVal(reply, "type") != objType || strVal(reply, "language") != language || !okMsgs {
			return nil, errors.New("SAP вернул сообщения другого класса или языка.")
		}
		entries := make([]ObjectDetailEntry, len(rawMsgs))
		for i, raw := range rawMsgs {
			row, _ := raw.(map[string]any)
			entries[i] = ObjectDetailEntry{strings.TrimSpace(strVal(row, "number")), "", strings.TrimSpace(strVal(row, "text"))}
		}
		return &ObjectDetails{Name: name, Type: objType, Language: language, Attributes: []ObjectDetailAttribute{}, Sections: []ObjectDetailSection{{"Сообщения", entries, len(entries)}}}, nil
	}
	readDdic := func(t string) (map[string]any, error) {
		return readSap(ctx, profile, "sap_read_ddic", map[string]any{"type": t, "name": name})
	}
	resolvedType := objType
	if objType == "TABL" && len(name) > 16 {
		resolvedType = "STRUCTURE"
	}
	reply, err := readDdic(resolvedType)
	if err != nil && resolvedType == objType {
		code := SAPErrorCode(err)
		if objType == "TABL" && (code == "HTTP_404" || code == "INVALID_DDIC_KIND" || code == "INVALID_TARGET") {
			resolvedType = "STRUCTURE"
			reply, err = readDdic(resolvedType)
		} else if objType == "STRUCTURE" && code == "INVALID_DDIC_KIND" && len(name) <= 16 {
			resolvedType = "TABL"
			reply, err = readDdic(resolvedType)
		}
	}
	if err != nil {
		return nil, err
	}
	if strVal(reply, "name") != name || strVal(reply, "type") != resolvedType {
		return nil, errors.New("SAP вернул определение другого объекта.")
	}
	var header map[string]any
	if hdrTable, ok := ddicHeaders[resolvedType]; ok {
		if rows := sliceVal(mapVal(reply, "tables"), hdrTable); len(rows) > 0 {
			header, _ = rows[0].(map[string]any)
		}
	}
	attrs := make([]ObjectDetailAttribute, 0)
	for _, prop := range ddicProperties {
		if val := rowTrimStr(header, prop[0]); val != "" {
			attrs = append(attrs, ObjectDetailAttribute{prop[1], val})
		}
	}
	details := &ObjectDetails{Name: name, Type: resolvedType, PackageName: strVal(reply, "packageName"), Description: firstNonEmptyStr(strVal(reply, "description"), strVal(header, "DDTEXT")), Attributes: attrs, Sections: buildDetailSections(reply), Ddic: buildDdicDefinition(reply, resolvedType, header)}
	enrichDdicDetails(ctx, readSap, profile, details)
	return details, nil
}
