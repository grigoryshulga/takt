export type ObjectCategory = 'source' | 'container' | 'ddic' | 'messages'

/** Icon names available to SAP object rows, independent of any host icon set. */
export type SapObjectIcon =
  | 'code'
  | 'layers'
  | 'file-text'
  | 'file'
  | 'folder'
  | 'blocks'
  | 'database'
  | 'puzzle'
  | 'flag'
  | 'search'
  | 'info'

export type ObjectTypeInfo = {
  code: string
  name: string
  icon: SapObjectIcon
  category: ObjectCategory
}

/** Canonical 4-character ABAP/DDIC code for a backend alias such as `CLASS` or `STRUCTURE`. */
export declare function objectTypeCode(type: string): string

export declare function objectTypeInfo(type: string): ObjectTypeInfo | undefined

export declare function objectTypeName(type: string): string | undefined

export declare function objectTypeIcon(type: string): SapObjectIcon
