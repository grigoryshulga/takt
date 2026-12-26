package canonical

import (
	"math"
	"reflect"
	"testing"
)

func TestCanonicalJSONAndDigestParityWithJS(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name, want, wantDigest string
		val                    any
	}{
		{
			name: "nested HTML Cyrillic floats -0",
			val: map[string]any{
				"z": 1, "a": `<script>&"test"</script>`,
				"m": map[string]any{"кириллица": "привет", "b": []any{true, false, nil, 0, math.Copysign(0, -1), 3.14, 1e-7, 1e21}},
			},
			want:       `{"a":"<script>&\"test\"</script>","m":{"b":[true,false,null,0,0,3.14,1e-7,1e+21],"кириллица":"привет"},"z":1}`,
			wantDigest: "f348e3d5b9f0498cbd646ae623433c18b0c019f958c30322e3be3d7b1ac4f620",
		},
		{
			name:       "HTML not escaped",
			val:        map[string]any{"tag": `<a href="x&y">`, "gt": "a > b && c < d"},
			want:       `{"gt":"a > b && c < d","tag":"<a href=\"x&y\">"}`,
			wantDigest: "c7e643fb04e2e321f6764f39971b9128bb138b973fb1bdcef8e1a6ed4f198ce5",
		},
		{
			name:       "UTF-16 key sort",
			val:        map[string]any{"я": 1, "а": 2, "Z": 3, "a": 4, "\U0001f600": 5, "\uff00": 6},
			want:       "{\"Z\":3,\"a\":4,\"а\":2,\"я\":1,\"\U0001f600\":5,\"\uff00\":6}",
			wantDigest: "2f3f50f5bb623f86f45a8316b8c4d31df599afcd5986915f9d345d581750f706",
		},
		{name: "control chars", val: "line1\nline2\t\"quoted\"\\\x01\x1f", want: `"line1\nline2\t\"quoted\"\\\u0001\u001f"`},
		{name: "empty map", val: map[string]any{}, want: "{}"},
		{name: "empty slice", val: []any{}, want: "[]"},
		{name: "nil", val: nil, want: "null"},
		{name: "true", val: true, want: "true"},
		{name: "false", val: false, want: "false"},
		{name: "int", val: 42, want: "42"},
	}
	for _, tc := range cases {
		got, err := CanonicalJSON(tc.val)
		if err != nil || got != tc.want {
			t.Fatalf("%s: CanonicalJSON() = (%q, %v), want %q", tc.name, got, err, tc.want)
		}
		if tc.wantDigest != "" {
			if d, err := Digest(tc.val); err != nil || d != tc.wantDigest {
				t.Fatalf("%s: Digest() = (%s, %v), want %s", tc.name, d, err, tc.wantDigest)
			}
		}
	}
	for _, bad := range []any{math.NaN(), make(chan int)} {
		if _, err := CanonicalJSON(bad); err == nil {
			t.Fatalf("expected error for %T", bad)
		}
	}
}

func TestStorageAndJournalKeysParityWithJS(t *testing.T) {
	t.Parallel()
	wsID, rawURL := "ws-123/тест<>&", "https://SAP.Example.COM:443/gw///"
	if got, want := StorageKey(wsID), "workspace-fddd9cdc77ed0908b731c2aa985bced401b11767136bb7b0f88657cf71ada7a8"; got != want {
		t.Errorf("StorageKey() = %s, want %s", got, want)
	}
	if got, want := OperationJournalKey(wsID), "sap-operations-v1-fddd9cdc77ed0908b731c2aa985bced401b11767136bb7b0f88657cf71ada7a8"; got != want {
		t.Errorf("OperationJournalKey() = %s, want %s", got, want)
	}
	route, err := ProfileRoute("dev-1", "S4D", "100", rawURL)
	if err != nil || route != (Route{ID: "dev-1", System: "S4D", Client: "100", BaseURL: "https://sap.example.com/gw"}) {
		t.Fatalf("ProfileRoute() = (%+v, %v)", route, err)
	}
	if d, err := DestinationDigest("S4D", "100", rawURL); err != nil || d != "a9175e1dcbc8aabfb0078555666eb51b6871d9a8e826d81a7473b3196fb0a774" {
		t.Fatalf("DestinationDigest() = (%s, %v)", d, err)
	}
	if ck, err := ClassKey(rawURL, "S4D", "100", "ZCL_TEST_CLASS"); err != nil || ck != "method-publish-8e7aec78c78c2697f1f7c99fd0be90782435b667f5bcffe74138299da3db5927" {
		t.Fatalf("ClassKey() = (%s, %v)", ck, err)
	}
	if sk, err := SourceJournalKey(rawURL, "S4D", "100", "REPORT:ZTEST_PROG"); err != nil || sk != "source-publish-86e1bdf01038eac81536fec881a7ebc1fffa7ff181380fd48d52ef17ffa92165" {
		t.Fatalf("SourceJournalKey() = (%s, %v)", sk, err)
	}
}

