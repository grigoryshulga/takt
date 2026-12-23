// oxlint-disable-next-line effecttsgo/node-builtin-import -- architectural boundary test inspects source files on disk without booting an Effect runtime
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- architectural boundary test resolves package-relative module paths on disk
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient, SapConnectionConfig } from "../core/sapApiClient";
import {
  TestSapHostProvider,
  createTestSapHost,
  extractSapHostActionDeps,
  useOptionalSapHost,
  useSapHost,
  type SapHostAdapter,
  type SapHostTurnInput,
} from "./index";

const HOST_DIR = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const SRC_DIR = NodePath.resolve(HOST_DIR, "..");
const PACKAGE_ROOT = NodePath.resolve(SRC_DIR, "..");
const SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?)$/;
const MODULE_SPECIFIER_RE =
  /(?:^|[\s;])import\s+(?:type\s+)?(?:[^;"']*?\s+from\s+)?["']([^"']+)["']|(?:^|[\s;])export\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^;{}]*\})\s+from\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\brequire\s*\(\s*["']([^"']+)["']\s*\)/g;

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of NodeFS.readdirSync(dir)) {
    const full = NodePath.join(dir, entry);
    const stat = NodeFS.statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (SOURCE_EXT_RE.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

function extractSpecifiers(source: string): string[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const specifiers: string[] = [];
  MODULE_SPECIFIER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MODULE_SPECIFIER_RE.exec(stripped)) !== null) {
    const specifier = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (specifier) specifiers.push(specifier);
  }
  return specifiers;
}

