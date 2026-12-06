export type TargetTone = 'danger' | 'warning' | 'success' | 'neutral'

export type TargetProfile = { system: string; client: string; label?: string | null }

/** Environment tone shared by every panel header, approval card and the status bar. */
export declare function targetTone(system: string): TargetTone

/** `${system}/${client}`, prefixed with the profile label only when it adds information. */
export declare function formatTarget(profile: TargetProfile): string

/** Compact profile name for headers; the route stays available in Settings. */
export declare function targetLabel(profile: TargetProfile): string

/** Full route for the profile, used as the accessible description of the badge. */
export declare function targetTitle(profile: TargetProfile): string
