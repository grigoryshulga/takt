import { CheckIcon, CopyPlusIcon, CopyIcon } from "lucide-react";
import { useState } from "react";
import type { TargetProfile } from "../core/models";
import { SapButton } from "../core/ui/SapButton";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapInput } from "../core/ui/SapInput";
import { copyToClipboard } from "../core/ui/fileActions";
import type { RepoEntry } from "./repositoryModel";

export interface RepositoryReferenceBoxProps {
  readonly entry: RepoEntry;
  readonly profile?: TargetProfile | undefined;
  readonly onInsert: (text: string) => void;
}

export function repositoryReference(entry: RepoEntry, profile: TargetProfile): string | null {
  if (!/^[\w-]+$/.test(profile.system)) return null;
  if (!/^\d{3}$/.test(profile.client)) return null;
  if (!/^[A-Z0-9]+$/i.test(entry.type)) return null;
  if (!/^[A-Z0-9_<>/$]+$/i.test(entry.name)) return null;
  return `SAP ${profile.system}/${profile.client} ${entry.type} ${entry.name}`;
}

export function RepositoryReferenceBox({ entry, profile, onInsert }: RepositoryReferenceBoxProps) {
  const [copiedReference, setCopiedReference] = useState("");
  if (!profile) return null;
  const reference = repositoryReference(entry, profile);
  if (!reference) return null;
  const copied = copiedReference === reference;

  return (
    <SapCollapsible title="Ссылка для чата">
      <div className="flex min-w-0 flex-col gap-1.5 pt-1">
        <SapInput
          aria-label="Ссылка на объект SAP"
          className="h-7 rounded-md font-mono text-xs sm:h-7"
          onChange={() => {}}
          readOnly
          value={reference}
        />
        <div className="flex min-w-0 items-center justify-end gap-1">
          <SapButton
            onClick={() => {
              void copyToClipboard(reference).then((ok) => setCopiedReference(ok ? reference : ""));
            }}
            size="xs"
            variant="ghost"
          >
            {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            {copied ? "Скопировано" : "Копировать"}
          </SapButton>
          <SapButton onClick={() => onInsert(reference)} size="xs" variant="outline">
            <CopyPlusIcon aria-hidden />
            Вставить в чат
          </SapButton>
        </div>
      </div>
    </SapCollapsible>
  );
}
