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
import { objectTypeIcon, type ObjectIconName } from "../models";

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

export interface SapObjectIconProps {
  readonly type: string;
  readonly className?: string | undefined;
  readonly label?: string | undefined;
}

export function SapObjectIcon({ type, className, label }: SapObjectIconProps) {
  const Icon = icons[objectTypeIcon(type)];
  return (
    <Icon
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn("size-3.5 shrink-0 text-muted-foreground", className)}
    />
  );
}
