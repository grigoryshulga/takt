package engine

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/protocol"
)

func (e *Engine) registerJobsRPCs() { e.registerRPC("sap.jobs.list", e.rpcJobsList) }

func (e *Engine) rpcJobsList(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	var in struct {
		WorkspaceID, ProfileID, Repository, PrID, Kind, State string
		PrNumber, Limit                                       int
		States, Kinds                                         []string
		IncludeFinished                                       *bool `json:"includeFinished"`
	}
	if err := unmarshalRPCParams(raw, &in); err != nil {
		return nil, err
	}
	if e.jobRunner == nil {
		return map[string]any{"jobs": []jobs.BackgroundJob{}}, nil
	}
	profileID := strings.TrimSpace(in.ProfileID)
	if profileID == "" && strings.TrimSpace(in.Repository) != "" {
		profileID = parseSapPrProfileID(in.Repository)
	}
	stateNorm := strings.ToLower(strings.TrimSpace(in.State))
	activeOnly := stateNorm == "active" || (in.IncludeFinished != nil && !*in.IncludeFinished)
	filterState := ""
	if stateNorm != "" && stateNorm != "all" && stateNorm != "active" {
		filterState = stateNorm
	}
	list, err := e.jobRunner.List(ctx, jobs.ListFilter{
		WorkspaceID: strings.TrimSpace(in.WorkspaceID), PrID: strings.TrimSpace(in.PrID),
		Kind: strings.TrimSpace(in.Kind), State: filterState,
	})
	if err != nil {
		return nil, err
	}
	out := make([]jobs.BackgroundJob, 0, len(list))
	for _, j := range list {
		if (profileID != "" && !strings.EqualFold(j.ProfileID, profileID)) ||
			(in.PrNumber > 0 && j.PrNumber != in.PrNumber) ||
			(activeOnly && j.State != jobs.StateQueued && j.State != jobs.StateRunning) ||
			(len(in.States) > 0 && !slices.Contains(in.States, j.State)) ||
			(len(in.Kinds) > 0 && !slices.Contains(in.Kinds, j.Kind)) {
			continue
		}
		out = append(out, j)
		if in.Limit > 0 && len(out) >= in.Limit {
			break
		}
	}
	return map[string]any{"jobs": out}, nil
}
