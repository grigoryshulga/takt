import type { SapEnvironment } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapPackageChangeResult } from "../core/sapRpcTypes";

export interface ChangePackageTarget {
  readonly objectType: string;
  readonly objectName: string;
  readonly currentPackage?: string | null | undefined;
}

export interface ChangePackageDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly client: SapApiClient;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly target: ChangePackageTarget | null;
  readonly onChanged?: ((result: SapPackageChangeResult) => void) | undefined;
}

export function ChangePackageDialog(_props: ChangePackageDialogProps): null {
  return null;
}
