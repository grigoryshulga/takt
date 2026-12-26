package abap

import "testing"

func TestObjectTypeNormalizers(t *testing.T) {
	t.Parallel()
	type row struct {
		in, want string
		ok       bool
	}
	check := func(name string, fn func(string) (string, bool), rows []row) {
		for _, r := range rows {
			if got, ok := fn(r.in); got != r.want || ok != r.ok {
				t.Errorf("%s(%q)=(%q,%v) want (%q,%v)", name, r.in, got, ok, r.want, r.ok)
			}
		}
	}
	check("Source", NormalizeSourceType, []row{
		{" clas ", "CLASS", true}, {"intf", "INTERFACE", true}, {"  prog  ", "REPORT", true}, {"PROGRAM", "REPORT", true},
		{"incl", "INCLUDE", true}, {" fm ", "FUNCTION", true}, {"FUNC", "FUNCTION", true}, {"", "", false}, {"TABL", "", false}, {"FUGR", "", false},
	})
	check("Outline", NormalizeOutlineType, []row{
		{" clas ", "CLASS", true}, {"intf", "INTERFACE", true}, {"REPORT", "", false}, {"FOOBAR", "", false}, {"", "", false},
	})
	check("UnitTest", NormalizeUnitTestType, []row{
		{" clas ", "CLASS", true}, {"program", "REPORT", true}, {" fgrp ", "FUNCTION_GROUP", true}, {"FUGR", "FUNCTION_GROUP", true}, {"INTF", "", false}, {"", "", false},
	})
	check("DDIC", NormalizeDDICType, []row{
		{" stru ", "STRUCTURE", true}, {"DOMAIN", "DOMA", true}, {"DATA_ELEMENT", "DTEL", true}, {"TABLE_TYPE", "TTYP", true},
		{"TABLE", "TABL", true}, {"VIEW", "VIEW", true}, {"ENQU", "ENQU", true}, {"SHLP", "SHLP", true},
		{"MESSAGE_CLASS", "MSAG", true}, {" enho ", "ENHO", true}, {"CLASS", "", false}, {"", "", false},
	})
	check("ObjectStatus", NormalizeObjectStatusType, []row{
		{"CLAS", "CLASS", true}, {"INTF", "INTERFACE", true}, {"PROG", "REPORT", true}, {"INCL", "INCLUDE", true},
		{"FM", "FUNCTION", true}, {"STRU", "STRUCTURE", true}, {"TABLE", "TABL", true}, {"DOMAIN", "DOMA", true},
		{"DATA_ELEMENT", "DTEL", true}, {"TABLE_TYPE", "TTYP", true}, {"VIEW", "VIEW", true}, {"ENQU", "ENQU", true},
		{"SHLP", "SHLP", true}, {"ENHO", "ENHO", true}, {"FGRP", "FUGR", true}, {"  package ", "DEVC", true},
		{"MESSAGE_CLASS", "MSAG", true}, {"DDLS", "", false}, {"", "", false},
	})
	check("RepoContainer", NormalizeRepositoryContainerType, []row{
		{" package ", "DEVC", true}, {"FGRP", "FUGR", true}, {"FUNCTION_GROUP", "FUGR", true}, {"CLASS", "", false}, {"", "", false},
	})
	check("TADIR", NormalizeTADIRType, []row{
		{" class ", "CLAS", true}, {"INTERFACE", "INTF", true}, {"PROGRAM", "PROG", true}, {"INCLUDE", "INCL", true},
		{"FM", "FUNC", true}, {"FGRP", "FUGR", true}, {"DOMAIN", "DOMA", true}, {"DATA_ELEMENT", "DTEL", true},
		{"TABLE_TYPE", "TTYP", true}, {"TABLE", "TABL", true}, {"STRUCTURE", "STRU", true}, {"PACKAGE", "DEVC", true},
		{"MESSAGE_CLASS", "MSAG", true}, {"ddls", "DDLS", true}, {"BDEF", "BDEF", true}, {"SRVD", "SRVD", true},
		{"XSLT", "XSLT", true}, {"A1B2", "A1B2", true}, {"FOOBAR", "", false}, {"ABC", "", false}, {"ABCDE", "", false}, {"AB_C", "", false}, {"", "", false},
	})
}
