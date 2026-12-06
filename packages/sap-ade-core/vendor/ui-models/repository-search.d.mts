export type RepositoryTypeGroup = 'DDIC'

export type RepositoryQuery = {
  query: string
  type: string
  typeGroup?: RepositoryTypeGroup
  prefix?: string
}

export type RepositoryTypeChip = { value: string; label: string }

export declare const repositoryTypeChips: readonly RepositoryTypeChip[]

export declare function parseRepositoryQuery(raw: string): RepositoryQuery

export declare function chipQuery(value: string, query: string): RepositoryQuery

export type SourceMatch = {
  objectType: string
  objectName: string
  line?: number
  lineNumber?: number
  text?: string
}

export type SourceGroup = {
  key: string
  objectType: string
  objectName: string
  matches: SourceMatch[]
  lines: number[]
}

export declare function groupSourceMatches(matches: readonly SourceMatch[] | undefined): SourceGroup[]
