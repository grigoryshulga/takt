/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  createSapApiClient,
  useSapStore,
  type DiffSnapshotPayload,
  type InspectorViewDocument,
  type MainTab,
  type SapApiClient,
  type SapConnectionConfig,
  type SapUiNotification,
  type TableViewDocument,
} from "@sap-ade/ui";
import {
  Code2Icon,
  DatabaseIcon,
  FileDiffIcon,
  FolderGit2Icon,
  PackageIcon,
  PlayIcon,
  SearchIcon,
  TableIcon,
  WaypointsIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { useRightPanelStore } from "../rightPanelStore";
import { findSapBindingByWorktreePath } from "./sapBindingsStore";

export type SapObjectLinkView = "definition" | "source" | "overview" | "history";
export type SapDiffLinkKind = "review" | "operation" | "publish" | "object";

export type SapParsedLink =
  | {
      readonly kind: "object";
      readonly objectType: string;
      readonly objectName: string;
      readonly view?: SapObjectLinkView | undefined;
    }
  | {
      readonly kind: "table";
      readonly table: string;
      readonly where?: string | undefined;
      readonly fields?: readonly string[] | undefined;
      readonly maxRows: number;
      readonly mode: "data" | "struct";
    }
  | {
      readonly kind: "diff";
      readonly id: string;
      readonly diffKind?: SapDiffLinkKind | undefined;
      readonly objectType?: string | undefined;
      readonly objectName?: string | undefined;
    }
  | {
      readonly kind: "transport";
      readonly trkorr: string;
      readonly tab: "transports" | "objects";
    }
  | {
      readonly kind: "fm";
      readonly functionName: string;
    }
  | {
      readonly kind: "where-used";
      readonly objectType?: string | undefined;
      readonly objectName: string;
    }
  | {
      readonly kind: "unit";
      readonly objectType: string;
      readonly objectName: string;
    }
  | {
      readonly kind: "worktree";
      readonly tab: MainTab;
      readonly filter?: string | undefined;
    }
  | {
      readonly kind: "search";
      readonly query: string;
    };

export interface SapLinkDispatchContext {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly cwd: string | undefined;
  readonly readConnection: (environmentId: EnvironmentId) => SapConnectionConfig | null;
  readonly readActiveWorkspaceId: (environmentId: EnvironmentId) => string | null;
  readonly readWorkspaceId: (
    connection: SapConnectionConfig,
    workspaceRoot: string,
    threadId: string | undefined,
  ) => Promise<string | null>;
  readonly notify: (notification: SapUiNotification) => void;
  readonly createClient?: ((connection: SapConnectionConfig) => SapApiClient) | undefined;
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const OBJECT_TYPE_RE = /^[A-Z0-9_]{2,10}$/;
const TRKORR_RE = /^[A-Z0-9_]{4,20}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/i;
const VALID_OBJECT_VIEWS = new Set<SapObjectLinkView>([
  "definition",
  "source",
  "overview",
  "history",
]);
const VALID_DIFF_KINDS = new Set<SapDiffLinkKind>(["review", "operation", "publish", "object"]);
const VALID_WORKTREE_TABS = new Set<MainTab>(["objects", "transports", "local", "approvals"]);

function safeDecode(raw: string): string | null {
  if (!raw || CONTROL_CHAR_RE.test(raw)) return null;
  try {
    const decoded = decodeURIComponent(raw);
    if (!decoded || CONTROL_CHAR_RE.test(decoded)) return null;
    return decoded;
  } catch {
    return null;
  }
}

function hasPathTraversal(value: string): boolean {
  return value.includes("..") || value.includes("\\");
}

function parseTypeAndName(rest: string): { readonly type: string; readonly name: string } | null {
  const slashIdx = rest.indexOf("/");
  if (slashIdx <= 0) return null;
  const rawType = safeDecode(rest.slice(0, slashIdx))?.trim().toUpperCase();
  const rawName = safeDecode(rest.slice(slashIdx + 1))?.trim();
  if (!rawType || !OBJECT_TYPE_RE.test(rawType)) return null;
  if (!rawName || hasPathTraversal(rawName)) return null;
  return { type: rawType, name: rawName };
}

function parseMaxRows(raw: string | null): number {
  if (!raw) return 100;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 100;
  return Math.min(5000, Math.max(1, parsed));
}

export function parseSapUri(href: string): SapParsedLink | null {
  if (typeof href !== "string" || !href.startsWith("sap://")) return null;
  if (CONTROL_CHAR_RE.test(href)) return null;
  const withoutHash = href.split("#", 1)[0] ?? "";
  const body = withoutHash.slice("sap://".length);
  if (!body) return null;

  const queryIndex = body.indexOf("?");
  const pathPart = queryIndex === -1 ? body : body.slice(0, queryIndex);
  const queryString = queryIndex === -1 ? "" : body.slice(queryIndex + 1);
  const params = new URLSearchParams(queryString);

  const firstSlash = pathPart.indexOf("/");
  if (firstSlash <= 0) return null;
  const host = pathPart.slice(0, firstSlash).toLowerCase();
  const rest = pathPart.slice(firstSlash + 1);
  if (!rest) return null;

  switch (host) {
    case "object": {
      const target = parseTypeAndName(rest);
      if (!target) return null;
      const rawView = params.get("view")?.trim().toLowerCase();
      if (rawView && !VALID_OBJECT_VIEWS.has(rawView as SapObjectLinkView)) return null;
      return {
        kind: "object",
        objectType: target.type,
        objectName: target.name,
        ...(rawView ? { view: rawView as SapObjectLinkView } : {}),
      };
    }
    case "table": {
      const table = safeDecode(rest)?.trim().toUpperCase();
      if (!table || hasPathTraversal(table)) return null;
      const where = params.get("where")?.trim() || undefined;
      const rawFields = params.get("fields");
      const fields = rawFields
        ? rawFields
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean)
        : undefined;
      const rawMode = params.get("mode")?.trim().toLowerCase();
      if (rawMode && rawMode !== "data" && rawMode !== "struct") return null;
      return {
        kind: "table",
        table,
        ...(where ? { where } : {}),
        ...(fields && fields.length > 0 ? { fields } : {}),
        maxRows: parseMaxRows(params.get("maxRows")),
        mode: rawMode === "struct" ? "struct" : "data",
      };
    }
    case "diff": {
      const id = safeDecode(rest)?.trim();
      if (!id || hasPathTraversal(id)) return null;
      const rawKind = params.get("kind")?.trim().toLowerCase();
      if (rawKind && !VALID_DIFF_KINDS.has(rawKind as SapDiffLinkKind)) return null;
      const objectType = params.get("type")?.trim().toUpperCase() || undefined;
      const objectName = params.get("name")?.trim() || undefined;
      return {
        kind: "diff",
        id,
        ...(rawKind ? { diffKind: rawKind as SapDiffLinkKind } : {}),
        ...(objectType ? { objectType } : {}),
        ...(objectName ? { objectName } : {}),
      };
    }
    case "transport": {
      const trkorr = safeDecode(rest)?.trim().toUpperCase();
      if (!trkorr || !TRKORR_RE.test(trkorr)) return null;
      const rawTab = params.get("tab")?.trim().toLowerCase();
      if (rawTab && rawTab !== "transports" && rawTab !== "objects") return null;
      return {
        kind: "transport",
        trkorr,
        tab: rawTab === "objects" ? "objects" : "transports",
      };
    }
    case "fm": {
      const functionName = safeDecode(rest)?.trim().toUpperCase();
      if (!functionName || hasPathTraversal(functionName)) return null;
      return { kind: "fm", functionName };
    }
    case "where-used": {
      if (!rest.startsWith("/") && rest.includes("/")) {
        const pair = parseTypeAndName(rest);
        if (pair) {
          return { kind: "where-used", objectType: pair.type, objectName: pair.name };
        }
      }
      const objectName = safeDecode(rest)?.trim();
      if (!objectName || hasPathTraversal(objectName)) return null;
      return { kind: "where-used", objectName };
    }
    case "unit": {
      const target = parseTypeAndName(rest);
      if (!target) return null;
      return { kind: "unit", objectType: target.type, objectName: target.name };
    }
    case "worktree": {
      const tab = safeDecode(rest)?.trim().toLowerCase();
      if (!tab || !VALID_WORKTREE_TABS.has(tab as MainTab)) return null;
      const filter = params.get("filter") ?? undefined;
      return {
        kind: "worktree",
        tab: tab as MainTab,
        ...(filter !== undefined ? { filter } : {}),
      };
    }
    case "search": {
      const query = safeDecode(rest)?.trim();
      if (!query) return null;
      return { kind: "search", query };
    }
    default:
      return null;
  }
}

export function isSapMarkdownHref(href: string | undefined): boolean {
  return href !== undefined && parseSapUri(href) !== null;
}

function toDiffSnapshotPayload(
  raw: unknown,
  workspaceId: string,
  fallbackToken?: string,
): DiffSnapshotPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Readonly<Record<string, unknown>>;
  if (typeof record.rawText !== "string") return null;
  return {
    version: 1,
    files: Array.isArray(record.files) ? (record.files as DiffSnapshotPayload["files"]) : [],
    warnings: Array.isArray(record.warnings)
      ? (record.warnings as DiffSnapshotPayload["warnings"])
      : [],
    rawText: record.rawText,
    workspaceId,
    ...(typeof record.token === "string"
      ? { token: record.token }
      : fallbackToken
        ? { token: fallbackToken }
        : {}),
    ...(typeof record.reviewDigest === "string" ? { reviewDigest: record.reviewDigest } : {}),
    ...(typeof record.state === "string" ? { state: record.state } : {}),
    ...(record.approval && typeof record.approval === "object"
      ? { approval: record.approval as DiffSnapshotPayload["approval"] }
      : {}),
    ...(record.target && typeof record.target === "object"
      ? { target: record.target as DiffSnapshotPayload["target"] }
      : {}),
    ...(typeof record.path === "string" ? { path: record.path } : {}),
    ...(typeof record.stale === "boolean" ? { stale: record.stale } : {}),
    ...(typeof record.title === "string" ? { title: record.title } : {}),
    ...(typeof record.description === "string" ? { description: record.description } : {}),
  };
}

