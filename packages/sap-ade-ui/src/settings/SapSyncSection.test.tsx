import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { createSapApiClient } from "../core/sapApiClient";
import { defaultEnvCapabilities, type SettingsProfile } from "../core/models";
import type { SapSyncImportResult, SapSyncSnapshot } from "../core/sapRpcTypes";
import {
  SapSyncSection,
  formatSyncDigest,
  prepareSyncImportSnapshot,
  sanitizeSyncSnapshotForExport,
} from "./SapSyncSection";

const syntheticProfiles: readonly SettingsProfile[] = [
  {
    id: "prof-erp-01",
    label: "ERP Landscape",
    system: "DEV01",
    client: "100",
    baseUrl: "https://sap.example.invalid:8443",
    credentialMode: "stored",
    defaultEnv: "DEV",
    git: null,
    verification: "verified",
    environments: {
      DEV: {
        env: "DEV",
        system: "DEV01",
        client: "100",
        baseUrl: "https://sap.example.invalid:8443",
        enabled: true,
        credentialMode: "stored",
        accessMode: "read-write",
        writable: true,
        capabilities: defaultEnvCapabilities("DEV"),
      },
      TEST: {
        env: "TEST",
        system: "TST01",
        client: "200",
        baseUrl: "https://sap.example.invalid:8444",
        enabled: true,
        credentialMode: "stored",
        accessMode: "read-only",
        writable: false,
        capabilities: defaultEnvCapabilities("TEST"),
      },
      PRD: {
        env: "PRD",
        system: "PRD01",
        client: "300",
        baseUrl: "https://sap.example.invalid:8445",
        enabled: true,
        credentialMode: "stored",
        accessMode: "restricted",
        writable: false,
        capabilities: defaultEnvCapabilities("PRD"),
      },
    },
  },
  {
    id: "prof-ewm-02",
    label: "EWM Landscape",
    system: "DEV01",
    client: "400",
    baseUrl: "https://sap.example.invalid:8446",
    credentialMode: "stored",
    defaultEnv: "DEV",
    git: null,
    verification: "verified",
  },
  {
    id: "prof-crm-03",
    label: "CRM Landscape",
    system: "DEV01",
    client: "500",
    baseUrl: "https://sap.example.invalid:8447",
    credentialMode: "stored",
    defaultEnv: "DEV",
    git: null,
    verification: "verified",
  },
];

const syntheticSyncSnapshot: SapSyncSnapshot = {
  schemaVersion: 1,
  revision: 4,
  updatedAt: "2026-12-14T10:00:00.000Z",
  digest: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  settings: {
    agentMcp: true,
    timeoutSeconds: 45,
    mcpRoleProfile: "full",
    mcpSpillThresholdBytes: 8192,
    defaultGit: null,
  },
  profiles: [],
  projectSettings: [],
};

