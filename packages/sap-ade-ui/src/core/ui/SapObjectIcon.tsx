import {
  BoxesIcon,
  CodeIcon,
  DatabaseIcon,
  FileIcon,
  FileTextIcon,
  FlagIcon,
  FolderIcon,
  InfoIcon,
  LayersIcon,
  PuzzleIcon,
  SearchIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "./cn";
import { objectTypeCode, objectTypeIcon, type ObjectIconName } from "../models";

const icons: Readonly<Record<ObjectIconName, LucideIcon>> = {
  blocks: BoxesIcon,
  code: CodeIcon,
  database: DatabaseIcon,
  file: FileIcon,
  "file-text": FileTextIcon,
  flag: FlagIcon,
  folder: FolderIcon,
  info: InfoIcon,
  layers: LayersIcon,
  puzzle: PuzzleIcon,
  search: SearchIcon,
};

const iconToneByCode: Readonly<Record<string, string>> = {
  CLAS: "text-sky-600 dark:text-sky-400",
  INTF: "text-teal-600 dark:text-teal-400",
  PROG: "text-violet-600 dark:text-violet-400",
  INCL: "text-violet-500 dark:text-violet-400/85",
  FUNC: "text-amber-600 dark:text-amber-400",
  TABL: "text-emerald-600 dark:text-emerald-400",
  STRU: "text-emerald-600/85 dark:text-emerald-400/85",
  VIEW: "text-emerald-600 dark:text-emerald-400",
  DTEL: "text-cyan-600 dark:text-cyan-400",
  DOMA: "text-cyan-600 dark:text-cyan-400",
  TTYP: "text-cyan-600 dark:text-cyan-400",
  ENQU: "text-orange-600 dark:text-orange-400",
  SHLP: "text-cyan-600 dark:text-cyan-400",
  MSAG: "text-rose-600 dark:text-rose-400",
};

export interface SapObjectIconProps {
  readonly type: string;
  readonly className?: string | undefined;
  readonly label?: string | undefined;
}

export function SapObjectIcon({ type, className, label }: SapObjectIconProps) {
  const Icon = icons[objectTypeIcon(type)];
  const toneClass = iconToneByCode[objectTypeCode(type)] ?? "text-muted-foreground";
  return (
    <Icon
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn("size-3.5 shrink-0", toneClass, className)}
    />
  );
}
