export type BridgeStatus = {
  group: string
  installed: string[]
  missing: { name: string; purpose?: string }[]
  capabilities: Record<string, boolean>
}

export type BridgeRow = { key: string; label: string; status: string }

export type BridgeView = {
  total: number
  available: number
  allAvailable: boolean
  missing: BridgeRow[]
  manual: BridgeRow[]
  summary: string
}

export type BridgeCapability = { readonly key: string; readonly label: string; readonly modules: readonly string[] }

export declare const bridgeCapabilities: readonly BridgeCapability[]

export declare const manualBridgeModules: readonly { readonly name: string; readonly label: string }[]

export declare const bridgeCapabilityLabel: (key: string) => string

export declare function bridgeModuleLabel(name: string): string

/** Forward-compatible view: unknown future capability keys are shown by key. */
export declare function bridgeStatusView(status: BridgeStatus): BridgeView
