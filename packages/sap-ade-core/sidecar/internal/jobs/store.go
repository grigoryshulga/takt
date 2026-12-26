package jobs

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/store"
)

func JobKeyPrefix() string { return jobKeyPrefix }

type (
	JobStore interface {
		GetJob(context.Context, string) (*BackgroundJob, bool, error)
		SaveJob(context.Context, BackgroundJob) error
		SaveJobsAndActiveIndex(context.Context, []BackgroundJob, []string) error
		ListJobs(context.Context) ([]BackgroundJob, error)
		ListActiveJobs(context.Context) ([]BackgroundJob, error)
		MarkOrphanedJobs(context.Context, map[string]struct{}, string, string) ([]BackgroundJob, error)
	}
	activeJobsIndex struct {
		ActiveJobIDs []string `json:"activeJobIds"`
	}
	KVJobStore struct{ kv store.KVStore }
)

func NewKVJobStore(kv store.KVStore) *KVJobStore {
	if kv == nil {
		return nil
	}
	return &KVJobStore{kv}
}
func (s *KVJobStore) inTx(ctx context.Context, fn func(store.KVTx) error) error {
	if s == nil || s.kv == nil {
		return store.ErrNilStore
	}
	return store.RunInTx(ctx, s.kv, fn)
}
func (s *KVJobStore) getJSON(ctx context.Context, key string, dst any) (bool, error) {
	if s == nil || s.kv == nil {
		return false, nil
	}
	raw, ok, err := s.kv.Get(ctx, key)
	if err != nil || !ok {
		return ok, err
	}
	return true, json.Unmarshal(raw, dst)
}
func (s *KVJobStore) GetJob(ctx context.Context, jobID string) (*BackgroundJob, bool, error) {
	id := strings.TrimSpace(jobID)
	if id == "" {
		return nil, false, nil
	}
	var j BackgroundJob
	if ok, err := s.getJSON(ctx, JobStorageKey(id), &j); err != nil || !ok {
		return nil, ok, err
	}
	return &j, true, nil
}
func (s *KVJobStore) SaveJob(ctx context.Context, j BackgroundJob) error {
	return s.inTx(ctx, func(tx store.KVTx) error { return saveJobTx(tx, j) })
}
func (s *KVJobStore) SaveJobAndActiveIndex(ctx context.Context, j BackgroundJob, ids []string) error {
	return s.SaveJobsAndActiveIndex(ctx, []BackgroundJob{j}, ids)
}
func (s *KVJobStore) SaveJobsAndActiveIndex(ctx context.Context, list []BackgroundJob, ids []string) error {
	return s.inTx(ctx, func(tx store.KVTx) error {
		for _, j := range list {
			if err := saveJobTx(tx, j); err != nil {
				return err
			}
		}
		return store.SetJSON(tx, ActiveJobsIndexKey, activeJobsIndex{normalizeSortedJobIDs(ids)})
	})
}
func (s *KVJobStore) loadJobs(ctx context.Context, ids []string, activeOnly bool) ([]BackgroundJob, error) {
	out := make([]BackgroundJob, 0, len(ids))
	for _, id := range ids {
		if j, ok, err := s.GetJob(ctx, id); err != nil {
			return nil, err
		} else if ok && j != nil && j.ID != "" && (!activeOnly || !IsTerminalState(j.State)) {
			out = append(out, *j)
		}
	}
	return out, nil
}
func (s *KVJobStore) ListJobs(ctx context.Context) ([]BackgroundJob, error) {
	if s == nil || s.kv == nil {
		return nil, nil
	}
	keys, err := s.kv.Keys(ctx)
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(keys))
	for _, k := range keys {
		if id, ok := strings.CutPrefix(k, jobKeyPrefix); ok {
			ids = append(ids, id)
		}
	}
	return s.loadJobs(ctx, ids, false)
}
func (s *KVJobStore) ListActiveJobIDs(ctx context.Context) ([]string, error) {
	var idx activeJobsIndex
	_, err := s.getJSON(ctx, ActiveJobsIndexKey, &idx)
	return idx.ActiveJobIDs, err
}
func (s *KVJobStore) ListActiveJobs(ctx context.Context) ([]BackgroundJob, error) {
	if ids, err := s.ListActiveJobIDs(ctx); err != nil || len(ids) == 0 {
		return nil, err
	} else {
		return s.loadJobs(ctx, ids, true)
	}
}
func (s *KVJobStore) MarkOrphanedJobs(ctx context.Context, liveIDs map[string]struct{}, reason, now string) (marked []BackgroundJob, err error) {
	if s == nil || s.kv == nil {
		return nil, nil
	}
	reason = firstNonEmpty(reason, "sidecar restarted while job was in progress")
	err = s.inTx(ctx, func(tx store.KVTx) error {
		var idx activeJobsIndex
		if _, err := store.GetJSON(tx, ActiveJobsIndexKey, &idx); err != nil {
			return err
		}
		keys, err := store.KeysWithPrefix(tx, jobKeyPrefix)
		if err != nil {
			return err
		}
		cands := idx.ActiveJobIDs
		for _, k := range keys {
			cands = append(cands, strings.TrimPrefix(k, jobKeyPrefix))
		}
		for _, id := range normalizeSortedJobIDs(cands) {
			var j BackgroundJob
			if _, live := liveIDs[id]; live {
				continue
			} else if ok, err := store.GetJSON(tx, JobStorageKey(id), &j); err != nil {
				return err
			} else if !ok || j.ID == "" || IsTerminalState(j.State) {
				continue
			}
			j.State, j.Phase, j.ErrorCode, j.ErrorMessage, j.UpdatedAt, j.FinishedAt = StateFailed, firstNonEmpty(j.Phase, "failed"), "JOB_ORPHANED", reason, now, now
			if err := saveJobTx(tx, j); err != nil {
				return err
			}
			marked = append(marked, j)
		}
		return store.SetJSON(tx, ActiveJobsIndexKey, activeJobsIndex{normalizeSortedJobIDs(slices.Collect(maps.Keys(liveIDs)))})
	})
	return marked, err
}
func saveJobTx(tx store.KVTx, j BackgroundJob) error {
	if j.ID = strings.TrimSpace(j.ID); j.ID == "" {
		return errors.New("background job id is required")
	}
	return store.SetJSON(tx, JobStorageKey(j.ID), j)
}
func normalizeSortedJobIDs(in []string) []string {
	out := make([]string, 0, len(in))
	for _, id := range in {
		if t := strings.TrimSpace(id); t != "" {
			out = append(out, t)
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}
