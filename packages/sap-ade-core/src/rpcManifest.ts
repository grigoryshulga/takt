import type {
  RpcManifestEntry,
  RpcMethod,
  RpcOperateStandardMethod,
  RpcOperateStatefulMethod,
  RpcReadOnlyMethod,
} from "./contracts/index.d.mts";
import rpcManifestJson from "./contracts/rpc-manifest.generated.json" with { type: "json" };

export interface SapAdeRpcManifest {
  readonly schemaVersion: number;
  readonly generatedBy: string;
  readonly counts: {
    readonly total: number;
    readonly readOnly: number;
    readonly operate: number;
    readonly operateStateful: number;
    readonly operateStandard: number;
  };
  readonly groups: {
    readonly readOnly: ReadonlyArray<RpcReadOnlyMethod>;
    readonly operateStateful: ReadonlyArray<RpcOperateStatefulMethod>;
    readonly operateStandard: ReadonlyArray<RpcOperateStandardMethod>;
  };
  readonly methods: ReadonlyArray<RpcManifestEntry & { readonly method: RpcMethod }>;
}

export const SAP_ADE_RPC_MANIFEST: SapAdeRpcManifest =
  rpcManifestJson as unknown as SapAdeRpcManifest;