function isInspectorDocument(value: unknown): value is InspectorViewDocument {
  return typeof value === "object" && value !== null && "viewKind" in value;
}

function isTableDocument(value: unknown): value is TableViewDocument {
  return typeof value === "object" && value !== null && "tableName" in value;
}

async function resolveDiffSnapshotReadOnly(
  client: SapApiClient,
  workspaceId: string,
  parsed: Extract<SapParsedLink, { readonly kind: "diff" }>,
): Promise<DiffSnapshotPayload | null> {
  if (parsed.diffKind === "object") {
    const objectType = parsed.objectType ?? "CLAS";
    const objectName = parsed.objectName ?? parsed.id;
    const snap = await client.request("sap.local.objectDiff", {
      workspaceId,
      type: objectType,
      name: objectName,
    });
    return toDiffSnapshotPayload(snap, workspaceId);
  }
  if (parsed.diffKind === "operation" || (!parsed.diffKind && HEX_64_RE.test(parsed.id))) {
    const snap = await client.request("sap.operations.diff", { workspaceId, id: parsed.id });
    return toDiffSnapshotPayload(snap, workspaceId, parsed.id);
  }
  if (parsed.diffKind === "publish") {
    const snap = await client.request("sap.publish.diff", { workspaceId, token: parsed.id });
    return toDiffSnapshotPayload(snap, workspaceId, parsed.id);
  }
  if (parsed.diffKind === "review") {
    const snap = await client.request("sap.agent.reviewDiff", { workspaceId, id: parsed.id });
    return toDiffSnapshotPayload(snap, workspaceId, parsed.id);
  }
  try {
    const snap = await client.request("sap.agent.reviewDiff", { workspaceId, id: parsed.id });
    const payload = toDiffSnapshotPayload(snap, workspaceId, parsed.id);
    if (payload) return payload;
  } catch {
    // Fall through to operation/raw snapshot lookup.
  }
  try {
    const snap = await client.request("sap.operations.diff", { workspaceId, id: parsed.id });
    const payload = toDiffSnapshotPayload(snap, workspaceId, parsed.id);
    if (payload) return payload;
  } catch {
    // Fall through to raw snapshot lookup.
  }
  const rawSnap = await client.request("sap.diff.readSnapshot", { workspaceId, token: parsed.id });
  return toDiffSnapshotPayload(rawSnap, workspaceId, parsed.id);
}

