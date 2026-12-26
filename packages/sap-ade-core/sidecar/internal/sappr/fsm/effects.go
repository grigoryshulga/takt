package fsm

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
)

type EffectKind string

const (
	EffectAuditEvent          EffectKind = "audit_event"
	EffectPushOutcomeReport   EffectKind = "push_outcome_report"
	EffectUIEvent             EffectKind = "ui_event"
	EffectTriggerPostATC      EffectKind = "trigger_post_atc"
	EffectTriggerChildRecheck EffectKind = "trigger_child_recheck"
	PushOutcomeCompleted                 = "completed"
	PushOutcomePartial                   = "partial"
	PushOutcomeFailed                    = "failed"
	PushOutcomeNotSent                   = "not_sent"
	PushOutcomeCancelled                 = "cancelled"
)

type OutboxEffect struct {
	Kind                                                    EffectKind
	IdempotencyKey, PRID, CommitOID, JobID, Action, Outcome string
	Transport, ErrorCode, Summary                           string
	ExecutionEpoch                                          uint64
	ChildPRIDs                                              []string
	Metadata                                                map[string]string
	CreatedAt                                               time.Time
}

func BuildIdempotencyKey(kind EffectKind, prID, commitOID string, nextGen int64, nextEpoch uint64, eventKind EventKind, discriminator, action string) string {
	cleanPR := strings.TrimSpace(prID)
	h := sha256.New()
	fmt.Fprintf(h, "fsm:v1|%s|%s|%s|%d|%d|%s|%s|%s", kind, cleanPR, strings.TrimSpace(commitOID), nextGen, nextEpoch, eventKind, strings.TrimSpace(discriminator), strings.TrimSpace(action))
	return fmt.Sprintf("fsm:%s:%s:g%d:e%d:%s", kind, cleanPR, nextGen, nextEpoch, hex.EncodeToString(h.Sum(nil))[:16])
}

type effectBuilder struct {
	snap                            Snapshot
	nextGen                         int64
	nextEpoch                       uint64
	eventKind                       EventKind
	discriminator, jobID, transport string
	at                              time.Time
	effects                         []OutboxEffect
}

func newEffectBuilder(snap Snapshot, nextEpoch uint64, eventKind EventKind, disc, jobID, transport string, at time.Time) *effectBuilder {
	return &effectBuilder{snap, snap.Generation + 1, nextEpoch, eventKind, strings.TrimSpace(disc), strings.TrimSpace(jobID), trimOr(transport, strings.TrimSpace(snap.ResolvedTransport)), at.UTC(), nil}
}
func (b *effectBuilder) add(kind EffectKind, action, outcome, errCode, summary string, children []string, meta map[string]string) {
	var mc map[string]string
	if len(meta) > 0 {
		mc = maps.Clone(meta)
	}
	b.effects = append(b.effects, OutboxEffect{
		kind, BuildIdempotencyKey(kind, b.snap.PRID, b.snap.CommitOID, b.nextGen, b.nextEpoch, b.eventKind, b.discriminator, action),
		b.snap.PRID, b.snap.CommitOID, b.jobID, action, outcome, b.transport, strings.TrimSpace(errCode), strings.TrimSpace(summary),
		b.nextEpoch, children, mc, b.at,
	})
}
func (b *effectBuilder) audit(action, outcome, errCode, summary string, meta map[string]string) {
	b.add(EffectAuditEvent, action, outcome, errCode, summary, nil, meta)
}
func (b *effectBuilder) push(outcome, errCode, summary string) {
	b.add(EffectPushOutcomeReport, "push_outcome:"+outcome, outcome, errCode, summary, nil, nil)
}
func (b *effectBuilder) ui(action string, nextState PrState) {
	b.add(EffectUIEvent, action, string(nextState), "", "", nil, nil)
}
func (b *effectBuilder) childRecheck(reason string) {
	if !b.snap.HasChildPRs && len(b.snap.ChildPRIDs) == 0 {
		return
	}
	var out []string
	for _, raw := range b.snap.ChildPRIDs {
		if t := strings.TrimSpace(raw); t != "" {
			out = append(out, t)
		}
	}
	slices.Sort(out)
	b.add(EffectTriggerChildRecheck, "trigger_child_recheck:"+reason, reason, "", "", slices.Compact(out), nil)
}
