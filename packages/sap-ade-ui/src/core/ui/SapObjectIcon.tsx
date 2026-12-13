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
  CLAS: "text-[var(--sap-obj-clas)]",
  INTF: "text-[var(--sap-obj-intf)]",
  PROG: "text-[var(--sap-obj-prog)]",
  INCL: "text-[var(--sap-obj-prog)]",
  FUGR: "text-[var(--sap-obj-fugr)]",
  FUNC: "text-[var(--sap-obj-fugr)]",
  TABL: "text-[var(--sap-obj-tabl)]",
  STRU: "text-[var(--sap-obj-tabl)]",
  VIEW: "text-[var(--sap-obj-tabl)]",
  DDLS: "text-[var(--sap-obj-tabl)]",
  DTEL: "text-[var(--sap-obj-intf)]",
  DOMA: "text-[var(--sap-obj-intf)]",
  TTYP: "text-[var(--sap-obj-intf)]",
  ENQU: "text-[var(--sap-obj-fugr)]",
  SHLP: "text-[var(--sap-obj-intf)]",
  MSAG: "text-error-foreground",
};

export function sapObjectToneClass(type: string): string {
  return iconToneByCode[objectTypeCode(type)] ?? "text-muted-foreground";
}

export interface SapObjectIconProps {
  readonly type: string;
  readonly className?: string | undefined;
  readonly label?: string | undefined;
}

export function SapObjectIcon({ type, className, label }: SapObjectIconProps) {
  const Icon = icons[objectTypeIcon(type)];
  const toneClass = sapObjectToneClass(type);
  return (
    <Icon
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn("size-3.5 shrink-0", toneClass, className)}
    />
  );
}
