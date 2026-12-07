export type SapEnvironmentTone = "dev" | "qas" | "prd";

export interface SapAdeThreadIssueSummary {
  readonly tracker: string;
  readonly displayKey: string;
  readonly title: string;
  readonly url?: string | null | undefined;
  readonly scope?: string | null | undefined;
  readonly host?: string | null | undefined;
}

export interface SapSidebarTransportSummary {
  readonly trkorr: string;
  readonly status: "D" | "R" | "unknown";
  readonly description: string;
  readonly objectCount: number;
  readonly isPrimary: boolean;
}

export interface SapSidebarReceiptSummary {
  readonly confirmedAt: string;
  readonly jiraKey?: string | null | undefined;
  readonly transport?: string | null | undefined;
  readonly objectCount?: number | undefined;
}

export interface SapSidebarBindingSummary {
  readonly workspaceId: string;
  readonly worktreePath: string;
  readonly profileId: string;
  readonly profileLabel: string;
  readonly systemId: string;
  readonly client: string;
  readonly environmentTone: SapEnvironmentTone;
  readonly readOnly: boolean;
  readonly transports: readonly SapSidebarTransportSummary[];
  readonly pendingApprovals: number;
  readonly collisionCount: number;
  readonly collisionTargets: readonly string[];
  readonly lastReceiptSummary: SapSidebarReceiptSummary | null;
}

export type SapBindingsSummaryMap = Readonly<Record<string, SapSidebarBindingSummary>>;

export interface SapTaskClosePostToJiraParams {
  readonly workspaceId: string;
  readonly threadId?: string | undefined;
  readonly jiraKey: string;
  readonly markdown: string;
  readonly confirmed: true;
}

export interface SapTaskClosePostToJiraResult {
  readonly posted: true;
  readonly jiraKey: string;
  readonly commentId?: string | undefined;
  readonly url?: string | null | undefined;
}

export interface SapTransportThreadCreatedResult {
  readonly workspaceId: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly trkorr: string;
  readonly description: string;
  readonly projectId?: string | undefined;
  readonly linkedJiraKey?: string | null | undefined;
}

export interface SapTransportThreadDialogProps {
  readonly connection: import("./sapApiClient").SapConnectionConfig;
  readonly client?: import("./sapApiClient").SapApiClient | undefined;
  readonly defaultProjectId?: string | null | undefined;
  readonly linkedIssue?: SapAdeThreadIssueSummary | null | undefined;
  readonly initialTrkorr?: string | undefined;
  readonly onCreated: (result: SapTransportThreadCreatedResult) => void | Promise<void>;
  readonly onCancel: () => void;
  readonly onNavigateSettings?: (() => void) | undefined;
}