export async function dispatchSapLink(
  parsed: SapParsedLink,
  context: SapLinkDispatchContext,
): Promise<void> {
  if (context.threadRef) {
    useRightPanelStore.getState().open(context.threadRef, "sap");
  }
  const environmentId = context.environmentId ?? context.threadRef?.environmentId;
  if (!environmentId) {
    context.notify({
      title: "SAP ADE",
      body: "Откройте тред с Git-worktree, привязанным к SAP.",
      tone: "info",
    });
    return;
  }
  const connection = context.readConnection(environmentId);
  if (!connection) {
    context.notify({
      title: "SAP ADE",
      body: "Подключение к серверу SAP ADE недоступно.",
      tone: "warning",
    });
    return;
  }

  let workspaceId =
    context.readActiveWorkspaceId(environmentId) ??
    findSapBindingByWorktreePath(environmentId, context.cwd)?.workspaceId ??
    null;
  if (!workspaceId && context.cwd) {
    workspaceId = await context.readWorkspaceId(
      connection,
      context.cwd,
      context.threadRef?.threadId,
    );
  }
  if (!workspaceId) {
    context.notify({
      title: "SAP ADE",
      body: "Откройте тред с Git-worktree, привязанным к SAP.",
      tone: "info",
    });
    return;
  }

  const store = useSapStore.getState();
  store.setActiveWorkspace(workspaceId);
  const client = (context.createClient ?? createSapApiClient)(connection);

  try {
    switch (parsed.kind) {
      case "object": {
        if (parsed.view === "history") {
          store.setSurface(workspaceId, "repository");
          store.setHistoryTarget(workspaceId, {
            type: parsed.objectType,
            name: parsed.objectName,
          });
          return;
        }
        const isClassLike =
          parsed.objectType === "CLAS" ||
          parsed.objectType === "CLASS" ||
          parsed.objectType === "INTF" ||
          parsed.objectType === "INTERFACE";
        if (parsed.view === "overview" || (parsed.view === undefined && isClassLike)) {
          try {
            const opened = await client.request("sap.view.classOverview", {
              workspaceId,
              type: parsed.objectType,
              name: parsed.objectName,
            });
            if (isInspectorDocument(opened.document)) {
              store.openInspector(workspaceId, opened.document);
              return;
            }
          } catch {
            // Fall back to direct class overview or repository inspector.
          }
          try {
            const overview = await client.request("sap.classOverview", {
              workspaceId,
              type: parsed.objectType,
              name: parsed.objectName,
            });
            store.openInspector(workspaceId, {
              viewKind: "class",
              objectType: parsed.objectType,
              objectName: parsed.objectName,
              overview,
            });
            return;
          } catch {
            store.navigateRepository(workspaceId, {
              inspectObject: { type: parsed.objectType, name: parsed.objectName },
            });
            return;
          }
        }
        if (parsed.view === "source") {
          try {
            const opened = await client.request("sap.view.openSource", {
              workspaceId,
              type: parsed.objectType,
              name: parsed.objectName,
            });
            if (opened.opened) return;
          } catch {
            // Fall back to repository inspector.
          }
        }
        store.navigateRepository(workspaceId, {
          inspectObject: { type: parsed.objectType, name: parsed.objectName },
        });
        return;
      }
      case "table": {
        if (parsed.mode === "struct") {
          const opened = await client.request("sap.view.openTable", {
            workspaceId,
            table: parsed.table,
            mode: "struct",
            maxRows: parsed.maxRows,
          });
          if (isTableDocument(opened.document)) {
            store.openTable(workspaceId, opened.document);
            return;
          }
          const details = await client.request("sap.objectDetails", {
            workspaceId,
            type: "STRU",
            name: parsed.table,
          });
          store.openTable(workspaceId, {
            tableName: parsed.table,
            kind: "structure",
            definition: { fields: details.fields ?? [] },
          });
          return;
        }
        const doc = await client.request("sap.view.queryTable", {
          workspaceId,
          table: parsed.table,
          where: parsed.where ?? "",
          ...(parsed.fields ? { fields: parsed.fields } : {}),
          maxRows: parsed.maxRows,
        });
        const nextDoc = {
          ...doc,
          tableName: doc.tableName || parsed.table,
          ...(parsed.where ? { where: parsed.where } : {}),
        } as TableViewDocument;
        store.openTable(workspaceId, nextDoc);
        return;
      }
      case "diff": {
        const snapshot = await resolveDiffSnapshotReadOnly(client, workspaceId, parsed);
        if (snapshot) {
          store.openDiff(workspaceId, snapshot);
        } else {
          context.notify({
            title: "Diff SAP",
            body: "Снимок сравнения недоступен.",
            tone: "warning",
          });
        }
        return;
      }
      case "transport": {
        store.navigateWorktreeTab(workspaceId, parsed.tab, parsed.trkorr);
        return;
      }
      case "fm": {
        const opened = await client.request("sap.view.fmDiagnostics", {
          workspaceId,
          functionName: parsed.functionName,
        });
        if (isInspectorDocument(opened.document)) {
          store.openInspector(workspaceId, opened.document);
          return;
        }
        store.navigateRepository(workspaceId, {
          inspectObject: { type: "FUNC", name: parsed.functionName },
        });
        return;
      }
      case "where-used": {
        const objectType = parsed.objectType ?? "";
        try {
          const opened = await client.request("sap.view.whereUsed", {
            workspaceId,
            type: objectType,
            name: parsed.objectName,
          });
          if (isInspectorDocument(opened.document)) {
            store.openInspector(workspaceId, opened.document);
            return;
          }
        } catch {
          // Fall back to direct sap.whereUsed RPC.
        }
        const result = await client.request("sap.whereUsed", {
          workspaceId,
          type: objectType,
          name: parsed.objectName,
        });
        store.openInspector(workspaceId, {
          viewKind: "whereUsed",
          ...(parsed.objectType ? { objectType: parsed.objectType } : {}),
          objectName: parsed.objectName,
          whereUsed: {
            hits: result.hits.map((hit) => ({
              objectType: hit.objectType,
              objectName: hit.objectName,
              ...(hit.include ? { include: hit.include } : {}),
              ...(hit.lineNumber !== undefined ? { lineNumber: hit.lineNumber } : {}),
              ...(hit.snippet ? { snippet: hit.snippet } : {}),
              ...(hit.snippetStartLine !== undefined
                ? { snippetStartLine: hit.snippetStartLine }
                : {}),
            })),
          },
        });
        return;
      }
      case "unit": {
        try {
          const opened = await client.request("sap.view.openInspector", {
            workspaceId,
            document: {
              viewKind: "unit",
              objectType: parsed.objectType,
              objectName: parsed.objectName,
            },
          });
          if (isInspectorDocument(opened.document)) {
            store.openInspector(workspaceId, opened.document);
            return;
          }
        } catch {
          // Fall back to repository inspector without running mutations.
        }
        store.navigateRepository(workspaceId, {
          inspectObject: { type: parsed.objectType, name: parsed.objectName },
        });
        return;
      }
      case "worktree": {
        store.navigateWorktreeTab(workspaceId, parsed.tab, parsed.filter ?? "");
        return;
      }
      case "search": {
        store.navigateRepository(workspaceId, { query: parsed.query });
        return;
      }
    }
  } catch (error) {
    const message =
      error instanceof Error && error.message ? error.message : "Не удалось открыть SAP-ссылку.";
    context.notify({ title: "SAP ADE", body: message, tone: "error" });
  }
}

