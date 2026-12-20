export type SapEnvironmentTone = "dev" | "test" | "prd";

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

export interface SapSidebarBindingSummary {
  readonly threadId?: string | undefined;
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
  readonly lockCount?: number | undefined;
  readonly heldLocks?: readonly string[] | undefined;
}

export type SapBindingsSummaryMap = Readonly<Record<string, SapSidebarBindingSummary>>;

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