func TestGatewayURLAndValidators(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		raw    string
		legacy bool
		want   string
	}{
		{"https://SAP.Example.COM:443/api///", false, "https://sap.example.com/api"},
		{"https://SAP.Example.COM:443/api///", true, "https://sap.example.com/api//"},
		{"http://localhost:80/gw/", false, "http://localhost/gw"},
		{"http://127.0.0.1:8080/gw/", false, "http://127.0.0.1:8080/gw"},
		{"http://[::1]:8080/gw/", false, "http://[::1]:8080/gw"},
		{"https://sap.example.com/", false, "https://sap.example.com"},
		{"https://sap.example.com", false, "https://sap.example.com"},
		{"https://sap.example.com:8443/gw", false, "https://sap.example.com:8443/gw"},
	} {
		if got, err := GatewayURL(tc.raw, tc.legacy); err != nil || got != tc.want {
			t.Errorf("GatewayURL(%q, %v) = (%q, %v), want %q", tc.raw, tc.legacy, got, err, tc.want)
		}
	}
	for _, bad := range []string{
		"", "not-a-url", "http://sap.example.com/gw", "ftp://localhost/gw",
		"https://user:pass@sap.example.com/gw", "https://sap.example.com/gw?a=1",
		"https://sap.example.com/gw#frag", "https://sap.example.com/gw?", "https://sap.example.com/gw#",
	} {
		if got, err := GatewayURL(bad, false); err == nil {
			t.Errorf("GatewayURL(%q) = %q, want error", bad, got)
		}
	}
	for _, tc := range []struct {
		in   string
		want []string
	}{
		{"", []string{}}, {"\n", []string{""}}, {"\r\n", []string{""}},
		{"a\r\nb\rc\r\n", []string{"a", "b", "c"}}, {"a\n\n", []string{"a", ""}}, {"single", []string{"single"}},
	} {
		if got := NormalizeLines(tc.in); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("NormalizeLines(%q) = %#v, want %#v", tc.in, got, tc.want)
		}
	}
	if !IsValidEtag(`"`+Hash("test")+`"`) || IsValidEtag("invalid") || IsValidEtag(`"abc"`) {
		t.Error("etag validation failed")
	}
	if !IsValidTransport("S4DK900123") || !IsValidTransport("A") || IsValidTransport("") || IsValidTransport("s4dk900123") || IsValidTransport("123456789012345678901") {
		t.Error("transport validation failed")
	}
	if !IsLocal("", "/home/user/repo") || !IsLocal("local", `C:\repo`) || IsLocal("remote-1", "/home/user/repo") ||
		IsLocal("local", `\\wsl$\Ubuntu\home\user`) || IsLocal("", `//wsl.localhost/Ubuntu/home/user`) {
		t.Error("IsLocal validation failed")
	}
	if _, err := ProfileRoute("bad id", "S4D", "100", "https://sap.example.com"); err == nil {
		t.Error("expected error for invalid id")
	}
	if _, err := ProfileRoute("dev-1", "S4D", "10", "https://sap.example.com"); err == nil {
		t.Error("expected error for 2-digit client")
	}
	if _, err := DestinationDigest("bad system", "100", "https://sap.example.com"); err == nil {
		t.Error("expected error for invalid system")
	}
}
