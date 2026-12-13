// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import { File } from "@pierre/diffs/react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useSapCodeThemes } from "../core/SapCodeThemeContext";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { copyToClipboard } from "../core/ui/fileActions";
import type { MethodSourceState } from "./methodSourceLoader";

const abapCodeUnsafeCss = `
:host {
  --diffs-bg: var(--code-background, var(--background));
  --diffs-fg: var(--code-foreground, var(--foreground));
  --diffs-font-family: var(--font-mono);
  --diffs-header-font-family: var(--font-sans);
  --diffs-font-size: 12px;
  --diffs-line-height: 19px;
}
[data-code]:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}
`;

function subscribeTheme(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, { attributeFilter: ["class"], attributes: true });
  return () => observer.disconnect();
}

function getThemeSnapshot(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function safeAbapFileName(objectName: string, methodName: string): string {
  const clean = `${objectName}-${methodName}`
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${clean || "method"}.clas.abap`;
}

function emptyImplementationLabel(reason: "interface" | "abstract" | "empty"): string {
  if (reason === "interface") return "У метода интерфейса нет тела реализации.";
  if (reason === "abstract") return "Реализация отсутствует (абстрактный метод).";
  return "Реализация метода отсутствует.";
}

export interface MethodSourcePreviewProps {
  readonly objectName: string;
  readonly methodName: string;
  readonly state: MethodSourceState;
  readonly onRetry: () => void;
  readonly FileComponent?: typeof File | undefined;
}

export function MethodSourcePreview({
  objectName,
  methodName,
  state,
  onRetry,
  FileComponent = File,
}: MethodSourcePreviewProps) {
  const [copiedKey, setCopiedKey] = useState("");
  const abapThemes = useSapCodeThemes();
  const themeType = useSyncExternalStore<"dark" | "light">(
    subscribeTheme,
    getThemeSnapshot,
    () => "dark",
  );

  if (state.status === "idle") {
    return null;
  }

  const readyCode = state.status === "ready" ? state.code : "";
  const copyKey = `${objectName}:${methodName}:${readyCode.length}`;
  const copied = copiedKey === copyKey;
  const lineCount = state.status === "ready" ? readyCode.split(/\r?\n/).length : 0;

  const handleCopy = () => {
    if (!readyCode) return;
    void copyToClipboard(readyCode).then((ok) => {
      if (!ok) return;
      setCopiedKey(copyKey);
      setTimeout(() => {
        setCopiedKey((current) => (current === copyKey ? "" : current));
      }, 1500);
    });
  };

  return (
    <div
      className="flex min-h-[200px] min-w-0 flex-1 flex-col gap-1.5"
      data-slot="method-source-preview"
    >
      <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate font-medium text-2xs text-muted-foreground">
            Исходный код метода
          </span>
          {state.status === "ready" ? (
            <SapBadge className="shrink-0 font-mono tabular-nums" size="sm" variant="outline">
              {lineCount} стр.
            </SapBadge>
          ) : null}
          {state.status === "ready" && state.truncated ? (
            <SapBadge className="shrink-0" size="sm" variant="warning">
              Обрезано
            </SapBadge>
          ) : null}
        </div>
        {state.status === "ready" ? (
          <SapTooltip label="Копировать исходный код метода">
            <SapButton
              aria-label="Копировать исходный код метода"
              className="shrink-0"
              onClick={handleCopy}
              size="xs"
              variant="ghost"
            >
              {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
              {copied ? "Скопировано" : "Копировать"}
            </SapButton>
          </SapTooltip>
        ) : null}
      </div>

      {state.status === "loading" ? (
        <div
          className="rounded-lg border border-border/60 bg-code/60 px-3 py-2.5"
          data-slot="method-source-loading"
        >
          <SapSkeleton className="h-3 w-48" label={`Загружаем код метода ${methodName}`} />
        </div>
      ) : null}

      {state.status === "empty" ? (
        <div
          className="rounded-lg border border-border/50 bg-muted/25 px-3 py-2 text-2xs text-muted-foreground"
          data-slot="method-source-empty"
        >
          {emptyImplementationLabel(state.reason)}
        </div>
      ) : null}

      {state.status === "error" ? (
        <SapAlert
          action={
            <SapButton onClick={onRetry} size="xs" variant="outline">
              Повторить
            </SapButton>
          }
          title="Не удалось загрузить код метода"
          tone="danger"
        >
          {state.message}
        </SapAlert>
      ) : null}

      {state.status === "ready" ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1">
          <div
            className="min-h-0 min-w-0 flex-1 overflow-auto rounded-lg border border-border/60 bg-code font-mono text-2xs tabular-nums"
            data-slot="method-source-code"
          >
            <FileComponent
              file={{
                name: safeAbapFileName(objectName, methodName),
                contents: state.code,
                lang: "abap",
                cacheKey: `${objectName}:${methodName}:${state.code.length}`,
              }}
              options={{
                disableFileHeader: true,
                disableLineNumbers: false,
                overflow: "scroll",
                theme: abapThemes,
                themeType,
                preferredHighlighter: "highlights",
                unsafeCSS: abapCodeUnsafeCss,
              }}
            />
          </div>
          {state.truncated ? (
            <p className="shrink-0 text-3xs text-muted-foreground">
              Показана часть кода. Нажмите «Код метода», чтобы открыть полную реализацию в
              редакторе.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
