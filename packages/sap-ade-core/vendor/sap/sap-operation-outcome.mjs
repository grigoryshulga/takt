// Receipt projection now lives in sap-receipt.mjs; keep this module as the
// stable import surface for existing callers.
export { operationObject, operationOutcome } from './sap-receipt.mjs'
