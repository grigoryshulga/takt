export async function copyToClipboard(text: string): Promise<boolean> {
  const clipboard = globalThis.navigator?.clipboard;
  if (!clipboard || typeof clipboard.writeText !== "function") return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export interface DownloadTextFileOptions {
  readonly mime?: string | undefined;
  readonly filename: string;
  readonly text: string;
}

export function downloadTextFile({
  filename,
  text,
  mime = "text/plain;charset=utf-8",
}: DownloadTextFileOptions): boolean {
  if (typeof document === "undefined") return false;
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.download = filename;
  anchor.href = url;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return true;
}

export function downloadJsonFile(filename: string, value: unknown): boolean {
  return downloadTextFile({
    filename,
    mime: "application/json;charset=utf-8",
    text: `${JSON.stringify(value, null, 2)}\n`,
  });
}

export function downloadCsvFile(filename: string, csv: string): boolean {
  return downloadTextFile({
    filename,
    mime: "text/csv;charset=utf-8",
    text: csv,
  });
}

export function downloadMarkdownFile(filename: string, markdown: string): boolean {
  return downloadTextFile({
    filename,
    mime: "text/markdown;charset=utf-8",
    text: markdown,
  });
}
