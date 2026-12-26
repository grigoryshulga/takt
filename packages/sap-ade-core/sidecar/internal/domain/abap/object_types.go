package abap

import (
	"regexp"
	"strings"
)

func aliasMap(spec string) map[string]string {
	m := map[string]string{}
	for _, pair := range strings.Fields(spec) {
		if k, v, ok := strings.Cut(pair, "="); ok {
			m[k] = v
		}
	}
	return m
}

var (
	tadirCodeRe                    = regexp.MustCompile(`^[A-Z0-9]{4}$`)
	sourceTypeAliases              = aliasMap(`CLASS=CLASS CLAS=CLASS INTERFACE=INTERFACE INTF=INTERFACE REPORT=REPORT PROG=REPORT PROGRAM=REPORT INCLUDE=INCLUDE INCL=INCLUDE FUNCTION=FUNCTION FUNC=FUNCTION FM=FUNCTION`)
	outlineTypeAliases             = aliasMap(`CLASS=CLASS CLAS=CLASS INTERFACE=INTERFACE INTF=INTERFACE`)
	unitTestTypeAliases            = aliasMap(`CLASS=CLASS CLAS=CLASS REPORT=REPORT PROG=REPORT PROGRAM=REPORT FUNCTION_GROUP=FUNCTION_GROUP FUGR=FUNCTION_GROUP FGRP=FUNCTION_GROUP`)
	ddicTypeAliases                = aliasMap(`STRUCTURE=STRUCTURE STRU=STRUCTURE DOMA=DOMA DOMAIN=DOMA DTEL=DTEL DATA_ELEMENT=DTEL TTYP=TTYP TABLE_TYPE=TTYP TABL=TABL TABLE=TABL VIEW=VIEW ENQU=ENQU SHLP=SHLP MSAG=MSAG MESSAGE_CLASS=MSAG ENHO=ENHO`)
	repositoryContainerTypeAliases = aliasMap(`DEVC=DEVC PACKAGE=DEVC FUGR=FUGR FUNCTION_GROUP=FUGR FGRP=FUGR`)
	tadirTypeAliases               = aliasMap(`CLASS=CLAS INTERFACE=INTF REPORT=PROG PROGRAM=PROG INCLUDE=INCL FUNCTION=FUNC FM=FUNC FUNCTION_GROUP=FUGR FGRP=FUGR DOMAIN=DOMA DATA_ELEMENT=DTEL TABLE_TYPE=TTYP TABLE=TABL STRUCTURE=STRU PACKAGE=DEVC MESSAGE_CLASS=MSAG`)
)

func lookupTypeAlias(t map[string]string, raw string) (string, bool) {
	v, ok := t[strings.ToUpper(strings.TrimSpace(raw))]
	return v, ok
}
func NormalizeSourceType(raw string) (string, bool)  { return lookupTypeAlias(sourceTypeAliases, raw) }
func NormalizeOutlineType(raw string) (string, bool) { return lookupTypeAlias(outlineTypeAliases, raw) }
func NormalizeUnitTestType(raw string) (string, bool) {
	return lookupTypeAlias(unitTestTypeAliases, raw)
}
func NormalizeDDICType(raw string) (string, bool) { return lookupTypeAlias(ddicTypeAliases, raw) }
func NormalizeRepositoryContainerType(raw string) (string, bool) {
	return lookupTypeAlias(repositoryContainerTypeAliases, raw)
}
func NormalizeObjectStatusType(raw string) (string, bool) {
	k := strings.ToUpper(strings.TrimSpace(raw))
	for _, t := range [3]map[string]string{sourceTypeAliases, ddicTypeAliases, repositoryContainerTypeAliases} {
		if v, ok := t[k]; ok {
			return v, true
		}
	}
	return "", false
}
func NormalizeTADIRType(raw string) (string, bool) {
	k := strings.ToUpper(strings.TrimSpace(raw))
	if v, ok := tadirTypeAliases[k]; ok {
		return v, true
	}
	if tadirCodeRe.MatchString(k) {
		return k, true
	}
	return "", false
}
