package fsm

import (
	"errors"
	"slices"
	"time"
)

type (
	PrState                string
	MergeStartMode         string
	DispatchState          string
	ReconcileOutcome       string
	CTSOutcome             string
	AttemptOutcome         string
	RecoveryBlockReason    string
	EventKind              string
	TransportCreateOutcome string
	StepExecutionKind      string
)

const (
	StateOpen                         PrState                = "open"
	StateMerging                      PrState                = "merging"
	StateReconciling                  PrState                = "reconciling"
	StateNeedsAttention               PrState                = "needs_attention"
	StateMerged                       PrState                = "merged"
	StateClosed                       PrState                = "closed"
	MergeStartInitial                 MergeStartMode         = "initial"
	MergeStartManualResume            MergeStartMode         = "manual_resume"
	MergeStartAutoResume              MergeStartMode         = "auto_resume"
	DispatchPending                   DispatchState          = "pending"
	DispatchDispatched                DispatchState          = "dispatched"
	DispatchSkippedPriorConfirmed     DispatchState          = "skipped_prior_confirmed"
	DispatchFailedPreDispatch         DispatchState          = "failed_pre_dispatch"
	DispatchCompleted                 DispatchState          = "completed"
	DispatchUncertain                 DispatchState          = "uncertain"
	ReconcileUnverified               ReconcileOutcome       = "unverified"
	ReconcileConfirmedApplied         ReconcileOutcome       = "confirmed_applied"
	ReconcileConfirmedNotApplied      ReconcileOutcome       = "confirmed_not_applied"
	ReconcileConflict                 ReconcileOutcome       = "conflict"
	ReconcileUnknown                  ReconcileOutcome       = "unknown"
	CTSUnknown                        CTSOutcome             = "unknown"
	CTSConfirmed                      CTSOutcome             = "confirmed"
	CTSMissing                        CTSOutcome             = "missing"
	CTSNotRequired                    CTSOutcome             = "not_required"
	AttemptOutcomeNone                AttemptOutcome         = ""
	AttemptOutcomeInProgress          AttemptOutcome         = "in_progress"
	AttemptOutcomeMerged              AttemptOutcome         = "merged"
	AttemptOutcomeAutoResuming        AttemptOutcome         = "auto_resuming"
	AttemptOutcomeRevertedToOpen      AttemptOutcome         = "reverted_to_open"
	AttemptOutcomeNeedsAttention      AttemptOutcome         = "needs_attention"
	AttemptOutcomeFailed              AttemptOutcome         = "failed"
	AttemptOutcomeCancelled           AttemptOutcome         = "cancelled"
	AttemptOutcomeAcceptedPartial     AttemptOutcome         = "accepted_partial"
	RecoveryReasonUnknownMutation     RecoveryBlockReason    = "unknown_mutation"
	RecoveryReasonPartialWrite        RecoveryBlockReason    = "partial_write"
	RecoveryReasonReconcileRequired   RecoveryBlockReason    = "reconcile_required"
	RecoveryReasonCTSMissing          RecoveryBlockReason    = "cts_missing"
	RecoveryReasonCTSUnknown          RecoveryBlockReason    = "cts_unknown"
	RecoveryReasonConflict            RecoveryBlockReason    = "conflict"
	RecoveryReasonTransportUnresolved RecoveryBlockReason    = "transport_unresolved"
	RecoveryReasonPendingPublication  RecoveryBlockReason    = "pending_publication"
	TransportCreateStepIndex                                 = -1
	EventKindStartMerge               EventKind              = "start_merge"
	EventKindTransportCreateResult    EventKind              = "transport_create_result"
	EventKindStepExecution            EventKind              = "step_execution"
	EventKindReconcileEvidence        EventKind              = "reconcile_evidence"
	EventKindCancelJob                EventKind              = "cancel_job"
	EventKindAcceptPartialSapState    EventKind              = "accept_partial_sap_state"
	EventKindClosePR                  EventKind              = "close_pr"
	EventKindReopenPR                 EventKind              = "reopen_pr"
	TransportCreateSucceeded          TransportCreateOutcome = "succeeded"
	TransportCreateFailedPreDispatch  TransportCreateOutcome = "failed_pre_dispatch"
	TransportCreateUncertain          TransportCreateOutcome = "uncertain"
	StepEventDispatched               StepExecutionKind      = "dispatched"
	StepEventCompleted                StepExecutionKind      = "completed"
	StepEventFailedPreDispatch        StepExecutionKind      = "failed_pre_dispatch"
	StepEventUncertain                StepExecutionKind      = "uncertain"
	StepEventConflict                 StepExecutionKind      = "conflict"
)

