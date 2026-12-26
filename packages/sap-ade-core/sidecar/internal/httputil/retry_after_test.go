package httputil

import (
	"net/http"
	"testing"
	"time"
)

func TestParseRetryAfterSeconds(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name           string
		headerVal      string
		bodyVal        int
		defaultSeconds int
		want           int
	}{
		{name: "integer seconds", headerVal: "5", bodyVal: 10, defaultSeconds: 60, want: 5},
		{name: "trimmed integer seconds", headerVal: "  12  ", bodyVal: 0, defaultSeconds: 5, want: 12},
		{name: "empty header uses body", headerVal: "", bodyVal: 15, defaultSeconds: 60, want: 15},
		{name: "empty header and no body uses default", headerVal: "", bodyVal: 0, defaultSeconds: 5, want: 5},
		{name: "zero header falls back to default", headerVal: "0", bodyVal: 0, defaultSeconds: 5, want: 5},
		{name: "negative header falls back to body", headerVal: "-4", bodyVal: 8, defaultSeconds: 5, want: 8},
		{name: "invalid header falls back to default", headerVal: "not-a-date", bodyVal: 0, defaultSeconds: 5, want: 5},
		{name: "past http date falls back to default", headerVal: time.Now().Add(-10 * time.Second).UTC().Format(http.TimeFormat), bodyVal: 0, defaultSeconds: 5, want: 5},
		{name: "overflowing integer falls back to default", headerVal: "99999999999999999999999999", bodyVal: 0, defaultSeconds: 5, want: 5},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := ParseRetryAfterSeconds(tc.headerVal, tc.bodyVal, tc.defaultSeconds); got != tc.want {
				t.Fatalf("ParseRetryAfterSeconds(%q, %d, %d) = %d, want %d", tc.headerVal, tc.bodyVal, tc.defaultSeconds, got, tc.want)
			}
		})
	}

	t.Run("future http date returns positive delta", func(t *testing.T) {
		t.Parallel()
		hdr := time.Now().Add(60 * time.Second).UTC().Format(http.TimeFormat)
		got := ParseRetryAfterSeconds(hdr, 0, 5)
		if got < 50 || got > 60 {
			t.Fatalf("ParseRetryAfterSeconds(%q) = %d, want in [50, 60]", hdr, got)
		}
	})
}
