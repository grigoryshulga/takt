package abap

import "testing"

func TestParseProgramIncludeNameAndNormalizeObjectTarget(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		raw, base, typ, suf string
		isInc, isMain       bool
	}{
		{"ZCL_ORDER=====================CP", "ZCL_ORDER", "CLAS", "CP", true, true},
		{"ZCL_ORDER=====================CCAU", "ZCL_ORDER", "CLAS", "CCAU", true, false},
		{"ZCL_ORDER=====================CCDEF", "ZCL_ORDER", "CLAS", "CCDEF", true, false},
		{"ZCL_ORDER=====================CCIMP", "ZCL_ORDER", "CLAS", "CCIMP", true, false},
		{"ZCL_ORDER=====================CCMAC", "ZCL_ORDER", "CLAS", "CCMAC", true, false},
		{"ZCL_ORDER=====================CM001", "ZCL_ORDER", "CLAS", "CM001", true, false},
		{"ZCL_ORDER=====================CU", "ZCL_ORDER", "CLAS", "CU", true, false},
		{"ZCL_ORDER=====================CO", "ZCL_ORDER", "CLAS", "CO", true, false},
		{"ZCL_ORDER=====================CI", "ZCL_ORDER", "CLAS", "CI", true, false},
		{"ZCL_ORDER=====================CT", "ZCL_ORDER", "CLAS", "CT", true, false},
		{"ZCL_ORDER=====================CL", "ZCL_ORDER", "CLAS", "CL", true, false},
		{"ZCL_ORDER=====================CS", "ZCL_ORDER", "CLAS", "CS", true, false},
		{"ZCL_ORDER=====================CB", "ZCL_ORDER", "CLAS", "CB", true, false},
		{"ZCL_ORDER=====================E", "ZCL_ORDER", "CLAS", "E", true, false},
		{"ZCL_ORDER=====================FT", "ZCL_ORDER", "CLAS", "FT", true, false},
		{"ZCL_ORDER=====================XT", "ZCL_ORDER", "CLAS", "XT", true, false},
		{"ZCL_FOO=====003", "ZCL_FOO", "CLAS", "003", true, false},
		{"ZIF_ORDER=====================IP", "ZIF_ORDER", "INTF", "IP", true, true},
		{"ZIF_ORDER=====================IU", "ZIF_ORDER", "INTF", "IU", true, false},
		{"ZCL_1234567890123456789012345=CP", "ZCL_1234567890123456789012345", "CLAS", "CP", true, true},
		{"ZCL_1234567890123456789012345=CM001", "ZCL_1234567890123456789012345", "CLAS", "CM001", true, false},
		{"/NS/ZCL_FOO===================CM001", "/NS/ZCL_FOO", "CLAS", "CM001", true, false},
		{"/SCWM/CL_PACK=====003", "/SCWM/CL_PACK", "CLAS", "003", true, false},
		{"  /ns/zif_pack====iu  ", "/NS/ZIF_PACK", "INTF", "IU", true, false},
		{"ZREP_DEMO", "ZREP_DEMO", "", "", false, false},
		{"%_CABAP", "%_CABAP", "", "", false, false},
		{"SAPLZFG", "SAPLZFG", "", "", false, false},
		{"LZFGU01", "LZFGU01", "", "", false, false},
		{"   ", "", "", "", false, false},
	} {
		if g := ParseProgramIncludeName(tc.raw); g.BaseName != tc.base || g.ObjectType != tc.typ || g.Suffix != tc.suf || g.IsInclude != tc.isInc || g.IsMainPool != tc.isMain {
			t.Errorf("ParseProgramIncludeName(%q)=%+v", tc.raw, g)
		}
	}
	for _, tc := range []struct{ typ, name, inc, wt, wn, wi string }{
		{"PROG", "ZCL_FOO=====003", "", "CLAS", "ZCL_FOO", "ZCL_FOO=====003"},
		{"PROG", "ZCL_FOO=======================CP", "", "CLAS", "ZCL_FOO", ""},
		{"CLAS", "ZCL_FOO", "ZCL_FOO=======================CP", "CLAS", "ZCL_FOO", ""},
		{"INTF", "ZIF_FOO=======================IP", "", "INTF", "ZIF_FOO", ""},
		{"INTF", "ZIF_FOO=====003", "", "INTF", "ZIF_FOO", "ZIF_FOO=====003"},
		{"", "", "/NS/ZCL_FOO===================CM001", "CLAS", "/NS/ZCL_FOO", "/NS/ZCL_FOO===================CM001"},
		{"PROG", "ZCL_FOO=====003", "ZCL_FOO=======================CM003", "CLAS", "ZCL_FOO", "ZCL_FOO=======================CM003"},
		{"REPORT", "ZREP_DEMO", "ZREP_DEMO", "PROG", "ZREP_DEMO", ""},
		{"PROG", "", "%_CABAP", "PROG", "%_CABAP", ""},
	} {
		if g := NormalizeObjectTarget(tc.typ, tc.name, tc.inc); g != (NormalizedObjectTarget{tc.wt, tc.wn, tc.wi}) {
			t.Errorf("NormalizeObjectTarget(%q,%q,%q)=%+v want {%s,%s,%s}", tc.typ, tc.name, tc.inc, g, tc.wt, tc.wn, tc.wi)
		}
	}
}