func (s PrState) IsActive() bool {
	return s == StateOpen || s == StateMerging || s == StateReconciling || s == StateNeedsAttention
}
func (s PrState) IsTerminal() bool { return s == StateMerged || s == StateClosed }
func (s PrState) IsValid() bool    { return s.IsActive() || s.IsTerminal() }
func (m MergeStartMode) IsValid() bool {
	return m == MergeStartInitial || m == MergeStartManualResume || m == MergeStartAutoResume
}
func (d DispatchState) IsValid() bool {
	return d == DispatchPending || d == DispatchDispatched || d == DispatchSkippedPriorConfirmed || d == DispatchFailedPreDispatch || d == DispatchCompleted || d == DispatchUncertain
}
func (o ReconcileOutcome) IsValid() bool {
	return o == ReconcileUnverified || o == ReconcileConfirmedApplied || o == ReconcileConfirmedNotApplied || o == ReconcileConflict || o == ReconcileUnknown
}
func (c CTSOutcome) IsValid() bool {
	return c == CTSUnknown || c == CTSConfirmed || c == CTSMissing || c == CTSNotRequired
}

var (
	ErrNilEvent                = errors.New("fsm: nil or unsupported event")
	ErrInvalidSnapshot         = errors.New("fsm: invalid snapshot")
	ErrInvalidCommand          = errors.New("fsm: invalid command parameters")
	ErrInvalidState            = errors.New("fsm: transition not allowed from current state")
	ErrStaleExecutionEpoch     = errors.New("fsm: stale execution epoch")
	ErrJobMismatch             = errors.New("fsm: active job mismatch")
	ErrDraftPR                 = errors.New("fsm: draft PR cannot be published")
	ErrGrantInvalid            = errors.New("fsm: approval grant is missing, invalid, or mismatched")
	ErrRecoveryBlocked         = errors.New("fsm: operation blocked by active recovery block")
	ErrMergeInProgress         = errors.New("fsm: publication or reconciliation already in progress")
	ErrResumeAttemptsExhausted = errors.New("fsm: auto-resume attempts exhausted")
)

