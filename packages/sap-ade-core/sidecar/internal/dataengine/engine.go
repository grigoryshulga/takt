package dataengine

import (
	"time"

	"sap-ade-sidecar/internal/store"
)

type (
	Options struct {
		StateDir                                              string
		KV                                                    store.KVStore
		IndexCacheTTL, DatasetTTL, QueryTimeout, BenchmarkTTL time.Duration
		MaxDatasets, MaxBenchmarks, MaxRFCCalls               int
		MaxDatasetBytes                                       int64
		Now                                                   func() time.Time
	}
	Engine struct {
		*DatasetStore
		analyzer    *IndexAnalyzer
		maxRFCCalls int
		now         func() time.Time
	}
)

func NewEngine(opts Options) *Engine {
	nowFn := defaultNow(opts.Now)
	return &Engine{
		DatasetStore: NewDatasetStore(DatasetStoreOptions{StateDir: opts.StateDir, TTL: opts.DatasetTTL, MaxDatasets: opts.MaxDatasets, MaxTotalBytes: opts.MaxDatasetBytes, QueryTimeout: opts.QueryTimeout, Now: nowFn}),
		analyzer:     NewIndexAnalyzer(opts.KV, opts.IndexCacheTTL, nowFn),
		maxRFCCalls:  posOr(opts.MaxRFCCalls, defaultFetchRFCLimit), now: nowFn,
	}
}
func (e *Engine) Datasets() *DatasetStore { return e.DatasetStore }
func (e *Engine) GetDatasetMeta(ws, id string) (*DatasetMetadata, error) {
	meta, _, err := e.DatasetStore.GetMetadata(ws, id)
	return meta, err
}
func (e *Engine) Close() error {
	if e == nil || e.DatasetStore == nil {
		return nil
	}
	return e.DatasetStore.Close()
}
