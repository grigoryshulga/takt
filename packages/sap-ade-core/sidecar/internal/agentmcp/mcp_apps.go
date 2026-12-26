package agentmcp

import (
	"crypto/rand"
	"crypto/subtle"
	"errors"
	"maps"
	"sap-ade-sidecar/internal/domain/failure"
	"sync"
	"time"
)

type ApprovalTokenError struct{ Code, Message string }

func (e *ApprovalTokenError) Error() string        { return e.Message }
func (e *ApprovalTokenError) SAPErrorCode() string { return e.Code }
func (e *ApprovalTokenError) As(t any) bool {
	return e != nil && asCoreFailure(mcpFailure(e.Code, e.Message, failure.RetryAfterUserAction), t)
}

type tokenEntry struct {
	ws, plan, dig string
	exp           time.Time
}
type ApprovalTokenManager struct {
	sync.Mutex
	tokens map[string]tokenEntry
	ttl    time.Duration
	now    func() time.Time
}

func NewApprovalTokenManager(ttl time.Duration, now func() time.Time) *ApprovalTokenManager {
	return &ApprovalTokenManager{tokens: map[string]tokenEntry{}, ttl: posOr(ttl, 30*time.Minute), now: now}
}
func (m *ApprovalTokenManager) ConsumeConfirm(w, p, d, t string) error {
	return m.consume(w, p, d, t, true)
}
func (m *ApprovalTokenManager) ConsumeDismiss(w, p, t string) error {
	return m.consume(w, p, "", t, false)
}
func ctEq(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }
func (m *ApprovalTokenManager) Issue(ws, plan, dig string) (string, error) {
	if plan, dig = trim(plan), trim(dig); m == nil || plan == "" || dig == "" {
		return "", errors.New("planID and reviewDigest are required")
	}
	tok, now := rand.Text()+rand.Text(), nowUTC(m.now)
	m.Lock()
	defer m.Unlock()
	maps.DeleteFunc(m.tokens, func(_ string, e tokenEntry) bool { return !now.Before(e.exp) || len(m.tokens) >= 1024 })
	m.tokens[tok] = tokenEntry{trim(ws), plan, dig, now.Add(m.ttl)}
	return tok, nil
}
func (m *ApprovalTokenManager) RevokePlan(ws, plan string) int {
	if ws, plan = trim(ws), trim(plan); m == nil || plan == "" {
		return 0
	}
	m.Lock()
	defer m.Unlock()
	n := len(m.tokens)
	maps.DeleteFunc(m.tokens, func(_ string, e tokenEntry) bool { return ctEq(e.ws, ws) && ctEq(e.plan, plan) })
	return n - len(m.tokens)
}
func (m *ApprovalTokenManager) consume(ws, plan, dig, tok string, needDig bool) error {
	if tok, ws, plan, dig = trim(tok), trim(ws), trim(plan), trim(dig); m != nil && tok != "" && plan != "" {
		m.Lock()
		defer m.Unlock()
		if e, ok := m.tokens[tok]; ok && nowUTC(m.now).Before(e.exp) {
			if !ctEq(e.ws, ws) || !ctEq(e.plan, plan) {
				return &ApprovalTokenError{"APPROVAL_TOKEN_MISMATCH", "Confirmation token does not match worktree or plan."}
			}
			if needDig && !ctEq(e.dig, dig) {
				return &ApprovalTokenError{"APPROVAL_TOKEN_DIGEST_MISMATCH", "Review digest does not match confirmation token."}
			}
			delete(m.tokens, tok)
			return nil
		}
		delete(m.tokens, tok)
	}
	return &ApprovalTokenError{"APPROVAL_TOKEN_INVALID", "Invalid, expired, or already used confirmation token."}
}
