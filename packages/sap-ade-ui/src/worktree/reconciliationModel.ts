export type ReconciliationStatus = "match" | "mismatch" | "error";
export type ReconciliationFieldStatus = "match" | "mismatch" | "info";
export type ReconciliationItemKind = "object" | "transport" | "source" | "system";

export interface ReconciliationField {
  readonly key: string;
  readonly label: string;
  readonly expected: string;
  readonly actual: string;
  readonly status: ReconciliationFieldStatus;
  readonly mono?: boolean | undefined;
  readonly rawExpected?: string | undefined;
  readonly rawActual?: string | undefined;
}

export interface ReconciliationErrorDetail {
  readonly code?: string | undefined;
  readonly message: string;
  readonly phase?: string | undefined;
  readonly httpStatus?: number | undefined;
  readonly evidence?: readonly { readonly label: string; readonly value: string }[] | undefined;
}

export interface ReconciliationItem {
  readonly id: string;
  readonly kind: ReconciliationItemKind;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly toolName?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly status: ReconciliationStatus;
  readonly summaryText?: string | undefined;
  readonly fields: readonly ReconciliationField[];
  readonly notes?: readonly string[] | undefined;
  readonly error?: ReconciliationErrorDetail | undefined;
}

export interface ReconciliationSummary {
  readonly status: ReconciliationStatus;
  readonly complete: boolean;
  readonly canResolve: boolean;
  readonly reconciledApplied?: boolean | undefined;
  readonly canResumeAfterReconcile: boolean;
  readonly resumeFromStepIndex?: number | undefined;
  readonly resumeStepCount?: number | undefined;
  readonly totalItems: number;
  readonly matchCount: number;
  readonly mismatchCount: number;
  readonly errorCount: number;
  readonly mismatchFieldCount: number;
  readonly operationTitle: string;
  readonly operationCode: string;
  readonly targetLabel?: string | undefined;
  readonly transportLabel?: string | undefined;
  readonly batchStepLabel?: string | undefined;
  readonly planDiagnostic?: string | undefined;
  readonly items: readonly ReconciliationItem[];
  readonly rawJson: string;
}