describe("packages/sap-ade-ui host adapter", () => {
  it("extracts forbidden specifiers across statement boundaries", () => {
    const scope = "@t3tools";
    const appDir = "apps/web";
    const sample = [
      "export const local = 1;",
      `import "${scope}/contracts";`,
      `const lazy = () => import("${scope}/shared");`,
      `export { helper } from "${appDir}/src/sapAde";`,
      'import { ok } from "./ok";',
    ].join("\n");
    expect(extractSpecifiers(sample)).toEqual([
      `${scope}/contracts`,
      `${scope}/shared`,
      `${appDir}/src/sapAde`,
      "./ok",
    ]);
  });

  it("keeps packages/sap-ade-ui strictly free of reverse imports to apps/web or @t3tools/*", () => {
    const pkgJson = JSON.parse(
      NodeFS.readFileSync(NodePath.join(PACKAGE_ROOT, "package.json"), "utf8"),
    ) as Readonly<Record<string, Readonly<Record<string, string>> | undefined>>;
    const allDeps = {
      ...pkgJson.dependencies,
      ...pkgJson.devDependencies,
      ...pkgJson.peerDependencies,
    };
    for (const depName of Object.keys(allDeps)) {
      expect(depName.startsWith("@t3tools/"), `unexpected host dependency ${depName}`).toBe(false);
    }

    const violations: string[] = [];
    for (const file of collectSourceFiles(SRC_DIR)) {
      const content = NodeFS.readFileSync(file, "utf8");
      const relFile = NodePath.relative(PACKAGE_ROOT, file);
      for (const specifier of extractSpecifiers(content)) {
        if (
          specifier.includes("apps/web") ||
          specifier.startsWith("@t3tools/") ||
          specifier.startsWith("~/")
        ) {
          violations.push(`${relFile}: forbidden import "${specifier}"`);
          continue;
        }
        if (specifier.startsWith(".")) {
          const resolved = NodePath.resolve(NodePath.dirname(file), specifier);
          if (!resolved.startsWith(`${PACKAGE_ROOT}${NodePath.sep}`) && resolved !== PACKAGE_ROOT) {
            violations.push(`${relFile}: relative import escapes package "${specifier}"`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("throws a clear error from useSapHost outside a provider and returns null from useOptionalSapHost", () => {
    function OptionalProbe() {
      const host = useOptionalSapHost();
      return <span data-present={host !== null ? "true" : "false"} />;
    }
    expect(renderToStaticMarkup(<OptionalProbe />)).toContain('data-present="false"');

    function RequiredProbe() {
      useSapHost();
      return null;
    }
    expect(() => renderToStaticMarkup(<RequiredProbe />)).toThrow(
      /useSapHost must be used within a SapHostProvider/,
    );
  });

  it("renders all host controls through TestSapHostProvider without booting T3 Code", () => {
    function ControlsShowcase() {
      const { controls, i18n } = useSapHost();
      const {
        Button,
        Badge,
        Input,
        Textarea,
        Checkbox,
        Switch,
        Select,
        Tooltip,
        DropdownMenu,
        Tabs,
        ToggleGroup,
        Dialog,
        ConfirmDialog,
      } = controls;
      return (
        <div data-locale={i18n.locale}>
          <Tooltip label="Подсказка">
            <Button size="sm" variant="outline">
              {i18n.translate("Проверить #{number}", { number: 42 })}
            </Button>
          </Tooltip>
          <Badge variant="success">DEV</Badge>
          <Input aria-label="Поиск" onChange={() => {}} value="ZCL_DEMO" />
          <Textarea aria-label="Комментарий" onChange={() => {}} value="Текст" />
          <Checkbox aria-label="Выбрать" checked onCheckedChange={() => {}} />
          <Switch aria-label="Авто" checked onCheckedChange={() => {}} />
          <Select
            aria-label="Среда"
            onValueChange={() => {}}
            options={[{ value: "DEV", label: "DEV" }]}
            value="DEV"
          />
          <DropdownMenu
            items={[
              { id: "open", label: "Открыть в треде", onSelect: () => {} },
              {
                id: "close",
                label: "Закрыть PR",
                tone: "destructive",
                separatorBefore: true,
                onSelect: () => {},
              },
            ]}
            trigger={<Button size="icon-xs">⋯</Button>}
          />
          <Tabs
            aria-label="Режим таблицы"
            items={[
              { value: "data", label: "Данные" },
              { value: "struct", label: "Структура" },
            ]}
            onValueChange={() => {}}
            value="data"
          />
          <ToggleGroup
            aria-label="Вкладки PR"
            items={[
              { value: "overview", label: "Обзор" },
              { value: "code", label: "Код" },
              { value: "commits", label: "Коммиты" },
            ]}
            onValueChange={() => {}}
            value="overview"
          />
          <Dialog onOpenChange={() => {}} open title="Детали" footer={<span>Готово</span>}>
            <p>Содержимое</p>
          </Dialog>
          <ConfirmDialog
            confirmLabel="Удалить"
            description="Подтвердите действие."
            onConfirm={() => {}}
            onOpenChange={() => {}}
            open
            title="Подтверждение"
            tone="danger"
          />
        </div>
      );
    }

    const html = renderToStaticMarkup(
      <TestSapHostProvider>
        <ControlsShowcase />
      </TestSapHostProvider>,
    );

    expect(html).toContain('data-locale="en"');
    expect(html).toContain("Проверить #42");
    expect(html).toContain('data-slot="host-button"');
    expect(html).toContain('data-slot="host-badge"');
    expect(html).toContain('data-slot="host-input"');
    expect(html).toContain('data-slot="host-textarea"');
    expect(html).toContain('data-slot="host-checkbox"');
    expect(html).toContain('data-slot="host-switch"');
    expect(html).toContain('data-slot="host-select"');
    expect(html).toContain('data-slot="host-dropdown-menu"');
    expect(html).toContain('data-slot="host-tabs"');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('data-slot="host-toggle-group"');
    expect(html).toContain('data-slot="host-dialog"');
    expect(html).toContain('data-slot="host-confirm-dialog"');
    expect(html).toContain('data-tone="danger"');
  });

  it("merges partial overrides and extracts SapPrActionDeps fields cleanly", async () => {
    const connection: SapConnectionConfig = {
      environmentId: "env-dev",
      httpBaseUrl: "http://127.0.0.1:4100",
    };
    const fakeClient = { environmentId: "env-dev" } as SapApiClient;
    const readConnection = vi.fn(() => connection);
    const createClient = vi.fn(() => fakeClient);
    const hasOperateScope = vi.fn(() => false);
    const sendTurn = vi.fn(async () => ({ _tag: "Success" as const }));
    const openSettings = vi.fn();

    const host: SapHostAdapter = createTestSapHost({
      navigation: { openSettings },
      environment: {
        environmentId: "env-dev",
        readConnection,
        createClient,
        hasOperateScope,
      },
      agent: { sendTurn },
    });

    expect(host.environment.availability).toBe("enabled");
    expect(host.environment.isConnected).toBe(true);
    host.navigation.openSettings?.({ section: "landscape", profileId: "erp-dev" });
    expect(openSettings).toHaveBeenCalledWith({ section: "landscape", profileId: "erp-dev" });

    const deps = extractSapHostActionDeps(host);
    expect(deps.readConnection("env-dev")).toBe(connection);
    expect(deps.createClient(connection)).toBe(fakeClient);
    expect(deps.hasOperateScope("env-dev")).toBe(false);

    const turnInput: SapHostTurnInput = {
      threadId: "thread-1",
      message: {
        messageId: "msg-1",
        role: "user",
        text: "Check SAP PR",
        attachments: [],
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdAt: "2026-12-22T00:00:00.000Z",
    };
    const result = await deps.sendTurn({ environmentId: "env-dev", input: turnInput });
    expect(result).toEqual({ _tag: "Success" });
    expect(sendTurn).toHaveBeenCalledWith({ environmentId: "env-dev", input: turnInput });

    const toastId = host.toast.add({ type: "success", title: "Published" });
    expect(toastId).toBe("test-toast-1");
    expect(() => host.toast.close(toastId)).not.toThrow();
    expect(host.i18n.translate("Open #{id}", { id: 7 })).toBe("Open #7");
  });

  it("passes an explicit host instance directly through TestSapHostProvider", () => {
    const explicitHost = createTestSapHost({ environment: { environmentId: "custom-env" } });
    let captured: SapHostAdapter | null = null;
    function CaptureHost() {
      captured = useSapHost();
      return null;
    }
    renderToStaticMarkup(
      <TestSapHostProvider host={explicitHost}>
        <CaptureHost />
      </TestSapHostProvider>,
    );
    expect(captured).toBe(explicitHost);
    expect(captured!.environment.environmentId).toBe("custom-env");
  });
});
