export {
  DdicDefinitionView,
  LocalDdicCard,
  ObjectDefinitionView,
  detectAttributeDdicTarget,
  detectEntryDdicTarget,
  type DdicDefinitionViewProps,
  type LocalDdicCardProps,
  type LocalDdicXmlPreviewConfig,
  type ObjectDefinitionViewProps,
} from "./ObjectDefinitionView";
export {
  formatCountRu,
  formatDdicAccessMode,
  formatDdicFixedValueRange,
  formatDdicKeyDef,
  formatDdicKeyKind,
  formatDdicKindLabel,
  formatDdicLabelKind,
  formatDdicLinkChipText,
  formatDdicTabClass,
  formatDdicTechnicalType,
  isTransparentTable,
} from "./ddicDefinitionModel";
export { ObjectHistoryPane } from "./ObjectHistoryPane";
export { RepositorySearchTab } from "./RepositorySearchTab";
export { SapRepositoryPane } from "./SapRepositoryPane";
export {
  detectLocalDdicKind,
  parseDdicXml,
  parseLocalDdicXml,
  type LocalDdicKind,
  type ParseLocalDdicXmlResult,
  type ParsedLocalDdicDoma,
  type ParsedLocalDdicDtel,
  type ParsedLocalDdicDtelLabels,
  type ParsedLocalDdicFixedValue,
  type ParsedLocalDdicObject,
  type ParsedLocalDdicTabl,
  type ParsedLocalDdicTableField,
} from "./ddicXmlParser";
