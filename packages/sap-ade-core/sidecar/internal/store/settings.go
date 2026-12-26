package store

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/google/uuid"
)

const settingsFileName = "settings.json"

var defaultSettingsJSON = map[string]json.RawMessage{
	"agentMcp": json.RawMessage(`false`), "allowUnprotectedFileSecrets": json.RawMessage(`false`),
	"executable": json.RawMessage(`"sap-ade-sidecar"`), "mcpRoleProfile": json.RawMessage(`"full"`),
	"mcpSpillThresholdBytes": json.RawMessage(`8192`),
}

type SettingsStore struct {
	stateDir, filePath string
	mu                 sync.RWMutex
}

func NewSettingsStore(stateDir string) (*SettingsStore, error) {
	if err := ensureStateDir(stateDir, false); err != nil {
		return nil, err
	}
	return &SettingsStore{stateDir: stateDir, filePath: filepath.Join(stateDir, settingsFileName)}, nil
}
func (s *SettingsStore) readRawLocked() (map[string]json.RawMessage, error) {
	data, err := os.ReadFile(s.filePath)
	if errors.Is(err, os.ErrNotExist) || (err == nil && len(bytes.TrimSpace(data)) == 0) {
		return map[string]json.RawMessage{}, nil
	}
	if err != nil {
		return nil, err
	}
	raw := map[string]json.RawMessage{}
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, fmt.Errorf("parse %s: %w", settingsFileName, err)
	}
	return raw, nil
}
func (s *SettingsStore) Get(ctx context.Context, key string) (json.RawMessage, bool, error) {
	all, err := s.GetAll(ctx)
	if err != nil {
		return nil, false, err
	}
	val, ok := all[key]
	return val, ok, nil
}
func (s *SettingsStore) GetAll(ctx context.Context) (map[string]json.RawMessage, error) {
	if err := normalizeCtx(ctx).Err(); err != nil {
		return nil, err
	}
	s.mu.RLock()
	raw, err := s.readRawLocked()
	s.mu.RUnlock()
	if err != nil {
		return nil, err
	}
	merged := make(map[string]json.RawMessage, len(defaultSettingsJSON)+len(raw))
	for _, src := range []map[string]json.RawMessage{defaultSettingsJSON, raw} {
		for k, v := range src {
			merged[k] = bytes.Clone(v)
		}
	}
	return merged, nil
}
func (s *SettingsStore) Set(ctx context.Context, key string, value any) error {
	if err := normalizeCtx(ctx).Err(); err != nil {
		return err
	}
	if strings.TrimSpace(key) == "" {
		return errors.New("settings key must not be empty")
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return fmt.Errorf("marshal setting %q: %w", key, err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	raw, err := s.readRawLocked()
	if err != nil {
		return err
	}
	raw[key] = json.RawMessage(encoded)
	payload, err := json.MarshalIndent(raw, "", "  ")
	if err != nil {
		return err
	}
	if err := ensureStateDir(s.stateDir, false); err != nil {
		return err
	}
	tmp := filepath.Join(s.stateDir, ".settings-"+uuid.NewString()+".tmp")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, wErr := f.Write(append(payload, '\n'))
	if wErr == nil {
		chmodPaths(0o600, tmp)
		wErr = f.Sync()
	}
	if err = cmp.Or(wErr, f.Close()); err != nil || os.Rename(tmp, s.filePath) != nil {
		_ = os.Remove(tmp)
		return cmp.Or(err, errors.New("rename settings temp file failed"))
	}
	chmodPaths(0o600, s.filePath)
	return nil
}
