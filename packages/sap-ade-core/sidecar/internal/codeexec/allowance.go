package codeexec

import (
	"cmp"
	"sync"
	"time"

	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
)

type (
	AllowanceScope struct {
		WorkspaceID, ThreadID, ProfileID, PrincipalDigest string
	}
	AllowanceEntry struct {
		Scope        AllowanceScope `json:"scope"`
		ObjectKey    string         `json:"objectKey"`
		RollbackOnly bool           `json:"rollbackOnly"`
		GrantedAt    time.Time      `json:"grantedAt"`
		ExpiresAt    time.Time      `json:"expiresAt"`
	}
	allowanceKey struct {
		scope     AllowanceScope
		objectKey string
	}
	AllowanceStore struct {
		clock              Clock
		defaultTTL, maxTTL time.Duration
		mu                 sync.Mutex
		entries            map[allowanceKey]AllowanceEntry
	}
)

func NewAllowanceStore(clock Clock, defaultTTL time.Duration) *AllowanceStore {
	return &AllowanceStore{clock: clock, defaultTTL: min(cmp.Or(max(0, defaultTTL), DefaultAllowanceTTL), DefaultAllowanceTTL), maxTTL: DefaultAllowanceTTL, entries: map[allowanceKey]AllowanceEntry{}}
}
func makeAllowanceKey(s AllowanceScope, obj string) allowanceKey {
	return allowanceKey{AllowanceScope{trim(s.WorkspaceID), trim(s.ThreadID), trim(s.ProfileID), trim(s.PrincipalDigest)}, up(obj)}
}
func (s *AllowanceStore) Grant(scope AllowanceScope, objectKey string, ttl time.Duration, commit, hasUnsafeAST bool) (AllowanceEntry, error) {
	k := makeAllowanceKey(scope, objectKey)
	if commit {
		return AllowanceEntry{}, execErr(policy.CodeExecCommitForbidden, failure.RetryNone, "Временное 15-минутное разрешение доступно только для режима ROLLBACK WORK (commit=false).")
	}
	if hasUnsafeAST || k.objectKey == "" {
		return AllowanceEntry{}, execErr(CodeInvalidArguments, failure.RetryNone, "Временное 15-минутное разрешение требует непустой объект без опасных конструкций в коде.")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.purgeLocked()
	s.entries[k] = AllowanceEntry{k.scope, k.objectKey, true, now, now.Add(min(cmp.Or(max(0, ttl), s.defaultTTL), s.maxTTL))}
	return s.entries[k], nil
}
func (s *AllowanceStore) Check(scope AllowanceScope, objectKey string, commit, hasUnsafeAST bool) (AllowanceEntry, bool) {
	if k := makeAllowanceKey(scope, objectKey); s != nil && !commit && !hasUnsafeAST && k.objectKey != "" {
		s.mu.Lock()
		defer s.mu.Unlock()
		if now := s.purgeLocked(); s.entries[k].RollbackOnly && now.Before(s.entries[k].ExpiresAt) {
			return s.entries[k], true
		}
		delete(s.entries, k)
	}
	return AllowanceEntry{}, false
}
func (s *AllowanceStore) purgeLocked() time.Time {
	now := clockNow(s.clock)
	for k, e := range s.entries {
		if !now.Before(e.ExpiresAt) {
			delete(s.entries, k)
		}
	}
	return now
}
func (s *AllowanceStore) Len() int {
	if s == nil {
		return 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.purgeLocked()
	return len(s.entries)
}