describe("SapSyncSection (mockup 6.5)", () => {
  const client = createSapApiClient({
    environmentId: "workstation",
    httpBaseUrl: "https://t3.example.invalid",
  });

  it("renders synced status, revision, connected environments, clean DEV/TEST/PROD badges, and protected storage", () => {
    const html = renderToStaticMarkup(
      <SapSyncSection
        client={client}
        initialLastSyncedLabel="2 мин назад"
        initialSyncSnapshot={syntheticSyncSnapshot}
        keyringAvailable
        localEnvironmentName="workstation"
        peerEnvironment={{ name: "build-node", online: true }}
        profiles={syntheticProfiles}
        protection={{ backend: "safeStorage", protected: true }}
        revision={4}
      />,
    );

    expect(html).toContain("Синхронизация настроек и профилей SAP");
    expect(html).toContain("Синхронизировано · 2 мин назад");
    expect(html).toContain("rev. 4");
    expect(html).toContain("Синхронизировать");
    expect(html).toContain("workstation (текущее)");
    expect(html).toContain("build-node (онлайн)");
    expect(html).toContain("Канал синхронизации активен");
    expect(html).toContain("Профили ландшафта");
    expect(html).toContain("DEV");
    expect(html).toContain("TEST");
    expect(html).toContain("PROD");
    expect(html).toContain("3 профиля");
    expect(html).toContain("Настройки SAP ADE");
    expect(html).toContain("settings.json · project-settings.json");
    expect(html).toContain("Учётные данные и токены");
    expect(html).toContain("Шифрованное хранилище T3Code · без открытого текста");

    // Invariants: no client numbers in rendered text, no QAS, no thick left borders, no raw Tailwind palette classes.
    const visibleText = html.replace(/<[^>]+>/gu, " ");
    expect(visibleText).not.toMatch(/\b(100|200|300|400|500)\b/u);
    expect(html).not.toContain("QAS");
    expect(html).not.toMatch(/border-l-[234]/u);
    expect(html).not.toContain("border-left-width");
    expect(html).not.toMatch(/\b(emerald|amber|rose)-/u);
  });

  it("renders dry-run preview, strategy selector, and conflict list when conflicts are present", () => {
    const previewWithConflicts: SapSyncImportResult = {
      schemaVersion: 1,
      dryRun: true,
      strategy: "merge",
      changed: true,
      revisionBefore: 4,
      revisionAfter: 5,
      digestBefore: "111111111111",
      digestAfter: "222222222222",
      applied: [{ scope: "profile", id: "prof-erp-01", action: "updated" }],
      skipped: [],
      conflicts: [
        {
          scope: "profile",
          id: "prof-erp-01",
          field: "label",
          resolution: "kept_local",
          reason: "local_newer",
        },
        {
          scope: "settings",
          id: "global",
          field: "timeoutSeconds",
          resolution: "applied_incoming",
          reason: "incoming_newer",
        },
      ],
      summary: {
        appliedCount: 1,
        skippedCount: 0,
        conflictCount: 2,
      },
      snapshot: syntheticSyncSnapshot,
    };

    const html = renderToStaticMarkup(
      <SapSyncSection
        client={client}
        initialPreview={previewWithConflicts}
        initialSyncSnapshot={syntheticSyncSnapshot}
        keyringAvailable
        profiles={syntheticProfiles}
        protection={{ backend: "safeStorage", protected: true }}
        revision={4}
      />,
    );

    expect(html).toContain("Конфликты: 2");
    expect(html).toContain("Предпросмотр (dry-run)");
    expect(html).toContain("Применить изменения");
    expect(html).toContain("Экспортировать снимок");
    expect(html).toContain("Объединить");
    expect(html).toContain("Входящие");
    expect(html).toContain("Локальные");
    expect(html).toContain("Применено: 1");
    expect(html).toContain("prof-erp-01");
    expect(html).toContain(".label");
    expect(html).toContain("оставлено локальное");
    expect(html).toContain("применено входящее");
    expect(html).not.toMatch(/border-l-[234]/u);
  });

  it("reflects unprotected and unavailable secret storage states accurately", () => {
    const fileFallbackHtml = renderToStaticMarkup(
      <SapSyncSection
        client={client}
        keyringAvailable={false}
        profiles={syntheticProfiles}
        protection={{ backend: "file-0600", protected: false }}
        revision={1}
      />,
    );
    expect(fileFallbackHtml).toContain("Файл 0600 · секреты не включаются в снимок");
    expect(fileFallbackHtml).toContain("Не синхронизировано");

    const blockedHtml = renderToStaticMarkup(
      <SapSyncSection
        client={client}
        keyringAvailable={false}
        profiles={[]}
        protection={{ backend: "none", protected: false }}
        revision={1}
      />,
    );
    expect(blockedHtml).toContain("Хранилище недоступно · секреты не синхронизируются");
    expect(blockedHtml).toContain("0 профилей");
  });

  it("invokes sap.sync.exportSnapshot and sap.sync.importSnapshot RPC contracts cleanly", async () => {
    const calls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const mockClient = createSapApiClient(
      { environmentId: "workstation", httpBaseUrl: "https://t3.example.invalid" },
      {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = url.split("/").at(-1) ?? "";
          const body = JSON.parse(String(init?.body ?? "{}")) as { params?: unknown };
          calls.push({ method, params: body.params });
          const data =
            method === "sap.sync.exportSnapshot"
              ? { snapshot: syntheticSyncSnapshot }
              : {
                  schemaVersion: 1,
                  dryRun: true,
                  strategy: "prefer-incoming",
                  changed: false,
                  revisionBefore: 4,
                  revisionAfter: 4,
                  digestBefore: syntheticSyncSnapshot.digest,
                  digestAfter: syntheticSyncSnapshot.digest,
                  applied: [],
                  skipped: [{ scope: "settings", id: "global", reason: "unchanged" }],
                  conflicts: [],
                  summary: { appliedCount: 0, skippedCount: 1, conflictCount: 0 },
                  snapshot: syntheticSyncSnapshot,
                };
          return new Response(JSON.stringify({ ok: true, data }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as typeof fetch,
      },
    );

    const exported = await mockClient.request("sap.sync.exportSnapshot", {
      includeProjectSettings: true,
      includePolicies: true,
    });
    expect(exported.snapshot.revision).toBe(4);

    const dryRun = await mockClient.request("sap.sync.importSnapshot", {
      snapshot: exported.snapshot,
      strategy: "prefer-incoming",
      dryRun: true,
    });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.changed).toBe(false);
    expect(calls.map((c) => c.method)).toEqual([
      "sap.sync.exportSnapshot",
      "sap.sync.importSnapshot",
    ]);
  });

  it("shows sync error alert even when the snapshot panel is collapsed and strips profiles when syncProfilesEnabled is false", () => {
    const html = renderToStaticMarkup(
      <SapSyncSection
        client={client}
        initialError="Канал синхронизации временно недоступен"
        keyringAvailable
        profiles={syntheticProfiles}
        protection={{ backend: "safeStorage", protected: true }}
        revision={4}
      />,
    );

    expect(html).toContain("Ошибка синхронизации");
    expect(html).toContain("Канал синхронизации временно недоступен");
    expect(html).not.toContain('data-slot="sap-sync-panel"');

    const snapshotWithProfiles: SapSyncSnapshot = {
      ...syntheticSyncSnapshot,
      profiles: [
        {
          id: "prof-erp-01",
          label: "ERP Landscape",
          system: "DEV01",
          client: "100",
          baseUrl: "https://sap.example.invalid:8443",
          defaultEnv: "DEV",
          git: null,
          environments: {},
        },
      ],
    };

    const stripped = prepareSyncImportSnapshot(snapshotWithProfiles, false);
    expect(stripped.profiles).toEqual([]);
    expect(stripped.settings).toEqual(snapshotWithProfiles.settings);

    const kept = prepareSyncImportSnapshot(snapshotWithProfiles, true);
    expect(kept.profiles).toHaveLength(1);
  });

  it("formats digest without duplicating sha256: prefix for raw, single-prefixed, and double-prefixed values", () => {
    const rawHex = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    expect(formatSyncDigest(rawHex)).toBe("sha256:a1b2c3d4e5f6");
    expect(formatSyncDigest(`sha256:${rawHex}`)).toBe("sha256:a1b2c3d4e5f6");
    expect(formatSyncDigest(`sha256:sha256:${rawHex}`)).toBe("sha256:a1b2c3d4e5f6");
    expect(formatSyncDigest(`SHA256:sha256:${rawHex}`)).toBe("sha256:a1b2c3d4e5f6");
    expect(formatSyncDigest("")).toBe("");

    for (const digest of [rawHex, `sha256:${rawHex}`, `sha256:sha256:${rawHex}`]) {
      const html = renderToStaticMarkup(
        <SapSyncSection
          client={client}
          initialSyncSnapshot={{ ...syntheticSyncSnapshot, digest }}
          keyringAvailable
          profiles={syntheticProfiles}
          protection={{ backend: "safeStorage", protected: true }}
          revision={4}
        />,
      );
      expect(html).toContain("sha256:a1b2c3d4e5f6");
      expect(html).not.toContain("sha256:sha256:");
    }
  });

  it("strips internal projectSettings keys and underscore metadata from exported snapshot and textarea while preserving valid projects", () => {
    const dirtySnapshot = {
      ...syntheticSyncSnapshot,
      digest: "sha256:sha256:a1b2c3d4e5f60718293a4b5c6d7e8f90",
      _internalMeta: "should-be-stripped",
      $schema: "internal",
      projectSettings: [
        { projectId: "projectsById" },
        { projectId: "projectsByRoot" },
        { projectId: "detachedWorkspaces" },
        { projectId: "schemaVersion" },
        { projectId: "_hiddenProject" },
        { projectId: "proj-demo", profileId: "prof-erp-01", _localOnly: true },
      ],
    } as unknown as SapSyncSnapshot;

    const sanitized = sanitizeSyncSnapshotForExport(dirtySnapshot);
    expect(sanitized.digest).toBe("sha256:a1b2c3d4e5f60718293a4b5c6d7e8f90");
    expect(sanitized.projectSettings).toEqual([
      { projectId: "proj-demo", profileId: "prof-erp-01" },
    ]);
    expect("_internalMeta" in sanitized).toBe(false);
    expect("$schema" in sanitized).toBe(false);

    const roundTrip = prepareSyncImportSnapshot(sanitized, true);
    expect(roundTrip.schemaVersion).toBe(1);
    expect(roundTrip.projectSettings).toEqual([
      { projectId: "proj-demo", profileId: "prof-erp-01" },
    ]);
    expect(JSON.stringify(roundTrip)).not.toMatch(/password|token|secret/i);

    const preview: SapSyncImportResult = {
      schemaVersion: 1,
      dryRun: true,
      strategy: "merge",
      changed: false,
      revisionBefore: 4,
      revisionAfter: 4,
      digestBefore: sanitized.digest,
      digestAfter: sanitized.digest,
      applied: [],
      skipped: [],
      conflicts: [],
      summary: { appliedCount: 0, skippedCount: 0, conflictCount: 0 },
      snapshot: sanitized,
    };

    const html = renderToStaticMarkup(
      <SapSyncSection
        client={client}
        initialPreview={preview}
        initialSyncSnapshot={dirtySnapshot}
        keyringAvailable
        profiles={syntheticProfiles}
        protection={{ backend: "safeStorage", protected: true }}
        revision={4}
      />,
    );
    expect(html).toContain("proj-demo");
    expect(html).toContain("prof-erp-01");
    expect(html).not.toContain("projectsById");
    expect(html).not.toContain("projectsByRoot");
    expect(html).not.toContain("detachedWorkspaces");
    expect(html).not.toContain("_internalMeta");
    expect(html).not.toContain("sha256:sha256:");
  });
});
