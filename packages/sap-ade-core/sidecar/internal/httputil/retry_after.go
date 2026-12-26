package httputil

import (
	"net/http"
	"strconv"
	"strings"
	"time"
)

// ParseRetryAfterSeconds parses an HTTP Retry-After header (delay-seconds or HTTP-date).
// If the header is missing, invalid, or non-positive, it falls back to bodyVal (when > 0)
// and finally defaultSeconds.
func ParseRetryAfterSeconds(headerVal string, bodyVal, defaultSeconds int) int {
	if h := strings.TrimSpace(headerVal); h != "" {
		if secs, err := strconv.Atoi(h); err == nil && secs > 0 {
			return secs
		}
		if t, err := http.ParseTime(h); err == nil {
			if delta := int(time.Until(t).Seconds()); delta > 0 {
				return delta
			}
		}
	}
	if bodyVal > 0 {
		return bodyVal
	}
	return defaultSeconds
}
