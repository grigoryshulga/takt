export interface ChangePackageTarget {
  readonly type: string;
  readonly name: string;
  readonly packageName?: string | undefined;
}
export interface ChangePackageDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspaceId: string;
  readonly targets: readonly ChangePackageTarget[];
}
export function ChangePackageDialog(_props: ChangePackageDialogProps): null {
  return null;
}
