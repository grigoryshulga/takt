import { type ComposerThreadTarget, useComposerDraftStore } from "../composerDraftStore";

export function appendSapTextToComposer(target: ComposerThreadTarget, rawText: string): boolean {
  const text = rawText.trim();
  if (!text) return false;
  const store = useComposerDraftStore.getState();
  const current = store.getComposerDraft(target)?.prompt ?? "";
  const trimmedCurrent = current.trimEnd();
  if (trimmedCurrent.endsWith(text)) {
    return true;
  }
  const next = trimmedCurrent.length === 0 ? text : `${trimmedCurrent}\n${text}`;
  store.setPrompt(target, next);
  return true;
}
