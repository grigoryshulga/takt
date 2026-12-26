package store

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync"
)

var ErrAppendLineUnsupported = errors.New("append-only stream storage is not supported")

type KVStore interface {
	Get(ctx context.Context, key string) (json.RawMessage, bool, error)
	Set(ctx context.Context, key string, value json.RawMessage) error
	Delete(ctx context.Context, key string) (bool, error)
	Keys(ctx context.Context) ([]string, error)
	AppendLine(ctx context.Context, stream string, line string) error
	ReadLines(ctx context.Context, stream string, maxLines int) ([]string, error)
	Close() error
}

var (
	streamNamePattern    = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)
	windowsDevicePattern = regexp.MustCompile(`(?i)^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)`)
)

func normalizeCtx(ctx context.Context) context.Context {
	if ctx == nil {
		return context.Background()
	}
	return ctx
}
func sanitizeStreamLine(line string) string {
	return strings.ReplaceAll(strings.ReplaceAll(line, "\r", " "), "\n", " ")
}
func sliceTail(lines []string, maxLines int) []string {
	if len(lines) == 0 {
		return []string{}
	}
	if maxLines > 0 && len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	return slices.Clone(lines)
}
func SanitizeStreamName(stream string) (string, error) {
	s := strings.TrimSpace(stream)
	if s == "" || len(s) > 128 || s == "." || s == ".." || strings.Contains(s, "..") ||
		strings.ContainsAny(s, `/\:`) || !streamNamePattern.MatchString(s) ||
		strings.HasSuffix(s, ".") || strings.HasSuffix(s, " ") || windowsDevicePattern.MatchString(s) {
		return "", fmt.Errorf("invalid stream name %q", stream)
	}
	return s, nil
}

type memKVMap map[string]json.RawMessage

func (kv memKVMap) Get(_ context.Context, k string) (json.RawMessage, bool, error) {
	v, ok := kv[k]
	if !ok {
		return nil, false, nil
	}
	return bytes.Clone(v), true, nil
}
func (kv memKVMap) Set(_ context.Context, k string, v json.RawMessage) error {
	if k == "" {
		return errEmptyKey
	}
	kv[k] = bytes.Clone(v)
	return nil
}
func (kv memKVMap) Delete(_ context.Context, k string) (bool, error) {
	_, ok := kv[k]
	delete(kv, k)
	return ok, nil
}
func (kv memKVMap) Keys(_ context.Context) ([]string, error) {
	if keys := slices.Sorted(maps.Keys(kv)); keys != nil {
		return keys, nil
	}
	return []string{}, nil
}

type MemoryStore struct {
	mu                sync.RWMutex
	kv                memKVMap
	streams           map[string][]string
	DisableAppendLine bool
}

var (
	_ KVStore              = (*MemoryStore)(nil)
	_ TransactionalKVStore = (*MemoryStore)(nil)
)

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{kv: memKVMap{}, streams: map[string][]string{}}
}
func (m *MemoryStore) Get(ctx context.Context, k string) (json.RawMessage, bool, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.kv.Get(ctx, k)
}
func (m *MemoryStore) Set(ctx context.Context, k string, v json.RawMessage) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.kv.Set(ctx, k, v)
}
func (m *MemoryStore) Delete(ctx context.Context, k string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.kv.Delete(ctx, k)
}
func (m *MemoryStore) Keys(ctx context.Context) ([]string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.kv.Keys(ctx)
}
func (m *MemoryStore) streamKey(stream string) (string, error) {
	if m.DisableAppendLine {
		return "", ErrAppendLineUnsupported
	}
	return SanitizeStreamName(stream)
}
func (m *MemoryStore) AppendLine(_ context.Context, stream, line string) error {
	clean, err := m.streamKey(stream)
	if err != nil {
		return err
	}
	m.mu.Lock()
	m.streams[clean] = append(m.streams[clean], sanitizeStreamLine(line))
	m.mu.Unlock()
	return nil
}
func (m *MemoryStore) ReadLines(_ context.Context, stream string, maxLines int) ([]string, error) {
	clean, err := m.streamKey(stream)
	if err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	return sliceTail(m.streams[clean], maxLines), nil
}
func (m *MemoryStore) Close() error { return nil }
func (m *MemoryStore) RunInTx(ctx context.Context, fn func(KVTx) error) error {
	if m == nil {
		return ErrNilStore
	}
	ctx, err := validateTxArgs(ctx, m, fn)
	if err = cmp.Or(err, ctx.Err()); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return runUndoTx(ctx, m.kv, fn)
}