type (
	Actor         struct{ Kind, ID, Name string }
	RecoveryBlock struct {
		Active                                          bool
		Reason                                          RecoveryBlockReason
		ErrorCode, Summary, CommitOID, Transport, JobID string
		RecordedSteps, RemainingSteps, UnknownSteps     int
		BlockedSteps                                    []int
		BlockedAt                                       time.Time
	}
	StepSnapshot struct {
		Index                                       int
		Operation, ObjectKey, Path                  string
		Verifiable                                  bool
		DispatchState                               DispatchState
		ReconcileOutcome                            ReconcileOutcome
		CTSOutcome                                  CTSOutcome
		CTSTransport, CTSPackage                    string
		ExpectedETag, ActualETag, ErrorCode, Reason string
	}
	Snapshot struct {
		PRID, WorkspaceID, ProfileID, CommitOID, ActiveJobID, ActiveGrantID string
		RequestedTransport, ResolvedTransport                               string
		PRNumber, ResumeAttempt, MaxResumeAttempts                          int
		State                                                               PrState
		IsDraft, GrantValid, HasPendingTransportCreate, HasChildPRs         bool
		Generation                                                          int64
		ExecutionEpoch                                                      uint64
		RecoveryBlock                                                       *RecoveryBlock
		Steps                                                               []StepSnapshot
		ChildPRIDs                                                          []string
	}
	Event interface {
		decide(Snapshot) (Decision, error)
		EventKind() EventKind
	}
	StartMergeCmd struct {
		ExecutionEpoch                   uint64
		JobID, NewJobID, ExpectedGrantID string
		Mode                             MergeStartMode
		Actor                            Actor
		At                               time.Time
	}
	TransportCreateResultEvent struct {
		ExecutionEpoch                                            uint64
		JobID, Transport, ReconcileJobID, ErrorCode, ErrorMessage string
		Outcome                                                   TransportCreateOutcome
		At                                                        time.Time
	}
	StepExecutionEvent struct {
		ExecutionEpoch                                                                       uint64
		JobID, ActualETag, CTSTransport, CTSPackage, ReconcileJobID, ErrorCode, ErrorMessage string
		StepIndex                                                                            int
		Kind                                                                                 StepExecutionKind
		CTSOutcome                                                                           CTSOutcome
		ReversibleNoMutation                                                                 bool
		At                                                                                   time.Time
	}
	ReconcileStepEvidence struct {
		StepIndex                                               int
		Outcome                                                 ReconcileOutcome
		CTSOutcome                                              CTSOutcome
		CTSTransport, CTSPackage, ActualETag, ErrorCode, Reason string
	}
	ReconcileEvidenceEvent struct {
		ExecutionEpoch                                                                   uint64
		JobID, ResolvedTransport, InspectErrorCode, InspectErrorMessage, AutoResumeJobID string
		Steps                                                                            []ReconcileStepEvidence
		VerifiedNoOp, TransportAmbiguous, TransportLookupFailed                          bool
		At                                                                               time.Time
	}
	CancelJobCmd struct {
		ExecutionEpoch uint64
		JobID, Reason  string
		Actor          Actor
		At             time.Time
	}
	AcceptPartialSapStateCmd struct {
		ExecutionEpoch uint64
		JobID, Summary string
		Actor          Actor
		At             time.Time
	}
	ClosePRCmd struct {
		ExecutionEpoch uint64
		JobID, Reason  string
		Actor          Actor
		At             time.Time
	}
	ReopenPRCmd struct {
		ExecutionEpoch uint64
		JobID, Reason  string
		Actor          Actor
		At             time.Time
	}
	Decision struct {
		NextState                                       PrState
		NextEpoch                                       uint64
		NextGenerationDelta                             int64
		NextActiveJobID, NextTransport                  string
		ClearActiveJob, RevokeGrant, ClearRecoveryBlock bool
		NextResumeAttempt                               int
		AttemptOutcome                                  AttemptOutcome
		RecoveryBlock                                   *RecoveryBlock
		PendingTransportCreate                          *bool
		UpdatedSteps                                    []StepSnapshot
		Effects                                         []OutboxEffect
	}
)

func (b *RecoveryBlock) Clone() *RecoveryBlock {
	if b == nil {
		return nil
	}
	cp := *b
	cp.BlockedSteps = slices.Clone(b.BlockedSteps)
	return &cp
}
func (s Snapshot) Clone() Snapshot {
	s.RecoveryBlock, s.Steps, s.ChildPRIDs = s.RecoveryBlock.Clone(), slices.Clone(s.Steps), slices.Clone(s.ChildPRIDs)
	return s
}
func (s Snapshot) HasActiveRecoveryBlock() bool {
	return s.RecoveryBlock != nil && s.RecoveryBlock.Active
}
func (StartMergeCmd) EventKind() EventKind              { return EventKindStartMerge }
func (TransportCreateResultEvent) EventKind() EventKind { return EventKindTransportCreateResult }
func (StepExecutionEvent) EventKind() EventKind         { return EventKindStepExecution }
func (ReconcileEvidenceEvent) EventKind() EventKind     { return EventKindReconcileEvidence }
func (CancelJobCmd) EventKind() EventKind               { return EventKindCancelJob }
func (AcceptPartialSapStateCmd) EventKind() EventKind   { return EventKindAcceptPartialSapState }
func (ClosePRCmd) EventKind() EventKind                 { return EventKindClosePR }
func (ReopenPRCmd) EventKind() EventKind                { return EventKindReopenPR }
