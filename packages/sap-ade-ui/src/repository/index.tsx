export { DdicDefinitionView, type DdicDefinitionViewProps } from "./DdicDefinitionView";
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
export { LocalDdicCard, type LocalDdicCardProps } from "./LocalDdicCard";
export {
  ObjectDefinitionView,
  detectAttributeDdicTarget,
  detectEntryDdicTarget,
  type LocalDdicXmlPreviewConfig,
  type ObjectDefinitionViewProps,
} from "./ObjectDefinitionView";
export { ObjectHistoryModal } from "./ObjectHistoryModal";
export { ObjectHistoryPane } from "./ObjectHistoryPane";
export { SapRepositoryPane, SapRepositoryPane as SapRepositoryLane } from "./SapRepositoryPane";
export { SapRepositoryPane as SapRepositoryView } from "./SapRepositoryPane";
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