function formatDefaultLabel(parsed: SapParsedLink): string {
  switch (parsed.kind) {
    case "object":
      return `${parsed.objectType} ${parsed.objectName}`;
    case "table":
      return `SE16 ${parsed.table}`;
    case "diff":
      return "Diff SAP";
    case "transport":
      return `CTS ${parsed.trkorr}`;
    case "fm":
      return `SE37 ${parsed.functionName}`;
    case "where-used":
      return parsed.objectType
        ? `Where-Used ${parsed.objectType} ${parsed.objectName}`
        : `Where-Used ${parsed.objectName}`;
    case "unit":
      return `ABAP Unit ${parsed.objectName}`;
    case "worktree":
      return `SAP ${parsed.tab}`;
    case "search":
      return `Поиск ${parsed.query}`;
  }
}

function SapLinkIcon(props: { readonly kind: SapParsedLink["kind"] }) {
  const className = "size-3 shrink-0 text-muted-foreground";
  switch (props.kind) {
    case "table":
      return <TableIcon aria-hidden className={className} />;
    case "diff":
      return <FileDiffIcon aria-hidden className={className} />;
    case "transport":
      return <PackageIcon aria-hidden className={className} />;
    case "fm":
      return <Code2Icon aria-hidden className={className} />;
    case "where-used":
      return <WaypointsIcon aria-hidden className={className} />;
    case "unit":
      return <PlayIcon aria-hidden className={className} />;
    case "worktree":
      return <FolderGit2Icon aria-hidden className={className} />;
    case "search":
      return <SearchIcon aria-hidden className={className} />;
    case "object":
      return <DatabaseIcon aria-hidden className={className} />;
  }
}

function hasCustomLabel(children: ReactNode, href: string): boolean {
  if (typeof children === "string") {
    const trimmed = children.trim();
    return trimmed.length > 0 && trimmed !== href.trim();
  }
  if (Array.isArray(children)) {
    const joined = children
      .map((part) => (typeof part === "string" || typeof part === "number" ? String(part) : ""))
      .join("")
      .trim();
    if (joined.length === 0) return children.length > 0;
    return joined !== href.trim();
  }
  return children !== null && children !== undefined;
}

export function SapMarkdownLinkChip(props: {
  readonly href: string;
  readonly parsed: SapParsedLink;
  readonly context: SapLinkDispatchContext;
  readonly children?: ReactNode;
}) {
  const label = hasCustomLabel(props.children, props.href)
    ? props.children
    : formatDefaultLabel(props.parsed);

  return (
    <button
      type="button"
      data-sap-uri={props.href}
      aria-label={props.href}
      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/60 bg-card/60 px-1.5 py-0.5 align-baseline font-mono text-xs text-foreground transition-colors hover:bg-accent/70"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void dispatchSapLink(props.parsed, props.context);
      }}
    >
      <SapLinkIcon kind={props.parsed.kind} />
      <span>{label}</span>
    </button>
  );
}
