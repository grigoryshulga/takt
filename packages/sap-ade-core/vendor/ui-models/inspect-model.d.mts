export type UnitVerdictTone = 'quiet' | 'pass' | 'fail' | 'warn'

export type UnitVerdict = { tone: UnitVerdictTone; text: string }

export type MemberKind = 'METHOD' | 'ATTRIBUTE' | 'EVENT' | 'TYPE' | 'ALIAS'

export type ClassMember = {
  name: string
  kind?: string
  exposure?: string
  description?: string
  declaration?: string
  type?: string
  interfaceName?: string
  [key: string]: unknown
}

export type MemberFilter = { query?: string; exposure?: string; kind?: string }

export type Stat = { label: string; value: string; tone: string }

export type SnippetLine = { number: number; text: string; highlight: boolean }

export type WhereUsedGroup = {
  key: string
  objectType: string
  objectName: string
  include: string
  evidenceStatus: unknown
  sourceReadError: unknown
  sourceLineCount: number | null
  snippets: unknown[]
}

export type WhereUsedEntry = WhereUsedGroup & { snippet: unknown | null; line: number | null }

export declare function unitVerdict(result: unknown): UnitVerdict

export declare function normalizedMember(name: unknown): string

export declare function memberMatches(candidate: unknown, member: unknown): boolean

export declare function memberParameters(
  overview: unknown,
  member: string | null | undefined
): { name: string; description: string }[]

export declare function members(overview: unknown): ClassMember[]

export declare function filterMembers(memberList: readonly ClassMember[], filter?: MemberFilter): ClassMember[]

export declare function canOpenMethodSource(objectType: string | null | undefined, member: ClassMember): boolean

export declare function memberTitle(member: ClassMember | null | undefined): string

export declare function memberDeclaration(overview: unknown, member: ClassMember | null | undefined): string

export declare function snippetLines(snippet: unknown, highlight?: number | null): SnippetLine[]

export declare function whereUsedGroups(result: unknown): WhereUsedGroup[]

export declare function whereUsedEntries(result: unknown): WhereUsedEntry[]

export declare function assertionPair(text: unknown): { expected: string; received: string } | null

export declare function fmStats(diagnostics: unknown): Stat[]

export declare function canRevert(diagnostics: unknown): boolean

export declare function canDeleteBuffer(diagnostics: unknown): boolean
